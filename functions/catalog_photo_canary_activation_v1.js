"use strict";

// The Firestore document is deliberately not sufficient to activate paid work.
// Both code-owned capabilities must be changed in a separately reviewed future
// deployment, then a server-only control document can define the short-lived
// rollout and allowlist.
const ACTIVATION_PATH = "catalogPhotoCanaryControl/current";

function offConfig() {
  return {queueEnabled: false, providerReady: false};
}

function validControl(data) {
  if (!data || data.mode !== "CANARY") return null;
  return {
    mode: "CANARY",
    queueEnabled: data.queueEnabled === true,
    providerReady: data.providerReady === true,
    dispatchPaused: data.dispatchPaused === true,
    rolloutId: typeof data.rolloutId === "string" ? data.rolloutId : null,
    expiresAtMs: Number(data.expiresAtMs),
    maxApprovedItems: Number(data.maxApprovedItems),
    allowedQueueIds: Array.isArray(data.allowedQueueIds) ? data.allowedQueueIds : [],
  };
}

function createCanaryConfigProvider({db, codeCanaryCapability = false, codeProviderBinding = false, providerConfig = {}, budgetId = "current"}) {
  if (!db) throw new Error("CANARY_CONFIG_DB_REQUIRED");
  return async () => {
    // Neither an environment value nor a Firestore document can bypass these
    // two code-owned deployment factors.
    if (codeCanaryCapability !== true || codeProviderBinding !== true) return offConfig();
    const [controlSnap, budgetSnap] = await Promise.all([
      db.doc(ACTIVATION_PATH).get(),
      db.collection("catalogPhotoBudgets").doc(budgetId).get(),
    ]);
    const activation = validControl(controlSnap.exists ? controlSnap.data() : null);
    if (!activation) return offConfig();
    const budget = budgetSnap.exists ? budgetSnap.data() : {};
    return {...providerConfig, queueEnabled: true, providerReady: true, activation, budget};
  };
}

module.exports = {ACTIVATION_PATH, offConfig, validControl, createCanaryConfigProvider};
