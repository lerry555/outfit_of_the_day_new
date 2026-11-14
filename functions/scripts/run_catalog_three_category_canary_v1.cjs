"use strict";

// Narrow production-admin command for exactly one bottom, footwear and
// outerwear candidate. It never reads the Gemini secret; only the deployed
// worker dispatches provider traffic after the explicit resume mode.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const admin = require("firebase-admin");
const {createFirestoreCatalogPhotoQueueStore} = require("../catalog_photo_queue_store_v1");
const {eligibleForQueue} = require("../catalog_photo_queue_v1");
const manifest = require("../catalog_photo_pricing_manifest_v1.json");

const PROJECT = "outfitoftheday-4d401";
const BUDGET_EUR = 0.30;
const FAMILIES = ["bottom", "footwear", "outerwear"];
const TTL_MS = 20 * 60 * 1000;
const args = process.argv.slice(2);
const arg = name => args.find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
const selectionPath = arg("--selection");
const execute = args.includes("--execute-approved-three-category-canary");
const resume = args.includes("--resume-approved-three-category-canary");
const stop = args.includes("--stop-approved-three-category-canary");
const repairExpiry = args.includes("--repair-prepared-three-category-canary-expiry");
if ([execute, resume, stop, repairExpiry].filter(Boolean).length > 1) throw new Error("THREE_CATEGORY_CANARY_MODE_CONFLICT");
if (!selectionPath) throw new Error("THREE_CATEGORY_CANARY_SELECTION_REQUIRED");
if (process.env.GCLOUD_PROJECT && process.env.GCLOUD_PROJECT !== PROJECT) throw new Error("PROJECT_MISMATCH");
if (!admin.apps.length) admin.initializeApp({projectId: PROJECT, storageBucket: `${PROJECT}.firebasestorage.app`});
const db = admin.firestore();
const bucket = admin.storage().bucket();
const fail = code => { throw new Error(code); };
const ms = value => {
  if (value?.toMillis) return value.toMillis();
  if (typeof value === "string") return Date.parse(value);
  return Number(value || 0);
};

