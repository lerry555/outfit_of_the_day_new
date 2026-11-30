"use strict";

// Server-only planning for a single fresh Carbon observation of a currently
// published candidate. This deliberately has no publish, repair, or generation
// capability; those properties are enforced again by the queue store/runtime.
const AUDIT_KIND="CANDIDATE_AUDIT_REVALIDATION_V1";
function planCandidateAuditRevalidation({original,item,sourceEvidence,candidateEvidence,catalogSnapshot,authorization,providerConfig}) {
  if (!original||original.state!=="APPROVED"||original.validationPolicyVersion!=="carbon-v3.2") return {ok:false,code:"AUDIT_ORIGINAL_NOT_APPROVED_V32"};
  if (!item?.id||item.id!==original.itemId||item.uid!==original.uid||item.storagePath!==original.sourceStoragePath) return {ok:false,code:"AUDIT_ITEM_IDENTITY_INVALID"};
  if (sourceEvidence?.currentSourceSha256!==original.sourceSha256||!sourceEvidence?.currentGeneration) return {ok:false,code:"AUDIT_SOURCE_EVIDENCE_INVALID"};
  if (candidateEvidence?.storagePath!==item.catalogPhoto?.candidateStoragePath||candidateEvidence?.sha256!==item.catalogPhoto?.candidateSha256||!candidateEvidence?.generation) return {ok:false,code:"AUDIT_CANDIDATE_EVIDENCE_INVALID"};
  if (item.catalogPhoto?.state!=="APPROVED"||item.publishedByQueueId!==original.queueId||Number(item.catalogPhotoRevision)!==Number(catalogSnapshot?.catalogPhotoRevision)||item.catalogPhotoRevisionToken!==catalogSnapshot?.catalogPhotoRevisionToken) return {ok:false,code:"AUDIT_CATALOG_SNAPSHOT_INVALID"};
  if (authorization?.kind!==AUDIT_KIND||authorization.used===true||authorization.originalQueueId!==original.queueId) return {ok:false,code:"AUDIT_AUTHORIZATION_INVALID"};
  if (providerConfig?.candidateAuditRevalidationEnabled!==true||providerConfig?.validationPolicyVersion!=="carbon-v3.2"||providerConfig?.repairEnabled!==false||Number(providerConfig?.maxRepairAttempts||0)!==0||providerConfig?.bestEffortEnabled!==false||providerConfig?.publishDisabled!==true) return {ok:false,code:"AUDIT_POLICY_DISABLED"};
  return {ok:true,kind:AUDIT_KIND,generationCallsMax:0,validationCallsMax:1,publishAllowed:false,repairAllowed:false};
}
function createCandidateAuditRevalidationOperator({queueStore,readItem,readSourceEvidence,readCandidateEvidence,logger=console}) {
  if(!queueStore||!readItem||!readSourceEvidence||!readCandidateEvidence)throw Error("CANDIDATE_AUDIT_REVALIDATION_OPERATOR_DEPENDENCY_MISSING");
  return {async revalidate({original,authorization,authorizationRef,providerConfig,wardrobeTypeSnapshot,manifestRequirement={}}){
    const item=await readItem({uid:original?.uid,itemId:original?.itemId});
    const sourceEvidence=item?await readSourceEvidence({item,original}):null;
    const candidateEvidence=item?await readCandidateEvidence({item,original}):null;
    const catalogSnapshot=item?{catalogPhotoRevision:item.catalogPhotoRevision,catalogPhotoRevisionToken:item.catalogPhotoRevisionToken,publishedByQueueId:item.publishedByQueueId}:null;
    const plan=planCandidateAuditRevalidation({original,item,sourceEvidence,candidateEvidence,catalogSnapshot,authorization,providerConfig});
    if(!plan.ok)return plan;
    const result=await queueStore.enqueueCandidateAuditRevalidation({item,sourceSha256:original.sourceSha256,originalQueueId:original.queueId,auditAuthorizationId:authorization.auditAuthorizationId,authorizationRef,sourceGenerationEvidence:sourceEvidence,candidateGenerationEvidence:candidateEvidence,catalogSnapshot,wardrobeTypeSnapshot,manifestRequirement,providerConfig});
    logger.info?.("candidate audit revalidation",{kind:result.kind,originalQueueId:original.queueId});return result;
  }};
}
module.exports={AUDIT_KIND,planCandidateAuditRevalidation,createCandidateAuditRevalidationOperator};
