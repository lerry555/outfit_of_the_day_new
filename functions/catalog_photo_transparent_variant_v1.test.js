"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {approvedTransparentCatalogVariant} = require("./catalog_photo_transparent_variant_v1");

const uid = "owner";
const itemId = "item";
const source = "wardrobe/owner/original.jpg";
const candidate = "wardrobe_ai_candidates/owner/item/candidate.jpg";
const sourceSha = "a".repeat(64);
const candidateSha = "b".repeat(64);

function item({mutateVariant} = {}) {
  const variant = {
    schemaVersion: "catalog-photo-transparent-variant-v1",
    state: "APPROVED", displayEligible: true, alphaVerified: true,
    ownerId: uid, itemId,
    parentCandidateStoragePath: candidate, parentCandidateSha256: candidateSha,
    parentCandidateGeneration: "2",
    parentSourceStoragePath: source, parentSourceSha256: sourceSha,
    parentSourceGeneration: "1",
    storagePath: "wardrobe_ai_candidates/owner/item/transparent/alpha.png",
    sha256: "c".repeat(64), generation: "3",
    imageUrl: "https://example.test/alpha.png",
    alphaValidation: {alphaChannelVerdict: "PASS", transparentPixelCount: 42},
  };
  mutateVariant?.(variant);
  return {catalogPhoto: {
    state: "APPROVED", displayEligible: true, sourceOwnerId: uid,
    sourceStoragePath: source, sourceSha256: sourceSha, sourceGeneration: "1",
    candidateStoragePath: candidate, candidateSha256: candidateSha, candidateGeneration: "2",
    validation: {practicalRecognizabilityVerdict: "ACCEPT", catalogQualityVerdict: "PASS", overallVerdict: "PASS"},
    transparentVariant: variant,
  }};
}

test("accepts only an exact approved alpha derivative", () => {
  assert.equal(approvedTransparentCatalogVariant({item: item(), uid, itemId})?.storagePath,
    "wardrobe_ai_candidates/owner/item/transparent/alpha.png");
});

for (const [name, mutateVariant] of [
  ["foreign owner", v => { v.ownerId = "other"; }],
  ["stale candidate", v => { v.parentCandidateSha256 = "d".repeat(64); }],
  ["unverified alpha", v => { v.alphaVerified = false; }],
  ["no transparent pixels", v => { v.alphaValidation.transparentPixelCount = 0; }],
  ["outside variant namespace", v => { v.storagePath = "wardrobe_clean/owner/file.png"; }],
]) {
  test(`rejects ${name}`, () => {
    assert.equal(approvedTransparentCatalogVariant({item: item({mutateVariant}), uid, itemId}), null);
  });
}
