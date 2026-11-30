#!/usr/bin/env node
"use strict";

// Deliberately single-purpose, server-only operator for the owner-authorized
// Repair-2 continuation of HnuW35HtioHHxnC5988y.  It has no generic item
// switch.  The ordinary worker remains the only component that can contact a
// provider; this command creates its exact immutable scope and later closes it.
const admin=require("firebase-admin");
const crypto=require("node:crypto");
const pricing=require("../catalog_photo_pricing_manifest_v1.json");
const {repairPlan}=require("../catalog_photo_repair_v1");
const {createContinuationEnqueuer,KIND,digest,continuationQueueId}=require("../catalog_photo_candidate_audit_repair_continuation_v1");

const PROJECT="outfitoftheday-4d401";
const UID="ZYag22IU3sbQOQEa9kTAbkaeSqb2";
const ITEM_ID="HnuW35HtioHHxnC5988y";
const ESTIMATE_EUR=0.285572;
const EXPECTED_WORKER_HASH="ed08c94b51a80f0a6c61e1e69e21063b424d4e04";
const EXECUTE="--execute-owner-authorized";
const mode=process.argv.includes("--cleanup")?"cleanup":process.argv.includes(EXECUTE)?"execute":"preflight";

function fail(code){throw new Error(code);}
function now(){return Date.now();}
function stableManifest(){
  const effective=Date.parse(pricing.effectiveAt),expires=Date.parse(pricing.expiresAt),exchangeExpiry=Date.parse(pricing.exchangeRate?.expiresAt);
  return pricing.version==="catalog-photo-pricing-v5"&&pricing.dispatchAllowed===false&&Number(pricing.estimate?.conservativeEur)===ESTIMATE_EUR&&Number.isFinite(effective)&&Number.isFinite(expires)&&Number.isFinite(exchangeExpiry)&&now()>=effective&&now()<expires&&now()<exchangeExpiry;
}
function stopped(operations={},budget={},control={}){
  return operations.enabled===false&&operations.providerReady===false&&operations.providerDispatchEnabled!==true&&operations.killSwitch===true&&Number(operations.activeLeases||0)===0&&
    budget.approved===false&&Number(budget.reservedEstimatedEur||0)===0&&
    control.queueEnabled===false&&control.providerReady===false&&control.dispatchPaused===true&&Array.isArray(control.allowedQueueIds)&&control.allowedQueueIds.length===0;
}
function validPlan(value){return !!value&&Array.isArray(value.issues)&&value.issues.some(issue=>issue?.featureType==="LABEL"&&issue?.differenceType==="ALTERED");}
async function stable(bucket,path){
  if(typeof path!=="string"||!path)fail("STORAGE_PATH_MISSING");
  const file=bucket.file(path),[before]=await file.getMetadata(),generation=String(before.generation||"");
  if(!generation)fail(`STORAGE_GENERATION_MISSING:${path}`);
  const hash=crypto.createHash("sha256");
  await new Promise((resolve,reject)=>file.createReadStream({ifGenerationMatch:generation}).on("data",value=>hash.update(value)).on("error",reject).on("end",resolve));
  const [after]=await file.getMetadata();
  if(String(after.generation||"")!==generation)fail(`STORAGE_CHANGED_DURING_READ:${path}`);
  return {storagePath:path,generation,sha256:hash.digest("hex"),contentType:after.contentType||"image/jpeg",verifiedAtMs:now()};
}
function cleanQueue(job){return {queueId:job.queueId,state:job.state,generationCalls:Number(job.generationCalls||0),validationCalls:Number(job.validationCalls||0),reason:job.reason||null};}
function snapshot(item){return {catalogPhotoRevision:Number(item.catalogPhotoRevision),catalogPhotoRevisionToken:item.catalogPhotoRevisionToken,publishedByQueueId:item.publishedByQueueId};}

