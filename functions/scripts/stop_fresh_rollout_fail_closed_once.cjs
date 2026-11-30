"use strict";
// One-shot safety cleanup for the exact stopped rollout.  It never changes
// photos, jobs, sources, costs already committed, or the batch manifest.
const admin = require("firebase-admin");
if (!admin.apps.length) admin.initializeApp({projectId: "outfitoftheday-4d401"});
const db = admin.firestore();
const ROLLOUT = "fresh-regen-dcbd32d9-cbb5-40d4-8e7c-0bfa904acce4";

async function main() {
  const result = await db.runTransaction(async (tx) => {
    const batchRef = db.doc(`catalogPhotoLoadBatches/${ROLLOUT}`);
    const controlRef = db.doc("catalogPhotoCanaryControl/current");
    const operationsRef = db.doc("catalogPhotoOperations/global");
    const budgetRef = db.doc("catalogPhotoBudgets/current");
    const [batchSnap, controlSnap, operationsSnap, budgetSnap] = await Promise.all([
      tx.get(batchRef), tx.get(controlRef), tx.get(operationsRef), tx.get(budgetRef),
    ]);
    const batch = batchSnap.data() || {};
    const control = controlSnap.data() || {};
    const operations = operationsSnap.data() || {};
    const budget = budgetSnap.data() || {};
    if (!batchSnap.exists || batch.status !== "STOPPED" || batch.rolloutId !== ROLLOUT ||
      control.rolloutId !== ROLLOUT || operations.rolloutId !== ROLLOUT ||
      Number(operations.activeLeases || 0) !== 0 || Number(budget.reservedEstimatedEur || 0) !== 0) {
      throw new Error("FRESH_STOP_CLEANUP_PRECONDITION_FAILED");
    }
    const atMs = Date.now();
    tx.update(controlRef, {
      queueEnabled: false, providerReady: false, dispatchPaused: true,
      allowedQueueIds: [], promptAuditEnabled: false, promptAuditAllowedQueueIds: [],
      stopReason: "fresh_scheduler_overlap_fail_closed", stoppedAtMs: atMs, updatedAtMs: atMs,
    });
    tx.set(operationsRef, {
      enabled: false, providerReady: false, killSwitch: true, rolloutId: null, updatedAtMs: atMs,
    }, {merge: true});
    tx.set(budgetRef, {
      approved: false, pricingVerified: false, rolloutId: null, updatedAtMs: atMs,
      // committedEstimatedEur remains untouched; it is accounting evidence.
    }, {merge: true});
    tx.update(batchRef, {failClosedAtMs: atMs, failClosedReason: "fresh_scheduler_overlap", audit: admin.firestore.FieldValue.arrayUnion({event: "FRESH_ROLLOUT_FAIL_CLOSED", atMs, reason: "scheduler_overlap"})});
    return {kind: "FRESH_ROLLOUT_FAIL_CLOSED", rolloutId: ROLLOUT};
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
main().then(() => process.exit(0)).catch((error) => { process.stderr.write(`${error.stack || error}\n`); process.exit(1); });
