#!/usr/bin/env node
"use strict";

// Owner-scoped production inventory for local visual review. It performs only
// Firestore/Storage reads and writes its sanitized manifest plus optional image
// samples to an explicitly supplied directory outside the repository.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {pipeline} = require("node:stream/promises");
const {approvedTransparentCatalogVariant} = require("../functions/catalog_photo_transparent_variant_v1");

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function isApprovedCatalogPhoto(photo) {
  const validation = photo && typeof photo.validation === "object"
    ? photo.validation
    : {};
  return !!photo &&
    photo.state === "APPROVED" &&
    photo.displayEligible === true &&
    validation.practicalRecognizabilityVerdict === "ACCEPT" &&
    validation.catalogQualityVerdict === "PASS" &&
    validation.overallVerdict === "PASS" &&
    typeof photo.candidateStoragePath === "string" &&
    /^[a-f0-9]{64}$/.test(String(photo.candidateSha256 || ""));
}

function transparentVariantState(item, ownerId, itemId) {
  const catalog = item.catalogPhoto;
  const variant = catalog && typeof catalog.transparentVariant === "object"
    ? catalog.transparentVariant
    : null;
  if (!isApprovedCatalogPhoto(catalog) || !variant) return "MISSING";
  return approvedTransparentCatalogVariant({item, uid: ownerId, itemId})
    ? "VERIFIED"
    : "INVALID_OR_UNVERIFIED";
}

function classifyItem({ownerId, id, data}) {
  const catalog = data.catalogPhoto && typeof data.catalogPhoto === "object"
    ? data.catalogPhoto
    : null;
  const approvedCatalog = isApprovedCatalogPhoto(catalog);
  const transparency = transparentVariantState(data, ownerId, id);
  const cutout = typeof data.cutoutImageUrl === "string" &&
    data.cutoutImageUrl.trim().length > 0;
  const image = typeof data.imageUrl === "string" && data.imageUrl.trim().length > 0;
  const status = approvedCatalog
    ? (transparency === "VERIFIED" ? "APPROVED_TRANSPARENT" : "APPROVED_OPAQUE")
    : (cutout ? "CUTOUT_ORIGINAL_ONLY" : (image ? "ORIGINAL_ONLY" : "NO_IMAGE"));
  return {
    id,
    name: typeof data.name === "string" ? data.name : "",
    category: typeof data.category === "string" ? data.category : "",
    canonicalType: typeof data.canonicalType === "string" ? data.canonicalType : "",
    color: Array.isArray(data.colors) ? data.colors.filter(value => typeof value === "string").slice(0, 3) : [],
    status,
    hasApprovedCatalogPhoto: approvedCatalog,
    transparentVariantState: transparency,
    hasCutout: cutout,
    hasOriginal: image,
    sourceStoragePath: typeof data.storagePath === "string" ? data.storagePath : null,
    sourceSha256: catalog?.sourceSha256 || null,
    sourceGeneration: approvedCatalog ? catalog.sourceGeneration || null : null,
    candidateStoragePath: approvedCatalog ? catalog.candidateStoragePath : null,
    candidateSha256: approvedCatalog ? catalog.candidateSha256 : null,
    candidateGeneration: approvedCatalog ? catalog.candidateGeneration || null : null,
    // A publisher must compare the exact catalog baseline captured during this
    // read-only inventory.  These are intentionally copied verbatim; no
    // default value is safe for a compare-and-swap fence.
    catalogSnapshot: approvedCatalog ? {
      catalogPhotoRevision: data.catalogPhotoRevision,
      catalogPhotoRevisionToken: data.catalogPhotoRevisionToken,
      publishedByQueueId: data.publishedByQueueId,
    } : null,
    catalogQueueId: approvedCatalog ? catalog.publishedByQueueId || data.publishedByQueueId || null : null,
  };
}

