"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const ontology = require("./artifacts/wardrobe_ontology_v2.json");
const {PRESENTATION_PROFILES, presentationProfileForItem, buildCatalogGenerationPrompt} = require("./catalog_photo_generation_prompt_v1");

// This oracle deliberately uses the ontology's declared families, not the
// production profile-selection implementation.  It catches accidental regex
// fallbacks and taxonomy holes rather than re-testing the same algorithm.
const expectedByFamily = Object.freeze({
  top: PRESENTATION_PROFILES.UPPER_GARMENT_GHOST,
  mid_layer: PRESENTATION_PROFILES.UPPER_GARMENT_GHOST,
  outerwear: PRESENTATION_PROFILES.UPPER_GARMENT_GHOST,
  bottom: PRESENTATION_PROFILES.LOWER_GARMENT_GHOST,
  one_piece: PRESENTATION_PROFILES.FULL_GARMENT_GHOST,
  footwear: PRESENTATION_PROFILES.FOOTWEAR_STUDIO,
  accessory: PRESENTATION_PROFILES.ACCESSORY_STUDIO,
  bag: PRESENTATION_PROFILES.ACCESSORY_STUDIO,
  hair_accessory: PRESENTATION_PROFILES.ACCESSORY_STUDIO,
  headwear: PRESENTATION_PROFILES.ACCESSORY_STUDIO,
  jewelry: PRESENTATION_PROFILES.ACCESSORY_STUDIO,
  eyewear: PRESENTATION_PROFILES.ACCESSORY_STUDIO,
  neckwear: PRESENTATION_PROFILES.ACCESSORY_STUDIO,
  small_leather_good: PRESENTATION_PROFILES.ACCESSORY_STUDIO,
});
const undergarmentExpected = Object.freeze({
  thermal_underwear_bottom: PRESENTATION_PROFILES.LOWER_GARMENT_GHOST,
  underwear: PRESENTATION_PROFILES.LOWER_GARMENT_GHOST,
  slip: PRESENTATION_PROFILES.FULL_GARMENT_GHOST,
  bra: PRESENTATION_PROFILES.UPPER_GARMENT_GHOST,
  thermal_underwear_top: PRESENTATION_PROFILES.UPPER_GARMENT_GHOST,
  undershirt: PRESENTATION_PROFILES.UPPER_GARMENT_GHOST,
});

function expected(item) {
  if (item.canonicalType === "training_shoes") return PRESENTATION_PROFILES.FOOTWEAR_STUDIO;
  return expectedByFamily[item.canonicalFamily] || undergarmentExpected[item.canonicalType] || null;
}

test("all 170 authoritative canonical types resolve to an independently expected presentation profile", () => {
  assert.equal(ontology.items.length, 170);
  for (const item of ontology.items) {
    const wanted = expected(item);
    assert.ok(wanted, `missing independent expectation for ${item.canonicalType}`);
    assert.equal(presentationProfileForItem(item), wanted, item.canonicalType);
  }
});

test("profile prompts have no physical contradictions for representative canonical types", () => {
  const promptFor = item => buildCatalogGenerationPrompt({manifestRequirement:{presentationProfile:presentationProfileForItem(item)}});
  const trousers = promptFor({canonicalFamily:"bottom",canonicalType:"trousers"});
  assert.match(trousers, /waistband, hips, leg or skirt silhouette/i);
  assert.match(trousers, /Do not create shoulders, sleeves, a torso/i);
  const skirt = promptFor({canonicalFamily:"bottom",canonicalType:"maxi_skirt"});
  assert.match(skirt, /leg or skirt silhouette/i);
  const dress = promptFor({canonicalFamily:"one_piece",canonicalType:"dress"});
  assert.match(dress, /complete source-supported silhouette, construction and true length/i);
  assert.match(dress, /retain sleeves only when they exist/i);
  for (const item of [
    {canonicalFamily:"jewelry",canonicalType:"ring"},
    {canonicalFamily:"eyewear",canonicalType:"glasses"},
    {canonicalFamily:"small_leather_good",canonicalType:"card_holder"},
    {canonicalFamily:"headwear",canonicalType:"fedora"},
    {canonicalFamily:"headwear",canonicalType:"visor"},
  ]) {
    const prompt=promptFor(item);
    assert.match(prompt,/free-standing accessory product view/i,item.canonicalType);
    assert.doesNotMatch(prompt,/shoulders, sleeves, torso/i,item.canonicalType);
  }
});

test("unknown new-item metadata fails closed while persisted legacy jobs retain their old prompt", () => {
  assert.equal(presentationProfileForItem({canonicalFamily:"not_a_real_family",canonicalType:"mystery"}), null);
  const legacy=buildCatalogGenerationPrompt({manifestRequirement:{presentationProfile:"GHOST_MANNEQUIN_GARMENT"}});
  assert.match(legacy,/shoulders, sleeves, torso and hems/i);
});
