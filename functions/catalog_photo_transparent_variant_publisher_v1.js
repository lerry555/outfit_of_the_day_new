"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  approvedCatalogPhoto,
  approvedTransparentCatalogVariant,
} = require("./catalog_photo_transparent_variant_v1");

const SHA256 = /^[a-f0-9]{64}$/;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest("hex");
}

function catalogSnapshot(item) {
  return {
    catalogPhotoRevision: item.catalogPhotoRevision,
    catalogPhotoRevisionToken: item.catalogPhotoRevisionToken,
    publishedByQueueId: item.publishedByQueueId,
  };
}

function requireSnapshotMatch({item, expected}) {
  const actual = catalogSnapshot(item);
  for (const key of Object.keys(actual)) {
    if (actual[key] !== expected[key]) throw new Error(`CATALOG_CAS_STALE:${key}`);
  }
}

function requireCatalogLineage({item, ownerId, itemId, row, sourceGeneration, candidateGeneration}) {
  const catalog = approvedCatalogPhoto(item);
  if (!catalog) throw new Error("CATALOG_NOT_APPROVED");
  if (text(catalog.sourceOwnerId) !== ownerId ||
      text(catalog.sourceStoragePath) !== text(row.sourceStoragePath) ||
      text(catalog.sourceSha256) !== text(row.sourceSha256) ||
      text(catalog.candidateStoragePath) !== text(row.candidateStoragePath) ||
      text(catalog.candidateSha256) !== text(row.candidateSha256) ||
      !SHA256.test(text(row.candidateSha256)) ||
      !text(sourceGeneration) || !text(candidateGeneration)) {
    throw new Error("CATALOG_LINEAGE_MISMATCH");
  }
  if (text(catalog.candidateGeneration) &&
      text(catalog.candidateGeneration) !== text(candidateGeneration)) {
    throw new Error("CATALOG_CANDIDATE_GENERATION_STALE");
  }
  if (text(catalog.sourceGeneration) &&
      text(catalog.sourceGeneration) !== text(sourceGeneration)) {
    throw new Error("CATALOG_SOURCE_GENERATION_STALE");
  }
  if (text(item.__id || item.id) && text(item.__id || item.id) !== itemId) {
    throw new Error("ITEM_ID_MISMATCH");
  }
  return catalog;
}

function requireSegmentationEvidence({segmentation, localRoot, expectedCandidateSha}) {
  if (!segmentation?.approvedForPublishing || !segmentation.hasAlpha ||
      Number(segmentation.transparentPixels || 0) <= 0 ||
      !segmentation.dimensionsPreserved || segmentation.requiresManualReview ||
      Number(segmentation.foregroundMeanRgbDelta) > 8 ||
      !SHA256.test(text(segmentation.sourceSha256)) ||
      !SHA256.test(text(segmentation.transparentSha256)) ||
      text(segmentation.sourceSha256) !== expectedCandidateSha) {
    throw new Error("SEGMENTATION_EVIDENCE_INVALID");
  }
  const transparentPath = path.resolve(text(segmentation.transparentPreviewFile));
  const root = path.resolve(localRoot) + path.sep;
  if (!transparentPath.startsWith(root) || !fs.existsSync(transparentPath)) {
    throw new Error("SEGMENTATION_OUTPUT_OUTSIDE_PRIVATE_REVIEW");
  }
  if (sha256File(transparentPath) !== text(segmentation.transparentSha256)) {
    throw new Error("SEGMENTATION_OUTPUT_SHA_MISMATCH");
  }
  return transparentPath;
}

function storagePathForVariant({ownerId, itemId, candidateSha256}) {
  return `wardrobe_ai_candidates/${ownerId}/${itemId}/transparent/${candidateSha256}.png`;
}

function downloadUrl(bucketName, objectPath, token) {
  return `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/` +
    `${encodeURIComponent(objectPath)}?alt=media&token=${encodeURIComponent(token)}`;
}

