"use strict";

// Pure, server-side queue policy. Firestore adapters must execute each state
// transition in one transaction; clients never create or claim queue items.
const crypto = require("crypto");

const QUEUE_VERSION = "catalog-photo-queue-v1";
// A manual-review result is deliberately terminal for workers: it may be
// resolved only by the continuation-specific, server-only CAS contract.
// This prevents lease recovery or a later scheduler tick from ever turning a
// successfully validated candidate into an automatic publication.
const TERMINAL = new Set(["APPROVED", "BEST_EFFORT_APPROVED", "FALLBACK", "REJECTED", "AMBIGUOUS", "AUDIT_COMPLETED", "AWAITING_MANUAL_REVIEW", "MANUAL_REVIEW_REJECTED"]);

function queueId({uid, itemId, sourceStoragePath, sourceSha256}) {
  if (!uid || !itemId || !/^wardrobe\/[^/]+\/[^/]+$/.test(sourceStoragePath || "") || !/^[a-f0-9]{64}$/.test(sourceSha256 || "")) {
    throw new Error("CATALOG_QUEUE_IDENTITY_INVALID");
  }
  return crypto.createHash("sha256").update(`${QUEUE_VERSION}|${uid}|${itemId}|${sourceStoragePath}|${sourceSha256}`).digest("hex");
}

// Separate from the source-version identity. This is callable only through
// the server-only recovery path after proof that no provider request happened.
function recoveryQueueId({uid, itemId, sourceStoragePath, sourceSha256, recoveryRolloutId}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(String(recoveryRolloutId || ""))) {
    throw new Error("CATALOG_QUEUE_RECOVERY_ROLLOUT_INVALID");
  }
  const originalQueueId = queueId({uid, itemId, sourceStoragePath, sourceSha256});
  return crypto.createHash("sha256").update(`${QUEUE_VERSION}|RECOVERY_NO_PROVIDER_DISPATCH_V1|${originalQueueId}|${recoveryRolloutId}`).digest("hex");
}

// A CARBON-rejected candidate may only receive another paid attempt through an
// explicit, audited operator rollout.  It must never reuse the normal queue
// identity (or the narrow pre-dispatch recovery identity), because both would
// obscure the historic paid attempt.
function fallbackRetryQueueId({uid, itemId, sourceStoragePath, sourceSha256, retryRolloutId}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(String(retryRolloutId || ""))) {
    throw new Error("CATALOG_QUEUE_FALLBACK_RETRY_ROLLOUT_INVALID");
  }
  const originalQueueId = queueId({uid, itemId, sourceStoragePath, sourceSha256});
  return crypto.createHash("sha256").update(`${QUEUE_VERSION}|EXPLICIT_CARBON_FALLBACK_RETRY_V1|${originalQueueId}|${retryRolloutId}`).digest("hex");
}

// An approved source can be revisited only through a distinct, audited
// presentation-canary identity. Regular wardrobe ingress can never use this.
function presentationCanaryQueueId({uid, itemId, sourceStoragePath, sourceSha256, canaryRolloutId}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(String(canaryRolloutId || ""))) {
    throw new Error("CATALOG_QUEUE_PRESENTATION_CANARY_ROLLOUT_INVALID");
  }
  const originalQueueId = queueId({uid, itemId, sourceStoragePath, sourceSha256});
  return crypto.createHash("sha256").update(`${QUEUE_VERSION}|EXPLICIT_PRESENTATION_CANARY_V1|${originalQueueId}|${canaryRolloutId}`).digest("hex");
}
function auditedReplayQueueId({uid,itemId,sourceSha256,originalQueueId,replayAuthorizationId}){
  for(const v of [uid,itemId,sourceSha256,originalQueueId,replayAuthorizationId])if(typeof v!=="string"||!v)throw new Error("AUDITED_REPLAY_IDENTITY_INVALID");
  return crypto.createHash("sha256").update(JSON.stringify([QUEUE_VERSION,"AUDITED_REPLAY_V1",uid,itemId,sourceSha256,originalQueueId,replayAuthorizationId])).digest("hex");
}

// A historical candidate can be resumed only under an explicit, single-use
// server authorization.  This identity is deliberately separate from normal
// ingress, recovery and replay IDs so a policy replay can never overwrite its
// source job or be mistaken for a newly generated candidate.
function candidateReuseResumeQueueId({uid,itemId,sourceSha256,originalQueueId,resumeAuthorizationId}) {
  for (const v of [uid,itemId,sourceSha256,originalQueueId,resumeAuthorizationId]) if (typeof v !== "string" || !v) throw new Error("CANDIDATE_REUSE_RESUME_IDENTITY_INVALID");
  return crypto.createHash("sha256").update(JSON.stringify([QUEUE_VERSION,"CANDIDATE_REUSE_RESUME_V1",uid,itemId,sourceSha256,originalQueueId,resumeAuthorizationId])).digest("hex");
}