function currentPricing(now) {
  if (manifest.status !== "VERIFIED_BLOCKING_UNTIL_EXPLICIT_LIVE_APPROVAL" || manifest.dispatchAllowed !== false) fail("PRICING_STATUS_INVALID");
  if (ms(manifest.expiresAt) <= now || ms(manifest.exchangeRate?.expiresAt) <= now) fail("PRICING_EXPIRED");
  if (!Number.isFinite(manifest.estimate?.conservativeEur) || manifest.estimate.conservativeEur * 3 > BUDGET_EUR) fail("CANARY_BUDGET_INSUFFICIENT");
}
function sourcePathValid(uid, pathValue) { return new RegExp(`^wardrobe/${uid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^/]+$`).test(String(pathValue || "")); }
function ready(item) { return item?.processing?.cutout === "done" && item?.processing?.product === "done"; }
async function hashStableSource(storagePath) {
  const file = bucket.file(storagePath);
  const [before] = await file.getMetadata();
  const generation = String(before.generation || "");
  if (!generation) fail("SOURCE_GENERATION_MISSING");
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => file.createReadStream().on("data", chunk => hash.update(chunk)).on("error", reject).on("end", resolve));
  const [after] = await file.getMetadata();
  if (String(after.generation || "") !== generation) fail("SOURCE_GENERATION_CHANGED");
  return {generation, sourceSha256: hash.digest("hex")};
}
function privateSelection() {
  const input = JSON.parse(fs.readFileSync(path.resolve(selectionPath), "utf8"));
  const selected = input.selection?.filter(row => FAMILIES.includes(row.canonicalFamily));
  if (!Array.isArray(selected) || selected.length !== 3 || new Set(selected.map(row => row.canonicalFamily)).size !== 3) fail("THREE_CATEGORY_SELECTION_INVALID");
  return selected.sort((a, b) => FAMILIES.indexOf(a.canonicalFamily) - FAMILIES.indexOf(b.canonicalFamily));
}
async function revalidate(rows, {allowExistingFreshQueue = false} = {}) {
  const checked = [];
  for (const row of rows) {
    const itemSnap = await db.doc(`users/${row.uid}/wardrobe/${row.itemId}`).get();
    if (!itemSnap.exists) fail("CANARY_ITEM_MISSING");
    const item = {...itemSnap.data(), id: itemSnap.id, uid: row.uid};
    if (!ready(item) || item.catalogPhoto?.state === "APPROVED" || !sourcePathValid(item.uid, item.storagePath)) fail("CANARY_ITEM_NOT_ELIGIBLE");
    const source = await hashStableSource(item.storagePath);
    if (source.generation !== String(row.storageGeneration || "") || source.sourceSha256 !== row.sourceSha256) fail("CANARY_SOURCE_REVALIDATION_FAILED");
    const eligible = eligibleForQueue({item, sourceSha256: source.sourceSha256});
    if (!eligible.ok || eligible.queueId !== row.queueId) fail("CANARY_QUEUE_ID_REVALIDATION_FAILED");
    const queue = await db.doc(`catalogPhotoQueue/${row.queueId}`).get();
    if (queue.exists) {
      const queued = queue.data() || {};
      const fresh = queued.state === "PENDING" &&
        Number(queued.generationCalls || 0) === 0 &&
        Number(queued.validationCalls || 0) === 0 &&
        !queued.dispatchIntent;
      if (!allowExistingFreshQueue || !fresh) fail("CANARY_QUEUE_ALREADY_EXISTS");
    }
    checked.push({item, ...source, queueId: row.queueId, family: row.canonicalFamily});
  }
  return checked;
}
async function stopped() {
  const [control, operations, budget] = await Promise.all([db.doc("catalogPhotoCanaryControl/current").get(), db.doc("catalogPhotoOperations/global").get(), db.doc("catalogPhotoBudgets/current").get()]);
  const o = operations.data() || {}, b = budget.data() || {};
  if (o.enabled !== false || o.killSwitch !== true || Number(o.activeLeases || 0) !== 0 || Number(b.reservedEstimatedEur || 0) !== 0) fail("CANARY_NOT_SAFELY_STOPPED");
  return {control, operations, budget};
}
function publicResult(kind, rolloutId, rows) { console.log(JSON.stringify({kind, rolloutId, categories: rows.map(row => row.family || row.canonicalFamily), itemCount: rows.length, budgetEur: BUDGET_EUR, sourceGenerationAndHashVerified: true}, null, 2)); }
async function main() {
  const now = Date.now(); currentPricing(now);
  const rows = privateSelection();
  if (stop) {
    const [control, operations, budget] = await Promise.all([db.doc("catalogPhotoCanaryControl/current").get(), db.doc("catalogPhotoOperations/global").get(), db.doc("catalogPhotoBudgets/current").get()]);
    if (!control.exists || !operations.exists || Number(operations.data()?.activeLeases || 0) !== 0 || Number(budget.data()?.reservedEstimatedEur || 0) !== 0) fail("CANARY_STOP_ACTIVE_WORK_PRESENT");
    await db.runTransaction(async tx => { tx.update(control.ref, {dispatchPaused:true, stoppedAt:admin.firestore.FieldValue.serverTimestamp()}); tx.update(operations.ref, {enabled:false, killSwitch:true, stoppedAt:admin.firestore.FieldValue.serverTimestamp()}); });
    publicResult("THREE_CATEGORY_CANARY_STOPPED", control.data().rolloutId, rows); return;
  }
  const verified = await revalidate(rows, {allowExistingFreshQueue: resume || repairExpiry});
  if (!execute && !resume && !repairExpiry) { publicResult("THREE_CATEGORY_CANARY_DRY_RUN", "pending-approved-rollout", verified); return; }
  if (repairExpiry) {
    const {control, operations, budget} = await stopped(); const c = control.data() || {}, b = budget.data() || {};
    if (!control.exists || c.mode !== "CANARY" || c.dispatchPaused !== true || c.maxApprovedItems !== 3 || b.rolloutBudgetEur !== BUDGET_EUR || !Array.isArray(c.allowedQueueIds) || c.allowedQueueIds.length !== 3 || !verified.every(row => c.allowedQueueIds.includes(row.queueId))) fail("CANARY_EXPIRY_REPAIR_SCOPE_INVALID");
    for (const row of verified) { const queue = await db.doc(`catalogPhotoQueue/${row.queueId}`).get(); const q = queue.data() || {}; if (!queue.exists || q.state !== "PENDING" || Number(q.generationCalls || 0) || Number(q.validationCalls || 0) || q.dispatchIntent) fail("CANARY_EXPIRY_REPAIR_QUEUE_NOT_FRESH"); }
    const expiresAtMs = Math.min(now + TTL_MS, ms(manifest.expiresAt), ms(manifest.exchangeRate?.expiresAt));
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now) fail("CANARY_EXPIRY_REPAIR_INVALID");
    await db.runTransaction(async tx => { tx.update(control.ref, {expiresAtMs, expiryRepairedAt:admin.firestore.FieldValue.serverTimestamp(), expiryRepairReason:"STRING_MANIFEST_TIMESTAMP_PARSE"}); tx.update(budget.ref, {expiresAtMs, expiryRepairedAt:admin.firestore.FieldValue.serverTimestamp()}); });
    publicResult("THREE_CATEGORY_CANARY_EXPIRY_REPAIRED", c.rolloutId, verified); return;
  }
  if (resume) {
    const {control, operations, budget} = await stopped(); const c = control.data() || {}, b = budget.data() || {};
    if (!control.exists || c.mode !== "CANARY" || c.dispatchPaused !== true || ms(c.expiresAtMs) <= now || c.maxApprovedItems !== 3 || b.rolloutBudgetEur !== BUDGET_EUR || !Array.isArray(c.allowedQueueIds) || c.allowedQueueIds.length !== 3 || new Set(c.allowedQueueIds).size !== 3 || !verified.every(row => c.allowedQueueIds.includes(row.queueId))) fail("CANARY_RESUME_SCOPE_INVALID");
    for (const row of verified) { const queue = await db.doc(`catalogPhotoQueue/${row.queueId}`).get(); const q = queue.data() || {}; if (!queue.exists || q.state !== "PENDING" || Number(q.generationCalls || 0) || Number(q.validationCalls || 0) || q.dispatchIntent) fail("CANARY_RESUME_QUEUE_NOT_FRESH"); }
    await db.runTransaction(async tx => { tx.update(control.ref, {dispatchPaused:false, resumedAt:admin.firestore.FieldValue.serverTimestamp()}); tx.update(operations.ref, {enabled:true, killSwitch:false, resumedAt:admin.firestore.FieldValue.serverTimestamp()}); });
    publicResult("THREE_CATEGORY_CANARY_RESUMED", c.rolloutId, verified); return;
  }
  const state = await stopped(); const store = createFirestoreCatalogPhotoQueueStore({db});
  for (const row of verified) { const queued = await store.enqueue({item:row.item, sourceSha256:row.sourceSha256, manifestRequirement:{requireGhostMannequin:true,requestedPresentationType:"GHOST_MANNEQUIN"}, providerConfig:{generationModel:manifest.generationModel,validationModel:manifest.validationModel,imageSize:"1K",generationThinkingLevel:"minimal"}}); if (queued.kind !== "ENQUEUED" || queued.queueId !== row.queueId) fail("CANARY_ENQUEUE_FAILED"); }
  const rolloutId = `canary-three-category-${new Date(now).toISOString().replace(/[-:.TZ]/g, "").slice(0, 12)}`; const expiresAtMs = Math.min(now + TTL_MS, ms(manifest.expiresAt), ms(manifest.exchangeRate?.expiresAt));
  await db.runTransaction(async tx => { const controlRef=db.doc("catalogPhotoCanaryControl/current"), historyRef=db.doc(`catalogPhotoCanaryControlHistory/${rolloutId}`), operationsRef=db.doc("catalogPhotoOperations/global"), budgetRef=db.doc("catalogPhotoBudgets/current"); const [control,operations,budget]=await Promise.all([tx.get(controlRef),tx.get(operationsRef),tx.get(budgetRef)]); const o=operations.data()||{},b=budget.data()||{}; if (o.enabled!==false||o.killSwitch!==true||Number(o.activeLeases||0)!==0||Number(b.reservedEstimatedEur||0)!==0) fail("CANARY_STOP_STATE_CHANGED"); if (control.exists) tx.set(historyRef,{...control.data(),archivedAt:admin.firestore.FieldValue.serverTimestamp(),archiveReason:"expired_rollout_replaced"}); tx.set(controlRef,{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:true,rolloutId,expiresAtMs,maxApprovedItems:3,allowedQueueIds:verified.map(row=>row.queueId),pricingManifestVersion:manifest.version,preparedAt:admin.firestore.FieldValue.serverTimestamp()}); tx.set(operationsRef,{enabled:false,providerReady:true,killSwitch:true,activeLeases:0,maxConcurrentGenerations:2,rolloutId,updatedAtMs:now},{merge:true}); tx.set(budgetRef,{pricingVerified:true,expiresAtMs,rolloutBudgetEur:BUDGET_EUR,maxEstimatedEur:Number(b.committedEstimatedEur||0)+BUDGET_EUR,reservedEstimatedEur:0,rolloutId,updatedAtMs:now},{merge:true}); });
  publicResult("THREE_CATEGORY_CANARY_PREPARED", rolloutId, verified);
}
main().catch(error => { console.error(error.message || String(error)); process.exit(1); });
