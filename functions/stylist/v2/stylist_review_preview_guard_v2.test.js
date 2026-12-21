"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {selectionDecisionV2} = require("./stylist_one_brain_engine_v2");
const {clone, createEmptySessionStateV2} = require("./stylist_session_state_v2");

const cards = [
  {id: "tee", name: "Tri\u010dko", canonicalType: "t_shirt", bodySlots: ["upper_body"]},
  {id: "pants", name: "Nohavice", canonicalType: "trousers", bodySlots: ["lower_body"]},
  {id: "boots", name: "Turistick\u00e1 obuv", canonicalType: "hiking_boots", category: "footwear",
    bodySlots: ["feet"], safety: {hikingTechnical: true}},
];

async function run({action = "generate_outfit", context = {}, constraints = [], rejected = false} = {}) {
  const workingState = clone(createEmptySessionStateV2("test"));
  workingState.currentOutfit.itemIds = ["old"];
  Object.assign(workingState.context, context);
  const input = "Potrebujem novy outfit";
  const result = await selectionDecisionV2({action, intentSummary: input, requestedConstraints: constraints,
    request: {latestUserInput: input, clientCapabilities: {shoppingEnabled: true}}, workingState,
    toolResults: {}, wardrobeItems: cards, userStylePreferences: null,
    selectionPipeline: {async resolve() {
      return {selection: {selectedItemIds: cards.map(({id}) => id), selectionReasons: [],
        qualityReviewUnresolved: true, qualityReviewUnavailable: true,
        ...(rejected ? {qualityReviewRejected: true} : {})}, context: {}};
    }},
    languageGenerator: {async render() {assert.fail("no language call is needed for an unreviewed proposal");}},
  });
  assert.deepEqual(workingState.currentOutfit.itemIds, ["old"]);
  assert.equal(workingState.conversationMemory.pendingAction, null);
  assert.equal(result.qualityReviewUnavailable, true);
  assert.equal(result.resultingOutfit, undefined);
  assert.equal(result.quickReplies, undefined);
  return result;
}

test("ordinary review outage returns owned draft cards without changing the saved outfit", async () => {
  const result = await run({context: {environment: "indoor"}});
  assert.equal(result.action, "show_items");
  assert.deepEqual(result.display.itemIds, ["tee", "pants", "boots"]);
  assert.match(result.assistantText, /nepodarilo overi/u);
});

test("review outage never promotes an edit, unsafe terrain, mandatory constraints or a rejected draft", async () => {
  for (const options of [{action: "edit_outfit"}, {rejected: true}, {constraints: ["povinn\u00fd dress code"]},
    {context: {environment: "outdoor", activity: {id: "hiking"}, terrain: {surface: "rock", difficulty: "steep"}}},
    {context: {environment: "indoor", groundingRequirements: {weatherRequired: true}}}]) {
    const result = await run(options);
    assert.equal(result.action, "chat");
    assert.deepEqual(result.display.itemIds, []);
  }
});