async function loadLineage({db,bucket}){
  if(!stableManifest())fail("PRICING_V5_NOT_CURRENT");
  const [itemSnap,queuesSnap,operationsSnap,budgetSnap,controlSnap]=await Promise.all([
    db.doc(`users/${UID}/wardrobe/${ITEM_ID}`).get(),db.collection("catalogPhotoQueue").where("uid","==",UID).get(),
    db.doc("catalogPhotoOperations/global").get(),db.doc("catalogPhotoBudgets/current").get(),db.doc("catalogPhotoCanaryControl/current").get(),
  ]);
  if(!itemSnap.exists)fail("ITEM_MISSING");
  const item={id:ITEM_ID,...itemSnap.data()},photo=item.catalogPhoto||{},jobs=queuesSnap.docs.map(doc=>doc.data()||{}).filter(job=>job.itemId===ITEM_ID);
  const original=jobs.find(job=>job.queueId===item.publishedByQueueId);
  if(!original||original.state!=="APPROVED"||original.uid!==UID||original.itemId!==ITEM_ID||original.validationPolicyVersion!=="carbon-v3.2")fail("APPROVED_BASELINE_INVALID");
  const audits=jobs.filter(job=>job.state==="AUDIT_COMPLETED"&&job.auditOnly===true&&job.candidateAuditRevalidation?.kind==="CANDIDATE_AUDIT_REVALIDATION_V1"&&job.candidateAuditRevalidation?.originalQueueId===original.queueId);
  if(audits.length!==1)fail("AUDIT_LINEAGE_NOT_UNIQUE");
  const audit=audits[0];
  const parents=jobs.filter(job=>job.state==="FALLBACK"&&job.candidateAuditRepairResume?.kind==="CANDIDATE_AUDIT_REPAIR_RESUME_V1"&&job.candidateAuditRepairResume?.originalQueueId===original.queueId&&job.candidateAuditRepairResume?.auditQueueId===audit.queueId&&Number(job.generationCalls)===2&&Number(job.validationCalls)===2&&job.validationOutcome?.practicalRecognizabilityVerdict==="REJECT");
  if(parents.length!==1)fail("REPAIR1_LINEAGE_NOT_UNIQUE");
  const parent=parents[0],source=await stable(bucket,item.storagePath),candidate=await stable(bucket,parent.candidate?.storagePath),base=snapshot(item);
  // Legacy wardrobe documents do not all duplicate `uid` in their payload.
  // The immutable owner authority is the namespaced document path plus the
  // verified original APPROVED queue job's uid; requiring a non-existent
  // mirror field would incorrectly reject an otherwise safe baseline.
  if(photo.state!=="APPROVED"||photo.displayEligible!==true||item.storagePath!==original.sourceStoragePath||photo.sourceStoragePath!==item.storagePath||photo.sourceSha256!==source.sha256||item.publishedByQueueId!==original.queueId||!Number.isSafeInteger(base.catalogPhotoRevision)||typeof base.catalogPhotoRevisionToken!=="string"||base.catalogPhotoRevisionToken.length<16)fail("CURRENT_BASELINE_INVALID");
  if(source.sha256!==original.sourceSha256||String(source.generation)!==String(original.sourceGeneration))fail("SOURCE_EVIDENCE_STALE");
  // Repair-1 is a legacy immutable job: it persisted its content digest but
  // predates the Storage-generation field.  The persisted SHA-256 is still a
  // byte-level lineage anchor.  Bind the freshly read generation into the new
  // continuation, but never fabricate a historical generation to compare.
  if(candidate.sha256!==parent.candidate?.sha256)fail("REPAIR1_CANDIDATE_EVIDENCE_STALE");
  const wardrobeTypeSnapshot=original.wardrobeTypeSnapshot;
  if(!wardrobeTypeSnapshot||wardrobeTypeSnapshot.version!=="wardrobe-type-context-v1"||wardrobeTypeSnapshot.wardrobeType!=="male"||wardrobeTypeSnapshot.provenance!=="user_style_preferences")fail("WARDROBE_TYPE_SNAPSHOT_INVALID");
  // Repair 1 corrected the contour.  Its terminal Carbon observation then
  // confirmed a different material identity defect (Sinsay -> s.Oliver).
  // Derive a new immutable attempt-2 plan from that confirmed observation;
  // keep the resolved contour as an explicit preservation constraint.
  const plan=repairPlan(parent.validationObservation,{attempt:2,priorPlans:[parent.repairPlan]});
  if(!validPlan(plan))fail("REPAIR2_LABEL_PLAN_UNAVAILABLE");
  const queueId=continuationQueueId({uid:UID,itemId:ITEM_ID,sourceSha256:source.sha256,originalQueueId:original.queueId,auditQueueId:audit.queueId,parentRepairQueueId:parent.queueId,parentCandidateSha256:candidate.sha256});
  const queueExists=await db.doc(`catalogPhotoQueue/${queueId}`).get();
  if(queueExists.exists)fail("CONTINUATION_ALREADY_EXISTS");
  const operations=operationsSnap.data()||{},budget=budgetSnap.data()||{},control=controlSnap.data()||{};
  if(!stopped(operations,budget,control))fail("CONTROL_PLANE_NOT_STOPPED");
  const committed=Number(budget.committedEstimatedEur||0),reserved=Number(budget.reservedEstimatedEur||0);
  if(!Number.isFinite(committed)||!Number.isFinite(reserved)||reserved!==0)fail("BUDGET_STATE_INVALID");
  const maxEstimatedEur=committed+ESTIMATE_EUR;
  return {item,photo,original,audit,parent,source,candidate,snapshot:base,wardrobeTypeSnapshot,repairPlan:plan,queueId,operations,budget,control,maxEstimatedEur};
}

