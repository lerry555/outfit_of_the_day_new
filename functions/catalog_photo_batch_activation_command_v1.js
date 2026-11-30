"use strict";

// Pure validation shared by the production-admin batch command and its tests.
// It intentionally has no Firebase dependency, cannot read a secret and cannot
// activate a rollout by itself.
const PROJECT_ID = "outfitoftheday-4d401";
const MAX_CANARY_ITEMS = 5;
const MAX_CANARY_BUDGET_EUR = 5;

function validateBatchActivation({projectId, rolloutId, expiresAtMs, budgetEur, pricing, selection, confirmProject, confirmRollout, confirmBudget, nowMs = Date.now()}) {
  if (projectId !== PROJECT_ID || confirmProject !== projectId || confirmRollout !== rolloutId || confirmBudget !== String(budgetEur)) throw new Error("BATCH_CANARY_EXPLICIT_CONFIRMATION_REQUIRED");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(String(rolloutId || ""))) throw new Error("BATCH_CANARY_ROLLOUT_INVALID");
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) throw new Error("BATCH_CANARY_EXPIRY_INVALID");
  if (!Number.isFinite(budgetEur) || budgetEur <= 0 || budgetEur > MAX_CANARY_BUDGET_EUR) throw new Error("BATCH_CANARY_BUDGET_INVALID");
  // A future-dated verified price is not usable early. `effectiveAt` is
  // optional only for historical manifests predating this fence.
  const effectiveAt = pricing?.effectiveAt === undefined ? -Infinity : Date.parse(pricing.effectiveAt);
  if (!pricing || pricing.status !== "VERIFIED_BLOCKING_UNTIL_EXPLICIT_LIVE_APPROVAL" || pricing.dispatchAllowed !== false || !Number.isFinite(pricing.estimate?.conservativeEur) || !Number.isFinite(effectiveAt) || nowMs < effectiveAt || Date.parse(pricing.expiresAt) <= nowMs || Date.parse(pricing.exchangeRate?.expiresAt) <= nowMs) throw new Error("BATCH_CANARY_PRICING_INVALID");
  const rows = selection?.selection;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_CANARY_ITEMS) throw new Error("BATCH_CANARY_SELECTION_INVALID");
  const ids = rows.map(row => row?.queueId);
  if (new Set(ids).size !== ids.length || ids.some(id => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id))) throw new Error("BATCH_CANARY_ALLOWLIST_INVALID");
  if (pricing.estimate.conservativeEur * rows.length > budgetEur) throw new Error("BATCH_CANARY_BUDGET_INSUFFICIENT");
  return {allowedQueueIds: ids, maxApprovedItems: rows.length};
}

module.exports = {PROJECT_ID, MAX_CANARY_ITEMS, MAX_CANARY_BUDGET_EUR, validateBatchActivation};
