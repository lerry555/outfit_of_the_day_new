"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createOpenAiOutfitSelectorV2} = require("./openai_outfit_selector_v2");

function fixture(action = "generate_outfit") {
  return {
    selection: {action, context: {activity: {id: "theatre"}, environment: "indoor"},
      candidateItems: [{id: "top"}, {id: "bottom"}],
      currentOutfit: {itemIds: ["top", "old_bottom"]}},
    visualEvidence: [{id: "top", imageUrl: "https://example.test/approved.png"}],
  };
}
const items = [{itemId: "bottom", reason: "Stable color"}, {itemId: "top", reason: "Clean shape"}];
const raw = {items, compromises: ["No additional layer"], missingWardrobeNeeds: ["coat"]};

test("compact initial selector preserves all outfit decisions and sends the same data and photos", async () => {
  const calls = [];
  const selector = createOpenAiOutfitSelectorV2({env: {STYLIST_V2_COMPACT_INITIAL_SELECTOR: "true"},
    logger: null, executeStructured: async (request, trace) => { calls.push({request, trace}); return raw; }});
  const result = await selector.select(fixture());
  assert.deepEqual(result, {selectedItemIds: ["bottom", "top"], selectionReasons: items,
    compromises: raw.compromises, missingWardrobeNeeds: raw.missingWardrobeNeeds});
  const {request} = calls[0];
  assert.equal(request.schemaName, "stylist_v2_compact_outfit_selection");
  assert.deepEqual(request.schema.required, ["items", "compromises", "missingWardrobeNeeds"]);
  assert.equal(request.schema.properties.selectedItemIds, undefined);
  assert.match(request.input[0].content[0].text, /Return items in outfit order/);
  assert.equal(request.input[1].content.filter((p) => p.type === "input_image").length, 1);
  assert.equal(JSON.parse(request.input[1].content[0].text).candidateItems.length, 2);
});

test("compact variant is opt-in and does not change repairs or one-piece edits", async () => {
  const calls = [];
  const create = (env) => createOpenAiOutfitSelectorV2({env, logger: null,
    executeStructured: async (request) => { calls.push(request); return {}; }});
  await create({}).select(fixture());
  const canary = create({STYLIST_V2_COMPACT_INITIAL_SELECTOR: "true"});
  await canary.select(fixture(), {attempt: 2, feedback: {source: "quality_judge"}});
  await canary.select({...fixture("edit_outfit"), singleReplacement: {targetId: "old_bottom", candidateIds: ["bottom"]}});
  assert.deepEqual(calls.map((request) => request.schemaName),
      ["stylist_v2_outfit_selection", "stylist_v2_outfit_selection", "stylist_v2_single_replacement"]);
});

test("malformed compact output is not patched up and duplicate IDs still reach validation", async () => {
  const make = (output) => createOpenAiOutfitSelectorV2({env: {STYLIST_V2_COMPACT_INITIAL_SELECTOR: "true"},
    logger: null, executeStructured: async () => output});
  assert.equal(await make({...raw, items: [{itemId: "top"}]}).select(fixture()), null);
  const dup = await make({...raw, items: [items[0], items[0]]}).select(fixture());
  assert.deepEqual(dup.selectedItemIds, ["bottom", "bottom"]);
});