// An ambiguous validation may have reached the provider, so it is never
// retried under the original queue identity.  A later candidate-only
// validation is an independently authorised, auditable paid attempt.
function candidateValidationRecoveryQueueId({uid,itemId,sourceSha256,originalQueueId,recoveryAuthorizationId}) {
  for (const v of [uid,itemId,sourceSha256,originalQueueId,recoveryAuthorizationId]) if (typeof v !== "string" || !v) throw new Error("CANDIDATE_VALIDATION_RECOVERY_IDENTITY_INVALID");
  return crypto.createHash("sha256").update(JSON.stringify([QUEUE_VERSION,"CANDIDATE_VALIDATION_RECOVERY_V1",uid,itemId,sourceSha256,originalQueueId,recoveryAuthorizationId])).digest("hex");
}

// A separately authorized audit can re-evaluate an already published
// candidate.  It is intentionally distinct from timeout recovery: it can
// never be mistaken for an attempt to retry or amend the historic job.
function candidateAuditRevalidationQueueId({uid,itemId,sourceSha256,originalQueueId,candidateSha256,auditAuthorizationId}) {
  for (const v of [uid,itemId,sourceSha256,originalQueueId,candidateSha256,auditAuthorizationId]) if (typeof v !== "string" || !v) throw new Error("CANDIDATE_AUDIT_REVALIDATION_IDENTITY_INVALID");
  if (!/^[a-f0-9]{64}$/.test(sourceSha256) || !/^[a-f0-9]{64}$/.test(candidateSha256)) throw new Error("CANDIDATE_AUDIT_REVALIDATION_HASH_INVALID");
  return crypto.createHash("sha256").update(JSON.stringify([QUEUE_VERSION,"CANDIDATE_AUDIT_REVALIDATION_V1",uid,itemId,sourceSha256,originalQueueId,candidateSha256,auditAuthorizationId])).digest("hex");
}

// A published candidate may enter Repair only after a distinct, completed
// audit has produced a confirmed repair plan.  Its identity includes both the
// historic publisher and the audit queue, so it cannot masquerade as normal
// ingress or as a retry of either provider request.
function candidateAuditRepairResumeQueueId({uid,itemId,sourceSha256,originalQueueId,auditQueueId,candidateSha256,repairAuthorizationId}) {
  for (const v of [uid,itemId,sourceSha256,originalQueueId,auditQueueId,candidateSha256,repairAuthorizationId]) if (typeof v !== "string" || !v) throw new Error("CANDIDATE_AUDIT_REPAIR_RESUME_IDENTITY_INVALID");
  if (!/^[a-f0-9]{64}$/.test(sourceSha256) || !/^[a-f0-9]{64}$/.test(candidateSha256)) throw new Error("CANDIDATE_AUDIT_REPAIR_RESUME_HASH_INVALID");
  return crypto.createHash("sha256").update(JSON.stringify([QUEUE_VERSION,"CANDIDATE_AUDIT_REPAIR_RESUME_V1",uid,itemId,sourceSha256,originalQueueId,auditQueueId,candidateSha256,repairAuthorizationId])).digest("hex");
}

// A full wardrobe refresh must never reuse the normal ingress identity: that
// identity deliberately de-duplicates a source version.  The rollout ID is
// therefore part of a separate, immutable server-only identity.
function freshRegenerationQueueId({uid,itemId,sourceStoragePath,sourceSha256,freshRolloutId}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(String(freshRolloutId || ""))) throw new Error("CATALOG_QUEUE_FRESH_ROLLOUT_INVALID");
  const originalQueueId=queueId({uid,itemId,sourceStoragePath,sourceSha256});
  return crypto.createHash("sha256").update(`${QUEUE_VERSION}|FRESH_REGENERATION_V1|${originalQueueId}|${freshRolloutId}`).digest("hex");
}

function hasValidApprovedCatalogPhoto(item) {
  const p = item?.catalogPhoto, v = p?.validation;
  return !!p && p.state === "APPROVED" && p.displayEligible === true &&
    p.sourceStoragePath === item.storagePath && /^[a-f0-9]{64}$/.test(p.sourceSha256 || "") &&
    /^[a-f0-9]{64}$/.test(p.candidateSha256 || "") &&
    v?.practicalRecognizabilityVerdict === "ACCEPT" && v?.catalogQualityVerdict === "PASS" && v?.overallVerdict === "PASS";
}