function manifestDocument({manifestId,expiresAtMs}){
  return {kind:"CATALOG_PHOTO_PRICING_MANIFEST_V1",manifestId,version:pricing.version,dispatchAllowed:true,validFromMs:now(),expiresAtMs,sourceManifestSha256:crypto.createHash("sha256").update(JSON.stringify(pricing)).digest("hex"),currency:"EUR",generationModel:pricing.generationModel,validationModel:pricing.validationModel,pricingUsdPerMillionTokens:pricing.pricingUsdPerMillionTokens,estimate:{conservativeEur:ESTIMATE_EUR,scope:"exactly one Gemini Repair 2 plus one Carbon V3.2 validation"},sources:pricing.sources,notGuaranteedBillingCap:true,createdAtMs:now()};
}

async function activateAndEnqueue({db,lineage}){
  const authorizationId=crypto.randomUUID(),rolloutId=`candidate-audit-repair-continuation-${crypto.randomUUID()}`,manifestId=`${pricing.version}-continuation-${ITEM_ID}-${crypto.randomUUID()}`;
  const expiresAtMs=Math.min(now()+30*60*1000,Date.parse(pricing.expiresAt),Date.parse(pricing.exchangeRate.expiresAt));
  if(!Number.isFinite(expiresAtMs)||expiresAtMs<=now())fail("CONTINUATION_EXPIRY_INVALID");
  const auth={kind:KIND,used:false,continuationAuthorizationId:authorizationId,uid:UID,itemId:ITEM_ID,originalQueueId:lineage.original.queueId,auditQueueId:lineage.audit.queueId,parentRepairQueueId:lineage.parent.queueId,sourceStoragePath:lineage.item.storagePath,sourceSha256:lineage.source.sha256,sourceGeneration:lineage.source.generation,parentCandidateStoragePath:lineage.candidate.storagePath,parentCandidateSha256:lineage.candidate.sha256,parentCandidateGeneration:lineage.candidate.generation,catalogPhotoRevision:lineage.snapshot.catalogPhotoRevision,catalogPhotoRevisionToken:lineage.snapshot.catalogPhotoRevisionToken,parentObservationSha256:digest(lineage.parent.validationObservation||null),auditObservationSha256:digest(lineage.audit.validationObservation||null),repairPlanSha256:digest(lineage.repairPlan),wardrobeTypeSnapshot:lineage.wardrobeTypeSnapshot,rolloutId,createdAtMs:now()};
  await db.runTransaction(async tx=>{
    const opsRef=db.doc("catalogPhotoOperations/global"),budgetRef=db.doc("catalogPhotoBudgets/current"),controlRef=db.doc("catalogPhotoCanaryControl/current"),itemRef=db.doc(`users/${UID}/wardrobe/${ITEM_ID}`),originalRef=db.doc(`catalogPhotoQueue/${lineage.original.queueId}`),auditRef=db.doc(`catalogPhotoQueue/${lineage.audit.queueId}`),parentRef=db.doc(`catalogPhotoQueue/${lineage.parent.queueId}`),queueRef=db.doc(`catalogPhotoQueue/${lineage.queueId}`),authRef=db.doc(`catalogPhotoCandidateAuditRepairContinuationAuthorizations/${authorizationId}`),pricingRef=db.doc(`catalogPhotoPricingManifests/${manifestId}`);
    const [ops,budget,control,item,original,audit,parent,queue,existingAuth,existingPricing]=await Promise.all([tx.get(opsRef),tx.get(budgetRef),tx.get(controlRef),tx.get(itemRef),tx.get(originalRef),tx.get(auditRef),tx.get(parentRef),tx.get(queueRef),tx.get(authRef),tx.get(pricingRef)]);
    if(queue.exists||existingAuth.exists||existingPricing.exists)fail("CONTINUATION_IDENTITY_COLLISION");
    if(!stopped(ops.data()||{},budget.data()||{},control.data()||{}))fail("CONTROL_PLANE_CHANGED");
    const current=item.data()||{},p=current.catalogPhoto||{},o=original.data()||{},a=audit.data()||{},parentData=parent.data()||{};
    const baselineOk=current.storagePath===lineage.item.storagePath&&p.state==="APPROVED"&&p.displayEligible===true&&p.sourceStoragePath===lineage.item.storagePath&&p.sourceSha256===lineage.source.sha256&&current.publishedByQueueId===lineage.original.queueId&&Number(current.catalogPhotoRevision)===lineage.snapshot.catalogPhotoRevision&&current.catalogPhotoRevisionToken===lineage.snapshot.catalogPhotoRevisionToken;
    const lineageOk=o.state==="APPROVED"&&o.uid===UID&&o.itemId===ITEM_ID&&o.sourceSha256===lineage.source.sha256&&a.state==="AUDIT_COMPLETED"&&a.auditOnly===true&&digest(a.validationObservation||null)===auth.auditObservationSha256&&parentData.state==="FALLBACK"&&Number(parentData.generationCalls)===2&&Number(parentData.validationCalls)===2&&parentData.candidate?.sha256===lineage.candidate.sha256&&digest(parentData.validationObservation||null)===auth.parentObservationSha256;
    if(!baselineOk||!lineageOk)fail("CONTINUATION_PREFLIGHT_STALE");
    const currentCommitted=Number((budget.data()||{}).committedEstimatedEur||0),currentReserved=Number((budget.data()||{}).reservedEstimatedEur||0);
    if(currentCommitted!==Number(lineage.budget.committedEstimatedEur||0)||currentReserved!==0||currentCommitted+ESTIMATE_EUR!==lineage.maxEstimatedEur)fail("BUDGET_CHANGED");
    tx.create(authRef,auth); tx.create(pricingRef,manifestDocument({manifestId,expiresAtMs}));
    tx.set(controlRef,{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId,expiresAtMs,maxApprovedItems:1,allowedQueueIds:[lineage.queueId],validationPolicyVersion:"carbon-v3.2",pricingManifestVersion:pricing.version,promptAuditEnabled:true,promptAuditAllowedQueueIds:[lineage.queueId],updatedAtMs:now()},{merge:true});
    tx.set(opsRef,{enabled:true,providerReady:true,providerDispatchEnabled:true,killSwitch:false,activeLeases:0,maxConcurrentGenerations:1,maxConcurrentProviderDispatches:1,rolloutId,candidateAuditRepairContinuationAllowedQueueIds:[lineage.queueId],updatedAtMs:now()},{merge:true});
    tx.set(budgetRef,{approved:true,pricingVerified:true,expiresAtMs,maxEstimatedEur:lineage.maxEstimatedEur,reservedEstimatedEur:0,rolloutId,rolloutBudgetEur:ESTIMATE_EUR,pricingVersion:pricing.version,pricingManifestId:manifestId,notGuaranteedBillingCap:true,updatedAtMs:now()},{merge:true});
    tx.create(db.doc(`catalogPhotoCandidateAuditRepairContinuationRollouts/${rolloutId}`),{kind:KIND,rolloutId,uid:UID,itemId:ITEM_ID,queueId:lineage.queueId,authorizationId,pricingManifestId:manifestId,maxGeminiRequests:1,maxCarbonRequests:1,maxEstimatedEur:ESTIMATE_EUR,manualPublishRequired:true,createdAtMs:now()});
  });
  const enqueue=createContinuationEnqueuer({db,now});
  const result=await enqueue({uid:UID,itemId:ITEM_ID,originalQueueId:lineage.original.queueId,auditQueueId:lineage.audit.queueId,parentRepairQueueId:lineage.parent.queueId,authorizationId,source:lineage.source,candidate:lineage.candidate,snapshot:lineage.snapshot,wardrobeTypeSnapshot:lineage.wardrobeTypeSnapshot,repairPlan:lineage.repairPlan,estimateEur:ESTIMATE_EUR,budgetId:"current",providerConfig:{generationModel:pricing.generationModel,validationModel:pricing.validationModel,validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:"minimal",candidateAuditRepairContinuationEnabled:true,repairEnabled:true,maxRepairAttempts:2,publishDisabled:false,manualPublishRequired:true}});
  if(result.kind!=="CONTINUATION_ENQUEUED"||result.queueId!==lineage.queueId){await cleanup({db,rolloutId,queueId:lineage.queueId,reason:`ENQUEUE_FAILED:${result.kind}`,allowPending:true});fail(`CONTINUATION_ENQUEUE_FAILED:${result.kind}`);}
  return {rolloutId,queueId:lineage.queueId,authorizationId,pricingManifestId:manifestId,expiresAtMs};
}