function buildVariant({ownerId, itemId, catalog, sourceGeneration, candidateGeneration, targetPath, targetGeneration, transparentSha256, token, bucketName, segmentation}) {
  return {
    schemaVersion: "catalog-photo-transparent-variant-v1",
    state: "APPROVED",
    displayEligible: true,
    alphaVerified: true,
    ownerId,
    itemId,
    parentCandidateStoragePath: catalog.candidateStoragePath,
    parentCandidateSha256: catalog.candidateSha256,
    parentCandidateGeneration: candidateGeneration,
    parentSourceStoragePath: catalog.sourceStoragePath,
    parentSourceSha256: catalog.sourceSha256,
    parentSourceGeneration: sourceGeneration,
    storagePath: targetPath,
    sha256: transparentSha256,
    generation: targetGeneration,
    imageUrl: downloadUrl(bucketName, targetPath, token),
    alphaValidation: {
      alphaChannelVerdict: "PASS",
      transparentPixelCount: Number(segmentation.transparentPixels),
      partialAlphaPixelCount: Number(segmentation.partialAlphaPixels || 0),
      foregroundBoundingBoxCoverage: Number(segmentation.foregroundBoundingBoxCoverage),
      foregroundMeanRgbDelta: Number(segmentation.foregroundMeanRgbDelta),
      dimensionsPreserved: true,
      localOnlySegmentation: true,
    },
    createdAtMs: Date.now(),
    publisher: "catalog-photo-transparent-variant-operator-v1",
  };
}

function metadataForVariant(variant, token) {
  return {
    firebaseStorageDownloadTokens: token,
    schemaVersion: variant.schemaVersion,
    ownerId: variant.ownerId,
    itemId: variant.itemId,
    parentCandidateStoragePath: variant.parentCandidateStoragePath,
    parentCandidateSha256: variant.parentCandidateSha256,
    parentCandidateGeneration: variant.parentCandidateGeneration,
    parentSourceStoragePath: variant.parentSourceStoragePath,
    parentSourceSha256: variant.parentSourceSha256,
    parentSourceGeneration: variant.parentSourceGeneration,
    sha256: variant.sha256,
    alphaVerified: "true",
    alphaChannelVerdict: "PASS",
  };
}

async function stableMetadata(bucket, objectPath) {
  const [metadata] = await bucket.file(objectPath).getMetadata();
  const generation = text(metadata.generation);
  if (!generation) throw new Error(`STORAGE_GENERATION_MISSING:${objectPath}`);
  return {generation, metadata};
}

// Storage and Firestore cannot share a transaction.  The source object is
// therefore read at its stable generation and hashed before we create the
// derivative; its immutable object generation plus this digest closes the
// cross-service portion of the lineage fence.
async function stableObjectSha256(bucket, objectPath, generation) {
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = bucket.file(objectPath).createReadStream({ifGenerationMatch: generation});
    stream.on("data", chunk => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", resolve);
  });
  const after = await stableMetadata(bucket, objectPath);
  if (after.generation !== text(generation)) throw new Error("SOURCE_CHANGED_DURING_HASH");
  return hash.digest("hex");
}

function matchesStoredVariant(metadata, variant) {
  const custom = metadata.metadata || {};
  return text(custom.sha256) === variant.sha256 &&
    text(custom.ownerId) === variant.ownerId &&
    text(custom.itemId) === variant.itemId &&
    text(custom.parentCandidateStoragePath) === variant.parentCandidateStoragePath &&
    text(custom.parentCandidateSha256) === variant.parentCandidateSha256 &&
    text(custom.alphaVerified) === "true" &&
    text(metadata.contentType) === "image/png";
}

async function createOrReuseVariantObject({bucket, targetPath, localFile, variant, bucketName}) {
  const file = bucket.file(targetPath);
  const token = crypto.randomUUID();
  const bytes = fs.readFileSync(localFile);
  let created = false;
  try {
    await file.save(bytes, {
      resumable: false,
      preconditionOpts: {ifGenerationMatch: 0},
      metadata: {
        contentType: "image/png",
        metadata: metadataForVariant(variant, token),
      },
    });
    created = true;
  } catch (error) {
    if (Number(error?.code) !== 412) throw error;
  }
  const {generation, metadata} = await stableMetadata(bucket, targetPath);
  if (created) {
    variant.generation = generation;
    variant.imageUrl = downloadUrl(bucketName, targetPath, token);
    return {created, generation, variant, file};
  }
  if (!matchesStoredVariant(metadata, variant)) {
    throw new Error("TRANSPARENT_OBJECT_CONFLICT");
  }
  const existingToken = text(metadata.metadata?.firebaseStorageDownloadTokens).split(",")[0];
  if (!existingToken) throw new Error("TRANSPARENT_OBJECT_TOKEN_MISSING");
  variant.generation = generation;
  variant.imageUrl = downloadUrl(bucketName, targetPath, existingToken);
  return {created, generation, variant, file};
}