function eligibleForQueue({item, sourceSha256}) {
  if (!item?.id || !item?.uid || !item?.storagePath) return {ok:false, code:"QUEUE_ITEM_IDENTITY_MISSING"};
  if (hasValidApprovedCatalogPhoto(item) && item.catalogPhoto.sourceSha256 === sourceSha256) return {ok:false, code:"QUEUE_ALREADY_APPROVED"};
  if (!/^[a-f0-9]{64}$/.test(sourceSha256 || "")) return {ok:false, code:"QUEUE_SOURCE_HASH_INVALID"};
  const processing = item.processing || {};
  if (["queued", "running"].includes(String(processing.cutout || "")) || ["queued", "running"].includes(String(processing.product || ""))) return {ok:false, code:"QUEUE_SOURCE_PROCESSING_PENDING"};
  return {ok:true, queueId:queueId({uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256})};
}

function budgetDecision({operations, budget, estimateEur}) {
  if (operations?.killSwitch === true) return {ok:false, code:"QUEUE_KILL_SWITCH"};
  if (operations?.enabled !== true || operations?.providerReady !== true) return {ok:false, code:"QUEUE_OFF"};
  if (!budget?.pricingVerified || !Number.isFinite(budget?.expiresAtMs) || Date.now() > budget.expiresAtMs) return {ok:false, code:"QUEUE_PRICING_UNVERIFIED_OR_EXPIRED"};
  if (!Number.isFinite(estimateEur) || estimateEur <= 0 || !Number.isFinite(budget.maxEstimatedEur)) return {ok:false, code:"QUEUE_BUDGET_INVALID"};
  const committed = Number(budget.committedEstimatedEur || 0), reserved = Number(budget.reservedEstimatedEur || 0);
  // Firestore stores IEEE-754 numbers.  A batch whose decimal reservation
  // equals its pre-authorized ceiling must not lose its last item solely to a
  // ~1e-14 binary representation residue.  This is not extra budget: the
  // tolerance is orders of magnitude below a cent and applies only to the
  // comparison, never to the recorded reservation or ceiling.
  const numericalTolerance = 1e-9;
  if (committed + reserved + estimateEur > budget.maxEstimatedEur + numericalTolerance) return {ok:false, code:"QUEUE_GLOBAL_BUDGET_EXHAUSTED"};
  return {ok:true, nextReservedEstimatedEur: committed + reserved + estimateEur, notGuaranteedBillingCap:true};
}

function concurrencyDecision({operations}) {
  const active = Number(operations?.activeLeases || 0), max = Number(operations?.maxConcurrentGenerations || 0);
  if (!Number.isInteger(active) || !Number.isInteger(max) || max < 1) return {ok:false, code:"QUEUE_CONCURRENCY_INVALID"};
  return active >= max ? {ok:false, code:"QUEUE_CAPACITY_PAUSED"} : {ok:true, nextActiveLeases:active + 1};
}

function claimDecision({queueItem, operations, budget, estimateEur}) {
  if (!queueItem || queueItem.state !== "PENDING") return {ok:false, code:"QUEUE_NOT_PENDING"};
  const budgetResult = budgetDecision({operations,budget,estimateEur});
  if (!budgetResult.ok) return budgetResult;
  const concurrency = concurrencyDecision({operations});
  if (!concurrency.ok) return concurrency;
  return {ok:true, state:"LEASED", generationCalls:0, validationCalls:0, ...budgetResult, ...concurrency};
}

function terminalResult({state, generationCalls, validationCalls}) {
  if (!TERMINAL.has(state)) throw new Error("QUEUE_TERMINAL_STATE_INVALID");
  if (generationCalls > 1 || validationCalls > 1) throw new Error("QUEUE_SINGLE_ATTEMPT_POLICY_BROKEN");
  return {state, releaseLease:true, retryAutomatically:false, preserveFallback:state !== "APPROVED"};
}

module.exports={QUEUE_VERSION,TERMINAL,queueId,recoveryQueueId,fallbackRetryQueueId,presentationCanaryQueueId,auditedReplayQueueId,candidateReuseResumeQueueId,candidateValidationRecoveryQueueId,candidateAuditRevalidationQueueId,candidateAuditRepairResumeQueueId,freshRegenerationQueueId,hasValidApprovedCatalogPhoto,eligibleForQueue,budgetDecision,concurrencyDecision,claimDecision,terminalResult};
