"use strict";

const crypto = require("crypto");
const {queueId} = require("./catalog_photo_queue_v1");

// Read boundary for the production backfill dry run.  It deliberately has no
// mutation methods and returns only the minimum planning fields.
function sanitizeWardrobeItem(uid, doc) {
  const data = doc.data();
  return {
    uid,
    id: doc.id,
    canonicalFamily: typeof data.canonicalFamily === "string" ? data.canonicalFamily : null,
    category: typeof data.category === "string" ? data.category : null,
    storagePath: typeof data.storagePath === "string" ? data.storagePath : null,
    processing: data.processing && typeof data.processing === "object" ? {
      cutout: data.processing.cutout || null,
      product: data.processing.product || null,
    } : {},
    catalogPhoto: data.catalogPhoto && typeof data.catalogPhoto === "object" ? {
      state: data.catalogPhoto.state || null,
      displayEligible: data.catalogPhoto.displayEligible === true,
      sourceStoragePath: data.catalogPhoto.sourceStoragePath || null,
      sourceSha256: data.catalogPhoto.sourceSha256 || null,
      candidateSha256: data.catalogPhoto.candidateSha256 || null,
      validation: data.catalogPhoto.validation || null,
    } : null,
  };
}

function metadataSource(metadata) {
  const custom = metadata?.metadata || metadata?.customMetadata || {};
  const sha256 = custom.sourceSha256 || custom.sha256 || null;
  return {present: true, sha256: typeof sha256 === "string" ? sha256.toLowerCase() : null};
}

async function streamSha256(file, generation) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = file.createReadStream(generation ? {ifGenerationMatch: generation} : undefined);
    stream.on("data", chunk => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolve(hash.digest("hex")));
  });
}

async function mapWithConcurrency(values, limit, mapper) {
  const results = new Array(values.length); let cursor = 0;
  await Promise.all(Array.from({length: Math.min(limit, values.length)}, async () => {
    while (cursor < values.length) { const index = cursor++; results[index] = await mapper(values[index]); }
  }));
  return results;
}

async function readOnlyInventory({db, bucket, computeMissingSha256 = false, hashConcurrency = 4}) {
  if (!db || !bucket || typeof db.collection !== "function" || typeof bucket.file !== "function") {
    throw new Error("BACKFILL_READ_ONLY_DEPENDENCIES_REQUIRED");
  }
  const users = await db.collection("users").select().get();
  const items = [];
  const sourceByPath = new Map();
  for (const user of users.docs) {
    const wardrobe = await user.ref.collection("wardrobe").get();
    for (const doc of wardrobe.docs) {
      const item = sanitizeWardrobeItem(user.id, doc);
      items.push(item);
      if (!item.storagePath || sourceByPath.has(item.storagePath)) continue;
      sourceByPath.set(item.storagePath, {present:true,sha256:null,hashStatus:"UNVERIFIED"});
    }
  }
  const paths=[...sourceByPath.keys()];
  await mapWithConcurrency(paths, hashConcurrency, async storagePath => {
    const file=bucket.file(storagePath);
    try {
      const [before]=await file.getMetadata(); const source=metadataSource(before); const generation=String(before.generation || "");
      if (!source.sha256 && computeMissingSha256) source.sha256=await streamSha256(file,generation);
      const [after]=await file.getMetadata();
      source.generation=generation || null;
      source.hashStatus=source.sha256 && (!generation || String(after.generation || "") === generation) ? "VERIFIED" : "OBJECT_CHANGED_DURING_HASH";
      if (source.hashStatus !== "VERIFIED") source.sha256=null;
      sourceByPath.set(storagePath,source);
    } catch (error) {
      sourceByPath.set(storagePath,Number(error?.code)===404?{present:false,sha256:null,hashStatus:"MISSING_OBJECT"}:{present:true,sha256:null,hashStatus:"HASH_READ_FAILED",errorCode:Number(error?.code)||null});
    }
  });
  const queued = await db.collection("catalogPhotoQueue").select("queueId").get();
  return {items, sourceByPath, queuedIds:new Set(queued.docs.map(doc => doc.id))};
}

function aggregatePlan(plan, sourceByPath = new Map()) {
  const known = ["ELIGIBLE","APPROVED_SKIP","ALREADY_QUEUED","MISSING_ORIGINAL","PROCESSING_NOT_READY","INVALID_METADATA","INELIGIBLE"];
  return {
    mode:"DRY_RUN",
    totalItems:plan.rows.length,
    counts:Object.fromEntries(known.map(key => [key, Number(plan.counts[key] || 0)])),
    estimatedEligibleEur:plan.estimatedEligibleEur,
    hashVerification:Object.fromEntries(["VERIFIED","MISSING_OBJECT","OBJECT_CHANGED_DURING_HASH","HASH_READ_FAILED","UNVERIFIED"].map(status=>[status,[...sourceByPath.values()].filter(source=>source.hashStatus===status).length])),
    auditComplete:[...sourceByPath.values()].every(source=>source.hashStatus === "VERIFIED" || source.hashStatus === "MISSING_OBJECT"),
    notGuaranteedBillingCap:true,
  };
}

module.exports = {sanitizeWardrobeItem,metadataSource,streamSha256,mapWithConcurrency,readOnlyInventory,aggregatePlan,queueId};