async function publishTransparentVariant({db, bucket, bucketName, ownerId, itemId, row, segmentation, sample, localRoot}) {
  if (!sample?.candidateShaMatchesDocument || text(sample.candidateSha256) !== text(row.candidateSha256)) {
    throw new Error("LOCAL_CANDIDATE_EVIDENCE_INVALID");
  }
  const localFile = requireSegmentationEvidence({
    segmentation,
    localRoot,
    expectedCandidateSha: row.candidateSha256,
  });
  const itemRef = db.doc(`users/${ownerId}/wardrobe/${itemId}`);
  const initial = await itemRef.get();
  if (!initial.exists) throw new Error("ITEM_MISSING");
  const initialItem = {__id: itemId, ...initial.data()};
  requireSnapshotMatch({item: initialItem, expected: row.catalogSnapshot});
  const source = await stableMetadata(bucket, row.sourceStoragePath);
  if (await stableObjectSha256(bucket, row.sourceStoragePath, source.generation) !== text(row.sourceSha256)) {
    throw new Error("SOURCE_SHA256_STALE");
  }
  const candidate = await stableMetadata(bucket, row.candidateStoragePath);
  if (candidate.generation !== text(sample.candidateGeneration)) {
    throw new Error("CANDIDATE_GENERATION_STALE");
  }
  const catalog = requireCatalogLineage({
    item: initialItem,
    ownerId,
    itemId,
    row,
    sourceGeneration: source.generation,
    candidateGeneration: candidate.generation,
  });
  const targetPath = storagePathForVariant({ownerId, itemId, candidateSha256: row.candidateSha256});
  const provisional = buildVariant({
    ownerId, itemId, catalog, sourceGeneration: source.generation,
    candidateGeneration: candidate.generation, targetPath, targetGeneration: "pending",
    transparentSha256: segmentation.transparentSha256, token: "pending", bucketName, segmentation,
  });
  const object = await createOrReuseVariantObject({
    bucket, targetPath, localFile, variant: provisional, bucketName,
  });
  let committed = false;
  try {
    await db.runTransaction(async transaction => {
      const latest = await transaction.get(itemRef);
      if (!latest.exists) throw new Error("ITEM_DELETED_DURING_PUBLISH");
      const item = {__id: itemId, ...latest.data()};
      requireSnapshotMatch({item, expected: row.catalogSnapshot});
      const currentCatalog = requireCatalogLineage({
        item, ownerId, itemId, row, sourceGeneration: source.generation,
        candidateGeneration: candidate.generation,
      });
      const existing = approvedTransparentCatalogVariant({item, uid: ownerId, itemId});
      if (existing) {
        if (text(existing.sha256) === provisional.sha256 &&
            text(existing.storagePath) === provisional.storagePath) return;
        throw new Error("TRANSPARENT_VARIANT_ALREADY_PRESENT");
      }
      if (currentCatalog.transparentVariant) {
        throw new Error("TRANSPARENT_VARIANT_UNTRUSTED_CONFLICT");
      }
      transaction.update(itemRef, {"catalogPhoto.transparentVariant": provisional});
      committed = true;
    });
  } catch (error) {
    if (object.created) {
      try { await object.file.delete({ifGenerationMatch: object.generation}); } catch (_) {}
    }
    throw error;
  }
  return {kind: committed ? "PUBLISHED" : "IDEMPOTENT", itemId, storagePath: targetPath, generation: object.generation};
}

module.exports = {
  buildVariant,
  catalogSnapshot,
  publishTransparentVariant,
  requireCatalogLineage,
  requireSegmentationEvidence,
  requireSnapshotMatch,
  stableObjectSha256,
  storagePathForVariant,
};
