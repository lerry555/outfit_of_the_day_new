"use strict";

const {ACTIVATION_PATH} = require("./catalog_photo_canary_activation_v1");

function validateCanaryActivation({projectId, rolloutId, expiresAtMs, budgetEur, pricing, selection, confirmProject, confirmRollout, confirmBudget}) {
  if (projectId !== "outfitoftheday-4d401" || confirmProject !== projectId || confirmRollout !== rolloutId || confirmBudget !== String(budgetEur)) throw new Error("CANARY_ACTIVATION_EXPLICIT_CONFIRMATION_REQUIRED");
  if (!rolloutId || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) throw new Error("CANARY_ACTIVATION_EXPIRY_INVALID");
  if (!Number.isFinite(budgetEur) || budgetEur <= 0 || budgetEur > 0.5) throw new Error("CANARY_ACTIVATION_BUDGET_INVALID");
  if (!pricing || pricing.status !== "VERIFIED_BLOCKING_UNTIL_EXPLICIT_LIVE_APPROVAL" || !pricing.expiresAt || Date.parse(pricing.expiresAt) <= Date.now()) throw new Error("CANARY_ACTIVATION_PRICING_INVALID");
  const rows = selection?.selection;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 5) throw new Error("CANARY_ACTIVATION_SELECTION_INVALID");
  const ids = rows.map(row => row.queueId);
  if (new Set(ids).size !== ids.length || ids.some(id => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id))) throw new Error("CANARY_ACTIVATION_ALLOWLIST_INVALID");
  return ids;
}

async function createCanaryControl({db, projectId, rolloutId, expiresAtMs, budgetEur, pricing, selection, confirmProject, confirmRollout, confirmBudget}) {
  const allowedQueueIds = validateCanaryActivation({projectId, rolloutId, expiresAtMs, budgetEur, pricing, selection, confirmProject, confirmRollout, confirmBudget});
  await db.runTransaction(async tx => {
    const [control, operations, budget] = await Promise.all([
      tx.get(db.doc(ACTIVATION_PATH)), tx.get(db.doc("catalogPhotoOperations/global")), tx.get(db.doc("catalogPhotoBudgets/current")),
    ]);
    if (control.exists || operations.exists || budget.exists) throw new Error("CANARY_ACTIVATION_CONTROL_PLANE_NOT_EMPTY");
    const now = Date.now();
    tx.create(db.doc(ACTIVATION_PATH), {mode:"CANARY", queueEnabled:true, providerReady:true, dispatchPaused:false, rolloutId, expiresAtMs, maxApprovedItems:allowedQueueIds.length, allowedQueueIds, createdAtMs:now});
    tx.create(db.doc("catalogPhotoOperations/global"), {enabled:true, providerReady:true, killSwitch:false, activeLeases:0, maxConcurrentGenerations:2, rolloutId, updatedAtMs:now});
    tx.create(db.doc("catalogPhotoBudgets/current"), {approved:true, pricingVerified:true, expiresAtMs, maxEstimatedEur:budgetEur, reservedEstimatedEur:0, committedEstimatedEur:0, rolloutId, pricingVersion:pricing.version, updatedAtMs:now});
  });
  return {kind:"CANARY_CONTROL_CREATED", allowedQueueIds};
}

module.exports = {validateCanaryActivation, createCanaryControl};