async function cleanup({db,rolloutId,queueId,reason,allowPending=false}){
  return db.runTransaction(async tx=>{
    const opsRef=db.doc("catalogPhotoOperations/global"),budgetRef=db.doc("catalogPhotoBudgets/current"),controlRef=db.doc("catalogPhotoCanaryControl/current"),queueRef=db.doc(`catalogPhotoQueue/${queueId}`);
    const [ops,budget,control,queueSnap]=await Promise.all([tx.get(opsRef),tx.get(budgetRef),tx.get(controlRef),tx.get(queueRef)]);
    const operation=ops.data()||{},currentBudget=budget.data()||{},currentControl=control.data()||{},queue=queueSnap.data()||{};
    if(currentControl.rolloutId!==rolloutId||operation.rolloutId!==rolloutId||!Array.isArray(currentControl.allowedQueueIds)||currentControl.allowedQueueIds.length!==1||currentControl.allowedQueueIds[0]!==queueId||!Array.isArray(operation.candidateAuditRepairContinuationAllowedQueueIds)||operation.candidateAuditRepairContinuationAllowedQueueIds.length!==1||operation.candidateAuditRepairContinuationAllowedQueueIds[0]!==queueId)fail("CLEANUP_SCOPE_CHANGED");
    if(Number(operation.activeLeases||0)!==0)fail("CLEANUP_ACTIVE_LEASE");
    const terminal=["AWAITING_MANUAL_REVIEW","FALLBACK","REJECTED","AMBIGUOUS","MANUAL_REVIEW_REJECTED"].includes(queue.state);
    if(!terminal&&!allowPending)fail("CLEANUP_JOB_NOT_TERMINAL");
    if(Number(currentBudget.reservedEstimatedEur||0)!==0)fail("CLEANUP_RESERVATION_REMAINS");
    const committed=Number(currentBudget.committedEstimatedEur||0);
    tx.set(controlRef,{queueEnabled:false,providerReady:false,dispatchPaused:true,allowedQueueIds:[],promptAuditEnabled:false,promptAuditAllowedQueueIds:[],rolloutId:null,stopReason:reason,stoppedAtMs:now()},{merge:true});
    tx.set(opsRef,{enabled:false,providerReady:false,providerDispatchEnabled:false,killSwitch:true,rolloutId:null,candidateAuditRepairContinuationAllowedQueueIds:[],updatedAtMs:now()},{merge:true});
    tx.set(budgetRef,{approved:false,pricingVerified:false,expiresAtMs:0,maxEstimatedEur:committed,reservedEstimatedEur:0,rolloutId:null,rolloutBudgetEur:0,pricingManifestId:null,updatedAtMs:now()},{merge:true});
    tx.set(db.doc(`catalogPhotoCandidateAuditRepairContinuationRollouts/${rolloutId}`),{state:"CLOSED",closedAtMs:now(),reason,queueState:queue.state||null},{merge:true});
    return {kind:"CONTINUATION_CONTROL_CLOSED",queueState:queue.state||null,committedEstimatedEur:committed};
  });
}

