"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {projectWardrobeItemV2, materializeStylistCardItemV2} = require("./firestore_wardrobe_tool_v2");
const {buildSelectionContextV2, imageUrlV2} = require("./stylist_selection_context_v2");
const {judgeVisualEvidenceV2} = require("./openai_outfit_quality_judge_v2");

const url = (path) => "https://firebasestorage.googleapis.com/v0/b/demo.invalid/o/" +
  encodeURIComponent(path) + "?alt=media";
function garment({variant = false} = {}) {
  const source = "wardrobe/owner/original.jpg";
  const path = "wardrobe_ai_candidates/owner/shirt/approved/" + (variant ? "parent.jpg" : "cutout.png");
  const transparent = "wardrobe_ai_candidates/owner/shirt/transparent/variant.png";
  return {name: "Tričko", canonicalType: "t_shirt", bodySlots: ["upper_body"], storagePath: source,
    imageUrl: url(source), productImageUrl: "https://unrelated.invalid/item", cutoutImageUrl: "https://old.invalid/raw",
    catalogPhoto: {
      state: "APPROVED", displayEligible: true, sourceOwnerId: "owner", sourceStoragePath: source,
      sourceSha256: "1".repeat(64), candidateStoragePath: path, candidateSha256: "2".repeat(64),
      sourceGeneration: "4", candidateGeneration: "5", candidateImageUrl: url(path),
      validation: {practicalRecognizabilityVerdict: "ACCEPT", catalogQualityVerdict: "PASS", overallVerdict: "PASS"},
      ...(variant ? {transparentVariant: {
        schemaVersion: "catalog-photo-transparent-variant-v1", state: "APPROVED", displayEligible: true, alphaVerified: true,
        ownerId: "owner", itemId: "shirt", parentCandidateStoragePath: path, parentCandidateSha256: "2".repeat(64),
        parentSourceStoragePath: source, parentSourceSha256: "1".repeat(64), sha256: "3".repeat(64),
        alphaValidation: {alphaChannelVerdict: "PASS", transparentPixelCount: 6}, parentCandidateGeneration: "5",
        parentSourceGeneration: "4", generation: "6", storagePath: transparent, imageUrl: url(transparent),
      }} : {cutoutVersion: "contrast-v2", catalogInputSha256: "3".repeat(64)}),
    }};
}

for (const variant of [false, true]) {
  test("selector and judge use approved catalog evidence only, transparent variant " + variant, () => {
    const raw = garment({variant});
    const item = projectWardrobeItemV2("shirt", raw, "owner");
    const expected = variant ? raw.catalogPhoto.transparentVariant.imageUrl : raw.catalogPhoto.candidateImageUrl;
    assert.equal(imageUrlV2(item), expected);
    const context = buildSelectionContextV2({action: "generate_outfit", session: {}, toolResults: {}, wardrobeItems: [item],
      logger: {}});
    assert.deepEqual(context.visualEvidence, [{id: "shirt", imageUrl: expected}]);
    assert.deepEqual(judgeVisualEvidenceV2(context, {selectedItemIds: ["shirt"]}), context.visualEvidence);
    assert.ok(!JSON.stringify(context.selection).includes("https://"));
    // The card resolves the current catalog at display time. Don't persist
    // download URLs or the original camera photo in chat/job snapshots.
    const card = materializeStylistCardItemV2(item);
    assert.equal(card.id, "shirt");
    assert.ok(!JSON.stringify(card).includes("https://"));
  });
}

test("revoked, missing, unrelated and stale images never fall back to a camera photo", () => {
  const project = (raw) => imageUrlV2(projectWardrobeItemV2("shirt", raw, "owner"));
  for (const change of [
    (raw) => {delete raw.catalogPhoto;},
    (raw) => {raw.catalogPhoto.sourceOwnerId = "other";},
    (raw) => {raw.catalogPhoto.state = "CANDIDATE";},
    (raw) => {raw.catalogPhoto.validation.catalogQualityVerdict = "REJECT";},
    (raw) => {raw.catalogPhoto.transparentVariant.parentSourceGeneration = "0";},
    (raw) => {raw.catalogPhoto.transparentVariant.alphaValidation.transparentPixelCount = 0;},
    (raw) => {raw.catalogPhoto.transparentVariant.imageUrl = raw.imageUrl;},
    (raw) => {raw.catalogPhoto.transparentVariant.imageUrl = "https://unrelated.invalid/decoy.png";},
  ]) {
    const raw = garment({variant: true});
    change(raw);
    assert.equal(project(raw), null);
  }
  assert.equal(imageUrlV2(projectWardrobeItemV2("shirt", garment(), "another")), null);
  assert.equal(imageUrlV2(projectWardrobeItemV2("other", garment(), "owner")), null);
});
