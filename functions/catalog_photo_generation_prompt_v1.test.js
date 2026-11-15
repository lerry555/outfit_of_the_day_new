"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {VISUAL_CONTRACT_VERSION, PRESENTATION_PROFILES, presentationProfileForItem, buildCatalogGenerationPrompt} = require("./catalog_photo_generation_prompt_v1");
const {manifestRequirement} = require("./catalog_photo_queue_runtime_v1");

function jobFor(item) { return {manifestRequirement: {presentationProfile: presentationProfileForItem(item)}}; }

for (const [name, item] of Object.entries({
  tank: {canonicalFamily: "top", canonicalType: "tank top"},
  tshirt: {canonicalFamily: "top", canonicalType: "t-shirt"},
  sweatshirt: {canonicalFamily: "sweatshirt"},
  trousers: {canonicalFamily: "bottom", canonicalType: "trousers"},
  jacket: {canonicalFamily: "outerwear", canonicalType: "jacket"},
})) {
  test(`${name} requires a ghost-mannequin garment view and forbids flat lay`, () => {
    assert.equal(presentationProfileForItem(item), PRESENTATION_PROFILES.GHOST_MANNEQUIN_GARMENT);
    const prompt = buildCatalogGenerationPrompt(jobFor(item));
    assert.match(prompt, /three-dimensional ghost-mannequin/i);
    assert.match(prompt, /Never create a flat lay/i);
    assert.match(prompt, /Preserve the supplied item exactly/i);
  });
}

test("footwear uses a free-standing product presentation, never a ghost torso or flat lay", () => {
  const prompt = buildCatalogGenerationPrompt(jobFor({canonicalFamily: "footwear", canonicalType: "sneaker"}));
  assert.match(prompt, /free-standing footwear product view/i);
  assert.match(prompt, /do not invent a matching shoe/i);
  assert.match(prompt, /Never create a flat lay/i);
  assert.doesNotMatch(prompt, /invisible torso/i);
});

test("accessories use a free-standing product presentation without a forced mannequin", () => {
  const prompt = buildCatalogGenerationPrompt(jobFor({canonicalFamily: "accessories", canonicalType: "bag"}));
  assert.match(prompt, /free-standing accessory product view/i);
  assert.match(prompt, /do not force it onto an invisible torso/i);
  assert.match(prompt, /Never create a flat lay/i);
});

test("legacy queue jobs fail conservatively to the garment profile", () => {
  const prompt = buildCatalogGenerationPrompt({manifestRequirement: {requestedPresentationType: "GHOST_MANNEQUIN"}});
  assert.match(prompt, /ghost-mannequin presentation/i);
  assert.match(prompt, /Never create a flat lay/i);
});

test("central visual contract requires uniform framing without borrowing another item's identity", () => {
  assert.equal(VISUAL_CONTRACT_VERSION, "catalog-visual-contract-v1");
  const prompt = buildCatalogGenerationPrompt(jobFor({canonicalFamily:"top", canonicalType:"t-shirt"}));
  assert.match(prompt, /uniform, neutral light-grey studio backdrop/i);
  assert.match(prompt, /consistently scaled/i);
  assert.match(prompt, /Do not create a floor, horizon, dramatic gradient, cast shadow or visible contact shadow/i);
  assert.match(prompt, /Preserve the supplied item exactly/i);
});

test("queue issuer persists the exact presentation profile used by generation", () => {
  const garment = manifestRequirement({canonicalFamily: "top", canonicalType: "tank top"});
  assert.deepEqual(garment, {requireGhostMannequin: true, requestedPresentationType: "GHOST_MANNEQUIN", presentationProfile: "GHOST_MANNEQUIN_GARMENT"});
  const footwear = manifestRequirement({canonicalFamily: "footwear", canonicalType: "boot"});
  assert.deepEqual(footwear, {requireGhostMannequin: false, requestedPresentationType: "PRODUCT_STUDIO", presentationProfile: "PRODUCT_STUDIO_FOOTWEAR"});
  const accessory = manifestRequirement({canonicalFamily: "accessories", canonicalType: "bag"});
  assert.deepEqual(accessory, {requireGhostMannequin: false, requestedPresentationType: "PRODUCT_STUDIO", presentationProfile: "PRODUCT_STUDIO_ACCESSORY"});
});
