"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildVariant, requireCatalogLineage, requireSnapshotMatch, storagePathForVariant,
} = require("./catalog_photo_transparent_variant_publisher_v1");

const sha = value => value.repeat(64);
const ownerId = "owner", itemId = "item";
const row = {
  sourceStoragePath: "wardrobe/owner/original.jpg", sourceSha256: sha("a"),
  candidateStoragePath: "wardrobe_ai_candidates/owner/item/candidate.jpg", candidateSha256: sha("b"),
  catalogSnapshot: {catalogPhotoRevision: 4, catalogPhotoRevisionToken: "token", publishedByQueueId: "queue"},
};
const catalog = {
  state:"APPROVED", displayEligible:true, sourceOwnerId:ownerId,
  sourceStoragePath:row.sourceStoragePath, sourceSha256:row.sourceSha256,
  sourceGeneration:"1", candidateStoragePath:row.candidateStoragePath, candidateSha256:row.candidateSha256,
  candidateGeneration:"2",
  validation:{practicalRecognizabilityVerdict:"ACCEPT",catalogQualityVerdict:"PASS",overallVerdict:"PASS"},
};

test("builds a variant in the existing owner candidate namespace", () => {
  const target = storagePathForVariant({ownerId,itemId,candidateSha256:row.candidateSha256});
  assert.equal(target, `wardrobe_ai_candidates/${ownerId}/${itemId}/transparent/${row.candidateSha256}.png`);
  const variant = buildVariant({ownerId,itemId,catalog,sourceGeneration:"1",candidateGeneration:"2",targetPath:target,targetGeneration:"3",transparentSha256:sha("c"),token:"token",bucketName:"bucket",segmentation:{transparentPixels:5,partialAlphaPixels:1,foregroundBoundingBoxCoverage:.4,foregroundMeanRgbDelta:0,dimensionsPreserved:true}});
  assert.equal(variant.alphaValidation.alphaChannelVerdict, "PASS");
});

test("rejects stale catalog snapshots and mismatched candidates", () => {
  assert.throws(() => requireSnapshotMatch({item:{catalogPhotoRevision:5,catalogPhotoRevisionToken:"token",publishedByQueueId:"queue"}, expected:row.catalogSnapshot}), /CATALOG_CAS_STALE/);
  assert.throws(() => requireCatalogLineage({item:{__id:itemId,catalogPhoto:{...catalog,candidateSha256:sha("d")}},ownerId,itemId,row,sourceGeneration:"1",candidateGeneration:"2"}), /CATALOG_LINEAGE_MISMATCH/);
  assert.throws(() => requireCatalogLineage({item:{__id:itemId,catalogPhoto:catalog},ownerId,itemId,row,sourceGeneration:"stale",candidateGeneration:"2"}), /CATALOG_SOURCE_GENERATION_STALE/);
});
