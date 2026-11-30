"use strict";

// Immutable Repair-2 enqueue contract. This creates a new job from a terminal
// Repair-1 FALLBACK; it never alters that parent or the published catalog.
const crypto=require("crypto");
const {budgetDecision}=require("./catalog_photo_queue_v1");
const {isValidWardrobeTypeSnapshot,normaliseWardrobeTypeSnapshot}=require("./wardrobe_type_context_v1");
const KIND="CANDIDATE_AUDIT_REPAIR_CONTINUATION_V1";
const digest=value=>crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hash=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const sameSnapshot=(left,right)=>{const a=isValidWardrobeTypeSnapshot(left)&&normaliseWardrobeTypeSnapshot(left),b=isValidWardrobeTypeSnapshot(right)&&normaliseWardrobeTypeSnapshot(right);return !!a&&!!b&&a.version===b.version&&a.wardrobeType===b.wardrobeType&&a.provenance===b.provenance;};
// Repair-1 jobs issued before Storage-generation fencing persisted a content
// digest but not a generation.  A continuation still binds a freshly verified
// generation in its own immutable lineage.  When a parent did persist one it
// remains an exact fence; when it did not, a fabricated historical generation
// must never be required or silently invented.
const parentCandidateGenerationMatches=(parent,expected)=>parent?.candidate?.generation===undefined||parent?.candidate?.generation===null||String(parent.candidate.generation)===String(expected);

// Deliberately excludes authorization ID: another authorization can never
// create a second continuation for one terminal Repair-1 parent.
function continuationQueueId({uid,itemId,sourceSha256,originalQueueId,auditQueueId,parentRepairQueueId,parentCandidateSha256}){
  for(const value of [uid,itemId,sourceSha256,originalQueueId,auditQueueId,parentRepairQueueId,parentCandidateSha256])if(typeof value!=="string"||!value)throw new Error("CONTINUATION_IDENTITY_INVALID");
  if(!hash(sourceSha256)||!hash(parentCandidateSha256))throw new Error("CONTINUATION_HASH_INVALID");
  return crypto.createHash("sha256").update(JSON.stringify([KIND,uid,itemId,sourceSha256,originalQueueId,auditQueueId,parentRepairQueueId,parentCandidateSha256])).digest("hex");
}
function validRepairPlan(repairPlan){return !!repairPlan&&Array.isArray(repairPlan.issues)&&repairPlan.issues.some(issue=>issue?.featureType==="LABEL"&&issue?.differenceType==="ALTERED");}

// Operator-side diagnostics only. The authoritative checks are repeated in
// the Firestore transaction below immediately before the immutable write.
function plan({original,audit,parent,item,authorization,source,candidate,snapshot,wardrobeTypeSnapshot,repairPlan,providerConfig}){
  const normalized=isValidWardrobeTypeSnapshot(wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot);
  if(!original||original.state!=="APPROVED"||!audit||audit.state!=="AUDIT_COMPLETED"||!parent||parent.state!=="FALLBACK")return {ok:false,code:"CONTINUATION_LINEAGE_INVALID"};
  if(parent.candidateAuditRepairResume?.originalQueueId!==original.queueId||parent.candidateAuditRepairResume?.auditQueueId!==audit.queueId)return {ok:false,code:"CONTINUATION_PARENT_LINEAGE_INVALID"};
  if(!item||item.storagePath!==original.sourceStoragePath||item.publishedByQueueId!==original.queueId||item.catalogPhoto?.state!=="APPROVED"||Number(item.catalogPhotoRevision)!==Number(snapshot?.catalogPhotoRevision)||item.catalogPhotoRevisionToken!==snapshot?.catalogPhotoRevisionToken)return {ok:false,code:"CONTINUATION_CAS_STALE"};
  if(source?.sha256!==original.sourceSha256||!source?.generation||candidate?.storagePath!==parent.candidate?.storagePath||candidate?.sha256!==parent.candidate?.sha256||!candidate?.generation||!normalized||!validRepairPlan(repairPlan))return {ok:false,code:"CONTINUATION_EVIDENCE_INVALID"};
  const parentObservationSha256=digest(parent.validationObservation||null),auditObservationSha256=digest(audit.validationObservation||null),repairPlanSha256=digest(repairPlan);
  if(!authorization||authorization.kind!==KIND||authorization.used===true||authorization.parentRepairQueueId!==parent.queueId||authorization.parentObservationSha256!==parentObservationSha256||authorization.auditObservationSha256!==auditObservationSha256||authorization.repairPlanSha256!==repairPlanSha256||!sameSnapshot(authorization.wardrobeTypeSnapshot,normalized))return {ok:false,code:"CONTINUATION_AUTH_INVALID"};
  if(!providerConfig?.candidateAuditRepairContinuationEnabled||providerConfig.repairEnabled!==true||Number(providerConfig.maxRepairAttempts)!==2||providerConfig.publishDisabled!==false||providerConfig.manualPublishRequired!==true)return {ok:false,code:"CONTINUATION_POLICY_INVALID"};
  return {ok:true,kind:KIND,parentObservationSha256,auditObservationSha256,repairPlanSha256,generationCallsMax:1,validationCallsMax:1};
}