async function inspect({db,lineage,active=null}){
  const queueSnap=active?await db.doc(`catalogPhotoQueue/${active.queueId}`).get():null;
  const queue=queueSnap?.exists?queueSnap.data()||{}:null;
  const result={kind:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_PREFLIGHT",mode,workerExpectedHash:EXPECTED_WORKER_HASH,eligible:true,queueId:lineage.queueId,baseline:cleanQueue(lineage.original),audit:cleanQueue(lineage.audit),parentRepair1:cleanQueue(lineage.parent),source:lineage.source,candidate:lineage.candidate,cas:lineage.snapshot,wardrobeTypeSnapshot:lineage.wardrobeTypeSnapshot,repairPlanDigest:digest(lineage.repairPlan),estimateEur:ESTIMATE_EUR,pricingVersion:pricing.version,pricingExpiresAt:pricing.expiresAt,activeQueue:queue&&cleanQueue(queue)};
  console.log(JSON.stringify(result,null,2));
}

if(!admin.apps.length)admin.initializeApp({projectId:PROJECT,storageBucket:`${PROJECT}.firebasestorage.app`});
const db=admin.firestore(),bucket=admin.storage().bucket();
(async()=>{
  if(process.env.GCLOUD_PROJECT&&process.env.GCLOUD_PROJECT!==PROJECT)fail("PROJECT_MISMATCH");
  if(mode==="cleanup"){
    const rolloutId=process.argv.find(value=>value.startsWith("--rollout-id="))?.slice(13),queueId=process.argv.find(value=>value.startsWith("--queue-id="))?.slice(11);
    if(!rolloutId||!queueId)fail("CLEANUP_ARGUMENTS_REQUIRED");
    console.log(JSON.stringify(await cleanup({db,rolloutId,queueId,reason:"OWNER_AUTHORIZED_REPAIR2_COMPLETED"}),null,2));return;
  }
  const lineage=await loadLineage({db,bucket});
  if(mode!=="execute"){await inspect({db,lineage});return;}
  const active=await activateAndEnqueue({db,lineage});
  console.log(JSON.stringify({kind:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_ACTIVE",...active,maxGeminiRequests:1,maxCarbonRequests:1,maxEstimatedEur:ESTIMATE_EUR,manualPublishRequired:true},null,2));
})().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});

module.exports={stableManifest,stopped,validPlan,loadLineage,activateAndEnqueue,cleanup};
