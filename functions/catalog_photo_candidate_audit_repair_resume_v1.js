"use strict";

// Server-only bridge from an immutable audit-only result to Repair 1.  It is
// deliberately narrower than normal recovery: manual visual judgement or a
// REVIEW can never create a paid Repair job.
const crypto=require("crypto");
const {repairPlan}=require("./catalog_photo_repair_v1");
const {isValidWardrobeTypeSnapshot,normaliseWardrobeTypeSnapshot}=require("./wardrobe_type_context_v1");
const KIND="CANDIDATE_AUDIT_REPAIR_RESUME_V1";
const digest=value=>crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
function confirmedUnsupportedContour(observation){return Array.isArray(observation?.differences)&&observation.differences.some(d=>d?.featureType==="CUT"&&d?.differenceType==="UNSUPPORTED_BODY_CONTOUR"&&d?.evidenceStrength==="CONFIRMED"&&["MATERIAL","IDENTITY_BREAKING"].includes(d?.practicalImpact));}

function planCandidateAuditRepairResume({original,audit,item,sourceEvidence,candidateEvidence,catalogSnapshot,authorization,wardrobeTypeSnapshot,providerConfig}){
  const snapshot=isValidWardrobeTypeSnapshot(wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot);
  if(!original||original.state!=="APPROVED"||original.validationPolicyVersion!=="carbon-v3.2")return {ok:false,code:"AUDIT_REPAIR_ORIGINAL_INVALID"};
  if(!audit||audit.state!=="AUDIT_COMPLETED"||audit.auditOnly!==true||audit.candidateAuditRevalidation?.originalQueueId!==original.queueId)return {ok:false,code:"AUDIT_REPAIR_AUDIT_INVALID"};
  // An audit may be overall REVIEW because of catalog-quality uncertainty
  // while still containing a separately CONFIRMED, material contour defect.
  // Only that explicit evidence can bridge to Repair; a generic REVIEW cannot.
  if(!audit.validationObservation||!confirmedUnsupportedContour(audit.validationObservation))return {ok:false,code:"AUDIT_REPAIR_NOT_CONFIRMED_CONTOUR"};
  if(!item?.uid||item.uid!==original.uid||item.id!==original.itemId||item.storagePath!==original.sourceStoragePath||item.catalogPhoto?.state!=="APPROVED"||item.publishedByQueueId!==original.queueId||Number(item.catalogPhotoRevision)!==Number(catalogSnapshot?.catalogPhotoRevision)||item.catalogPhotoRevisionToken!==catalogSnapshot?.catalogPhotoRevisionToken)return {ok:false,code:"AUDIT_REPAIR_CATALOG_STALE"};
  if(sourceEvidence?.currentSourceSha256!==original.sourceSha256||!sourceEvidence?.currentGeneration||candidateEvidence?.storagePath!==item.catalogPhoto?.candidateStoragePath||candidateEvidence?.sha256!==item.catalogPhoto?.candidateSha256||!candidateEvidence?.generation||!snapshot)return {ok:false,code:"AUDIT_REPAIR_EVIDENCE_INVALID"};
  const plan=repairPlan(audit.validationObservation,{priorPlans:[],attempt:1,requirement:audit.manifestRequirement||null});
  if(!plan?.issues?.some(x=>x.featureType==="CUT"&&x.differenceType==="UNSUPPORTED_BODY_CONTOUR"))return {ok:false,code:"AUDIT_REPAIR_CONTOUR_PLAN_UNAVAILABLE"};
  if(authorization?.kind!==KIND||authorization.used===true||authorization.originalQueueId!==original.queueId||authorization.auditQueueId!==audit.queueId||authorization.auditObservationSha256!==digest(audit.validationObservation)||authorization.repairPlanSha256!==digest(plan)||!providerConfig?.candidateAuditRepairResumeEnabled||providerConfig.repairEnabled!==true||Number(providerConfig.maxRepairAttempts)!==3||providerConfig.publishDisabled!==false||providerConfig.bestEffortEnabled!==false)return {ok:false,code:"AUDIT_REPAIR_AUTH_OR_POLICY_INVALID"};
  return {ok:true,kind:KIND,repairPlan:plan,auditObservationSha256:digest(audit.validationObservation),repairPlanSha256:digest(plan),providerCallsMax:6,generationCallsMax:3,validationCallsMax:3};
}

function createCandidateAuditRepairResumeOperator({queueStore,readItem,readSourceEvidence,readCandidateEvidence,logger=console}){
  if(!queueStore||!readItem||!readSourceEvidence||!readCandidateEvidence)throw Error("CANDIDATE_AUDIT_REPAIR_OPERATOR_DEPENDENCY_MISSING");
  return {async resume({original,audit,authorization,authorizationRef,wardrobeTypeSnapshot,providerConfig}){
    const item=await readItem({uid:original?.uid,itemId:original?.itemId});
    const sourceEvidence=item&&await readSourceEvidence({item,original}),candidateEvidence=item&&await readCandidateEvidence({item,original}),catalogSnapshot=item?{catalogPhotoRevision:item.catalogPhotoRevision,catalogPhotoRevisionToken:item.catalogPhotoRevisionToken}:null;
    const plan=planCandidateAuditRepairResume({original,audit,item,sourceEvidence,candidateEvidence,catalogSnapshot,authorization,wardrobeTypeSnapshot,providerConfig});
    if(!plan.ok)return plan;
    const result=await queueStore.enqueueCandidateAuditRepairResume({item,sourceSha256:original.sourceSha256,originalQueueId:original.queueId,auditQueueId:audit.queueId,repairAuthorizationId:authorization.repairAuthorizationId,authorizationRef,sourceGenerationEvidence:sourceEvidence,candidateGenerationEvidence:candidateEvidence,catalogSnapshot,wardrobeTypeSnapshot,repairPlan:plan.repairPlan,providerConfig});
    logger.info?.("candidate audit repair resume",{kind:result.kind,auditQueueId:audit.queueId});return result;
  }};
}
module.exports={KIND,confirmedUnsupportedContour,planCandidateAuditRepairResume,createCandidateAuditRepairResumeOperator};