// Server-only transactional enqueue. Storage generation/SHA values are fresh
// trusted preflight evidence, made immutable by this queue document. There is
// no provider dispatch, lease, publication, or budget reservation here.
function createContinuationEnqueuer({db,now=()=>Date.now()}){return async function enqueue({uid,itemId,originalQueueId,auditQueueId,parentRepairQueueId,authorizationId,source,candidate,snapshot,wardrobeTypeSnapshot,repairPlan,estimateEur,budgetId="current",providerConfig={}}){
  const normalized=isValidWardrobeTypeSnapshot(wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot);let queueId;
  try{queueId=continuationQueueId({uid,itemId,sourceSha256:source?.sha256,originalQueueId,auditQueueId,parentRepairQueueId,parentCandidateSha256:candidate?.sha256});}catch(error){return {kind:error.message};}
  const validConfig=typeof providerConfig.generationModel==="string"&&providerConfig.generationModel&&typeof providerConfig.validationModel==="string"&&providerConfig.validationModel&&providerConfig.validationPolicyVersion==="carbon-v3.2"&&providerConfig.imageSize==="1K"&&["minimal","medium","high"].includes(providerConfig.generationThinkingLevel)&&providerConfig.manualPublishRequired===true;
  if(!normalized||!validRepairPlan(repairPlan)||!validConfig||typeof authorizationId!=="string"||!authorizationId||!snapshot||!Number.isSafeInteger(Number(snapshot.catalogPhotoRevision))||typeof snapshot.catalogPhotoRevisionToken!=="string"||snapshot.catalogPhotoRevisionToken.length<16||typeof source?.generation!=="string"||!source.generation||typeof candidate?.storagePath!=="string"||!candidate.storagePath||typeof candidate?.generation!=="string"||!candidate.generation||!Number.isFinite(estimateEur)||estimateEur<=0)return {kind:"CONTINUATION_INPUT_INVALID"};
  const queues=db.collection("catalogPhotoQueue"),operations=db.collection("catalogPhotoOperations").doc("global"),budgets=db.collection("catalogPhotoBudgets");
  return db.runTransaction(async tx=>{
    const itemRef=db.collection("users").doc(uid).collection("wardrobe").doc(itemId),authRef=db.collection("catalogPhotoCandidateAuditRepairContinuationAuthorizations").doc(authorizationId),continuationRef=queues.doc(queueId);
    const [itemSnap,originalSnap,auditSnap,parentSnap,authSnap,budgetSnap,operationSnap,continuationSnap]=await Promise.all([tx.get(itemRef),tx.get(queues.doc(originalQueueId)),tx.get(queues.doc(auditQueueId)),tx.get(queues.doc(parentRepairQueueId)),tx.get(authRef),tx.get(budgets.doc(budgetId)),tx.get(operations),tx.get(continuationRef)]);
    if(continuationSnap.exists)return {kind:"CONTINUATION_ALREADY_EXISTS",queueId};
    if(!itemSnap.exists||!originalSnap.exists||!auditSnap.exists||!parentSnap.exists||!authSnap.exists||!budgetSnap.exists||!operationSnap.exists)return {kind:"CONTINUATION_EVIDENCE_MISSING"};
    const item=itemSnap.data()||{},original=originalSnap.data()||{},audit=auditSnap.data()||{},parent=parentSnap.data()||{},auth=authSnap.data()||{},budget=budgetSnap.data()||{},operation=operationSnap.data()||{},photo=item.catalogPhoto||{};
    const parentObservationSha256=digest(parent.validationObservation||null),auditObservationSha256=digest(audit.validationObservation||null),repairPlanSha256=digest(repairPlan);
    const originalOk=original.queueId===originalQueueId&&original.uid===uid&&original.itemId===itemId&&original.state==="APPROVED"&&original.validationPolicyVersion==="carbon-v3.2"&&original.sourceStoragePath===item.storagePath&&original.sourceSha256===source.sha256;
    const auditOk=audit.queueId===auditQueueId&&audit.state==="AUDIT_COMPLETED"&&audit.auditOnly===true&&audit.candidateAuditRevalidation?.originalQueueId===originalQueueId&&audit.validationPolicyVersion==="carbon-v3.2"&&audit.sourceStoragePath===item.storagePath&&audit.sourceSha256===source.sha256&&audit.candidate?.storagePath===photo.candidateStoragePath&&audit.candidate?.sha256===photo.candidateSha256&&auditObservationSha256===auth.auditObservationSha256;
    const parentOk=parent.queueId===parentRepairQueueId&&parent.state==="FALLBACK"&&Number(parent.generationCalls)===2&&Number(parent.validationCalls)===2&&parent.validationOutcome?.practicalRecognizabilityVerdict==="REJECT"&&parent.candidateAuditRepairResume?.kind==="CANDIDATE_AUDIT_REPAIR_RESUME_V1"&&parent.candidateAuditRepairResume?.originalQueueId===originalQueueId&&parent.candidateAuditRepairResume?.auditQueueId===auditQueueId&&parent.sourceStoragePath===item.storagePath&&parent.sourceSha256===source.sha256&&String(parent.sourceGeneration)===String(source.generation)&&parent.candidate?.storagePath===candidate.storagePath&&parent.candidate?.sha256===candidate.sha256&&parentCandidateGenerationMatches(parent,candidate.generation)&&parentObservationSha256===auth.parentObservationSha256;
    const catalogOk=item.storagePath===original.sourceStoragePath&&photo.state==="APPROVED"&&photo.sourceStoragePath===item.storagePath&&photo.sourceSha256===source.sha256&&item.publishedByQueueId===originalQueueId&&Number(item.catalogPhotoRevision)===Number(snapshot.catalogPhotoRevision)&&item.catalogPhotoRevisionToken===snapshot.catalogPhotoRevisionToken;
    const authOk=auth.used!==true&&auth.kind===KIND&&auth.uid===uid&&auth.itemId===itemId&&auth.originalQueueId===originalQueueId&&auth.auditQueueId===auditQueueId&&auth.parentRepairQueueId===parentRepairQueueId&&auth.sourceStoragePath===item.storagePath&&auth.sourceSha256===source.sha256&&auth.sourceGeneration===source.generation&&auth.parentCandidateStoragePath===candidate.storagePath&&auth.parentCandidateSha256===candidate.sha256&&auth.parentCandidateGeneration===candidate.generation&&auth.catalogPhotoRevision===Number(snapshot.catalogPhotoRevision)&&auth.catalogPhotoRevisionToken===snapshot.catalogPhotoRevisionToken&&auth.parentObservationSha256===parentObservationSha256&&auth.auditObservationSha256===auditObservationSha256&&auth.repairPlanSha256===repairPlanSha256&&sameSnapshot(auth.wardrobeTypeSnapshot,normalized)&&auth.continuationAuthorizationId===authorizationId;
    const budgetOk=budgetDecision({operations:operation,budget,estimateEur});
    if(!originalOk||!auditOk||!parentOk)return {kind:"CONTINUATION_LINEAGE_INVALID"};if(!catalogOk)return {kind:"CONTINUATION_CAS_STALE"};if(!authOk)return {kind:"CONTINUATION_AUTH_INVALID"};if(!budgetOk.ok)return {kind:budgetOk.code};
    tx.update(authRef,{used:true,usedAtMs:now(),continuationQueueId:queueId});
    tx.create(continuationRef,{queueId,uid,itemId,state:"PENDING",sourceStoragePath:item.storagePath,sourceSha256:source.sha256,sourceGeneration:source.generation,sourceGenerationEvidence:{currentGeneration:source.generation,currentSourceSha256:source.sha256,verifiedAtMs:source.verifiedAtMs||now()},candidate:{storagePath:candidate.storagePath,sha256:candidate.sha256,generation:candidate.generation,contentType:candidate.contentType||"image/jpeg"},wardrobeTypeSnapshot:normalized,generationModel:providerConfig.generationModel,validationModel:providerConfig.validationModel,validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:providerConfig.generationThinkingLevel,promptAuditEnabled:true,generationCalls:2,validationCalls:2,remainingGenerationCalls:1,remainingValidationCalls:1,estimatedEur:estimateEur,budgetId,repairEnabled:true,maxRepairAttempts:2,publishDisabled:false,manualPublishRequired:true,repairPlan,candidateAuditRepairContinuation:{kind:KIND,runtimeMarker:"catalog-candidate-audit-repair-continuation-runtime-v1",originalQueueId,auditQueueId,parentRepairQueueId,continuationAuthorizationId:authorizationId,parentCandidateStoragePath:candidate.storagePath,parentCandidateSha256:candidate.sha256,parentCandidateGeneration:candidate.generation,parentObservationSha256,auditObservationSha256,repairPlanSha256,catalogPhotoRevision:Number(snapshot.catalogPhotoRevision),catalogPhotoRevisionToken:snapshot.catalogPhotoRevisionToken,publishedByQueueId:originalQueueId},enqueuedAtMs:now(),audit:[{event:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_ENQUEUED",atMs:now(),originalQueueId,auditQueueId,parentRepairQueueId}]});
    return {kind:"CONTINUATION_ENQUEUED",queueId};
  });
};}

// The only state transition that may precede a Repair-2 provider call.  The
// durable intent is written before networking begins.  Consequently a second
// worker, lease recovery, or ambiguous provider timeout observes a terminal
// dispatch state rather than a retryable PENDING/CLAIMED state.
function createContinuationRepair2PreDispatchFence({db,now=()=>Date.now()}){return async function recordContinuationRepair2DispatchIntent({queueId,leaseToken,leaseOwner,sourceEvidence,candidateEvidence,generationPromptAudit=null,phase="GENERATION"}){
  if(!["GENERATION","VALIDATION"].includes(phase)||typeof queueId!=="string"||!queueId||typeof leaseToken!=="string"||!leaseToken||typeof leaseOwner!=="string"||!leaseOwner||(phase==="GENERATION"&&(typeof generationPromptAudit!=="string"||!generationPromptAudit.length||generationPromptAudit.length>24000)))return {kind:"CONTINUATION_DISPATCH_INPUT_INVALID"};
  const queues=db.collection("catalogPhotoQueue"),operations=db.collection("catalogPhotoOperations").doc("global"),budgets=db.collection("catalogPhotoBudgets"),manifests=db.collection("catalogPhotoPricingManifests");
  return db.runTransaction(async tx=>{
    const queueRef=queues.doc(queueId),queueSnap=await tx.get(queueRef);if(!queueSnap.exists)return {kind:"QUEUE_NOT_FOUND"};
    const queue=queueSnap.data()||{},continuation=queue.candidateAuditRepairContinuation||{},snapshot=isValidWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot);
    const phaseCountsOk=phase==="GENERATION"?Number(queue.generationCalls)===2&&Number(queue.validationCalls)===2: Number(queue.generationCalls)===3&&Number(queue.validationCalls)===2;
    // recordGenerationResult intentionally retains the historical generation
    // intent for auditability.  For the validation phase it is not a live
    // intent; only a request ID for the phase being opened can block it.
    if(continuation.kind!==KIND||continuation.runtimeMarker!=="catalog-candidate-audit-repair-continuation-runtime-v1"||queue.repairEnabled!==true||Number(queue.maxRepairAttempts)!==2||queue.publishDisabled!==false||!snapshot||queue.state!=="CLAIMED_NOT_DISPATCHED"||queue.leaseToken!==leaseToken||queue.leaseOwner!==leaseOwner||Number(queue.leaseExpiresAtMs||0)<=now()||!phaseCountsOk||(phase==="GENERATION"&&queue.generationRequestId)||(phase==="VALIDATION"&&queue.validationRequestId)||!queue.candidate)return {kind:"CONTINUATION_DISPATCH_BLOCKED",state:queue.state};
    if(sourceEvidence?.sha256!==queue.sourceSha256||String(sourceEvidence?.generation||"")!==String(queue.sourceGeneration)||candidateEvidence?.sha256!==queue.candidate.sha256||String(candidateEvidence?.generation||"")!==String(queue.candidate.generation))return {kind:"CONTINUATION_STORAGE_EVIDENCE_STALE"};
    const itemRef=db.collection("users").doc(queue.uid).collection("wardrobe").doc(queue.itemId),originalRef=queues.doc(continuation.originalQueueId),auditRef=queues.doc(continuation.auditQueueId),parentRef=queues.doc(continuation.parentRepairQueueId),authRef=db.collection("catalogPhotoCandidateAuditRepairContinuationAuthorizations").doc(continuation.continuationAuthorizationId||""),budgetRef=budgets.doc(queue.budgetId||"current");
    const [itemSnap,originalSnap,auditSnap,parentSnap,authSnap,operationSnap,budgetSnap]=await Promise.all([tx.get(itemRef),tx.get(originalRef),tx.get(auditRef),tx.get(parentRef),tx.get(authRef),tx.get(operations),tx.get(budgetRef)]);
    if(!itemSnap.exists||!originalSnap.exists||!auditSnap.exists||!parentSnap.exists||!authSnap.exists||!operationSnap.exists||!budgetSnap.exists)return {kind:"CONTINUATION_DISPATCH_EVIDENCE_MISSING"};
    const item=itemSnap.data()||{},photo=item.catalogPhoto||{},original=originalSnap.data()||{},audit=auditSnap.data()||{},parent=parentSnap.data()||{},auth=authSnap.data()||{},operation=operationSnap.data()||{},budget=budgetSnap.data()||{};
    const manifestId=budget.pricingManifestId,manifestRef=typeof manifestId==="string"&&manifestId?manifests.doc(manifestId):null,manifestSnap=manifestRef?await tx.get(manifestRef):null,manifest=manifestSnap?.exists?manifestSnap.data()||{}:null;
    const parentObservationSha256=digest(parent.validationObservation||null),auditObservationSha256=digest(audit.validationObservation||null),repairPlanSha256=digest(queue.repairPlan||null);
    const baselineOk=item.storagePath===queue.sourceStoragePath&&photo.state==="APPROVED"&&photo.sourceStoragePath===queue.sourceStoragePath&&photo.sourceSha256===queue.sourceSha256&&photo.candidateStoragePath===original.candidate?.storagePath&&photo.candidateSha256===original.candidate?.sha256&&item.publishedByQueueId===continuation.publishedByQueueId&&item.publishedByQueueId===continuation.originalQueueId&&Number(item.catalogPhotoRevision)===Number(continuation.catalogPhotoRevision)&&item.catalogPhotoRevisionToken===continuation.catalogPhotoRevisionToken;
    const originalOk=original.queueId===continuation.originalQueueId&&original.state==="APPROVED"&&original.uid===queue.uid&&original.itemId===queue.itemId&&original.validationPolicyVersion==="carbon-v3.2"&&original.sourceStoragePath===queue.sourceStoragePath&&original.sourceSha256===queue.sourceSha256;
    const auditOk=audit.queueId===continuation.auditQueueId&&audit.state==="AUDIT_COMPLETED"&&audit.auditOnly===true&&audit.candidateAuditRevalidation?.originalQueueId===continuation.originalQueueId&&audit.sourceStoragePath===queue.sourceStoragePath&&audit.sourceSha256===queue.sourceSha256&&auditObservationSha256===continuation.auditObservationSha256;
    const parentOk=parent.queueId===continuation.parentRepairQueueId&&parent.state==="FALLBACK"&&Number(parent.generationCalls)===2&&Number(parent.validationCalls)===2&&parent.validationOutcome?.practicalRecognizabilityVerdict==="REJECT"&&parent.candidateAuditRepairResume?.kind==="CANDIDATE_AUDIT_REPAIR_RESUME_V1"&&parent.candidateAuditRepairResume?.originalQueueId===continuation.originalQueueId&&parent.candidateAuditRepairResume?.auditQueueId===continuation.auditQueueId&&parent.sourceStoragePath===queue.sourceStoragePath&&parent.sourceSha256===queue.sourceSha256&&String(parent.sourceGeneration)===String(queue.sourceGeneration)&&parent.candidate?.storagePath===continuation.parentCandidateStoragePath&&parent.candidate?.sha256===continuation.parentCandidateSha256&&parentCandidateGenerationMatches(parent,continuation.parentCandidateGeneration)&&parentObservationSha256===continuation.parentObservationSha256;
    const authOk=auth.used===true&&auth.continuationQueueId===queueId&&auth.kind===KIND&&auth.uid===queue.uid&&auth.itemId===queue.itemId&&auth.originalQueueId===continuation.originalQueueId&&auth.auditQueueId===continuation.auditQueueId&&auth.parentRepairQueueId===continuation.parentRepairQueueId&&auth.sourceSha256===queue.sourceSha256&&auth.sourceGeneration===queue.sourceGeneration&&auth.parentCandidateSha256===continuation.parentCandidateSha256&&auth.parentCandidateGeneration===continuation.parentCandidateGeneration&&auth.catalogPhotoRevision===Number(continuation.catalogPhotoRevision)&&auth.catalogPhotoRevisionToken===continuation.catalogPhotoRevisionToken&&auth.parentObservationSha256===parentObservationSha256&&auth.auditObservationSha256===auditObservationSha256&&auth.repairPlanSha256===repairPlanSha256&&sameSnapshot(auth.wardrobeTypeSnapshot,snapshot)&&auth.continuationAuthorizationId===continuation.continuationAuthorizationId;
    const allowlisted=operation.enabled===true&&operation.providerReady===true&&operation.providerDispatchEnabled===true&&operation.killSwitch!==true&&Array.isArray(operation.candidateAuditRepairContinuationAllowedQueueIds)&&operation.candidateAuditRepairContinuationAllowedQueueIds.length===1&&operation.candidateAuditRepairContinuationAllowedQueueIds[0]===queueId;
    const reservationOk=budget.pricingVerified===true&&Number.isFinite(budget.expiresAtMs)&&Number(budget.expiresAtMs)>now()&&Number(budget.reservedEstimatedEur||0)>=Number(queue.estimatedEur||0)&&Number(queue.estimatedEur)>0&&manifest&&manifest.dispatchAllowed===true&&Number(manifest.validFromMs)<=now()&&Number(manifest.expiresAtMs)>now();
    if(!baselineOk||!originalOk||!auditOk||!parentOk)return {kind:"CONTINUATION_DISPATCH_LINEAGE_STALE"};if(!authOk)return {kind:"CONTINUATION_DISPATCH_AUTH_INVALID"};if(!allowlisted)return {kind:"CONTINUATION_DISPATCH_GATE_BLOCKED"};if(!reservationOk)return {kind:"CONTINUATION_DISPATCH_BUDGET_OR_PRICING_BLOCKED"};
    const requestId=crypto.randomUUID(),promptDispatchAudit=phase==="GENERATION"?[...(Array.isArray(queue.promptDispatchAudit)?queue.promptDispatchAudit:[]),{attempt:3,kind:"REPAIR",state:"PROMPT_PREPARED",promptText:generationPromptAudit,promptSha256:digest(generationPromptAudit),model:queue.generationModel||null,requestId,correlationId:queue.correlationId||queueId,preparedAtMs:now()}]:queue.promptDispatchAudit||[];
    tx.update(queueRef,{state:"DISPATCH_INTENT_RECORDED",dispatchPhase:phase,dispatchIntentAtMs:now(),...(phase==="GENERATION"?{generationCalls:3,generationRequestId:requestId,promptDispatchAudit}:{validationCalls:3,validationRequestId:requestId}),audit:[...(queue.audit||[]),{event:`CANDIDATE_AUDIT_REPAIR_CONTINUATION_DISPATCH_INTENT_${phase}`,atMs:now(),requestId}]});
    return {kind:"DISPATCH_INTENT_RECORDED",phase,requestId};
  });
};}

function acceptPassPass(outcome){return outcome?.practicalRecognizabilityVerdict==="ACCEPT"&&outcome?.catalogQualityVerdict==="PASS"&&outcome?.overallVerdict==="PASS";}

// A successful Repair-2 validation is intentionally not a publication.  This
// transition is durable and terminal for workers: it preserves the exact
// candidate and Carbon evidence for a later, separately authorised human
// decision while releasing the lease and committing the already-incurred
// provider reservation.  No wardrobe document is touched here.
function createContinuationAwaitingManualReview({db,now=()=>Date.now()}){return async function awaitManualReview({queueId,leaseToken,leaseOwner,sourceEvidence,candidateEvidence,validationOutcome,validationObservation,usageMetadata=null,validationDiagnostics=null}){
  if(typeof queueId!=="string"||!queueId||typeof leaseToken!=="string"||!leaseToken||typeof leaseOwner!=="string"||!leaseOwner||!acceptPassPass(validationOutcome)||!validationObservation||typeof validationObservation!=="object")return {kind:"CONTINUATION_MANUAL_REVIEW_INPUT_INVALID"};
  const queues=db.collection("catalogPhotoQueue"),operations=db.collection("catalogPhotoOperations").doc("global"),budgets=db.collection("catalogPhotoBudgets");
  return db.runTransaction(async tx=>{
    const queueRef=queues.doc(queueId),queueSnap=await tx.get(queueRef);if(!queueSnap.exists)return {kind:"QUEUE_NOT_FOUND"};
    const queue=queueSnap.data()||{},continuation=queue.candidateAuditRepairContinuation||{};
    if(queue.state==="AWAITING_MANUAL_REVIEW")return {kind:"MANUAL_REVIEW_AWAITING",queueId};
    if(continuation.kind!==KIND||continuation.runtimeMarker!=="catalog-candidate-audit-repair-continuation-runtime-v1"||queue.manualPublishRequired!==true||queue.state!=="DISPATCH_INTENT_RECORDED"||queue.dispatchPhase!=="VALIDATION"||queue.leaseToken!==leaseToken||queue.leaseOwner!==leaseOwner||Number(queue.leaseExpiresAtMs||0)<=now()||Number(queue.generationCalls)!==3||Number(queue.validationCalls)!==3||!queue.candidate)return {kind:"CONTINUATION_MANUAL_REVIEW_BLOCKED",state:queue.state};
    if(sourceEvidence?.sha256!==queue.sourceSha256||String(sourceEvidence?.generation||"")!==String(queue.sourceGeneration)||candidateEvidence?.sha256!==queue.candidate.sha256||String(candidateEvidence?.generation||"")!==String(queue.candidate.generation))return {kind:"CONTINUATION_MANUAL_REVIEW_STORAGE_EVIDENCE_STALE"};
    const operationSnap=await tx.get(operations),budgetRef=budgets.doc(queue.budgetId||"current"),budgetSnap=await tx.get(budgetRef);
    if(!operationSnap.exists||!budgetSnap.exists)return {kind:"CONTINUATION_MANUAL_REVIEW_ACCOUNTING_EVIDENCE_MISSING"};
    const operation=operationSnap.data()||{},budget=budgetSnap.data()||{},observationSha256=digest(validationObservation),charge=Number(queue.estimatedEur||0);
    tx.update(queueRef,{state:"AWAITING_MANUAL_REVIEW",leaseToken:null,leaseOwner:null,leaseExpiresAtMs:null,dispatchPhase:null,validationOutcome,validationObservation,validationObservationSha256:observationSha256,usageMetadata,validationDiagnostics,reason:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_ACCEPT_AWAITING_MANUAL_REVIEW",manualReview:{kind:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_MANUAL_REVIEW_V1",state:"AWAITING_MANUAL_REVIEW",sourceSha256:queue.sourceSha256,sourceGeneration:queue.sourceGeneration,candidateStoragePath:queue.candidate.storagePath,candidateSha256:queue.candidate.sha256,candidateGeneration:queue.candidate.generation,validationObservationSha256:observationSha256,validationOutcome,catalogPhotoRevision:Number(continuation.catalogPhotoRevision),catalogPhotoRevisionToken:continuation.catalogPhotoRevisionToken,publishedByQueueId:continuation.publishedByQueueId,wardrobeTypeSnapshot:queue.wardrobeTypeSnapshot,awaitingAtMs:now()},finalizedAtMs:now(),chargedEur:charge,billingBasis:"ESTIMATED",audit:[...(queue.audit||[]),{event:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_AWAITING_MANUAL_REVIEW",atMs:now(),validationObservationSha256:observationSha256}]});
    tx.set(operations,{activeLeases:Math.max(0,Number(operation.activeLeases||0)-1),updatedAtMs:now()},{merge:true});
    tx.set(budgetRef,{reservedEstimatedEur:Math.max(0,Number(budget.reservedEstimatedEur||0)-charge),committedEstimatedEur:Number(budget.committedEstimatedEur||0)+charge,updatedAtMs:now()},{merge:true});
    return {kind:"AWAITING_MANUAL_REVIEW",queueId,validationObservationSha256:observationSha256};
  });
};}

function manualReviewAuthorizationMatches({authorization,queue,continuation,manualReview}){
  const snapshot=isValidWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot);
  return !!snapshot&&authorization?.used!==true&&authorization?.kind==="CANDIDATE_AUDIT_REPAIR_CONTINUATION_MANUAL_REVIEW_V1"&&authorization.uid===queue.uid&&authorization.itemId===queue.itemId&&authorization.queueId===queue.queueId&&authorization.sourceSha256===queue.sourceSha256&&authorization.sourceGeneration===queue.sourceGeneration&&authorization.candidateStoragePath===queue.candidate?.storagePath&&authorization.candidateSha256===queue.candidate?.sha256&&authorization.candidateGeneration===queue.candidate?.generation&&authorization.validationObservationSha256===manualReview.validationObservationSha256&&authorization.catalogPhotoRevision===Number(continuation.catalogPhotoRevision)&&authorization.catalogPhotoRevisionToken===continuation.catalogPhotoRevisionToken&&authorization.publishedByQueueId===continuation.publishedByQueueId&&sameSnapshot(authorization.wardrobeTypeSnapshot,snapshot);
}

// This resolver is server-only.  It consumes a separate single-use manual
// decision record and is the only path out of AWAITING_MANUAL_REVIEW.  It is
// deliberately independent of queue/provider gates: no provider work can be
// initiated from a human review decision.
function createContinuationManualReviewResolver({db,now=()=>Date.now()}){return async function resolveManualReview({queueId,manualReviewAuthorizationId,decision,itemPatch=null}){
  if(typeof queueId!=="string"||!queueId||typeof manualReviewAuthorizationId!=="string"||!manualReviewAuthorizationId||!["APPROVE","REJECT"].includes(decision))return {kind:"CONTINUATION_MANUAL_REVIEW_RESOLUTION_INPUT_INVALID"};
  const queues=db.collection("catalogPhotoQueue"),authorizations=db.collection("catalogPhotoCandidateAuditRepairContinuationManualReviewAuthorizations");
  return db.runTransaction(async tx=>{
    const queueRef=queues.doc(queueId),queueSnap=await tx.get(queueRef);if(!queueSnap.exists)return {kind:"QUEUE_NOT_FOUND"};
    const queue=queueSnap.data()||{},continuation=queue.candidateAuditRepairContinuation||{},manualReview=queue.manualReview||{};
    if(queue.state==="APPROVED"&&queue.publishedByQueueId===queueId&&decision==="APPROVE")return {kind:"APPROVE_IDEMPOTENT"};
    if(queue.state==="MANUAL_REVIEW_REJECTED"&&decision==="REJECT")return {kind:"MANUAL_REVIEW_REJECT_IDEMPOTENT"};
    if(continuation.kind!==KIND||continuation.runtimeMarker!=="catalog-candidate-audit-repair-continuation-runtime-v1"||queue.manualPublishRequired!==true||queue.state!=="AWAITING_MANUAL_REVIEW"||manualReview.kind!=="CANDIDATE_AUDIT_REPAIR_CONTINUATION_MANUAL_REVIEW_V1"||manualReview.state!=="AWAITING_MANUAL_REVIEW"||!queue.candidate||!acceptPassPass(queue.validationOutcome)||!queue.validationObservation)return {kind:"CONTINUATION_MANUAL_REVIEW_RESOLUTION_BLOCKED",state:queue.state};
    const authRef=authorizations.doc(manualReviewAuthorizationId),itemRef=db.collection("users").doc(queue.uid).collection("wardrobe").doc(queue.itemId),originalRef=queues.doc(continuation.originalQueueId),auditRef=queues.doc(continuation.auditQueueId),parentRef=queues.doc(continuation.parentRepairQueueId);
    const [authSnap,itemSnap,originalSnap,auditSnap,parentSnap]=await Promise.all([tx.get(authRef),tx.get(itemRef),tx.get(originalRef),tx.get(auditRef),tx.get(parentRef)]);
    if(!authSnap.exists||!itemSnap.exists||!originalSnap.exists||!auditSnap.exists||!parentSnap.exists)return {kind:"CONTINUATION_MANUAL_REVIEW_EVIDENCE_MISSING"};
    const authorization=authSnap.data()||{},item=itemSnap.data()||{},photo=item.catalogPhoto||{},original=originalSnap.data()||{},audit=auditSnap.data()||{},parent=parentSnap.data()||{};
    const baselineOk=item.storagePath===queue.sourceStoragePath&&photo.state==="APPROVED"&&photo.sourceStoragePath===queue.sourceStoragePath&&photo.sourceSha256===queue.sourceSha256&&photo.candidateStoragePath===original.candidate?.storagePath&&photo.candidateSha256===original.candidate?.sha256&&item.publishedByQueueId===continuation.publishedByQueueId&&Number(item.catalogPhotoRevision)===Number(continuation.catalogPhotoRevision)&&item.catalogPhotoRevisionToken===continuation.catalogPhotoRevisionToken;
    const lineageOk=original.queueId===continuation.originalQueueId&&original.state==="APPROVED"&&original.uid===queue.uid&&original.itemId===queue.itemId&&original.sourceStoragePath===queue.sourceStoragePath&&original.sourceSha256===queue.sourceSha256&&audit.queueId===continuation.auditQueueId&&audit.state==="AUDIT_COMPLETED"&&audit.auditOnly===true&&digest(audit.validationObservation||null)===continuation.auditObservationSha256&&parent.queueId===continuation.parentRepairQueueId&&parent.state==="FALLBACK"&&Number(parent.generationCalls)===2&&Number(parent.validationCalls)===2&&parent.candidate?.sha256===continuation.parentCandidateSha256&&parentCandidateGenerationMatches(parent,continuation.parentCandidateGeneration)&&digest(parent.validationObservation||null)===continuation.parentObservationSha256;
    const authorizationOk=manualReviewAuthorizationMatches({authorization,queue,continuation,manualReview})&&authorization.decision===decision&&authorization.manualReviewAuthorizationId===manualReviewAuthorizationId;
    if(!baselineOk||!lineageOk)return {kind:"CONTINUATION_MANUAL_REVIEW_STALE"};if(!authorizationOk)return {kind:"CONTINUATION_MANUAL_REVIEW_AUTH_INVALID"};
    tx.update(authRef,{used:true,usedAtMs:now(),queueId});
    if(decision==="REJECT"){
      tx.update(queueRef,{state:"MANUAL_REVIEW_REJECTED",manualReview:{...manualReview,state:"REJECTED",reviewedAtMs:now(),manualReviewAuthorizationId},reason:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_MANUAL_REJECTED",audit:[...(queue.audit||[]),{event:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_MANUAL_REJECTED",atMs:now()}]});
      return {kind:"MANUAL_REVIEW_REJECTED"};
    }
    const rawCatalogPatch=itemPatch?.catalogPhoto&&typeof itemPatch.catalogPhoto==="object"?itemPatch.catalogPhoto:itemPatch;
    const catalogPatch=Object.fromEntries(Object.entries(rawCatalogPatch||{}).filter(([,value])=>value!==undefined));
    if(catalogPatch?.candidateStoragePath!==queue.candidate.storagePath||catalogPatch?.candidateSha256!==queue.candidate.sha256)return {kind:"CONTINUATION_MANUAL_REVIEW_STORAGE_EVIDENCE_STALE"};
    const nextRevision=Number(item.catalogPhotoRevision)+1,nextToken=crypto.randomUUID(),nextPatch={...catalogPatch,state:"APPROVED",displayEligible:true,sourceStoragePath:queue.sourceStoragePath,sourceSha256:queue.sourceSha256,candidateStoragePath:queue.candidate.storagePath,candidateSha256:queue.candidate.sha256,validation:queue.validationOutcome};
    tx.set(itemRef,{catalogPhoto:nextPatch,...(itemPatch?.processing?{processing:itemPatch.processing}:{}),catalogPhotoRevision:nextRevision,catalogPhotoRevisionToken:nextToken,publishedByQueueId:queueId},{merge:true});
    tx.update(queueRef,{state:"APPROVED",manualReview:{...manualReview,state:"APPROVED",reviewedAtMs:now(),manualReviewAuthorizationId},publishedByQueueId:queueId,publishedCatalogPhotoRevision:nextRevision,publishedCatalogPhotoRevisionToken:nextToken,finalizedAtMs:now(),audit:[...(queue.audit||[]),{event:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_MANUAL_APPROVED",atMs:now()}]});
    return {kind:"APPROVED",catalogPhotoRevision:nextRevision};
  });
};}

// This is intentionally a continuation-only publish contract. It accepts
// neither a terminal FALLBACK state nor a caller-selected historic candidate.
// The V3.2 Carbon result and freshly stored Repair-2 candidate must still be
// the live validation dispatch for this immutable continuation queue.
function createContinuationPublishCas({db,now=()=>Date.now()}){return async function publishContinuation({queueId,leaseToken,leaseOwner,sourceEvidence,candidateEvidence,validationOutcome,validationObservation,itemPatch}){
  if(typeof queueId!=="string"||!queueId||typeof leaseToken!=="string"||!leaseToken||typeof leaseOwner!=="string"||!leaseOwner||!acceptPassPass(validationOutcome)||!validationObservation||typeof validationObservation!=="object"||!itemPatch||typeof itemPatch!=="object")return {kind:"CONTINUATION_PUBLISH_INPUT_INVALID"};
  const queues=db.collection("catalogPhotoQueue"),operations=db.collection("catalogPhotoOperations").doc("global"),budgets=db.collection("catalogPhotoBudgets");
  return db.runTransaction(async tx=>{
    const queueRef=queues.doc(queueId),queueSnap=await tx.get(queueRef);if(!queueSnap.exists)return {kind:"QUEUE_NOT_FOUND"};const queue=queueSnap.data()||{},continuation=queue.candidateAuditRepairContinuation||{};
    if(queue.state==="APPROVED"&&queue.publishedByQueueId===queueId)return {kind:"APPROVE_IDEMPOTENT"};
    // New continuation jobs are deliberately manual-review-only.  Keep this
    // legacy helper for historical test/rollback compatibility, but make it
    // fail closed for every newly issued immutable contract.
    if(queue.manualPublishRequired===true)return {kind:"CONTINUATION_PUBLISH_MANUAL_REVIEW_REQUIRED"};
    if(continuation.kind!==KIND||continuation.runtimeMarker!=="catalog-candidate-audit-repair-continuation-runtime-v1"||queue.state!=="DISPATCH_INTENT_RECORDED"||queue.dispatchPhase!=="VALIDATION"||queue.leaseToken!==leaseToken||queue.leaseOwner!==leaseOwner||Number(queue.leaseExpiresAtMs||0)<=now()||Number(queue.generationCalls)!==3||Number(queue.validationCalls)!==3||!queue.candidate)return {kind:"CONTINUATION_PUBLISH_BLOCKED",state:queue.state};
    // catalogPhotoPatch() returns an item-level patch, while direct callers
    // may pass its catalogPhoto portion.  Normalize only that representation;
    // never let a caller choose a different candidate than this queue owns.
    const rawCatalogPatch=itemPatch?.catalogPhoto&&typeof itemPatch.catalogPhoto==="object"?itemPatch.catalogPhoto:itemPatch;
    // The existing generic patch helper intentionally leaves optional display
    // URL fields undefined when no URL adapter is configured. Firestore rejects
    // undefined values, so omit only undefined keys before the transaction
    // writes; all security-relevant candidate fields are asserted below.
    const catalogPatch=Object.fromEntries(Object.entries(rawCatalogPatch||{}).filter(([,value])=>value!==undefined));
    if(sourceEvidence?.sha256!==queue.sourceSha256||String(sourceEvidence?.generation||"")!==String(queue.sourceGeneration)||candidateEvidence?.sha256!==queue.candidate.sha256||String(candidateEvidence?.generation||"")!==String(queue.candidate.generation)||catalogPatch?.candidateStoragePath!==queue.candidate.storagePath||catalogPatch?.candidateSha256!==queue.candidate.sha256)return {kind:"CONTINUATION_PUBLISH_STORAGE_EVIDENCE_STALE"};
    const itemRef=db.collection("users").doc(queue.uid).collection("wardrobe").doc(queue.itemId),originalRef=queues.doc(continuation.originalQueueId),auditRef=queues.doc(continuation.auditQueueId),parentRef=queues.doc(continuation.parentRepairQueueId),authRef=db.collection("catalogPhotoCandidateAuditRepairContinuationAuthorizations").doc(continuation.continuationAuthorizationId||""),budgetRef=budgets.doc(queue.budgetId||"current");
    const [itemSnap,originalSnap,auditSnap,parentSnap,authSnap,operationSnap,budgetSnap]=await Promise.all([tx.get(itemRef),tx.get(originalRef),tx.get(auditRef),tx.get(parentRef),tx.get(authRef),tx.get(operations),tx.get(budgetRef)]);
    if(!itemSnap.exists||!originalSnap.exists||!auditSnap.exists||!parentSnap.exists||!authSnap.exists||!operationSnap.exists||!budgetSnap.exists)return {kind:"CONTINUATION_PUBLISH_EVIDENCE_MISSING"};
    const item=itemSnap.data()||{},photo=item.catalogPhoto||{},original=originalSnap.data()||{},audit=auditSnap.data()||{},parent=parentSnap.data()||{},auth=authSnap.data()||{},operation=operationSnap.data()||{},budget=budgetSnap.data()||{},snapshot=isValidWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot),parentObservationSha256=digest(parent.validationObservation||null),auditObservationSha256=digest(audit.validationObservation||null),repairPlanSha256=digest(queue.repairPlan||null),validationObservationSha256=digest(validationObservation);
    const baselineOk=item.storagePath===queue.sourceStoragePath&&photo.state==="APPROVED"&&photo.sourceStoragePath===queue.sourceStoragePath&&photo.sourceSha256===queue.sourceSha256&&photo.candidateStoragePath===original.candidate?.storagePath&&photo.candidateSha256===original.candidate?.sha256&&item.publishedByQueueId===continuation.publishedByQueueId&&Number(item.catalogPhotoRevision)===Number(continuation.catalogPhotoRevision)&&item.catalogPhotoRevisionToken===continuation.catalogPhotoRevisionToken;
    const originalOk=original.queueId===continuation.originalQueueId&&original.state==="APPROVED"&&original.uid===queue.uid&&original.itemId===queue.itemId&&original.sourceStoragePath===queue.sourceStoragePath&&original.sourceSha256===queue.sourceSha256&&original.validationPolicyVersion==="carbon-v3.2";
    const auditOk=audit.queueId===continuation.auditQueueId&&audit.state==="AUDIT_COMPLETED"&&audit.auditOnly===true&&audit.candidateAuditRevalidation?.originalQueueId===continuation.originalQueueId&&digest(audit.validationObservation||null)===continuation.auditObservationSha256;
    // The terminal Repair-1 record is immutable evidence.  Recheck both
    // counters as well as its candidate and Carbon digest: a different
    // terminal job (or an accidental Repair-3 lineage) can never publish.
    const parentOk=parent.queueId===continuation.parentRepairQueueId&&parent.state==="FALLBACK"&&Number(parent.generationCalls)===2&&Number(parent.validationCalls)===2&&parent.validationOutcome?.practicalRecognizabilityVerdict==="REJECT"&&parent.candidate?.storagePath===continuation.parentCandidateStoragePath&&parent.candidate?.sha256===continuation.parentCandidateSha256&&parentCandidateGenerationMatches(parent,continuation.parentCandidateGeneration)&&parentObservationSha256===continuation.parentObservationSha256;
    const authOk=!!snapshot&&auth.used===true&&auth.continuationQueueId===queueId&&auth.kind===KIND&&auth.uid===queue.uid&&auth.itemId===queue.itemId&&auth.originalQueueId===continuation.originalQueueId&&auth.auditQueueId===continuation.auditQueueId&&auth.parentRepairQueueId===continuation.parentRepairQueueId&&auth.sourceSha256===queue.sourceSha256&&auth.sourceGeneration===queue.sourceGeneration&&auth.parentCandidateSha256===continuation.parentCandidateSha256&&auth.parentCandidateGeneration===continuation.parentCandidateGeneration&&auth.catalogPhotoRevision===Number(continuation.catalogPhotoRevision)&&auth.catalogPhotoRevisionToken===continuation.catalogPhotoRevisionToken&&auth.parentObservationSha256===parentObservationSha256&&auth.auditObservationSha256===auditObservationSha256&&auth.repairPlanSha256===repairPlanSha256&&sameSnapshot(auth.wardrobeTypeSnapshot,snapshot)&&auth.continuationAuthorizationId===continuation.continuationAuthorizationId;
    if(!baselineOk||!originalOk||!auditOk||!parentOk)return {kind:"CONTINUATION_PUBLISH_STALE"};if(!authOk)return {kind:"CONTINUATION_PUBLISH_AUTH_INVALID"};
    const nextRevision=Number(item.catalogPhotoRevision)+1,nextToken=crypto.randomUUID(),nextPatch={...catalogPatch,state:"APPROVED",displayEligible:true,sourceStoragePath:queue.sourceStoragePath,sourceSha256:queue.sourceSha256,candidateStoragePath:queue.candidate.storagePath,candidateSha256:queue.candidate.sha256,validation:validationOutcome};
    tx.set(itemRef,{catalogPhoto:nextPatch,...(itemPatch?.processing?{processing:itemPatch.processing}:{}),catalogPhotoRevision:nextRevision,catalogPhotoRevisionToken:nextToken,publishedByQueueId:queueId},{merge:true});
    tx.update(queueRef,{state:"APPROVED",leaseToken:null,leaseOwner:null,leaseExpiresAtMs:null,validationOutcome,validationObservation,validationObservationSha256,dispatchPhase:null,publishedByQueueId:queueId,publishedCatalogPhotoRevision:nextRevision,publishedCatalogPhotoRevisionToken:nextToken,finalizedAtMs:now(),audit:[...(queue.audit||[]),{event:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_PUBLISHED",atMs:now(),validationObservationSha256}]});
    tx.set(operations,{activeLeases:Math.max(0,Number(operation.activeLeases||0)-1),updatedAtMs:now()},{merge:true});tx.set(budgetRef,{reservedEstimatedEur:Math.max(0,Number(budget.reservedEstimatedEur||0)-Number(queue.estimatedEur||0)),committedEstimatedEur:Number(budget.committedEstimatedEur||0)+Number(queue.estimatedEur||0),updatedAtMs:now()},{merge:true});
    return {kind:"APPROVED",catalogPhotoRevision:nextRevision,validationObservationSha256};
  });
};}
module.exports={KIND,digest,continuationQueueId,plan,createContinuationEnqueuer,createContinuationRepair2PreDispatchFence,createContinuationAwaitingManualReview,createContinuationManualReviewResolver,createContinuationPublishCas};
