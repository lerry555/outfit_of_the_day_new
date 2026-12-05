"use strict";

// The Firestore document is deliberately not sufficient to activate paid work.
// Both code-owned capabilities must be changed in a separately reviewed future
// deployment, then a server-only control document can define the short-lived
// rollout and allowlist.
const ACTIVATION_PATH = "catalogPhotoCanaryControl/current";
const SUPPORTED_VALIDATION_POLICIES = new Set(["carbon-v2.9", "carbon-v3.0", "carbon-v3.1", "carbon-v3.2"]);

function offConfig() {
  return {queueEnabled: false, providerReady: false};
}

function validControl(data) {
  if (!data || !["CANARY", "LIMITED_LIVE", "APP_UPLOADS"].includes(data.mode)) return null;
  const validationPolicyVersion = data.validationPolicyVersion == null ? null : String(data.validationPolicyVersion);
  if (validationPolicyVersion !== null && !SUPPORTED_VALIDATION_POLICIES.has(validationPolicyVersion)) return null;
  return {
    mode: data.mode,
    queueEnabled: data.queueEnabled === true,
    providerReady: data.providerReady === true,
    dispatchPaused: data.dispatchPaused === true,
    rolloutId: typeof data.rolloutId === "string" ? data.rolloutId : null,
    expiresAtMs: Number(data.expiresAtMs),
    openedAtMs: Number(data.openedAtMs),
    maxApprovedItems: Number(data.maxApprovedItems),
    allowedQueueIds: Array.isArray(data.allowedQueueIds) ? data.allowedQueueIds : [],
    // Prompt text is high-fidelity diagnostic evidence.  It is never enabled
    // for ordinary traffic: both the explicit control flag and the immutable
    // queue-id allowlist are required before an issuer can opt a job in.
    promptAuditEnabled: data.promptAuditEnabled === true,
    promptAuditAllowedQueueIds: Array.isArray(data.promptAuditAllowedQueueIds) ? data.promptAuditAllowedQueueIds : [],
    // Recovery is independently opt-in and names the *terminal original*
    // queues. The recovery scheduler derives a fresh child identity; it never
    // treats an AMBIGUOUS request as retryable in place.
    timeoutRecoveryEnabled: data.timeoutRecoveryEnabled === true,
    timeoutRecoveryAllowedOriginalQueueIds: Array.isArray(data.timeoutRecoveryAllowedOriginalQueueIds) ? data.timeoutRecoveryAllowedOriginalQueueIds : [],
    timeoutRecoveryRepairEnabled: data.timeoutRecoveryRepairEnabled === true,
    validationPolicyVersion,
  };
}

function createCanaryConfigProvider({db, codeCanaryCapability = false, codeProviderBinding = false, appUploadReleaseReady = false, providerConfig = {}, budgetId = "current"}) {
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
    if (!activation || (activation.mode === "APP_UPLOADS" && (typeof appUploadReleaseReady === "function" ? appUploadReleaseReady() : appUploadReleaseReady) !== true)) return offConfig();
    const budget = budgetSnap.exists ? budgetSnap.data() : {};
    // Policy selection is captured by the issuer in every new immutable job.
    // It can only choose a version explicitly compiled into this deployment;
    // it cannot add an arbitrary model, prompt, or policy from Firestore.
    return {...providerConfig, ...(activation.validationPolicyVersion ? {validationPolicyVersion: activation.validationPolicyVersion} : {}), queueEnabled: true, providerReady: true, activation, budget};
  };
}

module.exports = {ACTIVATION_PATH, SUPPORTED_VALIDATION_POLICIES, offConfig, validControl, createCanaryConfigProvider};
