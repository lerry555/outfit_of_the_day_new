"use strict";

// Server-only, one-time migration helper for legacy wardrobe rows which
// predate catalog-photo compare-and-swap fencing.  It is deliberately not a
// queue ingress path and never creates a provider request.
const crypto = require("crypto");

function digest(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value || null)).digest("hex");
}

function currentRevision(item) {
  const value = Number(item?.catalogPhotoRevision);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function validToken(item) {
  return typeof item?.catalogPhotoRevisionToken === "string" && item.catalogPhotoRevisionToken.length >= 16;
}

function assertExpected(expected) {
  if (!expected || typeof expected.storagePath !== "string" || !expected.storagePath ||
      !/^[a-f0-9]{64}$/.test(expected.catalogPhotoDigest || "") ||
      !Number.isSafeInteger(Number(expected.catalogPhotoRevision))) {
    throw new Error("FRESH_FENCE_BOOTSTRAP_EXPECTED_STATE_INVALID");
  }
}

// A historical queue ID is accepted only when the queue itself proves it
// published this exact owner/item.  No legacy inference is permitted.
function provenHistoricalPublisher(queue, uid, itemId, queueId) {
  return queue && queue.queueId === queueId && queue.uid === uid && queue.itemId === itemId && queue.state === "APPROVED";
}

function buildFenceBootstrapPlan({uid, itemId, item, bootstrapId, expected}) {
  assertExpected(expected);
  if (!uid || !itemId || !bootstrapId) throw new Error("FRESH_FENCE_BOOTSTRAP_IDENTITY_INVALID");
  if (!item || item.storagePath !== expected.storagePath || digest(item.catalogPhoto) !== expected.catalogPhotoDigest || currentRevision(item) !== Number(expected.catalogPhotoRevision)) {
    return {kind: "FRESH_FENCE_BOOTSTRAP_STALE"};
  }
  if (validToken(item)) return {kind: "FRESH_FENCE_BOOTSTRAP_ALREADY_INITIALIZED", revision: currentRevision(item)};
  return {
    kind: "FRESH_FENCE_BOOTSTRAP_READY",
    uid, itemId, bootstrapId,
    storagePath: expected.storagePath,
    catalogPhotoDigest: expected.catalogPhotoDigest,
    revision: currentRevision(item),
  };
}

async function bootstrapCatalogPhotoFence({db, uid, itemId, bootstrapId, expected, historicalPublishedQueueId = null, clock = () => Date.now()}) {
  assertExpected(expected);
  if (!db || !uid || !itemId || !bootstrapId) throw new Error("FRESH_FENCE_BOOTSTRAP_IDENTITY_INVALID");
  const itemRef = db.collection("users").doc(uid).collection("wardrobe").doc(itemId);
  const auditRef = db.collection("catalogPhotoFenceBootstrapAudits").doc(`${bootstrapId}_${itemId}`);
  const queueRef = historicalPublishedQueueId ? db.collection("catalogPhotoQueue").doc(historicalPublishedQueueId) : null;
  return db.runTransaction(async tx => {
    const reads = [tx.get(itemRef), tx.get(auditRef)];
    if (queueRef) reads.push(tx.get(queueRef));
    const [itemSnap, auditSnap, queueSnap] = await Promise.all(reads);
    if (auditSnap.exists) {
      const audit = auditSnap.data();
      return {kind: "FRESH_FENCE_BOOTSTRAP_IDEMPOTENT", outcome: audit.outcome, revision: audit.revision ?? null};
    }
    if (!itemSnap.exists) return {kind: "FRESH_FENCE_BOOTSTRAP_ITEM_MISSING"};
    const item = itemSnap.data();
    const plan = buildFenceBootstrapPlan({uid, itemId, item, bootstrapId, expected});
    if (plan.kind === "FRESH_FENCE_BOOTSTRAP_ALREADY_INITIALIZED") {
      tx.create(auditRef, {kind: "FRESH_FENCE_BOOTSTRAP_V1", uid, itemId, bootstrapId, outcome: plan.kind, revision: plan.revision, atMs: clock()});
      return plan;
    }
    if (plan.kind !== "FRESH_FENCE_BOOTSTRAP_READY") return plan;
    if (item.publishedByQueueId && !historicalPublishedQueueId) return {kind: "FRESH_FENCE_BOOTSTRAP_UNPROVEN_EXISTING_PUBLISHER"};
    const proven = historicalPublishedQueueId && provenHistoricalPublisher(queueSnap?.data(), uid, itemId, historicalPublishedQueueId);
    if (historicalPublishedQueueId && !proven) return {kind: "FRESH_FENCE_BOOTSTRAP_HISTORICAL_PUBLISHER_UNPROVEN"};
    const token = crypto.randomUUID();
    const provenance = proven ? "HISTORICAL_QUEUE_PROVEN" : "LEGACY_UNPROVEN_QUEUE";
    tx.update(itemRef, {
      catalogPhotoRevision: plan.revision,
      catalogPhotoRevisionToken: token,
      publishedByQueueId: proven ? historicalPublishedQueueId : null,
    });
    tx.create(auditRef, {
      kind: "FRESH_FENCE_BOOTSTRAP_V1", uid, itemId, bootstrapId,
      outcome: "FRESH_FENCE_BOOTSTRAP_INITIALIZED", revision: plan.revision,
      tokenDigest: crypto.createHash("sha256").update(token).digest("hex"),
      publisherProvenance: provenance,
      historicalPublishedQueueId: proven ? historicalPublishedQueueId : null,
      expectedStoragePath: expected.storagePath,
      expectedCatalogPhotoDigest: expected.catalogPhotoDigest,
      atMs: clock(),
    });
    return {kind: "FRESH_FENCE_BOOTSTRAP_INITIALIZED", revision: plan.revision, publisherProvenance: provenance};
  });
}

module.exports = {digest, currentRevision, validToken, provenHistoricalPublisher, buildFenceBootstrapPlan, bootstrapCatalogPhotoFence};
