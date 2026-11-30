"use strict";

// Owner-authorized, bounded production rollout.  It is deliberately an
// operator CLI: it has no HTTP surface and cannot run without the explicit
// approval flag below.  Each historic terminal FALLBACK gets a *new*, audited
// fallback-retry queue identity.  AMBIGUOUS records are never eligible.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const admin = require("firebase-admin");
const {createFirestoreCatalogPhotoQueueStore} = require("../catalog_photo_queue_store_v1");
const {fallbackRetryQueueId, recoveryQueueId} = require("../catalog_photo_queue_v1");
const {manifestRequirement} = require("../catalog_photo_queue_runtime_v1");
const {catalogAnalysisConstraintsForItem} = require("../catalog_photo_generation_prompt_v1");
const {wardrobeTypeSnapshot, normaliseWardrobeType} = require("../wardrobe_type_context_v1");
const pricing = require("../catalog_photo_pricing_manifest_v1.json");

const PROJECT = "outfitoftheday-4d401";
const OWNER = "ZYag22IU3sbQOQEa9kTAbkaeSqb2";
const MAX_ITEMS = 12, MAX_CALLS = 24, BUDGET = 3.416568, INTERVAL_MS = 60_000;
const args = process.argv.slice(2);
const arg = name => args.find(x => x.startsWith(`${name}=`))?.slice(name.length + 1);
const execute = args.includes("--execute-owner-approved-v32-load-test");
const stepOnly = args.includes("--step");
const emergencyStop = args.includes("--stop-owner-approved-v32-load-test");
const manifestPath = path.resolve(arg("--manifest") || "../.local_canary_audit/catalog_v32_owner_batch_preapproval_20261122.json");
const rolloutId = arg("--rollout-id") || "owner-v32-load-20261122";
const statePath = path.resolve(arg("--state") || `../.local_canary_audit/${rolloutId}.json`);
const now = () => Date.now();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fail = code => { throw new Error(code); };
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(rolloutId)) fail("LOAD_TEST_ROLLOUT_INVALID");
if (process.env.GCLOUD_PROJECT && process.env.GCLOUD_PROJECT !== PROJECT) fail("LOAD_TEST_PROJECT_MISMATCH");
if (!admin.apps.length) admin.initializeApp({projectId: PROJECT, storageBucket: `${PROJECT}.firebasestorage.app`});
const db = admin.firestore(), bucket = admin.storage().bucket();
const store = createFirestoreCatalogPhotoQueueStore({db});

function atomicJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}
function save(state) { state.updatedAt = new Date().toISOString(); atomicJson(statePath, state); }
function load() { return fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : null; }
function sourceOwned(item) { return new RegExp(`^wardrobe/${OWNER}/[^/]+$`).test(String(item?.storagePath || "")); }
async function stableSource(storagePath) {
  const file = bucket.file(storagePath); const [before] = await file.getMetadata();
  const generation = String(before?.generation || ""); if (!generation) fail("LOAD_TEST_SOURCE_GENERATION_MISSING");
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => file.createReadStream({ifGenerationMatch:generation}).on("data", x => hash.update(x)).on("error", reject).on("end", resolve));
  const [after] = await file.getMetadata();
  if (String(after?.generation || "") !== generation) fail("LOAD_TEST_SOURCE_GENERATION_CHANGED");
  return {generation, sha256:hash.digest("hex")};
}
async function selectHistoricalFallback(item, expectedHash) {
  const query = await db.collection("catalogPhotoQueue").where("uid", "==", OWNER).where("itemId", "==", item.id).get();
  const records = query.docs.map(doc => ({queueId:doc.id, ...(doc.data() || {})}));
  // A no-provider-dispatch historical record may take only the narrow recovery
  // path.  It is not a paid replay and is selected before a later billed
  // failure so we never loosen that proof just to make this batch progress.
  const recoverable = records.filter(q => q.state === "FALLBACK" &&
    Number(q.generationCalls || 0) === 1 && Number(q.validationCalls || 0) === 0 &&
    !q.candidate && !q.generationUsageMetadata && !q.usageMetadata &&
    /^gemini_(?:secret_unavailable|api_key_missing)$/.test(String(q.reason || "")) &&
    q.billingBasis == null && q.chargedEur == null && q.sourceStoragePath === item.storagePath && q.sourceSha256 === expectedHash);
  if (recoverable.length === 1) return {kind:"RECOVERY", queue:recoverable[0]};
  const carbon = records.filter(q => q.state === "FALLBACK" && q.reason === "VALIDATION_NOT_ACCEPT_PASS" &&
    Number(q.generationCalls || 0) === 1 && Number(q.validationCalls || 0) === 1 &&
    q.sourceStoragePath === item.storagePath && q.sourceSha256 === expectedHash)
    .sort((a,b)=>Number(b.finalizedAtMs||b.updatedAtMs||0)-Number(a.finalizedAtMs||a.updatedAtMs||0));
  if (!carbon.length) fail(`LOAD_TEST_HISTORICAL_FALLBACK_UNAVAILABLE:${item.id}`);
  return {kind:"CARBON_RETRY", queue:carbon[0]};
}
async function validateRow(row) {
  const itemSnap = await db.doc(`users/${OWNER}/wardrobe/${row.itemId}`).get();
  if (!itemSnap.exists) fail(`LOAD_TEST_ITEM_MISSING:${row.itemId}`);
  const item = {...itemSnap.data(), id:itemSnap.id, uid:OWNER};
  if (!sourceOwned(item) || item.catalogPhoto?.state === "APPROVED" || item.processing?.cutout !== "done" || item.processing?.product !== "done") fail(`LOAD_TEST_ITEM_NOT_ELIGIBLE:${row.itemId}`);
  const source = await stableSource(item.storagePath);
  if (source.sha256 !== row.source?.sha256 || source.generation !== String(row.source?.generation || "")) fail(`LOAD_TEST_SOURCE_CHANGED:${row.itemId}`);
  const historical = await selectHistoricalFallback(item, source.sha256);
  const queueId = historical.kind === "RECOVERY"
    ? recoveryQueueId({uid:OWNER,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256:source.sha256,recoveryRolloutId:rolloutId})
    : fallbackRetryQueueId({uid:OWNER,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256:source.sha256,retryRolloutId:rolloutId});
  const retry = await db.doc(`catalogPhotoQueue/${queueId}`).get();
  if (retry.exists) fail(`LOAD_TEST_RETRY_QUEUE_EXISTS:${row.itemId}`);
  const prefSnap = await db.doc(`users/${OWNER}/stylePreferences/main`).get();
  return {item, source, historical, queueId, wardrobeType:wardrobeTypeSnapshot(normaliseWardrobeType(prefSnap.data()?.wardrobeType))};
}
function parseManifest() {
  const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (m.projectId !== PROJECT || m.ownerUid !== OWNER || !Array.isArray(m.eligible) || m.eligible.length !== MAX_ITEMS) fail("LOAD_TEST_MANIFEST_SCOPE_INVALID");
  const lim=m.limits||{};
  if (lim.arrivalIntervalSeconds !== 60 || lim.maxConcurrentGenerations !== 2 || lim.generationCallsMax !== 12 || lim.validationCallsMax !== 12 || lim.repairCallsMax !== 0 || lim.providerCallsMax !== MAX_CALLS || Number(lim.internalReservationEur) !== BUDGET) fail("LOAD_TEST_MANIFEST_LIMITS_INVALID");
  if (Date.parse(pricing.expiresAt) <= now() || Date.parse(pricing.exchangeRate?.expiresAt) <= now()) fail("LOAD_TEST_PRICING_EXPIRED");
  return m;
}
async function ensureStopped() {
  const [o,b] = await Promise.all([db.doc("catalogPhotoOperations/global").get(),db.doc("catalogPhotoBudgets/current").get()]);
  if (o.data()?.enabled !== false || o.data()?.killSwitch !== true || Number(o.data()?.activeLeases||0)!==0 || Number(b.data()?.reservedEstimatedEur||0)!==0) fail("LOAD_TEST_CONTROL_NOT_STOPPED");
  return {operations:o.data()||{}, budget:b.data()||{}};
}
async function activate(state) {
  const start=now(), expiry=Math.min(start+100*60_000, Date.parse(pricing.expiresAt), Date.parse(pricing.exchangeRate.expiresAt));
  const {budget} = await ensureStopped();
  await db.runTransaction(async tx => {
    const controlRef=db.doc("catalogPhotoCanaryControl/current"), opsRef=db.doc("catalogPhotoOperations/global"), budgetRef=db.doc("catalogPhotoBudgets/current"), historyRef=db.doc(`catalogPhotoCanaryControlHistory/${rolloutId}`);
    const [control,ops,b] = await Promise.all([tx.get(controlRef),tx.get(opsRef),tx.get(budgetRef)]);
    if (ops.data()?.enabled!==false || ops.data()?.killSwitch!==true || Number(ops.data()?.activeLeases||0)!==0 || Number(b.data()?.reservedEstimatedEur||0)!==0) fail("LOAD_TEST_CONTROL_RACE");
    if (control.exists) tx.set(historyRef,{...control.data(),archivedAt:admin.firestore.FieldValue.serverTimestamp(),archiveReason:"owner_v32_load_rollout"});
    tx.set(controlRef,{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId,expiresAtMs:expiry,maxApprovedItems:MAX_ITEMS,allowedQueueIds:[],validationPolicyVersion:"carbon-v3.2",pricingManifestVersion:pricing.version,loadTest:true,preparedAt:admin.firestore.FieldValue.serverTimestamp()});
    tx.set(opsRef,{enabled:true,providerReady:true,killSwitch:false,activeLeases:0,maxConcurrentGenerations:2,rolloutId,updatedAtMs:start},{merge:true});
    tx.set(budgetRef,{approved:true,pricingVerified:true,expiresAtMs:expiry,rolloutBudgetEur:BUDGET,maxEstimatedEur:Number(b.data()?.committedEstimatedEur||0)+BUDGET,reservedEstimatedEur:0,rolloutId,pricingVersion:pricing.version,updatedAtMs:start},{merge:true});
  });
  state.startedAtMs=start; state.expiresAtMs=expiry; state.activation="ACTIVE"; save(state);
}
async function enqueueOne(row, state) {
  const v=await validateRow(row);
  const providerConfig={generationModel:pricing.generationModel,validationModel:pricing.validationModel,validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:"minimal",repairEnabled:false,publishDisabled:false,promptVersion:"catalog-visual-contract-v1+analysis-constraints-v1",workerRevision:"owner-v32-load-20261122"};
  const created=v.historical.kind === "RECOVERY"
    ? await store.enqueueNoProviderDispatchRecovery({item:v.item,sourceSha256:v.source.sha256,recoveryRolloutId:rolloutId,wardrobeTypeSnapshot:v.wardrobeType,manifestRequirement:manifestRequirement(v.item),providerConfig})
    : await store.enqueueExplicitCarbonFallbackRetry({item:v.item,sourceSha256:v.source.sha256,originalQueueId:v.historical.queue.queueId,retryRolloutId:rolloutId,sourceGenerationEvidence:{historicalGenerationStatus:"HISTORICAL_GENERATION_NOT_RECORDED",currentGeneration:v.source.generation,currentSourceSha256:v.source.sha256,verifiedAtMs:now()},analysisConstraints:catalogAnalysisConstraintsForItem(v.item),wardrobeTypeSnapshot:v.wardrobeType,manifestRequirement:manifestRequirement(v.item),providerConfig});
  const expectedKind=v.historical.kind === "RECOVERY" ? "RECOVERY_ENQUEUED" : "FALLBACK_RETRY_ENQUEUED";
  if (created.kind !== expectedKind || created.queueId !== v.queueId) fail(`LOAD_TEST_ENQUEUE_FAILED:${row.itemId}:${created.kind}`);
  await db.runTransaction(async tx=>{const ref=db.doc("catalogPhotoCanaryControl/current"),snap=await tx.get(ref),c=snap.data()||{};if(!snap.exists||c.rolloutId!==rolloutId||c.mode!=="CANARY"||c.dispatchPaused===true||!Array.isArray(c.allowedQueueIds)||c.allowedQueueIds.length>=MAX_ITEMS)fail("LOAD_TEST_SCOPE_CHANGED");tx.update(ref,{allowedQueueIds:[...c.allowedQueueIds,v.queueId],lastIngressAtMs:now()});});
  const record={itemId:row.itemId,queueId:v.queueId,ingressKind:v.historical.kind,originalQueueId:v.historical.queue.queueId,scheduledOffsetSeconds:row.scheduledArrivalOffsetSeconds,actualArrivalAtMs:now(),sourceGeneration:v.source.generation,sourceSha256:v.source.sha256,status:"ENQUEUED"};
  state.items.push(record); save(state); console.log(JSON.stringify({event:"ENQUEUED",...record}));
}
async function readQueues(state) { const rows=[]; for (const x of state.items) { const s=await db.doc(`catalogPhotoQueue/${x.queueId}`).get(); rows.push({itemId:x.itemId,queueId:x.queueId,...(s.exists?s.data():{state:"MISSING"})}); } return rows; }
function terminal(q) { return ["APPROVED","FALLBACK","REJECTED","AMBIGUOUS"].includes(String(q.state)); }
async function stop(state, reason) {
  await db.runTransaction(async tx=>{const c=db.doc("catalogPhotoCanaryControl/current"),o=db.doc("catalogPhotoOperations/global"),b=db.doc("catalogPhotoBudgets/current");const [cs,os,bs]=await Promise.all([tx.get(c),tx.get(o),tx.get(b)]);if(cs.data()?.rolloutId!==rolloutId) return;tx.update(c,{queueEnabled:false,providerReady:false,dispatchPaused:true,allowedQueueIds:[],stoppedAt:admin.firestore.FieldValue.serverTimestamp(),stopReason:reason});tx.set(o,{enabled:false,providerReady:false,killSwitch:true,rolloutId:null,updatedAtMs:now()},{merge:true});if(Number(bs.data()?.reservedEstimatedEur||0)===0)tx.set(b,{approved:false,pricingVerified:false,expiresAtMs:0,rolloutId:null,updatedAtMs:now()},{merge:true});});
  state.activation="STOPPED";state.stopReason=reason;save(state);
}
async function main() {
  const manifest=parseManifest();
  const digest=crypto.createHash("sha256").update(fs.readFileSync(manifestPath)).digest("hex");
  let state=load(); if(state && state.manifestDigest!==digest) fail("LOAD_TEST_STATE_MANIFEST_MISMATCH");
  if(!state) state={kind:"CATALOG_V32_OWNER_LIVE_LOAD_TEST",projectId:PROJECT,ownerUid:OWNER,rolloutId,manifestDigest:digest,createdAt:new Date().toISOString(),execute,limits:{items:MAX_ITEMS,generationCalls:12,validationCalls:12,repairCalls:0,providerCalls:MAX_CALLS,concurrency:2,reservationEur:BUDGET},items:[]};
  if(emergencyStop){ if(state.activation === "ACTIVE") await stop(state,"operator_stopped_due_to_scheduler_supervision_gap"); console.log(JSON.stringify({kind:"LOAD_TEST_STOPPED",statePath},null,2)); return; }
  // Every run starts with a complete source preflight. No paid work follows if
  // a single member has changed since the owner approved the manifest.
  const preflight=[]; for(const row of manifest.eligible) {
    // A resumed supervisor verifies only not-yet-ingressed rows. Existing
    // records are inspected by the queue snapshot rather than treated as a
    // reason to create a second identity.
    if(!state.items.some(x=>x.itemId===row.itemId)) preflight.push(await validateRow(row));
  }
  state.preflightAtMs=now();state.preflightCount=preflight.length;save(state);
  if(!execute){console.log(JSON.stringify({kind:"DRY_RUN_PASS",items:preflight.length,manifestDigest:digest,statePath},null,2));return;}
  if(state.activation && state.activation!=="ACTIVE") fail("LOAD_TEST_STATE_NOT_RESUMABLE");
  if(!state.activation) await activate(state);
  try {
    for(const row of manifest.eligible){
      if(state.items.some(x=>x.itemId===row.itemId)) continue;
      const target=state.startedAtMs+Number(row.scheduledArrivalOffsetSeconds||0)*1000;
      // The operator can use --step under a supervised shell that has a
      // shorter wall-clock budget than the production arrival interval. It
      // never brings an arrival forward; it merely returns a durable wait
      // state and is resumed later with the same immutable schedule.
      if(stepOnly && now()<target){state.waitingUntilMs=target;save(state);console.log(JSON.stringify({kind:"LOAD_TEST_WAITING",waitingUntilMs:target},null,2));return;}
      while(now()<target) await sleep(Math.min(30_000,target-now()));
      await enqueueOne(row,state);
      if(stepOnly) { console.log(JSON.stringify({kind:"LOAD_TEST_STEP_ENQUEUED",itemId:row.itemId},null,2)); return; }
    }
    state.ingressCompleteAtMs=now();save(state);
    const drainDeadline=Math.min(state.expiresAtMs-30_000,now()+80*60_000);
    for(;;){const queues=await readQueues(state);state.lastQueueSnapshot=queues.map(q=>({itemId:q.itemId,queueId:q.queueId,state:q.state,generationCalls:q.generationCalls||0,validationCalls:q.validationCalls||0,reason:q.reason||null}));save(state);const over=queues.find(q=>Number(q.generationCalls||0)>1||Number(q.validationCalls||0)>1||q.repairEnabled===true);if(over)fail(`LOAD_TEST_CALL_LIMIT_BREACH:${over.itemId}`);if(queues.length===MAX_ITEMS&&queues.every(terminal)){state.terminalAtMs=now();await stop(state,"owner_load_test_complete");console.log(JSON.stringify({kind:"LOAD_TEST_COMPLETE",states:state.lastQueueSnapshot},null,2));return;}if(now()>=drainDeadline)fail("LOAD_TEST_DRAIN_TIMEOUT");await sleep(30_000);}
  } catch (error) { state.error={atMs:now(),message:error.message||String(error)}; save(state); try{await stop(state,"owner_load_test_safety_stop");}catch(stopError){state.stopError=stopError.message||String(stopError);save(state);} throw error; }
}
main().catch(error=>{console.error(error.stack||error.message||String(error));process.exit(1);});
