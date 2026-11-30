"use strict";

// One-shot recovery for the explicitly authorized Fresh rollout after the
// scheduler lease deployment.  This script never creates queue jobs or sends
// provider requests.  The deployed scheduler remains the sole ingress path.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const admin = require("firebase-admin");

const PROJECT = "outfitoftheday-4d401";
const OWNER = "ZYag22IU3sbQOQEa9kTAbkaeSqb2";
const ROLLOUT = "fresh-regen-dcbd32d9-cbb5-40d4-8e7c-0bfa904acce4";
const EXPECTED_ITEMS = 46;
const PREFLIGHT = path.resolve(__dirname, "../../.local_fresh_recovery_preflight_20261123.json");
const pricing = require("../catalog_photo_pricing_manifest_v1.json");
if (!admin.apps.length) admin.initializeApp({projectId: PROJECT});
const db = admin.firestore();

function fail(code) { throw new Error(code); }
function sha(value) { return crypto.createHash("sha256").update(value).digest("hex"); }

async function main() {
  const preflight = JSON.parse(fs.readFileSync(PREFLIGHT, "utf8"));
  if (preflight.projectId !== PROJECT || preflight.ownerUid !== OWNER || preflight.eligibleNow !== EXPECTED_ITEMS) fail("FRESH_RECOVERY_PREFLIGHT_SCOPE_INVALID");
  const evidence = new Map(preflight.rows.filter(row => row.eligibleNow).map(row => [row.itemId, row]));
  if (evidence.size !== EXPECTED_ITEMS || Date.parse(pricing.expiresAt) <= Date.now()) fail("FRESH_RECOVERY_PRICING_OR_EVIDENCE_INVALID");

  const result = await db.runTransaction(async tx => {
    const batchRef = db.doc(`catalogPhotoLoadBatches/${ROLLOUT}`);
    const controlRef = db.doc("catalogPhotoCanaryControl/current");
    const operationsRef = db.doc("catalogPhotoOperations/global");
    const budgetRef = db.doc("catalogPhotoBudgets/current");
    const leaseRef = db.doc(`catalogPhotoLoadBatchSchedulerLeases/${ROLLOUT}`);
    const [batchSnap, controlSnap, operationsSnap, budgetSnap, leaseSnap] = await Promise.all([
      tx.get(batchRef), tx.get(controlRef), tx.get(operationsRef), tx.get(budgetRef), tx.get(leaseRef),
    ]);
    const batch = batchSnap.data() || {}, control = controlSnap.data() || {};
    const operations = operationsSnap.data() || {}, budget = budgetSnap.data() || {}, lease = leaseSnap.data() || {};
    const rows = Array.isArray(batch.items) ? batch.items : [];
    if (!batchSnap.exists || batch.kind !== "FRESH_REGENERATION_V1" || batch.rolloutId !== ROLLOUT ||
      batch.ownerUid !== OWNER || batch.status !== "STOPPED" || batch.stopReason !== "LOAD_BATCH_CONTROL_INVALID" ||
      Number(batch.maxItems) !== EXPECTED_ITEMS || rows.length !== EXPECTED_ITEMS ||
      control.rolloutId !== ROLLOUT || control.queueEnabled !== false || control.providerReady !== false || control.dispatchPaused !== true ||
      operations.enabled !== false || operations.providerReady !== false || operations.killSwitch !== true || Number(operations.activeLeases || 0) !== 0 ||
      budget.approved !== false || Number(budget.reservedEstimatedEur || 0) !== 0 ||
      Number(lease.expiresAtMs || 0) > Date.now()) fail("FRESH_RECOVERY_CONTROL_PRECONDITION_FAILED");
    const queueIds = [];
    let approved = 0;
    for (const row of rows) {
      const current = evidence.get(row.itemId);
      if (!current || current.storagePath !== row.sourceStoragePath || String(current.sourceGeneration) !== String(row.sourceGeneration) || current.sourceSha256 !== row.sourceSha256 || !current.catalogPhotoRevisionTokenPresent) fail(`FRESH_RECOVERY_STALE_SOURCE:${row.itemId}`);
      if (row.status === "ENQUEUED") approved += 1;
      else if (row.status !== "PENDING") fail(`FRESH_RECOVERY_ROW_STATE_INVALID:${row.itemId}`);
      queueIds.push(row.queueId);
    }
    if (approved !== 1 || new Set(queueIds).size !== EXPECTED_ITEMS || !queueIds.every(id => /^[a-f0-9]{64}$/.test(id))) fail("FRESH_RECOVERY_QUEUE_SCOPE_INVALID");
    const queueSnaps = await Promise.all(queueIds.map(queueId => tx.get(db.doc(`catalogPhotoQueue/${queueId}`))));
    for (let index=0; index<rows.length; index += 1) {
      const row=rows[index], queue=queueSnaps[index].data();
      if (row.status === "ENQUEUED" && (!queueSnaps[index].exists || queue?.state !== "APPROVED" || Number(queue?.generationCalls || 0) !== 1 || Number(queue?.validationCalls || 0) !== 1)) fail("FRESH_RECOVERY_APPROVED_ROW_PROOF_INVALID");
      if (row.status === "PENDING" && queueSnaps[index].exists && (queue?.state !== "PENDING" || Number(queue?.generationCalls || 0) !== 0 || Number(queue?.validationCalls || 0) !== 0)) fail(`FRESH_RECOVERY_PENDING_QUEUE_NOT_CLEAN:${row.itemId}`);
    }
    const atMs = Date.now();
    tx.update(batchRef, {
      status: "ACTIVE", stopReason: null, stoppedAtMs: null, resumedAtMs: atMs,
      recovery: {kind:"SCHEDULER_LEASE_RECOVERY_V1", atMs, remainingItems: EXPECTED_ITEMS - approved},
      audit: admin.firestore.FieldValue.arrayUnion({event:"FRESH_ROLLOUT_RESUMED_AFTER_SCHEDULER_LEASE_FIX",atMs,remainingItems:EXPECTED_ITEMS-approved}),
    });
    tx.set(controlRef, {
      mode:"LIMITED_LIVE", queueEnabled:true, providerReady:true, dispatchPaused:false,
      rolloutId:ROLLOUT, expiresAtMs:Number(batch.expiresAtMs), maxApprovedItems:EXPECTED_ITEMS,
      allowedQueueIds:[], validationPolicyVersion:"carbon-v3.2", freshRegeneration:true,
      preparedAllowlistDigest:sha(JSON.stringify(queueIds)), updatedAtMs:atMs,
    }, {merge:true});
    tx.set(operationsRef, {enabled:true,providerReady:true,killSwitch:false,activeLeases:0,maxConcurrentGenerations:5,maxConcurrentProviderDispatches:5,rolloutId:ROLLOUT,updatedAtMs:atMs}, {merge:true});
    tx.set(budgetRef, {approved:true,pricingVerified:true,expiresAtMs:Number(batch.expiresAtMs),maxEstimatedEur:100,reservedEstimatedEur:0,committedEstimatedEur:Number(budget.committedEstimatedEur || 0),rolloutId:ROLLOUT,pricingVersion:pricing.version,notGuaranteedBillingCap:true,updatedAtMs:atMs}, {merge:true});
    return {kind:"FRESH_ROLLOUT_RECOVERED",rolloutId:ROLLOUT,remainingItems:EXPECTED_ITEMS-approved,approvedItems:approved,committedEstimatedEur:Number(budget.committedEstimatedEur || 0)};
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
main().then(() => process.exit(0)).catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exit(1); });
