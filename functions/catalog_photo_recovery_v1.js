"use strict";

// Recovery planning is deliberately separated from dispatch.  A timeout after
// a provider request is not evidence that the provider did not receive it, so
// this module can only create a new work identity after an operator/service
// supplies a fresh single-use authorization and fresh Storage evidence.
const RECOVERY_KIND = "CANDIDATE_VALIDATION_RECOVERY_V1";

function timeoutEligible(original = {}) {
  return original.state === "AMBIGUOUS" && original.dispatchPhase === "VALIDATION" &&
    Number(original.generationCalls || 0) === 1 && Number(original.validationCalls || 0) === 1 &&
    original.validationPolicyVersion === "carbon-v3.2" &&
    original.candidate && typeof original.candidate.storagePath === "string" &&
    /^[a-f0-9]{64}$/.test(original.candidate.sha256 || "");
}

function planCandidateValidationRecovery({original, item, sourceEvidence, candidateEvidence, authorization, providerConfig}) {
  if (!timeoutEligible(original)) return {ok:false, code:"RECOVERY_ORIGINAL_NOT_AMBIGUOUS_VALIDATION"};
  if (!item?.uid || !item?.id || item.uid !== original.uid || item.id !== original.itemId || item.storagePath !== original.sourceStoragePath) return {ok:false, code:"RECOVERY_ITEM_IDENTITY_INVALID"};
  if (sourceEvidence?.currentSourceSha256 !== original.sourceSha256 || !sourceEvidence?.currentGeneration) return {ok:false, code:"RECOVERY_SOURCE_EVIDENCE_INVALID"};
  if (candidateEvidence?.storagePath !== original.candidate.storagePath || candidateEvidence?.sha256 !== original.candidate.sha256 || !candidateEvidence?.generation) return {ok:false, code:"RECOVERY_CANDIDATE_EVIDENCE_INVALID"};
  if (authorization?.kind !== RECOVERY_KIND || authorization.used === true || authorization.originalQueueId !== original.queueId) return {ok:false, code:"RECOVERY_AUTHORIZATION_INVALID"};
  if (providerConfig?.candidateValidationRecoveryEnabled !== true || providerConfig?.validationPolicyVersion !== "carbon-v3.2") return {ok:false, code:"RECOVERY_POLICY_DISABLED"};
  return {ok:true, kind:RECOVERY_KIND, originalQueueId:original.queueId, providerCallsMax:1, generationCallsMax:0, validationCallsMax:1};
}

function createCandidateValidationRecoveryOperator({queueStore, readItem, readSourceEvidence, readCandidateEvidence, logger = console}) {
  if (!queueStore || !readItem || !readSourceEvidence || !readCandidateEvidence) throw new Error("CANDIDATE_VALIDATION_RECOVERY_OPERATOR_DEPENDENCY_MISSING");
  return {
    async resume({original, authorization, authorizationRef, providerConfig, analysisConstraints = null, wardrobeTypeSnapshot = null, manifestRequirement = {}}) {
      const item = await readItem({uid:original?.uid, itemId:original?.itemId});
      const sourceEvidence = item ? await readSourceEvidence({item, original}) : null;
      const candidateEvidence = item ? await readCandidateEvidence({item, original}) : null;
      const plan = planCandidateValidationRecovery({original, item, sourceEvidence, candidateEvidence, authorization, providerConfig});
      if (!plan.ok) return plan;
      const result = await queueStore.enqueueCandidateValidationRecovery({item, sourceSha256:original.sourceSha256, originalQueueId:original.queueId, recoveryAuthorizationId:authorization.recoveryAuthorizationId, authorizationRef, sourceGenerationEvidence:sourceEvidence, candidateGenerationEvidence:candidateEvidence, providerConfig, analysisConstraints, wardrobeTypeSnapshot, manifestRequirement});
      logger.info?.("candidate validation recovery", {kind:result.kind, originalQueueId:original.queueId});
      return result;
    },
  };
}

module.exports = {RECOVERY_KIND, timeoutEligible, planCandidateValidationRecovery, createCandidateValidationRecoveryOperator};
