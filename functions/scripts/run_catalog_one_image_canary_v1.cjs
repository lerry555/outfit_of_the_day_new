"use strict";

// Production-admin command for one explicitly approved CANARY image.
// It never reads GEMINI_API_KEY and only writes controls/queue records after
// the explicit execute flag. The worker remains responsible for every paid
// request, its dispatch intent, fencing and no-retry policy.
const admin = require("firebase-admin");
const crypto = require("crypto");
const {createFirestoreCatalogPhotoQueueStore} = require("../catalog_photo_queue_store_v1");
const {eligibleForQueue} = require("../catalog_photo_queue_v1");
const manifest = require("../catalog_photo_pricing_manifest_v1.json");

const PROJECT = "outfitoftheday-4d401";
const MAX_NEW_EUR = 0.15;
const ROLLOUT_TTL_MS = 15 * 60 * 1000;
const isExecute = process.argv.includes("--execute-approved-one-image-canary");
const isResume = process.argv.includes("--resume-approved-one-image-canary");
if (isExecute && isResume) throw new Error("ONE_IMAGE_CANARY_MODE_CONFLICT");

if (!admin.apps.length) admin.initializeApp({projectId: PROJECT, storageBucket: `${PROJECT}.firebasestorage.app`});
const db = admin.firestore();
const bucket = admin.storage().bucket();

function fail(code) { throw new Error(code); }
function timestampMs(value) {
  if (value?.toMillis) return value.toMillis();
  if (typeof value === "string") return Date.parse(value);
  return Number(value || 0);
}
function ready(item) { return item?.processing?.cutout === "done" && item?.processing?.product === "done"; }
function originalPath(uid, path) { return new RegExp(`^wardrobe/${uid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^/]+$`).test(String(path || "")); }
function safeKey(item) { return crypto.createHash("sha256").update(`${item.uid}\n${item.id}\n${item.storagePath}`).digest("hex"); }
async function bytesAndStableGeneration(path) {
  const file = bucket.file(path);
  const [before] = await file.getMetadata();
  const generation = String(before.generation || "");
  if (!generation) fail("SOURCE_GENERATION_MISSING");
  const hash = crypto.createHash("sha256");
  // A post-read generation check makes this read-only audit fail closed when
  // the object changes while it is being hashed. No object metadata is edited.
  await new Promise((resolve, reject) => file.createReadStream().on("data", chunk => hash.update(chunk)).on("error", reject).on("end", resolve));
  const [after] = await file.getMetadata();
  if (String(after.generation || "") !== generation) fail("SOURCE_GENERATION_CHANGED");
  return {generation, sourceSha256: hash.digest("hex")};
}
async function findCandidate() {
  const [wardrobe, queues] = await Promise.all([db.collectionGroup("wardrobe").get(), db.collection("catalogPhotoQueue").get()]);
  const occupied = new Set(queues.docs.map(doc => {
    const q = doc.data() || {};
    return `${q.uid}\n${q.itemId}\n${q.sourceStoragePath}`;
  }));
  const candidates = wardrobe.docs.map(doc => {
    const data = doc.data() || {}, uid = doc.ref.parent.parent?.id;
    return {...data, id: data.id || doc.id, uid};
  }).filter(item => item.uid && !item.catalogPhoto?.state?.includes("APPROVED") && ready(item) && originalPath(item.uid, item.storagePath) && !occupied.has(`${item.uid}\n${item.id}\n${item.storagePath}`));
  if (!candidates.length) fail("NO_SAFE_ONE_IMAGE_CANDIDATE");
  candidates.sort((a, b) => safeKey(a).localeCompare(safeKey(b)));
  const item = candidates[0];
  return {...item, ...(await bytesAndStableGeneration(item.storagePath))};
}

