"use strict";

// Durable, minute-granularity ingress for one explicitly provisioned owner
// batch.  It does not call a provider.  The normal queue worker remains the
// only component permitted to dispatch Gemini.
const crypto = require("crypto");
const {recoveryQueueId, fallbackRetryQueueId, freshRegenerationQueueId} = require("./catalog_photo_queue_v1");
const {catalogAnalysisConstraintsForItem} = require("./catalog_photo_generation_prompt_v1");
const {manifestRequirement} = require("./catalog_photo_queue_runtime_v1");
const {wardrobeTypeSnapshot} = require("./wardrobe_type_context_v1");

const BATCH_COLLECTION = "catalogPhotoLoadBatches";
const SCHEDULER_LEASE_COLLECTION = "catalogPhotoLoadBatchSchedulerLeases";
// The Gen1 scheduler invocation is capped at 120 seconds.  A lease longer
// than that protects against the next minute's Pub/Sub tick overlapping a
// still-running ingress, while still expiring automatically after a crash.
const SCHEDULER_LEASE_DURATION_MS = 150000;
const TERMINAL = new Set(["APPROVED", "FALLBACK", "REJECTED", "AMBIGUOUS"]);
const sha256 = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

function schedulerLeaseRef(db, rolloutId) {
  return db.collection(SCHEDULER_LEASE_COLLECTION).doc(rolloutId);
}

async function acquireSchedulerLease({db, rolloutId, clock = () => Date.now(), tokenFactory = () => crypto.randomUUID(), durationMs = SCHEDULER_LEASE_DURATION_MS}) {
  const ref = schedulerLeaseRef(db, rolloutId);
  const now = clock();
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const current = snap.data() || {};
    if (snap.exists && Number(current.expiresAtMs) > now) return {acquired:false, reason:"SCHEDULER_LEASE_BUSY", fence:Number(current.fence || 0)};
    const fence = Number(current.fence || 0) + 1;
    const token = tokenFactory();
    if (typeof token !== "string" || token.length < 16) throw new Error("SCHEDULER_LEASE_TOKEN_INVALID");
    tx.set(ref, {rolloutId, token, fence, acquiredAtMs:now, expiresAtMs:now + durationMs, releasedAtMs:null}, {merge:true});
    return {acquired:true, rolloutId, token, fence, expiresAtMs:now + durationMs};
  });
}

function leaseOwned(data, lease, now) {
  return !!lease && data?.token === lease.token && Number(data?.fence) === Number(lease.fence) && Number(data?.expiresAtMs) > now;
}

async function assertSchedulerLease({db, lease, clock = () => Date.now()}) {
  const snap = await schedulerLeaseRef(db, lease.rolloutId).get();
  if (!leaseOwned(snap.data() || {}, lease, clock())) throw new Error("SCHEDULER_LEASE_LOST");
}

function assertSchedulerLeaseInTransaction(tx, leaseRef, lease, now) {
  return tx.get(leaseRef).then(snap => {
    if (!leaseOwned(snap.data() || {}, lease, now)) throw new Error("SCHEDULER_LEASE_LOST");
  });
}

async function releaseSchedulerLease({db, lease, clock = () => Date.now()}) {
  if (!lease?.acquired) return {released:false};
  const ref = schedulerLeaseRef(db, lease.rolloutId);
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!leaseOwned(snap.data() || {}, lease, clock())) return {released:false, reason:"SCHEDULER_LEASE_NOT_OWNER"};
    tx.update(ref, {releasedAtMs:clock(), expiresAtMs:clock(), releasedByFence:lease.fence});
    return {released:true};
  });
}

function safeRow(row) {
  return row && typeof row.itemId === "string" && /^[a-f0-9]{64}$/.test(row.sourceSha256 || "") &&
    typeof row.sourceGeneration === "string" && ["RECOVERY", "CARBON_RETRY", "FRESH_REGENERATION"].includes(row.ingressKind) &&
    (row.ingressKind === "FRESH_REGENERATION" || /^[a-f0-9]{64}$/.test(row.originalQueueId || "")) && Number.isFinite(row.scheduledAtMs);
}
function expectedQueueId({uid, item, row, rolloutId}) {
  const base={uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256:row.sourceSha256};
  if(row.ingressKind === "RECOVERY") return recoveryQueueId({...base,recoveryRolloutId:rolloutId});
  if(row.ingressKind === "CARBON_RETRY") return fallbackRetryQueueId({...base,retryRolloutId:rolloutId});
  return freshRegenerationQueueId({...base,freshRolloutId:rolloutId});
}
function validControl(control, batch, nowMs) {
  return control?.mode === "LIMITED_LIVE" && control.rolloutId === batch.rolloutId &&
    control.queueEnabled === true && control.providerReady === true && control.dispatchPaused === false &&
    control.validationPolicyVersion === "carbon-v3.2" && Number(control.expiresAtMs) > nowMs &&
    Number(control.maxApprovedItems) === Number(batch.maxItems) && Array.isArray(control.allowedQueueIds);
}

