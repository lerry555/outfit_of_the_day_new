"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {classifyItem, selectDiverseSample} = require("./read_only_catalog_transparency_inventory.cjs");

const ownerId = "owner";
const approved = {
  state: "APPROVED",
  displayEligible: true,
  sourceOwnerId: ownerId,
  sourceStoragePath: "wardrobe/owner/original.jpg",
  sourceSha256: "a".repeat(64),
  sourceGeneration: "1",
  candidateStoragePath: "wardrobe_ai_candidates/owner/item/candidate.jpg",
  candidateSha256: "a".repeat(64),
  candidateGeneration: "2",
  validation: {
    practicalRecognizabilityVerdict: "ACCEPT",
    catalogQualityVerdict: "PASS",
    overallVerdict: "PASS",
  },
};

test("approved catalog without an exact alpha lineage remains opaque", () => {
  const row = classifyItem({ownerId, id: "item", data: {catalogPhoto: approved, imageUrl: "https://example.test/original.jpg"}});
  assert.equal(row.status, "APPROVED_OPAQUE");
  assert.equal(row.transparentVariantState, "MISSING");
});

test("only exact approved transparent lineage is classified transparent", () => {
  const catalogPhoto = {...approved, transparentVariant: {
    schemaVersion: "catalog-photo-transparent-variant-v1",
    state: "APPROVED", alphaVerified: true, ownerId, itemId: "item",
    displayEligible: true,
    parentCandidateStoragePath: approved.candidateStoragePath,
    parentCandidateSha256: approved.candidateSha256,
    parentCandidateGeneration: "2",
    parentSourceStoragePath: "wardrobe/owner/original.jpg",
    parentSourceSha256: "a".repeat(64),
    parentSourceGeneration: "1",
    storagePath: "wardrobe_ai_candidates/owner/item/transparent/alpha.png",
    sha256: "b".repeat(64),
    generation: "3",
    imageUrl: "https://example.test/alpha.png",
    alphaValidation: {alphaChannelVerdict: "PASS", transparentPixelCount: 5},
  }};
  const row = classifyItem({ownerId, id: "item", data: {catalogPhoto}});
  assert.equal(row.status, "APPROVED_TRANSPARENT");
});

test("sample selection is diverse and never selects non-approved records", () => {
  const rows = [
    {id:"a",status:"APPROVED_OPAQUE",category:"tops",canonicalType:"shirt",color:["black"]},
    {id:"b",status:"APPROVED_OPAQUE",category:"tops",canonicalType:"shirt",color:["white"]},
    {id:"c",status:"ORIGINAL_ONLY",category:"tops",canonicalType:"shirt",color:["green"]},
  ];
  assert.deepEqual(selectDiverseSample(rows, 2).map(row => row.id), ["a", "b"]);
  assert.deepEqual(selectDiverseSample(rows, 0), []);
});
