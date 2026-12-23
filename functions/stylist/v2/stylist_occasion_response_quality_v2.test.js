"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {deterministicLanguageFallbackV2} = require("./openai_stylist_language_v2");

test("formal interview fallback names the useful shirt and the actual footwear gap, in tykanie", () => {
  const selection = {selectedItemIds: ["shirt", "shoe"], compromises: [
    "Biele tenisky sú príliš neformálne, preto ich nenoste, ak viete zabezpečiť spoločenské topánky.",
  ]};
  const context = {selection: {action: "generate_outfit", context: {activity: {id: "work_event"}},
    verifiedWardrobeGap: {role: "feet", target: "business_formal", evidence: "complete_wardrobe_casual_only"}},
    candidateItems: [{id: "shirt", name: "Biela košeľa", canonicalType: "dress_shirt", bodySlots: ["upper_body"]},
      {id: "shoe", name: "Tenisky", canonicalType: "sneakers", bodySlots: ["feet"]}]};
  const text = deterministicLanguageFallbackV2(context, selection);
  assert.match(text, /Košeľa.*tenisky príliš ležérne.*nevidím vhodnejšiu spoločenskú obuv/u);
  assert.doesNotMatch(text, /nenoste|viete|odporučil túto kombináciu/u);
  delete context.selection.verifiedWardrobeGap;
  const unverified = deterministicLanguageFallbackV2(context, selection);
  assert.match(unverified, /tenisky príliš ležérne/u);
  assert.doesNotMatch(unverified, /nevidím vhodnejšiu|v šatníku|nenoste|viete/iu);
});

test("do not dismiss a layer in prose while displaying it as selected", () => {
  const {contradictsDisplayedLayerV2} = require("./openai_stylist_language_v2");
  const ctx = {candidateItems: [{id: "bomber", canonicalType: "bomber_jacket", layerPosition: "outer"}]};
  const selection = {selectedItemIds: ["bomber"]};
  assert.equal(contradictsDisplayedLayerV2("Dážď sa neočakáva, takže ďalšia vrstva nie je nutná.", ctx, selection), true);
  assert.equal(contradictsDisplayedLayerV2("Bundu môžeš zložiť, ak ti bude teplo.", ctx, selection), false);
  assert.equal(contradictsDisplayedLayerV2("Ďalšia vrstva nie je nutná.", ctx, {selectedItemIds: []}), false);
});
test("do not invent a zipper on a selected pullover", () => {
  const {mentionsUnverifiedFasteningV2} = require("./openai_stylist_language_v2");
  const ctx = {candidateItems: [{id: "pullover", name: "Biela mikina s kapucňou", canonicalType: "hoodie", bodySlots: ["upper_body"]},
    {id: "zip", name: "Mikina na zips", canonicalType: "zip_up_hoodie", bodySlots: ["upper_body"]}]};
  const text = "Mikina na zips je praktická vrstva, ktorú môžeš rozopnúť.";
  assert.equal(mentionsUnverifiedFasteningV2(text, ctx, {selectedItemIds: ["pullover"]}), true);
  assert.equal(mentionsUnverifiedFasteningV2(text, ctx, {selectedItemIds: ["zip"]}), false);
  assert.equal(mentionsUnverifiedFasteningV2("Mikinu môžeš odložiť.", ctx, {selectedItemIds: ["pullover"]}), false);
});
test("rounding a single event temperature never produces a duplicated interval", () => {
  const {formatTemperatureRangeSkV2, collapseDuplicateTemperatureRangesSkV2} = require("./stylist_temperature_text_v2");
  assert.equal(formatTemperatureRangeSkV2(12.1, 12.4), "12 °C");
  assert.equal(formatTemperatureRangeSkV2(-5.4, -4.7), "-5 °C");
  assert.equal(formatTemperatureRangeSkV2(-5, 1), "-5 až 1 °C");
  assert.equal(formatTemperatureRangeSkV2(null, null, 12.4), "12 °C");
  assert.equal(formatTemperatureRangeSkV2(null, null, null), null);
  assert.equal(collapseDuplicateTemperatureRangesSkV2("Asi 12 až 12 °C."), "Asi 12 °C.");
  assert.equal(collapseDuplicateTemperatureRangesSkV2("Bude -2 °C až −2 °C."), "Bude -2 °C.");
  assert.equal(collapseDuplicateTemperatureRangesSkV2("Vonku 12,5–12.5 °C."), "Vonku 12,5 °C.");
  assert.equal(collapseDuplicateTemperatureRangesSkV2("Rozsah −5 až 1 °C, výkop 15:00, približne 12 až 12 eur."), "Rozsah −5 až 1 °C, výkop 15:00, približne 12 až 12 eur.");
});

test("corporate party and reception inflections request formality but not if already specified",()=>{
 const {occasionKindV2,occasionQuestionV2}=require("./stylist_occasion_intent_v2");
 for (const phrase of ["firemny vecierok","firemnu oslavu","sluzobnu recepciu","pracovnu veceru"]) {
  const text="Zajtra idem na "+phrase+", co si mam obliect?";
  assert.equal(occasionKindV2(text),"formality");assert.ok(occasionQuestionV2("formality",text));
  assert.equal(occasionQuestionV2("formality",text+" Bude to smart casual."),null);
 }
 assert.equal(occasionKindV2("Zajtra idem na oslavu narodenin, co si mam obliect?"),null);
});
