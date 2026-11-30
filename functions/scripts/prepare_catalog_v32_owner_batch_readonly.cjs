#!/usr/bin/env node
"use strict";

// Owner-scoped, read-only inventory.  It deliberately imports no write API and
// only writes a local manifest with exclusive-create semantics.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const admin = require("firebase-admin");
const manifest = require("../catalog_photo_pricing_manifest_v1.json");

const args = Object.fromEntries(process.argv.slice(2).map(arg => {
  const [key, value] = arg.replace(/^--/, "").split("=", 2);
  return [key, value === undefined ? true : value];
}));
if (!args.project || !args.owner || !args.out || args.write || args.enqueue || args.dispatch || args.activate) {
  throw new Error("OWNER_BATCH_READ_ONLY_ARGUMENTS_REQUIRED");
}
const storageBucket = args.bucket || `${args.project}.firebasestorage.app`;
const offset = Number(args.offset || 0);
const limit = args.limit == null ? Number.MAX_SAFE_INTEGER : Number(args.limit);
if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) throw new Error("OWNER_BATCH_PAGING_INVALID");
if (!admin.apps.length) admin.initializeApp({credential: admin.credential.applicationDefault(), projectId: args.project, storageBucket});

const sha256 = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const now = Date.now();
const state = value => String(value || "").toUpperCase();
const validApproved = item => item?.catalogPhoto?.state === "APPROVED" && item?.catalogPhoto?.displayEligible === true && typeof item?.catalogPhoto?.sourceSha256 === "string";
const pipelineReady = item => item?.processing?.cutout === "done" && item?.processing?.product === "done";
const relevantQueues = (queues, item) => queues.filter(queue => queue.itemId === item.id || queue.sourceStoragePath === item.storagePath);

async function sourceEvidence(bucket, storagePath) {
  if (typeof storagePath !== "string" || !storagePath.startsWith("wardrobe/")) return {ok: false, code: "SOURCE_PATH_INVALID"};
  const file = bucket.file(storagePath);
  const [exists] = await file.exists();
  if (!exists) return {ok: false, code: "SOURCE_MISSING"};
  const [metadata] = await file.getMetadata();
  const [bytes] = await file.download();
  return {ok: true, sha256: sha256(bytes), generation: String(metadata.generation || ""), size: Number(metadata.size || bytes.length), contentType: metadata.contentType || null};
}

(async () => {
  const db = admin.firestore();
  const bucket = admin.storage().bucket(storageBucket);
  const owner = String(args.owner);
  const [itemsSnapshot, queuesSnapshot] = await Promise.all([
    db.collection("users").doc(owner).collection("wardrobe").get(),
    db.collection("catalogPhotoQueue").where("uid", "==", owner).get(),
  ]);
  const queues = queuesSnapshot.docs.map(doc => ({queueId: doc.id, ...doc.data()}));
  const orderedDocs = [...itemsSnapshot.docs].sort((a, b) => a.id.localeCompare(b.id));
  const selectedDocs = orderedDocs.slice(offset, offset + limit);
  const rows = [];
  for (const doc of selectedDocs) {
    const item = {id: doc.id, ...doc.data()};
    const matchingQueues = relevantQueues(queues, item);
    const queueStates = [...new Set(matchingQueues.map(queue => state(queue.state)))].sort();
    const ambiguous = queueStates.includes("AMBIGUOUS");
    const pending = matchingQueues.some(queue => ["PENDING", "LEASED", "PROCESSING"].includes(state(queue.state)));
    const evidence = await sourceEvidence(bucket, item.storagePath);
    let exclusion = null;
    if (!pipelineReady(item)) exclusion = "PROCESSING_NOT_READY";
    else if (!evidence.ok) exclusion = evidence.code;
    else if (validApproved(item)) exclusion = "APPROVED_CATALOG_PRESENT";
    else if (ambiguous) exclusion = "HISTORICAL_AMBIGUOUS_EXCLUDED";
    else if (pending) exclusion = "ACTIVE_QUEUE_EXCLUDED";
    const eligible = exclusion === null;
    rows.push({
      itemId: item.id,
      sourceStoragePath: item.storagePath || null,
      canonicalType: item.canonicalType || null,
      canonicalFamily: item.canonicalFamily || null,
      processing: item.processing || null,
      catalogPhotoState: item.catalogPhoto?.state || null,
      catalogPhotoDisplayEligible: item.catalogPhoto?.displayEligible === true,
      source: evidence.ok ? evidence : {ok: false, code: evidence.code},
      queueStates,
      historicalQueueIds: matchingQueues.map(queue => queue.queueId),
      eligible,
      exclusion,
    });
  }
  rows.sort((a, b) => a.itemId.localeCompare(b.itemId));
  const eligible = rows.filter(row => row.eligible).map((row, index) => ({
    ...row,
    policyVersion: "carbon-v3.2",
    generationCallsMax: 1,
    validationCallsMax: 1,
    repairCallsMax: 0,
    scheduledArrivalOffsetSeconds: index * 60,
    idempotencyKey: sha256(`${owner}:${row.itemId}:${row.source.sha256}:carbon-v3.2`),
    publicationMode: "PUBLISH_ON_ACCEPT_PASS_PASS",
  }));
  const output = {
    kind: "CATALOG_V32_OWNER_BATCH_MANIFEST",
    mode: "READ_ONLY_PREAPPROVAL",
    generatedAt: new Date().toISOString(),
    projectId: args.project,
    storageBucket,
    ownerUid: owner,
    inventoryPaging: {offset, limit, totalItemsObserved: orderedDocs.length},
    pricingManifest: {version: manifest.version, expiresAt: manifest.expiresAt, conservativeEurPerJob: manifest.estimate.conservativeEur},
    limits: {arrivalIntervalSeconds: 60, maxConcurrentGenerations: 2, generationCallsMax: eligible.length, validationCallsMax: eligible.length, repairCallsMax: 0, providerCallsMax: eligible.length * 2, internalReservationEur: Number((eligible.length * manifest.estimate.conservativeEur).toFixed(6))},
    allItems: rows,
    eligible,
    exclusions: rows.filter(row => !row.eligible).map(row => ({itemId: row.itemId, exclusion: row.exclusion})),
    liveEligible: false,
    note: "Read-only inventory only. This file authorizes neither queue ingress nor provider dispatch.",
  };
  const destination = path.resolve(args.out);
  fs.mkdirSync(path.dirname(destination), {recursive: true});
  fs.writeFileSync(destination, `${JSON.stringify(output, null, 2)}\n`, {encoding: "utf8", flag: "wx"});
  console.log(JSON.stringify({kind: output.kind, ownerUid: owner, totalItems: rows.length, eligibleItems: eligible.length, providerCallsMax: output.limits.providerCallsMax, internalReservationEur: output.limits.internalReservationEur, destination}, null, 2));
})().catch(error => { console.error(error.stack || error); process.exit(1); });
