"use strict";

// Pure server-side policy. It deliberately has no Firebase or provider import.
const MODES = new Set(["OFF", "DRY_RUN", "CANARY", "LIMITED_LIVE", "FULL_LIVE"]);

function decideDispatch({activation = {}, budget = {}, nowMs = Date.now()}) {
  const mode = activation.mode || "OFF";
  if (!MODES.has(mode)) return {ok: false, code: "LIVE_MODE_INVALID"};
  if (mode === "OFF" || mode === "DRY_RUN") return {ok: false, code: "LIVE_MODE_NOT_DISPATCHABLE"};
  // Four independent, server-owned checks: none can enable dispatch alone.
  if (activation.queueEnabled !== true) return {ok: false, code: "LIVE_QUEUE_DISABLED"};
  if (activation.providerReady !== true) return {ok: false, code: "LIVE_PROVIDER_DISABLED"};
  if (activation.dispatchPaused === true) return {ok: false, code: "LIVE_DISPATCH_PAUSED"};
  if (!activation.rolloutId || !Number.isFinite(activation.expiresAtMs) || nowMs >= activation.expiresAtMs) return {ok: false, code: "LIVE_SCOPE_MISSING_OR_EXPIRED"};
  if (mode === "CANARY" && (!Number.isInteger(activation.maxApprovedItems) || activation.maxApprovedItems < 1 || activation.maxApprovedItems > 5)) return {ok: false, code: "LIVE_CANARY_SCOPE_INVALID"};
  if (mode === "CANARY" && (!Array.isArray(activation.allowedQueueIds) || activation.allowedQueueIds.length < 1 || activation.allowedQueueIds.length > activation.maxApprovedItems || activation.allowedQueueIds.some(id => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)))) return {ok: false, code: "LIVE_CANARY_ALLOWLIST_INVALID"};
  if (budget.approved !== true || !budget.pricingVerified || !Number.isFinite(budget.expiresAtMs) || nowMs >= budget.expiresAtMs) return {ok: false, code: "LIVE_BUDGET_UNAPPROVED_OR_EXPIRED"};
  if (!Number.isFinite(budget.maxEstimatedEur) || budget.maxEstimatedEur <= 0) return {ok: false, code: "LIVE_BUDGET_INVALID"};
  return {ok: true, mode, rolloutId: activation.rolloutId, allowedQueueIds: activation.allowedQueueIds || [], notGuaranteedBillingCap: true};
}

function queueAllowedByScope({readiness, queueId}) {
  if (!readiness?.ok) return false;
  return readiness.mode !== "CANARY" || readiness.allowedQueueIds.includes(queueId);
}

module.exports = {MODES, decideDispatch, queueAllowedByScope};
