"use strict";

// Pure, server-side queue policy. Firestore adapters must execute each state
// transition in one transaction; clients never create or claim queue items.
const crypto = require("crypto");

const QUEUE_VERSION = "catalog-photo-queue-v1";
const TERMINAL = new Set(["APPROVED", "FALLBACK", "REJECTED", "AMBIGUOUS"]);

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
  if (committed + reserved + estimateEur > budget.maxEstimatedEur) return {ok:false, code:"QUEUE_GLOBAL_BUDGET_EXHAUSTED"};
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

module.exports={QUEUE_VERSION,TERMINAL,queueId,recoveryQueueId,fallbackRetryQueueId,hasValidApprovedCatalogPhoto,eligibleForQueue,budgetDecision,concurrencyDecision,claimDecision,terminalResult};
