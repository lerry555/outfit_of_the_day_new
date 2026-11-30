"use strict";

// One-shot server-only repair for the authorized rollout.  This is deliberately
// not a generic batch mutator: it refuses every state except the untouched,
// exact rollout that was activated without the scheduler's required maxItems
// scope field.
const admin = require("firebase-admin");
if (!admin.apps.length) admin.initializeApp({projectId: "outfitoftheday-4d401"});
const db = admin.firestore();
const ROLLOUT = "fresh-regen-dcbd32d9-cbb5-40d4-8e7c-0bfa904acce4";
const COUNT = 46;

async function main() {
  const result = await db.runTransaction(async (tx) => {
    const batchRef = db.doc(`catalogPhotoLoadBatches/${ROLLOUT}`);
    const controlRef = db.doc("catalogPhotoCanaryControl/current");
    const queues = db.collection("catalogPhotoQueue")
      .where("freshRegeneration.freshRolloutId", "==", ROLLOUT).limit(1);
    const [batchSnap, controlSnap, queueSnap] = await Promise.all([
      tx.get(batchRef), tx.get(controlRef), tx.get(queues),
    ]);
    const batch = batchSnap.data() || {};
    const control = controlSnap.data() || {};
    const rows = Array.isArray(batch.items) ? batch.items : [];
    const untouched = batchSnap.exists &&
      batch.kind === "FRESH_REGENERATION_V1" && batch.status === "ACTIVE" &&
      batch.maxItems == null && rows.length === COUNT &&
      rows.every((row) => row.status === "PENDING" && typeof row.queueId === "string") &&
      queueSnap.empty &&
      control.mode === "LIMITED_LIVE" && control.rolloutId === ROLLOUT &&
      control.queueEnabled === true && control.providerReady === true &&
      control.dispatchPaused === false &&
      Array.isArray(control.allowedQueueIds) && control.allowedQueueIds.length === 0 &&
      Number(control.maxApprovedItems) === COUNT;
    if (!untouched) throw new Error("FRESH_SCHEDULER_CONTRACT_FIX_PRECONDITION_FAILED");
    const atMs = Date.now();
    tx.update(batchRef, {
      maxItems: COUNT,
      schedulerContract: {
        version: "fresh-scheduler-max-items-v1",
        fixedAtMs: atMs,
        reason: "activation_manifest_missing_required_derived_scope_bound",
      },
      audit: admin.firestore.FieldValue.arrayUnion({
        event: "FRESH_SCHEDULER_MAX_ITEMS_INITIALIZED", atMs, maxItems: COUNT,
      }),
    });
    return {kind: "FRESH_SCHEDULER_CONTRACT_FIXED", rolloutId: ROLLOUT, maxItems: COUNT};
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
main().then(() => process.exit(0)).catch((error) => {
  process.stderr.write(`${error.stack || error}\n`); process.exit(1);
});
