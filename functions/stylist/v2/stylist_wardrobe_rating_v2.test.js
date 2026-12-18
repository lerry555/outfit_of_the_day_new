"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {projectWardrobeItemV2, clearWardrobeCacheV2, loadRevisionAwareWardrobeV2} = require("./firestore_wardrobe_tool_v2");
const {projectWardrobeItemForStylistV2} = require("./wardrobe_integrity_projection_v2");
const {compactWardrobeForModelV2} = require("./openai_stylist_model_port_v2");
const {buildHikingWardrobeCompromiseV2} = require("./stylist_outfit_compromise_v2");

test("unknown warmth and formality stay absent from model evidence across garment categories", () => {
  for (const [type, slot, layer] of [
    ["dress_shirt", "upper_body", "base"], ["trousers", "lower_body", "outer"],
    ["sneakers", "feet", "not_applicable"], ["winter_jacket", "upper_body", "outer"],
  ]) {
    for (const value of [undefined, null, "", "   ", false, true, [], [0], {}, "0x0", NaN, Infinity]) {
      const row = {canonicalType: type, bodySlots: ["wrong-slot"], layerPosition: "unsupported",
        formality: value, warmth: value};
      const read = projectWardrobeItemV2(type, row);
      const projected = projectWardrobeItemForStylistV2(read).item;
      assert.deepEqual(projected.bodySlots, [slot]);
      assert.equal(projected.layerPosition, layer);
      assert.equal(projected.formality, null);
      assert.equal(projected.warmth, null);
      for (const entry of [projected, {id: type, ...row}]) {
        const [model] = compactWardrobeForModelV2([entry]);
        assert.equal(Object.hasOwn(model, "formality"), false);
        assert.equal(Object.hasOwn(model, "warmth"), false);
      }
    }
  }
});

test("explicit numeric ratings and supported custom layers survive projection and cache", async () => {
  clearWardrobeCacheV2();
  const raw = {canonicalType: "dress_shirt", layerPosition: "mid", warmth: 0, formality: " 6 "};
  let reads = 0;
  const retrieve = () => loadRevisionAwareWardrobeV2({
    cacheKey: "unknown-ratings-fixture",
    loadRevision: async () => "2:1000:test:1",
    loadItems: async () => {
      reads++;
      return [projectWardrobeItemV2("known", raw),
        projectWardrobeItemV2("unknown", {canonicalType: "sneakers"})];
    },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const [known, unknown] = (await retrieve()).map((item) => projectWardrobeItemForStylistV2(item).item);
    const [modelKnown, modelUnknown] = compactWardrobeForModelV2([known, unknown]);
    assert.deepEqual([modelKnown.layerPosition, modelKnown.warmth, modelKnown.formality], ["mid", 0, 6]);
    assert.equal(unknown.warmth, null);
    assert.equal(Object.hasOwn(modelUnknown, "warmth"), false);
  }
  assert.equal(reads, 1);
});

test("hiking fallback ranks known zero separately from unknown but keeps the only available option", () => {
  const unknown = {id: "a-unknown", bodySlots: ["upper_body"], canonicalType: "t_shirt", layerPosition: "base"};
  const zero = {...unknown, id: "z-zero", warmth: 0};
  const known = {...unknown, id: "z-known", warmth: 3};
  for (const temp of [3, 21]) {
    const state = {context: {weather: {snapshot: {representativeTempC: temp}}, destination: {label: "Test route"}}};
    assert.deepEqual(buildHikingWardrobeCompromiseV2(state, "weather", [unknown, known, zero]).display.itemIds,
      [temp === 3 ? known.id : zero.id]);
    assert.deepEqual(buildHikingWardrobeCompromiseV2(state, "weather", [unknown, zero]).display.itemIds, [zero.id]);
    const only = buildHikingWardrobeCompromiseV2(state, "weather", [unknown]);
    assert.deepEqual(only.display.itemIds, [unknown.id]);
    assert.match(only.assistantText, /neber ako odpor/u);
  }
});