function selectDiverseSample(rows, maxItems) {
  if (maxItems <= 0) return [];
  const selected = [];
  const seen = new Set();
  for (const row of rows.filter(row => row.status === "APPROVED_OPAQUE")) {
    const key = `${row.category}|${row.canonicalType}|${row.color[0] || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(row);
    if (selected.length >= maxItems) return selected;
  }
  for (const row of rows.filter(row => row.status === "APPROVED_OPAQUE")) {
    if (!selected.some(selectedRow => selectedRow.id === row.id)) selected.push(row);
    if (selected.length >= maxItems) break;
  }
  return selected;
}

function parseArgs(argv) {
  const args = new Map(argv.filter(value => value.startsWith("--")).map(value => {
    const index = value.indexOf("=");
    return [index > 0 ? value.slice(0, index) : value, index > 0 ? value.slice(index + 1) : true];
  }));
  if (args.get("--read-only") !== true || !args.get("--owner") || !args.get("--output-dir")) {
    throw new Error("READ_ONLY_OWNER_AND_OUTPUT_DIR_REQUIRED");
  }
  if (args.has("--write") || args.has("--enqueue") || args.has("--provider")) {
    throw new Error("READ_ONLY_ARGUMENTS_ONLY");
  }
  return {
    ownerId: String(args.get("--owner")),
    outputDir: path.resolve(String(args.get("--output-dir"))),
    projectId: String(args.get("--project") || "outfitoftheday-4d401"),
    bucketName: String(args.get("--bucket") || "outfitoftheday-4d401.firebasestorage.app"),
    // The first use was a visual sample (eight items), but the same strictly
    // read-only mechanism is also used to prepare a complete owner-scoped
    // local review.  It can never select more than the owner's wardrobe.
    sampleCount: Math.max(0, Math.min(500, Number(args.get("--sample-count") || 0))),
    downloadConcurrency: Math.max(1, Math.min(5, Number(args.get("--download-concurrency") || 4))),
  };
}

async function stableDownload({bucket, storagePath, destination}) {
  const file = bucket.file(storagePath);
  const [before] = await file.getMetadata();
  const generation = String(before.generation || "");
  if (!generation) throw new Error(`MISSING_GENERATION:${storagePath}`);
  const hash = crypto.createHash("sha256");
  await pipeline(
    file.createReadStream({ifGenerationMatch: generation}),
    new (require("node:stream").Transform)({
      transform(chunk, encoding, callback) {
        hash.update(chunk);
        callback(null, chunk);
      },
    }),
    fs.createWriteStream(destination, {flags: "wx"}),
  );
  const [after] = await file.getMetadata();
  if (String(after.generation || "") !== generation) {
    fs.unlinkSync(destination);
    throw new Error(`OBJECT_CHANGED_DURING_DOWNLOAD:${storagePath}`);
  }
  return {generation, sha256: hash.digest("hex"), contentType: before.contentType || null};
}

async function readOnlyInventory({db, bucket, ownerId, outputDir, sampleCount, downloadConcurrency = 4}) {
  const snapshot = await db.collection("users").doc(ownerId).collection("wardrobe").get();
  const rows = snapshot.docs
    .map(doc => classifyItem({ownerId, id: doc.id, data: doc.data()}))
    .sort((a, b) => a.id.localeCompare(b.id));
  const counts = Object.fromEntries([
    "APPROVED_TRANSPARENT", "APPROVED_OPAQUE", "CUTOUT_ORIGINAL_ONLY", "ORIGINAL_ONLY", "NO_IMAGE",
  ].map(status => [status, rows.filter(row => row.status === status).length]));
  const blackHoodies = rows.filter(row =>
    /hood|mikina/i.test(`${row.name} ${row.canonicalType}`) &&
    /black|čiern/i.test(`${row.name} ${row.color.join(" ")}`),
  );
  fs.mkdirSync(outputDir, {recursive: true});
  const samplesDir = path.join(outputDir, "approved_catalog_samples");
  if (sampleCount > 0) fs.mkdirSync(samplesDir, {recursive: true});
  const selected = selectDiverseSample(rows, sampleCount);
  const samples = new Array(selected.length);
  let next = 0;
  async function downloadNext() {
    const index = next++;
    if (index >= selected.length) return;
    const row = selected[index];
    const extension = path.extname(row.candidateStoragePath || "") || ".jpg";
    const destination = path.join(samplesDir, `${row.id}${extension.toLowerCase()}`);
    const evidence = await stableDownload({bucket, storagePath: row.candidateStoragePath, destination});
    samples[index] = {
      itemId: row.id,
      localFile: destination,
      candidateGeneration: evidence.generation,
      candidateSha256: evidence.sha256,
      candidateShaMatchesDocument: evidence.sha256 === row.candidateSha256,
      contentType: evidence.contentType,
    };
    // Keep a long, entirely read-only inventory observable.  This is also
    // useful if a single provider object is unavailable: the partial private
    // workspace is never treated as a publishable manifest because
    // inventory.json is written only after the complete loop succeeds.
    console.error(`READ_ONLY_CANDIDATE_DOWNLOADED ${index + 1}/${selected.length} ${row.id}`);
    return downloadNext();
  }
  await Promise.all(Array.from({length: Math.min(downloadConcurrency, selected.length)}, downloadNext));
  const report = {
    schemaVersion: "catalog-transparency-read-only-inventory-v1",
    generatedAt: new Date().toISOString(),
    readOnly: true,
    ownerFingerprint: sha256(ownerId).slice(0, 16),
    totalItems: rows.length,
    counts,
    blackHoodies,
    rows,
    samples,
  };
  fs.writeFileSync(path.join(outputDir, "inventory.json"), JSON.stringify(report, null, 2), {encoding: "utf8", flag: "wx"});
  return report;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const admin = require("../functions/node_modules/firebase-admin");
  const app = admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId: options.projectId,
    storageBucket: options.bucketName,
  }, "catalog-transparency-read-only");
  const report = await readOnlyInventory({
    db: admin.firestore(app),
    bucket: admin.storage(app).bucket(),
    ...options,
  });
  console.log(JSON.stringify({
    readOnly: report.readOnly,
    totalItems: report.totalItems,
    counts: report.counts,
    blackHoodies: report.blackHoodies.map(row => ({id: row.id, name: row.name, status: row.status})),
    sampleCount: report.samples.length,
  }, null, 2));
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}

module.exports = {classifyItem, isApprovedCatalogPhoto, parseArgs, selectDiverseSample, transparentVariantState};