// If a previous invocation was interrupted after the idempotent enqueue but
// before it wrote the paused rollout control, it may resume *only* that one
// demonstrably fresh, undispatched PENDING queue record. This avoids creating
// another source-version identity and never accepts a record with any
// dispatch/lease/candidate evidence.
async function findSingleFreshPreparedQueue() {
  const pending = await db.collection("catalogPhotoQueue").where("state", "==", "PENDING").get();
  if (pending.empty) return null;
  if (pending.size !== 1) fail("ONE_IMAGE_PENDING_QUEUE_AMBIGUOUS");
  const queue = pending.docs[0].data() || {};
  if (Number(queue.generationCalls || 0) !== 0 || Number(queue.validationCalls || 0) !== 0 || queue.dispatchIntent || queue.leaseToken || queue.candidate) fail("ONE_IMAGE_PENDING_QUEUE_NOT_FRESH");
  const itemSnap = await db.doc(`users/${queue.uid}/wardrobe/${queue.itemId}`).get();
  if (!itemSnap.exists) fail("ONE_IMAGE_PENDING_ITEM_MISSING");
  const item = {...itemSnap.data(), id: itemSnap.id, uid: queue.uid};
  if (!ready(item) || item.storagePath !== queue.sourceStoragePath || !originalPath(item.uid, item.storagePath)) fail("ONE_IMAGE_PENDING_IDENTITY_INVALID");
  const verified = await bytesAndStableGeneration(item.storagePath);
  if (verified.sourceSha256 !== queue.sourceSha256) fail("ONE_IMAGE_PENDING_SOURCE_HASH_CHANGED");
  const eligible = eligibleForQueue({item, sourceSha256: verified.sourceSha256});
  if (!eligible.ok || eligible.queueId !== queue.queueId) fail("ONE_IMAGE_PENDING_QUEUE_ID_INVALID");
  return {item: {...item, ...verified}, queueId: queue.queueId};
}
function requireCurrentManifest() {
  const now = Date.now();
  if (manifest.status !== "VERIFIED_BLOCKING_UNTIL_EXPLICIT_LIVE_APPROVAL" || manifest.dispatchAllowed !== false) fail("PRICING_MANIFEST_STATUS_INVALID");
  if (timestampMs(manifest.expiresAt) <= now || timestampMs(manifest.exchangeRate?.expiresAt) <= now) fail("PRICING_MANIFEST_EXPIRED");
  if (!Number.isFinite(manifest.estimate?.conservativeEur) || manifest.estimate.conservativeEur > MAX_NEW_EUR) fail("ONE_IMAGE_BUDGET_INSUFFICIENT");
  return now;
}
async function verifyStopped(now) {
  const [control, operations, budget] = await Promise.all([
    db.doc("catalogPhotoCanaryControl/current").get(), db.doc("catalogPhotoOperations/global").get(), db.doc("catalogPhotoBudgets/current").get(),
  ]);
  const c = control.data() || {}, o = operations.data() || {}, b = budget.data() || {};
  if (c.dispatchPaused !== true || o.enabled !== false || o.killSwitch !== true || Number(o.activeLeases || 0) !== 0) fail("CANARY_NOT_SAFELY_STOPPED");
  if (Number(b.reservedEstimatedEur || 0) !== 0) fail("BUDGET_RESERVATION_NOT_ZERO");
  return {control: c, operations: o, budget: b, now};
}
function publicPlan({item, queueId, rolloutId, expiresAtMs}) {
  return {mode: isResume ? "RESUME" : isExecute ? "EXECUTE_PAUSED" : "DRY_RUN", rolloutId, expiresAtMs, queueIdPresent: !!queueId, sourceGenerationVerified: !!item.generation, sourceHashVerified: /^[a-f0-9]{64}$/.test(item.sourceSha256), requestedNewBudgetEur: MAX_NEW_EUR, conservativeEstimateEur: manifest.estimate.conservativeEur, itemCategory: item.category || item.canonicalFamily || "UNSPECIFIED"};
}
async function main() {
  if (process.env.GCLOUD_PROJECT && process.env.GCLOUD_PROJECT !== PROJECT) fail("PROJECT_MISMATCH");
  const now = requireCurrentManifest();
  const stopped = await verifyStopped(now);
  if (isResume) {
    const c = stopped.control, o = stopped.operations, b = stopped.budget;
    if (!c.rolloutId || !Array.isArray(c.allowedQueueIds) || c.allowedQueueIds.length !== 1 || timestampMs(c.expiresAtMs) <= now) fail("ONE_IMAGE_ROLLOUT_NOT_RESUMABLE");
    const queue = await db.doc(`catalogPhotoQueue/${c.allowedQueueIds[0]}`).get();
    if (!queue.exists || queue.data().state !== "PENDING" || Number(queue.data().generationCalls || 0) !== 0 || Number(queue.data().validationCalls || 0) !== 0) fail("ONE_IMAGE_QUEUE_NOT_FRESH_PENDING");
    if (Number(b.rolloutBudgetEur || 0) !== MAX_NEW_EUR) fail("ONE_IMAGE_BUDGET_SCOPE_MISMATCH");
    await db.runTransaction(async tx => {
      tx.update(db.doc("catalogPhotoCanaryControl/current"), {dispatchPaused: false, resumedAt: admin.firestore.FieldValue.serverTimestamp()});
      tx.update(db.doc("catalogPhotoOperations/global"), {enabled: true, killSwitch: false, resumedAt: admin.firestore.FieldValue.serverTimestamp()});
    });
    console.log(JSON.stringify({kind: "ONE_IMAGE_CANARY_RESUMED", rolloutId: c.rolloutId, allowedItems: 1}, null, 2));
    return;
  }
  const prepared = await findSingleFreshPreparedQueue();
  const item = prepared?.item || await findCandidate();
  const queueStore = createFirestoreCatalogPhotoQueueStore({db});
  if (!isExecute) {
    // Use the same pure eligibility/ID policy as the store, without writing.
    const eligible = eligibleForQueue({item, sourceSha256: item.sourceSha256});
    if (!eligible.ok) fail(`ONE_IMAGE_DRY_RUN_${eligible.code}`);
    console.log(JSON.stringify(publicPlan({item, queueId: eligible.queueId, rolloutId: "pending-approved-rollout", expiresAtMs: now + ROLLOUT_TTL_MS}), null, 2));
    return;
  }
  const queued = prepared
    ? {kind: "ENQUEUED", queueId: prepared.queueId, recoveredPreparedQueue: true}
    : await queueStore.enqueue({item, sourceSha256: item.sourceSha256, manifestRequirement: {requireGhostMannequin: true, requestedPresentationType: "GHOST_MANNEQUIN"}, providerConfig: {generationModel: manifest.generationModel, validationModel: manifest.validationModel, imageSize: "1K", generationThinkingLevel: "minimal"}});
  if (queued.kind !== "ENQUEUED") fail(`ONE_IMAGE_ENQUEUE_${queued.kind}`);
  const rolloutId = `canary-one-image-${new Date(now).toISOString().replace(/[-:.TZ]/g, "").slice(0, 12)}`;
  const expiresAtMs = Math.min(now + ROLLOUT_TTL_MS, timestampMs(manifest.expiresAt), timestampMs(manifest.exchangeRate.expiresAt));
  if (expiresAtMs <= now) fail("ONE_IMAGE_ROLLOUT_EXPIRED");
  await db.runTransaction(async tx => {
    const controlRef = db.doc("catalogPhotoCanaryControl/current"), historyRef = db.doc(`catalogPhotoCanaryControlHistory/${rolloutId}`), operationsRef = db.doc("catalogPhotoOperations/global"), budgetRef = db.doc("catalogPhotoBudgets/current");
    const [controlSnap, operationsSnap, budgetSnap, queueSnap] = await Promise.all([tx.get(controlRef), tx.get(operationsRef), tx.get(budgetRef), tx.get(db.doc(`catalogPhotoQueue/${queued.queueId}`))]);
    if (!queueSnap.exists || queueSnap.data().state !== "PENDING") fail("ONE_IMAGE_QUEUE_CHANGED");
    const previous = controlSnap.data() || {}, operations = operationsSnap.data() || {}, budget = budgetSnap.data() || {};
    if (previous.dispatchPaused !== true || operations.enabled !== false || operations.killSwitch !== true || Number(operations.activeLeases || 0) !== 0 || Number(budget.reservedEstimatedEur || 0) !== 0) fail("ONE_IMAGE_STOP_STATE_CHANGED");
    tx.set(historyRef, {...previous, archivedAt: admin.firestore.FieldValue.serverTimestamp(), archiveReason: "one_image_canary_prepared"});
    tx.set(controlRef, {mode: "CANARY", rolloutId, queueEnabled: true, providerReady: true, dispatchPaused: true, allowedQueueIds: [queued.queueId], maxApprovedItems: 1, expiresAtMs, pricingManifestVersion: manifest.version, preparedAt: admin.firestore.FieldValue.serverTimestamp()}, {merge: false});
    tx.set(operationsRef, {enabled: false, killSwitch: true, activeLeases: 0, maxConcurrentGenerations: 2, updatedAtMs: now, rolloutId}, {merge: true});
    tx.set(budgetRef, {pricingVerified: true, expiresAtMs, rolloutBudgetEur: MAX_NEW_EUR, priorCommittedEstimatedEur: Number(budget.committedEstimatedEur || 0), maxEstimatedEur: Number(budget.committedEstimatedEur || 0) + MAX_NEW_EUR, reservedEstimatedEur: 0, rolloutId, updatedAtMs: now}, {merge: true});
  });
  console.log(JSON.stringify(publicPlan({item, queueId: queued.queueId, rolloutId, expiresAtMs}), null, 2));
}
main().catch(error => { console.error(error.message || String(error)); process.exit(1); });
