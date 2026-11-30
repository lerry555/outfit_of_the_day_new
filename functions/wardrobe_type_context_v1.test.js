"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  wardrobeTypeSnapshot,
  isValidWardrobeTypeSnapshot,
  generationWardrobeTypeContext,
  validationWardrobeTypeContext,
} = require("./wardrobe_type_context_v1");
const {v32PromptForJob} = require("./catalog_photo_validation_prompt_v3_2");

test("male, female and unspecified snapshots produce source-first generation and validation context", () => {
  const male = wardrobeTypeSnapshot("male"), female = wardrobeTypeSnapshot("female"), unspecified = wardrobeTypeSnapshot("unspecified");
  for (const snapshot of [male, female, unspecified]) {
    assert.match(validationWardrobeTypeContext(snapshot), /outer silhouette/i);
    assert.match(v32PromptForJob({wardrobeTypeSnapshot: snapshot}), /UNSUPPORTED_BODY_CONTOUR/);
  }
  assert.match(generationWardrobeTypeContext(male), /source/i);
  assert.match(generationWardrobeTypeContext(female), /source/i);
  assert.match(validationWardrobeTypeContext(male), /male wardrobe/i);
  assert.match(validationWardrobeTypeContext(female), /female wardrobe/i);
  assert.match(validationWardrobeTypeContext(unspecified), /make no male or female assumption/i);
});
test("durable queue snapshots require every immutable field while explicit unspecified remains valid", () => {
  assert.equal(isValidWardrobeTypeSnapshot(wardrobeTypeSnapshot("unspecified")), true);
  assert.equal(isValidWardrobeTypeSnapshot({version:"wardrobe-type-context-v1",wardrobeType:"male"}), false);
  assert.equal(isValidWardrobeTypeSnapshot({version:"wardrobe-type-context-v1",wardrobeType:"other",provenance:"user_style_preferences"}), false);
});
test("a queued immutable snapshot is unaffected by a later profile preference change", () => {
  const initialJobSnapshot = wardrobeTypeSnapshot("male");
  const laterProfileSnapshot = wardrobeTypeSnapshot("female");
  const repairPrompt = v32PromptForJob({wardrobeTypeSnapshot: initialJobSnapshot});
  const freshJobPrompt = v32PromptForJob({wardrobeTypeSnapshot: laterProfileSnapshot});
  assert.match(repairPrompt, /predominantly male wardrobe/i);
  assert.doesNotMatch(repairPrompt, /predominantly female wardrobe/i);
  assert.match(freshJobPrompt, /predominantly female wardrobe/i);
}); // End of test file.
