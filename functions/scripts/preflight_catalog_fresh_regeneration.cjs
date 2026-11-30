#!/usr/bin/env node
"use strict";

// Read-only Fresh Regeneration preflight.  It deliberately has no activation,
// write, provider, queue or Storage-upload code path.
const fs = require("fs");
const crypto = require("crypto");
const admin = require("firebase-admin");
const {digest, validToken} = require("../catalog_photo_fresh_fencing_bootstrap_v1");

const args = Object.fromEntries(process.argv.slice(2).map(arg => {
  const [key, value] = arg.replace(/^--/, "").split("=", 2);
  return [key, value === undefined ? true : value];
}));
if (!args.project || !args.owner || !args.bucket || !args.out || args.live || args.write || args.activate || args.dispatch) {
  throw new Error("FRESH_REGENERATION_PREFLIGHT_READ_ONLY_ARGUMENTS_REQUIRED");
}
const owner = String(args.owner);
const projectId = String(args.project);
const bucketName = String(args.bucket);
if (!admin.apps.length) admin.initializeApp({credential: admin.credential.applicationDefault(), projectId, storageBucket: bucketName});

function sha256(buffer) { return crypto.createHash("sha256").update(buffer).digest("hex"); }
function sourcePathValid(path) {
  const prefix = `wardrobe/${owner}/`;
  return typeof path === "string" && path.startsWith(prefix) && path.length > prefix.length && !path.slice(prefix.length).includes("/");
}

(async () => {
  const db = admin.firestore(), bucket = admin.storage().bucket();
  const docs = await db.collection("users").doc(owner).collection("wardrobe").get();
  async function inspect(doc) {
    const item = {id: doc.id, uid: owner, ...doc.data()};
    const row = {
      itemId: item.id,
      storagePath: item.storagePath || null,
      processing: {cutout: item.processing?.cutout || null, product: item.processing?.product || null},
      catalogPhotoDigest: digest(item.catalogPhoto),
      catalogPhotoRevision: Number.isSafeInteger(Number(item.catalogPhotoRevision)) ? Number(item.catalogPhotoRevision) : 0,
      catalogPhotoRevisionTokenPresent: validToken(item),
      publishedByQueueId: item.publishedByQueueId || null,
      blockers: [],
    };
    if (!sourcePathValid(item.storagePath)) row.blockers.push("SOURCE_PATH_INVALID");
    if (item.processing?.cutout !== "done" || item.processing?.product !== "done") row.blockers.push("SOURCE_PROCESSING_NOT_DONE");
    if (!row.blockers.length) {
      try {
        const file = bucket.file(item.storagePath);
        const [[bytes], [metadata]] = await Promise.all([file.download(), file.getMetadata()]);
        row.sourceGeneration = String(metadata.generation || "");
        row.sourceSha256 = sha256(bytes);
        if (!row.sourceGeneration || !/^[a-f0-9]{64}$/.test(row.sourceSha256)) row.blockers.push("SOURCE_EVIDENCE_INVALID");
      } catch (error) {
        row.blockers.push(`SOURCE_READ_FAILED_${String(error.code || error.name || "UNKNOWN").replace(/[^A-Z0-9_]/gi, "_")}`);
      }
    }
    if (!row.catalogPhotoRevisionTokenPresent) row.blockers.push("CATALOG_FENCE_BOOTSTRAP_REQUIRED");
    row.freshEligibleAfterBootstrap = row.blockers.every(blocker => blocker === "CATALOG_FENCE_BOOTSTRAP_REQUIRED");
    row.eligibleNow = row.blockers.length === 0;
    return row;
  }
  // Storage reads are bounded so a preflight cannot fan out without limit,
  // while remaining fast enough to be an operator check rather than a long
  // lived process.  It never sends provider requests.
  const rows = [];
  for (let index = 0; index < docs.docs.length; index += 5) {
    rows.push(...await Promise.all(docs.docs.slice(index, index + 5).map(inspect)));
  }
  const output = {
    kind: "FRESH_REGENERATION_PREFLIGHT_V1",
    mode: "READ_ONLY_NOT_AUTHORIZED",
    projectId, ownerUid: owner, storageBucket: bucketName,
    generatedAt: new Date().toISOString(),
    totalItems: rows.length,
    eligibleNow: rows.filter(row => row.eligibleNow).length,
    eligibleAfterFenceBootstrap: rows.filter(row => row.freshEligibleAfterBootstrap).length,
    rows,
    note: "No Firestore/Storage mutation, queue job, authorization, budget reservation or provider dispatch was performed.",
  };
  fs.writeFileSync(args.out, `${JSON.stringify(output, null, 2)}\n`, {encoding: "utf8", mode: 0o600});
  console.log(JSON.stringify({kind: output.kind, mode: output.mode, totalItems: output.totalItems, eligibleNow: output.eligibleNow, eligibleAfterFenceBootstrap: output.eligibleAfterFenceBootstrap, output: args.out}, null, 2));
})().catch(error => { console.error(error.stack || error); process.exit(1); });
