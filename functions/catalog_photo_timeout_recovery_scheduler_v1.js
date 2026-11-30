"use strict";
const crypto=require("crypto");
const {candidateValidationRecoveryQueueId}=require("./catalog_photo_queue_v1");

const RECOVERY_AUTH_KIND="CANDIDATE_VALIDATION_RECOVERY_V1";
const recoveryAuthorizationId=originalQueueId=>crypto.createHash("sha256").update(`catalog-validation-timeout-recovery-v1:${originalQueueId}`).digest("hex");

function eligibleTimeoutRecovery({queue, activation}) {
  return activation?.timeoutRecoveryEnabled===true && Array.isArray(activation.timeoutRecoveryAllowedOriginalQueueIds) &&
    activation.timeoutRecoveryAllowedOriginalQueueIds.includes(queue?.queueId) && queue?.state==="AMBIGUOUS" &&
    queue?.dispatchPhase==="VALIDATION" && Number(queue?.generationCalls||0)===1 && Number(queue?.validationCalls||0)===1 &&
    queue?.validationPolicyVersion==="carbon-v3.2" && queue?.candidate?.storagePath && /^[a-f0-9]{64}$/.test(queue.candidate.sha256||"");
}

// This ingress never calls a provider.  It makes one separately authorised
// child job after re-checking both Storage objects.  The normal worker then
// budget-reserves and dispatches that child exactly once.
function createCatalogPhotoTimeoutRecoveryScheduler({db, queueStore, sourceReader, candidateReader, findWardrobeItem, configProvider, logger=console}) {
  if(!db||!queueStore||!sourceReader||!candidateReader||!findWardrobeItem||!configProvider)throw Error("TIMEOUT_RECOVERY_SCHEDULER_DEPENDENCY_MISSING");
  return {async runOnce({limit=25}={}) {
    const config=await configProvider();
    const activation=config?.activation;
    if(activation?.timeoutRecoveryEnabled!==true)return {kind:"TIMEOUT_RECOVERY_OFF",created:0};
    // Recovery is an explicit, bounded operator action.  Read only the
    // original queue documents named by its allowlist rather than scanning an
    // arbitrary first page of AMBIGUOUS jobs: otherwise unrelated historical
    // rows could starve an approved recovery forever.
    const originalQueueIds=[...new Set(activation.timeoutRecoveryAllowedOriginalQueueIds||[])].slice(0,limit);
    const snapshots=await Promise.all(originalQueueIds.map(queueId=>db.collection("catalogPhotoQueue").doc(queueId).get()));
    const results=[];
    for(const snap of snapshots){
      if(!snap.exists){results.push({queueId:snap.id,kind:"TIMEOUT_RECOVERY_ORIGINAL_NOT_FOUND"});continue;}
      const original={queueId:snap.id,...snap.data()};
      if(!eligibleTimeoutRecovery({queue:original,activation}))continue;
      const item=await findWardrobeItem({uid:original.uid,itemId:original.itemId});
      if(!item||item.storagePath!==original.sourceStoragePath){results.push({queueId:original.queueId,kind:"TIMEOUT_RECOVERY_ITEM_CHANGED"});continue;}
      let source,candidate;
      try {[source,candidate]=await Promise.all([sourceReader.read(original.sourceStoragePath),candidateReader.read(original.candidate.storagePath)]);} catch(error){results.push({queueId:original.queueId,kind:"TIMEOUT_RECOVERY_STORAGE_UNAVAILABLE"});continue;}
      const sourceSha=crypto.createHash("sha256").update(source.bytes).digest("hex"), candidateSha=crypto.createHash("sha256").update(candidate.bytes).digest("hex");
      if(sourceSha!==original.sourceSha256||String(source.generation||"")!==String(original.sourceGeneration||"")||candidateSha!==original.candidate.sha256){results.push({queueId:original.queueId,kind:"TIMEOUT_RECOVERY_STORAGE_CHANGED"});continue;}
      const authorizationId=recoveryAuthorizationId(original.queueId);
      const recoveryQueueId=candidateValidationRecoveryQueueId({uid:original.uid,itemId:original.itemId,sourceSha256:sourceSha,originalQueueId:original.queueId,recoveryAuthorizationId:authorizationId});
      const authRef=db.collection("catalogPhotoCandidateRecoveryAuthorizations").doc(authorizationId);
      await db.runTransaction(async tx=>{const existing=await tx.get(authRef);if(!existing.exists)tx.create(authRef,{kind:RECOVERY_AUTH_KIND,recoveryAuthorizationId:authorizationId,uid:original.uid,itemId:original.itemId,sourceStoragePath:original.sourceStoragePath,sourceSha256:sourceSha,sourceGeneration:String(source.generation),originalQueueId:original.queueId,candidateStoragePath:original.candidate.storagePath,candidateSha256:candidateSha,candidateGeneration:String(candidate.generation),validationPolicyVersion:"carbon-v3.2",used:false,createdAtMs:Date.now()});});
      const repairsEnabled=config.timeoutRecoveryRepairEnabled===true;
      const providerConfig={generationModel:config.generationModel,validationModel:config.validationModel,validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:config.generationThinkingLevel,repairEnabled:repairsEnabled,maxRepairAttempts:repairsEnabled?Number(config.maxRepairAttempts||3):0,bestEffortEnabled:config.bestEffortEnabled===true,candidateValidationRecoveryEnabled:true,candidateValidationRecoveryAllowedQueueIds:[recoveryQueueId],promptVersion:config.promptVersion||"catalog-v32-timeout-recovery-v1",workerRevision:config.workerRevision||"catalog-timeout-recovery-v1"};
      const result=await queueStore.enqueueCandidateValidationRecovery({item,sourceSha256:sourceSha,originalQueueId:original.queueId,recoveryAuthorizationId:authorizationId,authorizationRef:authRef,sourceGenerationEvidence:{currentGeneration:String(source.generation),currentSourceSha256:sourceSha,verifiedAtMs:Date.now()},candidateGenerationEvidence:{storagePath:original.candidate.storagePath,sha256:candidateSha,generation:String(candidate.generation),contentType:candidate.contentType||original.candidate.contentType||"image/jpeg",verifiedAtMs:Date.now()},analysisConstraints:original.analysisConstraints||null,wardrobeTypeSnapshot:original.wardrobeTypeSnapshot||null,manifestRequirement:original.manifestRequirement||{},providerConfig});
      results.push({queueId:original.queueId,recoveryQueueId,kind:result.kind});
    }
    logger.info?.("catalog timeout recovery",{count:results.length});
    return {kind:"TIMEOUT_RECOVERY_SCANNED",created:results.filter(x=>x.kind==="CANDIDATE_VALIDATION_RECOVERY_ENQUEUED").length,results};
  }};
}
module.exports={RECOVERY_AUTH_KIND,recoveryAuthorizationId,eligibleTimeoutRecovery,createCatalogPhotoTimeoutRecoveryScheduler};