function createCatalogPhotoLoadBatchScheduler({db, queueStore, sourceReader, findWardrobeItem, findWardrobeType, configProvider, clock=()=>Date.now(), logger=console, tokenFactory, schedulerLeaseDurationMs=SCHEDULER_LEASE_DURATION_MS}) {
  if (!db || !queueStore || !sourceReader || !findWardrobeItem || !findWardrobeType || !configProvider) throw new Error("LOAD_BATCH_SCHEDULER_DEPENDENCY_MISSING");
  const batches=db.collection(BATCH_COLLECTION), controlRef=db.doc("catalogPhotoCanaryControl/current"), operationsRef=db.doc("catalogPhotoOperations/global");
  async function current() {
    const active=await batches.where("status","==","ACTIVE").limit(2).get();
    if(active.size !== 1) return null;
    return {ref:active.docs[0].ref,batch:active.docs[0].data()||{}};
  }
  async function reconcileOrEnqueue(ref,batch,index,row,config,lease) {
    await assertSchedulerLease({db, lease, clock});
    const item=await findWardrobeItem({uid:batch.ownerUid,itemId:row.itemId});
    if(!item || item.uid !== batch.ownerUid || !safeRow(row) || item.storagePath !== row.sourceStoragePath || (row.ingressKind !== "FRESH_REGENERATION" && item.catalogPhoto?.state === "APPROVED") || item.processing?.cutout !== "done" || item.processing?.product !== "done") throw new Error("LOAD_BATCH_ITEM_NOT_ELIGIBLE");
    const source=await sourceReader.read(item.storagePath);
    if(String(source.generation||"") !== row.sourceGeneration || sha256(source.bytes) !== row.sourceSha256) throw new Error("LOAD_BATCH_SOURCE_CHANGED");
    const queueId=expectedQueueId({uid:batch.ownerUid,item,row,rolloutId:batch.rolloutId});
    if(row.queueId && row.queueId !== queueId) throw new Error("LOAD_BATCH_QUEUE_ID_MISMATCH");
    const existing=await queueStore.get(queueId);
    const repairsEnabled=batch.repairEnabled === true, maxRepairAttempts=repairsEnabled ? Number(batch.maxRepairAttempts) : 0;
    const promptAuditEnabled=batch.promptAuditEnabled === true && config?.activation?.promptAuditEnabled === true;
    if(!Number.isInteger(maxRepairAttempts)||maxRepairAttempts<0||maxRepairAttempts>3) throw new Error("LOAD_BATCH_REPAIR_CONFIG_INVALID");
    if(existing && (existing.uid !== batch.ownerUid || existing.itemId !== item.id || existing.sourceSha256 !== row.sourceSha256 || existing.validationPolicyVersion !== "carbon-v3.2" || existing.repairEnabled !== repairsEnabled || Number(existing.maxRepairAttempts||0)!==maxRepairAttempts)) throw new Error("LOAD_BATCH_EXISTING_QUEUE_INVALID");
    if(!existing) {
      // This write is not coupled to the batch transaction.  A stale
      // scheduler may at most leave an unallowlisted PENDING job, never a
      // dispatchable job; ownership is checked immediately before it.
      await assertSchedulerLease({db, lease, clock});
      const type=wardrobeTypeSnapshot(await findWardrobeType({uid:batch.ownerUid}));
      const providerConfig={generationModel:config.generationModel,validationModel:config.validationModel,validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:config.generationThinkingLevel,repairEnabled:repairsEnabled,maxRepairAttempts,bestEffortEnabled:config.bestEffortEnabled===true,publishDisabled:false,promptAuditEnabled,promptAuditAllowedQueueIds:promptAuditEnabled?[queueId]:[],promptVersion:"catalog-visual-contract-v1+analysis-constraints-v1",workerRevision:"owner-load-batch-v1"};
      let created;
      if(row.ingressKind === "RECOVERY") created=await queueStore.enqueueNoProviderDispatchRecovery({item,sourceSha256:row.sourceSha256,recoveryRolloutId:batch.rolloutId,wardrobeTypeSnapshot:type,manifestRequirement:manifestRequirement(item),providerConfig});
      else if(row.ingressKind === "CARBON_RETRY") created=await queueStore.enqueueExplicitCarbonFallbackRetry({item,sourceSha256:row.sourceSha256,originalQueueId:row.originalQueueId,retryRolloutId:batch.rolloutId,sourceGenerationEvidence:{historicalGenerationStatus:"HISTORICAL_GENERATION_NOT_RECORDED",currentGeneration:row.sourceGeneration,currentSourceSha256:row.sourceSha256,verifiedAtMs:clock()},analysisConstraints:catalogAnalysisConstraintsForItem(item),wardrobeTypeSnapshot:type,manifestRequirement:manifestRequirement(item),providerConfig});
      else created=await queueStore.enqueueFreshRegeneration({item,sourceSha256:row.sourceSha256,sourceGeneration:row.sourceGeneration,freshRolloutId:batch.rolloutId,priorCatalogPhoto:item.catalogPhoto||null,analysisConstraints:catalogAnalysisConstraintsForItem(item),wardrobeTypeSnapshot:type,manifestRequirement:manifestRequirement(item),providerConfig});
      const kind=row.ingressKind === "RECOVERY" ? "RECOVERY_ENQUEUED" : row.ingressKind === "CARBON_RETRY" ? "FALLBACK_RETRY_ENQUEUED" : "FRESH_REGENERATION_ENQUEUED";
      if(created.kind !== kind || created.queueId !== queueId) throw new Error(`LOAD_BATCH_ENQUEUE_FAILED:${created.kind}`);
    }
    // Enqueue and allowlist are intentionally recoverable separately: before
    // the allowlist write a PENDING job cannot be claimed.  A retry only
    // reconciles that exact immutable queue ID; it never creates another.
    await db.runTransaction(async tx=>{
      const leaseRef=schedulerLeaseRef(db, batch.rolloutId);
      const [batchSnap,controlSnap,opsSnap]=await Promise.all([tx.get(ref),tx.get(controlRef),tx.get(operationsRef),assertSchedulerLeaseInTransaction(tx,leaseRef,lease,clock())]);
      const latest=batchSnap.data()||{}, control=controlSnap.data()||{}, ops=opsSnap.data()||{};
      if(latest.status!=="ACTIVE" || !validControl(control,latest,clock()) || ops.enabled!==true || ops.providerReady!==true || ops.killSwitch===true) throw new Error("LOAD_BATCH_CONTROL_INVALID");
      const rows=Array.isArray(latest.items)?latest.items:[]; const fresh=rows[index];
      if(!safeRow(fresh) || (fresh.status!=="PENDING" && fresh.status!=="ENQUEUED")) throw new Error("LOAD_BATCH_ROW_STATE_INVALID");
      const allowed=new Set(control.allowedQueueIds||[]); allowed.add(queueId); if(allowed.size>Number(latest.maxItems)) throw new Error("LOAD_BATCH_ALLOWLIST_LIMIT");
      rows[index]={...fresh,status:"ENQUEUED",queueId,actualArrivalAtMs:fresh.actualArrivalAtMs||clock()};
      tx.update(ref,{items:rows,lastIngressAtMs:clock(),updatedAtMs:clock()});
      tx.update(controlRef,{allowedQueueIds:[...allowed],lastIngressAtMs:clock()});
    });
    return queueId;
  }
  async function finishIfTerminal(ref,batch) {
    const rows=Array.isArray(batch.items)?batch.items:[];
    if(rows.length !== Number(batch.maxItems) || rows.some(r=>r.status!=="ENQUEUED" || !r.queueId)) return false;
    const queues=await Promise.all(rows.map(r=>queueStore.get(r.queueId)));
    if(!queues.every(q=>q && TERMINAL.has(String(q.state)))) return false;
    await db.runTransaction(async tx=>{const [b,c,o,bu]=await Promise.all([tx.get(ref),tx.get(controlRef),tx.get(operationsRef),tx.get(db.doc("catalogPhotoBudgets/current"))]);const latest=b.data()||{};if(latest.status!=="ACTIVE")return;if(Number(o.data()?.activeLeases||0)!==0||Number(bu.data()?.reservedEstimatedEur||0)!==0)return;tx.update(ref,{status:"COMPLETE",completedAtMs:clock(),finalQueueStates:queues.map(q=>({queueId:q.queueId,itemId:q.itemId,state:q.state,reason:q.reason||null,generationCalls:q.generationCalls||0,validationCalls:q.validationCalls||0}))});if(c.data()?.rolloutId===latest.rolloutId)tx.update(controlRef,{queueEnabled:false,providerReady:false,dispatchPaused:true,allowedQueueIds:[],promptAuditEnabled:false,promptAuditAllowedQueueIds:[],stopReason:"owner_load_batch_complete",stoppedAt:clock()});tx.set(operationsRef,{enabled:false,providerReady:false,killSwitch:true,rolloutId:null,updatedAtMs:clock()},{merge:true});tx.set(db.doc("catalogPhotoBudgets/current"),{approved:false,pricingVerified:false,expiresAtMs:0,rolloutId:null,updatedAtMs:clock()},{merge:true});});
    return true;
  }
  return {async runOnce(){
    const holder=await current();
    if(!holder)return {kind:"LOAD_BATCH_NONE"};
    const {ref,batch}=holder;
    const lease=await acquireSchedulerLease({db,rolloutId:batch.rolloutId,clock,tokenFactory,durationMs:schedulerLeaseDurationMs});
    if(!lease.acquired)return {kind:"LOAD_BATCH_BUSY",reason:lease.reason};
    try {
      const config=await configProvider();
      if(config?.queueEnabled!==true||config?.providerReady!==true||!config.generationModel||!config.validationModel)return {kind:"LOAD_BATCH_OFF"};
      if(!validControl(config.activation,batch,clock()))return {kind:"LOAD_BATCH_SCOPE_OFF"};
      if(await finishIfTerminal(ref,batch))return {kind:"LOAD_BATCH_COMPLETE"};
      const operations=(await operationsRef.get()).data()||{};
      const capacity=Math.max(0,Number(batch.maxConcurrentGenerations||0)-Number(operations.activeLeases||0));
      if(capacity<=0)return {kind:"LOAD_BATCH_CAPACITY_WAITING"};
      const rows=Array.isArray(batch.items)?batch.items:[];
      const due=rows.map((row,index)=>({row,index})).filter(({row})=>row.status==="PENDING"&&Number(row.scheduledAtMs)<=clock());
      if(!due.length)return {kind:"LOAD_BATCH_WAITING"};
      const groupAt=Math.min(...due.map(({row})=>Number(row.scheduledAtMs)));
      const group=due.filter(({row})=>Number(row.scheduledAtMs)===groupAt).slice(0,Math.min(5,capacity));
      const queueIds=[];
      try {
        for(const {index,row} of group){
          const queueId=await reconcileOrEnqueue(ref,batch,index,row,config,lease);
          queueIds.push(queueId);
          logger.info?.("catalog load batch ingress",{rolloutId:batch.rolloutId,itemId:row.itemId,queueId});
        }
        return {kind:"LOAD_BATCH_ENQUEUED",queueIds};
      } catch(error) {
        if(error?.message === "SCHEDULER_LEASE_LOST") return {kind:"LOAD_BATCH_LEASE_LOST",queueIds};
        logger.error?.("catalog load batch ingress failed",{rolloutId:batch.rolloutId,itemId:group[queueIds.length]?.row?.itemId,errorMessage:error.message||String(error)});
        await ref.update({status:"STOPPED",stopReason:error.message||String(error),stoppedAtMs:clock()});
        return {kind:"LOAD_BATCH_STOPPED",reason:error.message||String(error),queueIds};
      }
    } finally { await releaseSchedulerLease({db,lease,clock}); }
  }};
}
module.exports={BATCH_COLLECTION,SCHEDULER_LEASE_COLLECTION,SCHEDULER_LEASE_DURATION_MS,acquireSchedulerLease,assertSchedulerLease,releaseSchedulerLease,createCatalogPhotoLoadBatchScheduler,expectedQueueId,safeRow,validControl};
