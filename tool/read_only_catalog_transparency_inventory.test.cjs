"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {classifyItem, selectDiverseSample} = require("./read_only_catalog_transparency_inventory.cjs");

const ownerId = "owner";
const approved = {
  state: "APPROVED",
  displayEligible: true,
  candidateStoragePath: "wardrobe_ai_candidates/owner/item/candidate.jpg",
  candidateSha256: "a".repeat(64),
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
    state: "APPROVED", alphaVerified: true, ownerId, itemId: "item",
    parentCandidateStoragePath: approved.candidateStoragePath,
    parentCandidateSha256: approved.candidateSha256,
    storagePath: "wardrobe_ai_catalog_variants/owner/item/alpha.png",
    sha256: "b".repeat(64),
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
});
