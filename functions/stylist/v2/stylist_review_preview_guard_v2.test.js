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

for (const scenarioMode of ["current", "new"]) {
  test("unavailable review keeps the accepted outfit's scenario for a later edit, planner mode " + scenarioMode, async () => {
    const {createGroundedStylistChatV2Handler} = require("./stylist_production_grounding_guard_v2");
    const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
    const now = () => Date.parse("2026-09-10T09:30:00Z");
    const repository = createMemoryStylistSessionRepositoryV2({now});
    const key = {chatId: "offline", uid: "owner"};
    const original = clone(createEmptySessionStateV2(key.chatId));
    Object.assign(original.context, {activity: {id: "office", source: "user"}, environment: "indoor",
      date: {dateKey: "2026-09-10", source: "user"}, timeWindow: {key: "morning", source: "user"}});
    Object.assign(original.currentOutfit, {itemIds: ["tee", "pants", "boots"], intentSummary: "Do kancelárie",
      requestedConstraints: ["bez saka"], selectionReasonsByItemId: {tee: "Vrch.", pants: "Strih.", boots: "Obuv."}});
    await repository.ensure({...key, bootstrapState: original});
    const items = [...cards, {...cards[1], id: "other"}];
    const inputs = [];
    let checks = 0;
    const handler = createGroundedStylistChatV2Handler({
      db: {}, clock: now, logger: {}, sessionRepository: repository, resolveOpenAISecret: () => "offline",
      wardrobeToolFactory: () => ({retrieve: async () => items, materialize: async (ids) => items.filter(x => ids.includes(x.id))}),
      locationResolver: {resolve: async () => ({label: "Melbourne, Australia", providerId: "au",
        countryCode: "AU", granularity: "locality", timezone: "Australia/Melbourne", lat: -37.8, lng: 145})},
      weatherTool: {getForecast: async ({date, timeWindow}) => ({locationProviderId: "au", source: "open-meteo",
        dateKey: date.dateKey, timeWindowKey: timeWindow.key, fetchedAt: new Date(now()).toISOString(),
        snapshot: {representativeTempC: 12, willRain: true}})},
      brainFactory: () => ({brainTurn: async () => ({kind: "tool_request", selectionAction: "generate_outfit",
        statePatch: {scenarioMode}, requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]})}),
      selectorFactory: () => ({async select({selection}) {
        inputs.push(selection);
        const ids = ["tee", "other", "boots"];
        return {selectedItemIds: ids, selectionReasons: ids.map(itemId => ({itemId, reason: "Ladí."})),
          compromises: [], missingWardrobeNeeds: []};
      }}),
      judgeFactory: () => ({async judge() {
        if (++checks === 1) throw new Error("offline");
        return {verdict: "pass"};
      }}),
      languageFactory: () => ({render: async () => "Mením iba nohavice."}),
    });
    const send = (turnId, message) => handler({turnId, message, chatId: key.chatId, shoppingEnabled: true,
      supportsIndependentDisplayItems: true, clientContext: {todayDateKey: "2026-09-10", tomorrowDateKey: "2026-09-11"}},
    {auth: {uid: key.uid}});
    const query = "Čo si mám obliecť zajtra večer na huby do lesa pri Melbourne v Austrálii?";
    const reply = await send("failed", query);
    assert.equal(reply.action, "chat");
    assert.equal(inputs[0].context.activity.id, "foraging");
    assert.equal(inputs[0].context.weather.snapshot.willRain, true);
    assert.equal(reply.outfitChanged, false);
    assert.deepEqual(reply.displayItemIds, []);
    assert.equal(reply.quickReplyMode, "none");
    const saved = (await repository.get(key)).state;
    assert.deepEqual(saved.currentOutfit, original.currentOutfit);
    assert.deepEqual(saved.context, original.context);
    assert.deepEqual(saved.scenarioMemory, original.scenarioMemory);
    assert.deepEqual(await send("failed", query), reply);
    assert.equal(checks, 1);
    const edited = await send("edit", "Vymeň nohavice.");
    assert.equal(edited.action, "edit_outfit");
    assert.equal(inputs[1].context.activity.id, "office");
    assert.equal(inputs[1].context.weather, null);
    assert.equal(inputs[1].originalIntentSummary, original.currentOutfit.intentSummary);
    assert.deepEqual(inputs[1].requestedConstraints, original.currentOutfit.requestedConstraints);
    assert.deepEqual((await repository.get(key)).state.currentOutfit.itemIds, ["tee", "other", "boots"]);
    assert.equal(checks, 2);
  });
}
