"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {enrichIdentity} = require("../../wardrobe_ontology_v2");
const {createOpenAiSimpleAgentExecutorV1} = require("../simple_stylist_agent_v1");
const {SELECTOR_MODEL, SELECTOR_REASONING_EFFORT, selectorPromptV2, createOpenAiOutfitSelectorV2} =
  require("./openai_outfit_selector_v2");
const {JUDGE_MODEL, JUDGE_REASONING_EFFORT, judgeInputV2, judgePromptV2, judgeVisualEvidenceV2, createOpenAiOutfitQualityJudgeV2} =
  require("./openai_outfit_quality_judge_v2");
const {
  LANGUAGE_MODEL,
  LANGUAGE_REASONING_EFFORT,
  containsForbiddenLanguageV2,
  createOpenAiStylistLanguageV2,
  deterministicLanguageFallbackV2,
  formatTemperatureRangeSkV2,
  languagePromptV2,
} = require("./openai_stylist_language_v2");
const {buildSelectionContextV2} = require("./stylist_selection_context_v2");
const {createStylistSelectionPipelineV2, validateSelectionV2} =
  require("./stylist_selection_pipeline_v2");
const {projectWardrobeItemForStylistV2} = require("./wardrobe_integrity_projection_v2");
const {createStylistOneBrainEngineV2} = require("./stylist_one_brain_engine_v2");
const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {createEmptySessionStateV2} = require("./stylist_session_state_v2");
const {schemaForStageV2} = require("./openai_one_brain_model_port_v2");
const {createStylistChatV2Handler} = require("./stylist_production_bridge_one_brain_v2");

function item(id, canonicalType, overrides = {}) {
  return {
    id,
    name: id,
    ontologyVersion: "2.0.0",
    ...enrichIdentity(canonicalType),
    colorProfile: {primary: {family: "black"}, secondary: null, accents: []},
    colors: ["black"],
    warmth: 4,
    formality: 4,
    styles: ["casual"],
    patterns: [],
    fit: "regular",
    safety: {hikingTechnical: false},
    occasionFit: [],
    seasons: ["spring", "summer", "autumn", "winter"],
    imageUrl: "data:image/png;base64,AA==",
    ...overrides,
  };
}

function inputFor(wardrobeItems, overrides = {}) {
  return {
    action: "generate_outfit",
    intentSummary: "Vyber súdržný outfit podľa dodaného kontextu.",
    requestedConstraints: [],
    request: {latestUserInput: "Prosím outfit."},
    session: {
      context: {activity: null, environment: "outdoor", date: null, timeWindow: null,
        terrain: null, weather: null, destination: null, eventLocation: null},
      currentOutfit: {itemIds: [], selectionReasonsByItemId: {}},
    },
    toolResults: {authorizedEditScope: null},
    wardrobeItems,
    logger: {warn() {}, info() {}},
    ...overrides,
  };
}

function output(ids, reasons = null, compromises = [], missingWardrobeNeeds = []) {
  return {
    selectedItemIds: ids,
    selectionReasons: ids.map((id) => ({itemId: id, reason: reasons?.[id] || `Dôvod pre ${id}.`})),
    compromises,
    missingWardrobeNeeds,
  };
}

test("A, N, O: mild formal context rejects an over-warm visual guess and retries exactly once", async () => {
  const boots = item("dark-boots", "winter_boots", {warmth: 9, formality: 2,
    seasons: ["autumn", "winter"], occasionFit: ["winter_outdoor", "casual_wear"]});
  const sneakers = item("white-sneakers", "sneakers", {warmth: 4, formality: 2,
    seasons: ["spring", "summer", "autumn"], occasionFit: ["everyday_casual", "streetwear"]});
  let selectorCalls = 0;
  const pipeline = createStylistSelectionPipelineV2({
    selector: {select: async () => ++selectorCalls === 1 ?
      output(["dark-boots"], {"dark-boots": "Sú tmavé, preto pôsobia formálnejšie."}) :
      output(["white-sneakers"], {"white-sneakers": "Sú menej teplé a sú sezónne primerané."},
        ["Šatník nemá ideálnu formálnu obuv."], ["formálnejšia prechodná obuv"])},
    judge: {judge: async (_context, selection) => selection.selectedItemIds.includes("dark-boots") ? {
      verdict: "retry",
      problems: ["Vizuálna tmavosť neprebíja warmth 9 a zimné funkcie v miernom počasí."],
      retryGuidance: "Porovnaj ne-vizuálne sezónne a tepelné fakty.",
    } : {verdict: "pass", problems: [], retryGuidance: null}},
    logger: {warn() {}, info() {}},
  });
  const resolved = await pipeline.resolve(inputFor([boots, sneakers], {
    intentSummary: "Formálnejšia udalosť v septembri.",
    session: {...inputFor([]).session, context: {...inputFor([]).session.context,
      date: {dateKey: "2026-09-20"}, weather: {snapshot: {minTempC: 14, maxTempC: 20}}}},
  }));
  assert.deepEqual(resolved.selection.selectedItemIds, ["white-sneakers"]);
  assert.equal(selectorCalls, 2);
  assert.ok(resolved.selection.compromises.length);
  assert.equal(Object.isFrozen(resolved.selection), true);
  assert.doesNotMatch(selectorPromptV2(), /wedding|svadba|september/i);
  assert.doesNotMatch(judgePromptV2(), /wedding|svadba|september/i);
});

test("B: no ideal formal footwear remains an explicit, non-fabricated compromise", async () => {
  const wardrobe = [item("only-sneakers", "sneakers", {formality: 2})];
  const pipeline = createStylistSelectionPipelineV2({
    selector: {select: async () => output(["only-sneakers"], null,
      ["Dostupná obuv je menej formálna."], ["formálna obuv"])},
    judge: {judge: async () => ({verdict: "pass", problems: [], retryGuidance: null})},
  });
  const result = await pipeline.resolve(inputFor(wardrobe));
  assert.deepEqual(result.selection.selectedItemIds, ["only-sneakers"]);
  assert.deepEqual(result.selection.missingWardrobeNeeds, ["formálna obuv"]);
});

test("generate_outfit repairs missing core coverage before Judge and freezes a complete outfit", async () => {
  const wardrobe = [
    item("shirt", "t_shirt"),
    item("hoodie", "hoodie"),
    item("pants", "jeans"),
    item("shoes", "sneakers"),
  ];
  let selectorCalls = 0;
  let judgeCalls = 0;
  let repairFeedback = null;
  const pipeline = createStylistSelectionPipelineV2({
    selector: {select: async (_context, options) => {
      selectorCalls += 1;
      if (selectorCalls === 1) return output(["shirt", "hoodie"]);
      repairFeedback = options.feedback;
      return output(["shirt", "hoodie", "pants", "shoes"]);
    }},
    judge: {judge: async (_context, selection) => {
      judgeCalls += 1;
      assert.deepEqual(selection.selectedItemIds, ["shirt", "hoodie", "pants", "shoes"]);
      return {verdict: "pass", problems: [], retryGuidance: null};
    }},
    logger: {warn() {}, info() {}},
  });
  const result = await pipeline.resolve(inputFor(wardrobe));
  assert.deepEqual(result.selection.selectedItemIds, ["shirt", "hoodie", "pants", "shoes"]);
  assert.equal(selectorCalls, 2);
  assert.equal(judgeCalls, 1);
  assert.equal(repairFeedback.source, "deterministic_contract");
  assert.deepEqual(repairFeedback.problems, [
    "selection_core_coverage_missing:lower_body",
    "selection_core_coverage_missing:feet",
  ]);
});

test("generate_outfit core coverage is availability-aware and accepts full-body coverage", () => {
  const shoesOnly = buildSelectionContextV2(inputFor([item("shoes", "sneakers")]));
  assert.deepEqual(validateSelectionV2(output(["shoes"]), shoesOnly).errors, []);

  const dress = item("dress", "dress", {bodySlots: ["full_body"]});
  const shoes = item("shoes", "sneakers");
  const fullBody = buildSelectionContextV2(inputFor([dress, shoes]));
  assert.deepEqual(validateSelectionV2(output(["dress", "shoes"]), fullBody).errors, []);
});

test("an incomplete Judge retry cannot replace the first complete frozen selection", async () => {
  const wardrobe = [item("top", "t_shirt"), item("bottom", "jeans"), item("shoes", "sneakers")];
  let selectorCalls = 0;
  const pipeline = createStylistSelectionPipelineV2({
    selector: {select: async () => ++selectorCalls === 1 ?
      output(["top", "bottom", "shoes"]) : output(["top"])},
    judge: {judge: async () => ({verdict: "retry", problems: ["Skontroluj celý outfit."],
      retryGuidance: "Zlepši súdržnosť bez straty základného pokrytia."})},
    logger: {warn() {}, info() {}},
  });
  const result = await pipeline.resolve(inputFor(wardrobe));
  assert.deepEqual(result.selection.selectedItemIds, ["top", "bottom", "shoes"]);
  assert.equal(selectorCalls, 2);
});

test("C through G: generic context can preserve winter, rain, hike, summer and visual-style outcomes", async (t) => {
  const cases = [
    ["actual cold winter", "winter-boots", item("winter-boots", "winter_boots", {warmth: 9})],
    ["rainy cold city walk", "chelsea", item("chelsea", "chelsea_boots", {warmth: 6})],
    ["normal hike compromise", "trail-sneakers", item("trail-sneakers", "sneakers", {outfitFunctions: ["walking"]})],
    ["summer casual", "summer-sneakers", item("summer-sneakers", "sneakers", {seasons: ["summer"]})],
    ["visual dinner style", "sleek-chelsea", item("sleek-chelsea", "chelsea_boots", {formality: 6})],
  ];
  for (const [name, expected, selected] of cases) {
    await t.test(name, async () => {
      const pipeline = createStylistSelectionPipelineV2({
        selector: {select: async () => output([expected])},
        judge: {judge: async () => ({verdict: "pass", problems: [], retryGuidance: null})},
      });
      const result = await pipeline.resolve(inputFor([selected], {intentSummary: name}));
      assert.deepEqual(result.selection.selectedItemIds, [expected]);
    });
  }
});

test("H: an item edit cannot drop retained pieces or expand authorization", async () => {
  const top = item("top", "t_shirt");
  const jeans = item("jeans", "jeans");
  const oldShoes = item("old-shoes", "sneakers");
  const newShoes = item("new-shoes", "sneakers");
  let calls = 0;
  const pipeline = createStylistSelectionPipelineV2({
    selector: {select: async () => ++calls === 1 ? output(["new-shoes"]) :
      output(["top", "jeans", "new-shoes"])},
    judge: {judge: async () => ({verdict: "pass", problems: [], retryGuidance: null})},
  });
  const result = await pipeline.resolve(inputFor([top, jeans, oldShoes, newShoes], {
    action: "edit_outfit",
    session: {...inputFor([]).session, currentOutfit: {
      itemIds: ["top", "jeans", "old-shoes"],
      selectionReasonsByItemId: {top: "retained top", jeans: "retained jeans", "old-shoes": "old"},
    }},
    toolResults: {authorizedEditScope: {
      replaceItemIds: ["old-shoes"], retainItemIds: ["top", "jeans"],
      allowedSlots: ["feet"], allowedCategories: [], allowRemovalOnly: false,
    }},
  }));
  assert.deepEqual(result.selection.selectedItemIds, ["top", "jeans", "new-shoes"]);
  assert.equal(calls, 2);
  assert.equal(result.selection.selectionReasons.find((entry) => entry.itemId === "top").reason, "retained top");
});


test("focused edit chooses one owned garment and preserves order and reasons", async (t) => {
  for (const [type, slot] of [["hoodie", "upper_body"], ["t_shirt", "upper_body"],
    ["jeans", "lower_body"], ["sneakers", "feet"]]) {
    await t.test(type, async () => {
      const current = ["first", "old", "last"];
      const wardrobe = [item("first", "blazer"), item("old", type), item("last", "hat"),
        item("new", type), item("another", type), item("unrelated", "dress")];
      const calls = [];
      const selector = createOpenAiOutfitSelectorV2({logger: {},
        async executeStructured(request) {
          calls.push(request);
          assert.deepEqual(request.schema.properties.replacementItemId.enum, ["new", "another"]);
          assert.equal(request.reasoningEffort, "low");
          return {replacementItemId: "new", reason: "A suitable alternative.",
            compromises: ["Existing weather limitation"], missingWardrobeNeeds: ["Rain layer"]};
        },
      });
      const pipeline = createStylistSelectionPipelineV2({selector, logger: {}, judge: {
        async judge(_context, selection) {
          assert.deepEqual(selection.selectedItemIds, ["first", "new", "last"]);
          return {verdict: "pass"};
        },
      }});
      const result = await pipeline.resolve(inputFor(wardrobe, {
        action: "edit_outfit", singleReplacementOnly: true,
        session: {...inputFor([]).session, currentOutfit: {
          itemIds: current, selectionReasonsByItemId: {first: "keep first", last: "keep last"},
        }},
        toolResults: {authorizedEditScope: {
          replaceItemIds: ["old"], retainItemIds: [], allowedSlots: [slot],
          allowedCategories: [type], allowRemovalOnly: false,
        }},
      }));
      assert.equal(calls.length, 1);
      assert.deepEqual(result.selection.selectionReasons, [
        {itemId: "first", reason: "keep first"}, {itemId: "new", reason: "A suitable alternative."},
        {itemId: "last", reason: "keep last"},
      ]);
      assert.deepEqual(result.selection.compromises, ["Existing weather limitation"]);
      assert.deepEqual(result.selection.missingWardrobeNeeds, ["Rain layer"]);
    });
  }
});

test("focused edit retries with standard effort without accepting an unauthorized ID", async () => {
  const calls = [];
  const selector = createOpenAiOutfitSelectorV2({logger: {}, async executeStructured(request) {
    calls.push(request.reasoningEffort);
    return {replacementItemId: "not-in-the-wardrobe", reason: "not allowed"};
  }});
  const pipeline = createStylistSelectionPipelineV2({selector, logger: {}, judge: {
    async judge() { assert.fail("Invalid edit must not reach the Judge"); },
  }});
  await assert.rejects(() => pipeline.resolve(inputFor([item("old", "hoodie"), item("new", "hoodie")], {
    action: "edit_outfit", singleReplacementOnly: true,
    session: {...inputFor([]).session, currentOutfit: {itemIds: ["old"], selectionReasonsByItemId: {}}},
    toolResults: {authorizedEditScope: {
      replaceItemIds: ["old"], retainItemIds: [], allowedSlots: ["upper_body"],
      allowedCategories: ["hoodie"], allowRemovalOnly: false,
    }},
  })), {code: "selector_validation_failed"});
  assert.deepEqual(calls, ["low", SELECTOR_REASONING_EFFORT]);
});

test("I and J: production-enabled non-mutating turns bypass every selection stage and preserve outfit", async (t) => {
  const cases = [
    {name: "chat", action: "chat", message: "Ako spolu fungujú farby v tomto outfite?", tool: false},
    {name: "show_items", action: "show_items", message: "Ukáž mi kúsky z aktuálneho outfitu.",
      scope: "current_outfit", displayIds: ["top", "bottom", "shoes"]},
    {name: "explain_outfit", action: "explain_outfit", message: "Vysvetli mi tento outfit.",
      scope: "current_outfit"},
    {name: "alternatives question", action: "show_items", message: "Aké alternatívy mám k týmto topánkam?",
      scope: "full_relevant", displayIds: ["alt-shoes"]},
    {name: "current outfit explanation", action: "explain_outfit",
      message: "Prečo presne tieto kúsky spolu fungujú?", scope: "current_outfit"},
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const repository = createMemoryStylistSessionRepositoryV2({now: () => 1_789_000_000_000});
      const wardrobe = [
        item("top", "t_shirt"), item("bottom", "jeans"),
        item("shoes", "sneakers"), item("alt-shoes", "sneakers"),
      ];
      const currentIds = ["top", "bottom", "shoes"];
      const reasons = {top: "Pôvodný vrch.", bottom: "Pôvodný spodok.", shoes: "Pôvodná obuv."};
      const calls = {selector: 0, judge: 0, language: 0};
      const handler = createStylistChatV2Handler({
        db: {}, admin: {}, logger: {warn() {}, info() {}}, resolveOpenAISecret: () => "unused",
        sessionRepository: repository,
        brainFactory: () => ({async brainTurn(input) {
          if (!scenario.scope) {
            return {kind: "final", pendingReplyDisposition: "none", statePatch: {},
              selectionHandoffIntent: "non_mutating", selectionAction: null,
              result: {action: scenario.action, assistantText: "Jasné, outfit nemením.",
                display: {kind: "none", itemIds: []}}};
          }
          if (input.stage === "tools") {
            return {kind: "tool_request", pendingReplyDisposition: "none", statePatch: {},
              requests: [{tool: "wardrobe", scope: scenario.scope, category: null, editScope: null}],
              selectionHandoffIntent: "non_mutating", selectionAction: null,
              selectionIntentSummary: null, selectionConstraints: []};
          }
          return {kind: "final", statePatch: {}, result: {
            action: scenario.action,
            assistantText: "Tu je odpoveď bez zmeny outfitu.",
            display: {kind: scenario.displayIds ? "items" : "none", itemIds: scenario.displayIds || []},
          }};
        }}),
        selectorFactory: () => ({async select() { calls.selector += 1; throw new Error("unexpected_selector"); }}),
        judgeFactory: () => ({async judge() { calls.judge += 1; throw new Error("unexpected_judge"); }}),
        languageFactory: () => ({async render() { calls.language += 1; throw new Error("unexpected_language"); }}),
        wardrobeToolFactory: () => ({
          async retrieve() { return structuredClone(wardrobe); },
          async materialize(ids, reasonMap) {
            const byId = new Map(wardrobe.map((entry) => [entry.id, entry]));
            return ids.map((id) => ({...byId.get(id), stylistSelectionReason: reasonMap[id]}));
          },
        }),
        locationResolver: {async resolve() { return null; }},
        weatherTool: {async getForecast() { return null; }},
        shoppingToolFactory: () => ({async search() { return {candidateIds: [], appliedHardConstraints: []}; }}),
      });
      const response = await handler({
        v2SessionId: `non-mutating-${scenario.name.replace(/\s+/g, "-")}`,
        turnId: "turn-1", message: scenario.message,
        currentOutfitItemIds: currentIds,
        currentSelectionReasons: Object.entries(reasons).map(([itemId, reason]) => ({itemId, reason})),
        shoppingEnabled: false,
        clientContext: {todayDateKey: "2026-09-16", tomorrowDateKey: "2026-09-17",
          timezoneOffsetMinutes: 120},
      }, {auth: {uid: "user"}});
      const stored = await repository.get({uid: "user", chatId: response.sessionId});
      assert.equal(["generate_outfit", "edit_outfit"].includes(response.action), false);
      assert.deepEqual(new Set(response.resultingOutfitItemIds), new Set(currentIds));
      assert.deepEqual(stored.state.currentOutfit.itemIds, currentIds);
      assert.deepEqual(stored.state.currentOutfit.selectionReasonsByItemId, reasons);
      assert.deepEqual(calls, {selector: 0, judge: 0, language: 0});
    });
  }
});

test("K and L: deterministic Slovak fallback is direct for weather, negatives, compromises and missing weather", () => {
  assert.equal(formatTemperatureRangeSkV2(-5, 1), "-5 až 1 °C");
  assert.equal(containsForbiddenLanguageV2("Jasné — vybral som túto bundu."), true);
  assert.equal(containsForbiddenLanguageV2("K tomu by som dal tmavé rifle 🙂"), false);
  assert.equal(containsForbiddenLanguageV2("Perfektné 🙂🔥"), true);
  assert.equal(containsForbiddenLanguageV2("Vybral som bundu; tú budeš potrebovať."), true);
  assert.doesNotMatch(languagePromptV2(), /Jasné —/u);
  const wardrobe = [
    item("top", "t_shirt"), item("bottom", "jeans"), item("shoes", "sneakers"),
  ];
  const ordinary = buildSelectionContextV2(inputFor(wardrobe, {
    session: {...inputFor([]).session, context: {...inputFor([]).session.context,
      weather: {snapshot: {minTempC: 11, maxTempC: 16}}}},
  }));
  const negative = buildSelectionContextV2(inputFor(wardrobe, {
    session: {...inputFor([]).session, context: {...inputFor([]).session.context,
    weather: {snapshot: {minTempC: -5, maxTempC: 1}}}}}));
  const withoutWeather = buildSelectionContextV2(inputFor(wardrobe));
  const selection = output(["top", "bottom", "shoes"]);
  assert.equal(deterministicLanguageFallbackV2(ordinary, selection),
    "Zo šatníka by som ti odporučil túto kombináciu: top, bottom a shoes. Vonku má byť približne 11 až 16 °C.");
  assert.equal(deterministicLanguageFallbackV2(negative, selection),
    "Zo šatníka by som ti odporučil túto kombináciu: top, bottom a shoes. Vonku má byť približne -5 až 1 °C.");
  assert.equal(deterministicLanguageFallbackV2(withoutWeather, selection),
    "Zo šatníka by som ti odporučil túto kombináciu: top, bottom a shoes.");
  assert.equal(deterministicLanguageFallbackV2(withoutWeather,
    output(["top", "bottom", "shoes"], null, ["Dostupná obuv je menej formálna."])),
  "Zo šatníka by som ti odporučil túto kombináciu: top, bottom a shoes. Dostupná obuv je menej formálna.");
  for (const text of [deterministicLanguageFallbackV2(ordinary, selection),
    deterministicLanguageFallbackV2(negative, selection)]) {
    assert.doesNotMatch(text, /[—–]|by som zvolil|ja by som si dal/iu);
  }
});

test("Language provider failure and forbidden generated prose use the exact human fallback", async () => {
  const context = buildSelectionContextV2(inputFor([
    item("top", "t_shirt"), item("bottom", "jeans"), item("shoes", "sneakers"),
  ], {session: {...inputFor([]).session, context: {...inputFor([]).session.context,
    weather: {snapshot: {minTempC: 11, maxTempC: 16}}}}}));
  const selection = output(["top", "bottom", "shoes"]);
  const expected = "Zo šatníka by som ti odporučil túto kombináciu: top, bottom a shoes. Vonku má byť približne 11 až 16 °C.";
  const failed = createOpenAiStylistLanguageV2({
    executeStructured: async () => { throw new Error("provider_unavailable"); },
    logger: {warn() {}, info() {}},
  });
  const forbidden = createOpenAiStylistLanguageV2({
    executeStructured: async () => ({assistantText: "Jasné — ja by som zvolil tento outfit."}),
    logger: {warn() {}, info() {}},
  });
  assert.equal(await failed.render(context, selection), expected);
  assert.equal(await forbidden.render(context, selection), expected);
  const conversational = "K tomu by som dal aj tmavé rifle. Pekne to celé spojí 🙂";
  const friendly = createOpenAiStylistLanguageV2({
    executeStructured: async () => ({assistantText: conversational}),
    logger: {warn() {}, info() {}},
  });
  assert.equal(await friendly.render(context, selection), conversational);
});

test("M: legacy chinos are repaired for the stylist without rewriting wardrobe data", () => {
  const raw = item("grey-chinos", "chinos", {
    canonicalFamily: "top", bodySlots: ["upper_body"], layerPosition: "base",
  });
  const before = structuredClone(raw);
  const result = projectWardrobeItemForStylistV2(raw);
  assert.deepEqual(raw, before);
  assert.equal(result.item.canonicalFamily, "bottom");
  assert.deepEqual(result.item.bodySlots, ["lower_body"]);
  assert.equal(result.item.layerPosition, "outer");
  assert.deepEqual(result.diagnostics.map(({code}) => code), [
    "canonical_family_normalized", "body_slots_normalized", "layer_position_normalized",
  ]);
  assert.equal(result.item.formality, raw.formality);
  assert.equal(result.item.warmth, raw.warmth);
  assert.deepEqual(projectWardrobeItemForStylistV2(result.item).diagnostics, []);
});

test("Judge transport failure keeps a valid Selector result", async () => {
  const pipeline = createStylistSelectionPipelineV2({
    selector: {select: async () => output(["shoes"])},
    judge: {judge: async () => { throw new Error("temporary"); }},
    logger: {warn() {}, info() {}},
  });
  const result = await pipeline.resolve(inputFor([item("shoes", "sneakers")]));
  assert.deepEqual(result.selection.selectedItemIds, ["shoes"]);
});

test("Selector retry transport failure freezes the first structurally valid result", async () => {
  let calls = 0;
  const pipeline = createStylistSelectionPipelineV2({
    selector: {select: async () => {
      calls += 1;
      if (calls === 2) throw new Error("retry unavailable");
      return output(["shoes"]);
    }},
    judge: {judge: async () => ({verdict: "retry", problems: ["material issue"],
      retryGuidance: "try once"})},
    logger: {warn() {}, info() {}},
  });
  const result = await pipeline.resolve(inputFor([item("shoes", "sneakers")]));
  assert.deepEqual(result.selection.selectedItemIds, ["shoes"]);
  assert.equal(calls, 2);
});

test("multimodal transport keeps store:false and does not log image URLs", async () => {
  let body;
  const log = [];
  const execute = createOpenAiSimpleAgentExecutorV1({
    fetchImpl: async (_url, request) => {
      body = JSON.parse(request.body);
      return {ok: true, status: 200, headers: {get: () => null}, json: async () => ({
        id: "response-test", model: "gpt-5.6-terra", output_text: "{\"ok\":true}", usage: {},
      })};
    },
    resolveOpenAISecret: () => "test-secret",
    logger: {info: (...args) => log.push(args), warn: (...args) => log.push(args)},
  });
  await execute({
    model: "gpt-5.6-terra", reasoningEffort: "medium",
    schemaName: "test", schema: {type: "object", additionalProperties: false,
      required: ["ok"], properties: {ok: {type: "boolean"}}},
    input: [{role: "user", content: [
      {type: "input_text", text: "item one"},
      {type: "input_image", image_url: "data:image/png;base64,ZmFrZQ==", detail: "low"},
    ]}],
  });
  assert.equal(body.store, false);
  assert.equal(body.input[0].content[1].type, "input_image");
  assert.doesNotMatch(JSON.stringify(log), /ZmFrZQ/);
});

test("production routing is explicit and keeps quality-critical stages on Terra medium", () => {
  assert.deepEqual([SELECTOR_MODEL, SELECTOR_REASONING_EFFORT], ["gpt-5.6-terra", "medium"]);
  assert.deepEqual([JUDGE_MODEL, JUDGE_REASONING_EFFORT], ["gpt-5.6-terra", "medium"]);
  assert.deepEqual([LANGUAGE_MODEL, LANGUAGE_REASONING_EFFORT], ["gpt-5.6-luna", "low"]);
  const actions = schemaForStageV2("answer", false, "non_mutating").properties.action.enum;
  assert.equal(actions.includes("generate_outfit"), false);
  assert.equal(actions.includes("edit_outfit"), false);
  const toolsSchema = schemaForStageV2("tools", true);
  assert.ok(toolsSchema.required.includes("selectionHandoffIntent"));
  assert.deepEqual(toolsSchema.properties.selectionHandoffIntent.enum,
    ["non_mutating", "generate_outfit", "edit_outfit"]);
});

test("51 candidates remain selectable while visual evidence is bounded to 24", () => {
  const wardrobe = Array.from({length: 51}, (_value, index) =>
    item(`candidate-${index}`, index % 2 ? "sneakers" : "t_shirt"));
  const context = buildSelectionContextV2(inputFor(wardrobe));
  assert.equal(context.selection.candidateItems.length, 51);
  assert.equal(context.visualEvidence.length, 24);
  assert.equal(new Set(context.visualEvidence.map((entry) => entry.id)).size, 24);
});

test("Judge receives a selected image outside the Selector 24-image sample and stays bounded to 16", () => {
  const wardrobe = Array.from({length: 30}, (_value, index) =>
    item(`candidate-${index}`, index % 2 ? "sneakers" : "t_shirt", {
      imageUrl: `https://images.invalid/item-${index}.png`,
    }));
  const context = buildSelectionContextV2(inputFor(wardrobe));
  const selectedId = "candidate-29";
  assert.equal(context.visualEvidence.some((entry) => entry.id === selectedId), false);
  const selection = output([selectedId]);
  const evidence = judgeVisualEvidenceV2(context, selection);
  assert.equal(evidence.length, 16);
  assert.equal(evidence[0].id, selectedId);
  assert.equal(evidence[0].imageUrl, "https://images.invalid/item-29.png");
  const input = judgeInputV2(context, selection);
  const content = input[1].content;
  const selectedLabelIndex = content.findIndex((entry) => entry.type === "input_text" &&
    entry.text.includes(`Vybraný vizuálny dôkaz pre itemId ${selectedId}`));
  assert.ok(selectedLabelIndex > 0);
  assert.equal(content[selectedLabelIndex + 1].image_url, "https://images.invalid/item-29.png");
  assert.equal(content.filter((entry) => entry.type === "input_image").length, 16);
});

test("typed selection handoff preserves generate/edit continuations and blocks answer-stage ranking", async (t) => {
  const requestFor = (chatId, message) => ({
    chatId, turnId: "turn-1", expectedSessionRevision: 0,
    latestUserInput: message, explicitUiActionId: null,
    freshClientObservations: {},
    clientCapabilities: {shoppingEnabled: false, supportsProgress: false,
      todayDateKey: "2026-09-16", tomorrowDateKey: "2026-09-17", timezoneOffsetMinutes: 120,
      recentHistory: []},
  });
  const basePorts = (wardrobe) => ({
    wardrobeTool: {async retrieve() { return structuredClone(wardrobe); }},
    locationResolver: {async resolve() { return null; }},
    weatherTool: {async getForecast() { return null; }},
    shoppingTool: {async search() { return {candidateIds: [], appliedHardConstraints: []}; }},
  });

  for (const action of ["generate_outfit", "edit_outfit"]) {
    await t.test(`${action} pendingResumeAction wins when tool selectionAction is missing`, async () => {
      const chatId = `pending-${action}`;
      const repository = createMemoryStylistSessionRepositoryV2({now: () => 1_789_000_000_000});
      const state = structuredClone(createEmptySessionStateV2(chatId));
      const wardrobe = [item("top", "t_shirt"), item("bottom", "jeans"),
        item("old-shoes", "sneakers"), item("new-shoes", "sneakers")];
      if (action === "edit_outfit") {
        state.currentOutfit.itemIds = ["top", "bottom", "old-shoes"];
        state.currentOutfit.selectionReasonsByItemId = {
          top: "Pôvodný vrch.", bottom: "Pôvodný spodok.", "old-shoes": "Pôvodná obuv.",
        };
        state.currentOutfit.revision = 1;
      } else {
        state.context.terrain.condition = "wet";
      }
      state.conversationMemory.pendingQuestion = {
        type: "question", field: "date", question: "Na ktorý deň?", actionId: "clarify_date",
        acceptsYesNo: false, resumeAction: action,
      };
      await repository.ensure({uid: "user", chatId, bootstrapState: state});
      let selectorCalls = 0;
      const engine = createStylistOneBrainEngineV2({
        sessionRepository: repository,
        ...basePorts(wardrobe),
        stylistBrain: {async brainTurn() {
          return {kind: "tool_request", pendingReplyDisposition: "answer", statePatch: {},
            requests: [{tool: "wardrobe",
              scope: action === "edit_outfit" ? "current_outfit_plus_category" : "full_relevant",
              category: action === "edit_outfit" ? "sneakers" : null,
              editScope: action === "edit_outfit" ? {
                replaceItemIds: ["old-shoes"], retainItemIds: [],
                allowedSlots: ["feet"], allowedCategories: ["sneakers"], allowRemovalOnly: false,
              } : null}],
            selectionHandoffIntent: "non_mutating",
            selectionAction: null,
            selectionIntentSummary: null,
            selectionConstraints: [],
          };
        }},
        selectionPipeline: {async resolve(args) {
          selectorCalls += 1;
          assert.equal(args.action, action);
          const ids = action === "edit_outfit" ? ["top", "bottom", "new-shoes"] :
            ["top", "bottom", "new-shoes"];
          const reasons = action === "edit_outfit" ? {
            top: "Pôvodný vrch.", bottom: "Pôvodný spodok.", "new-shoes": "Nová obuv.",
          } : null;
          return {selection: Object.freeze(output(ids, reasons)),
            context: {candidateItems: wardrobe, selection: {action, context: {}}}};
        }},
        languageGenerator: {async render() { return "Zvoľ pripravenú kombináciu."; }},
      });
      const result = await engine.resolveTurn({
        uid: "user", request: requestFor(chatId, "Budúci týždeň."),
      });
      assert.equal(result.action, action);
      assert.equal(selectorCalls, 1);
      assert.deepEqual(result.resultingOutfit.itemIds, ["top", "bottom", "new-shoes"]);
    });
  }

  await t.test("answer-stage Brain IDs never become authoritative", async () => {
    const repository = createMemoryStylistSessionRepositoryV2({now: () => 1_789_000_000_000});
    const wardrobe = [item("top", "t_shirt"), item("bottom", "jeans"), item("shoes", "sneakers")];
    let calls = 0;
    const engine = createStylistOneBrainEngineV2({
      sessionRepository: repository,
      ...basePorts(wardrobe),
      stylistBrain: {async brainTurn(input) {
        calls += 1;
        if (input.stage === "tools") {
          return {kind: "tool_request", pendingReplyDisposition: "none", statePatch: {},
            requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}],
            selectionHandoffIntent: "non_mutating", selectionAction: null,
            selectionIntentSummary: null, selectionConstraints: []};
        }
        return {kind: "final", statePatch: {}, result: {
          action: "generate_outfit", assistantText: "Toto nemá byť autoritatívne.",
          resultingOutfit: {itemIds: ["top", "bottom", "shoes"],
            selectionReasonsByItemId: {top: "x", bottom: "x", shoes: "x"},
            compromises: [], missingWardrobeNeeds: []},
          display: {kind: "outfit", itemIds: ["top", "bottom", "shoes"]},
        }};
      }},
      selectionPipeline: {async resolve() { throw new Error("selector_must_not_run"); }},
      languageGenerator: {async render() { throw new Error("language_must_not_run"); }},
    });
    await assert.rejects(engine.resolveTurn({
      uid: "user",
      request: requestFor("answer-ranking", "Ukáž mi dostupné kúsky."),
      bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {},
        knownExplicitDurableChoices: {}},
    }), /one-brain answer cannot rank outfit IDs/);
    assert.equal(calls, 2);
  });
});

test("Brain hands generate selection to the bounded pipeline and never makes an answer-stage ranking", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => 1_789_000_000_000});
  const calls = {brain: 0, selector: 0, language: 0};
  const wardrobe = [
    item("top", "t_shirt"), item("bottom", "jeans"), item("shoes", "sneakers"),
  ];
  const engine = createStylistOneBrainEngineV2({
    sessionRepository: repository,
    wardrobeTool: {async retrieve() { return wardrobe; }},
    locationResolver: {async resolve() { return null; }},
    weatherTool: {async getForecast() { return null; }},
    shoppingTool: {async search() { return {candidateIds: [], appliedHardConstraints: []}; }},
    stylistBrain: {async brainTurn() {
      calls.brain += 1;
      return {
        kind: "tool_request",
        statePatch: {},
        requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}],
        selectionHandoffIntent: "generate_outfit",
        selectionAction: null,
        selectionIntentSummary: "Kompletný outfit.",
        selectionConstraints: [],
      };
    }},
    selectionPipeline: {async resolve(args) {
      calls.selector += 1;
      assert.equal(args.action, "generate_outfit");
      return {
        selection: Object.freeze(output(["top", "bottom", "shoes"])),
        context: {candidateItems: wardrobe, selection: {action: "generate_outfit", context: {}}},
      };
    }},
    languageGenerator: {async render() {
      calls.language += 1;
      return "Hotový outfit je pripravený z tvojich kúskov.";
    }},
  });
  const result = await engine.resolveTurn({
    uid: "user",
    request: {
      chatId: "chat", turnId: "turn", expectedSessionRevision: 0,
      latestUserInput: "Prosím outfit.", explicitUiActionId: null,
      freshClientObservations: {},
      clientCapabilities: {shoppingEnabled: false, supportsProgress: false,
        todayDateKey: "2026-09-16", tomorrowDateKey: "2026-09-17", timezoneOffsetMinutes: 120,
        recentHistory: []},
    },
    bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {},
      knownExplicitDurableChoices: {}},
  });
  assert.deepEqual(result.resultingOutfit.itemIds, ["top", "bottom", "shoes"]);
  assert.deepEqual(calls, {brain: 1, selector: 1, language: 1});
});

test("production bridge executes Brain to Selector to Judge to frozen IDs to Language", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => 1_789_000_000_000});
  const wardrobe = [
    item("top", "t_shirt"), item("bottom", "jeans"), item("shoes", "sneakers"),
  ];
  const calls = [];
  const handler = createStylistChatV2Handler({
    db: {}, admin: {}, logger: {warn() {}, info() {}}, resolveOpenAISecret: () => "unused",
    sessionRepository: repository,
    brainFactory: () => ({async brainTurn() {
      calls.push("brain");
      return {
        kind: "tool_request", statePatch: {},
        requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}],
        selectionAction: "generate_outfit", selectionIntentSummary: "Kompletný outfit.",
        selectionConstraints: [],
      };
    }}),
    selectorFactory: () => ({async select() {
      calls.push("selector");
      return output(["top", "bottom", "shoes"]);
    }}),
    judgeFactory: () => ({async judge() {
      calls.push("judge");
      return {verdict: "pass", problems: [], retryGuidance: null};
    }}),
    languageFactory: () => ({async render() {
      calls.push("language");
      return "Outfit je pripravený a jeho kúsky spolu fungujú.";
    }}),
    wardrobeToolFactory: () => ({
      async retrieve() { return structuredClone(wardrobe); },
      async materialize(ids, reasons) {
        const byId = new Map(wardrobe.map((entry) => [entry.id, entry]));
        return ids.map((id) => ({...byId.get(id), stylistSelectionReason: reasons[id]}));
      },
    }),
    locationResolver: {async resolve() { return null; }},
    weatherTool: {async getForecast() { return null; }},
    shoppingToolFactory: () => ({async search() { return {candidateIds: [], appliedHardConstraints: []}; }}),
  });
  const response = await handler({
    v2SessionId: "bridge-chat", turnId: "bridge-turn", message: "Prosím celý outfit.",
    currentOutfitItemIds: [], currentSelectionReasons: [], shoppingEnabled: false,
    clientContext: {todayDateKey: "2026-09-16", tomorrowDateKey: "2026-09-17",
      timezoneOffsetMinutes: 120},
  }, {auth: {uid: "user"}});
  assert.equal(response.action, "generate_outfit");
  assert.deepEqual(new Set(response.resultingOutfitItemIds), new Set(["top", "bottom", "shoes"]));
  assert.deepEqual(calls, ["brain", "selector", "judge", "language"]);
});


test("low-risk equivalent swap skips Judge but weather, fit and uncertain or specialized cases keep it", async (t) => {
  const cases = [
    ["equivalent indoors", {}, {}, {}, true],
    ["equivalent dry mild weather", {environment: "mixed", weather: {snapshot: {
      minTempC: 12, maxTempC: 20, maxWindKph: 10, precipitationProbabilityMax: 0,
      willRain: false, willSnow: false, isWindy: false,
    }}}, {}, {}, true],
    ["cold feet or layers", {weather: {snapshot: {
      minTempC: 0, maxTempC: 9, willRain: false, willSnow: false, isWindy: false,
    }}}, {}, {}, false],
    ["missing required forecast", {groundingRequirements: {weatherRequired: true}}, {}, {}, false],
    ["rain", {weather: {snapshot: {
      minTempC: 12, maxTempC: 20, willRain: true, willSnow: false, isWindy: false,
    }}}, {}, {}, false],
    ["unknown weather flags", {weather: {snapshot: {minTempC: 12, maxTempC: 20}}}, {}, {}, false],
    ["wedding", {activity: {id: "wedding"}}, {}, {}, false],
    ["technical trail", {activity: {id: "hiking"}, terrain: {difficulty: "steep"}}, {}, {}, false],
    ["different warmth", {}, {warmth: 8}, {}, false],
    ["different type", {}, {canonicalType: "cardigan"}, {}, false],
    ["unknown safety", {}, {safety: {}}, {}, false],
    ["unknown safety on both garments", {}, {safety: undefined}, {oldPatch: {safety: undefined}}, false],
    ["different palette", {}, {colors: ["orange"], colorProfile: {primary: {family: "orange"}}}, {}, false],
    ["different style", {}, {styles: ["sporty"]}, {}, false],
    ["unknown style", {}, {styles: null}, {}, false],
    ["different pattern", {}, {patterns: ["graphic"]}, {}, false],
    ["different cut", {}, {fit: "oversized"}, {}, false],
    ["missing visual evidence", {}, {imageUrl: ""}, {}, false],
    ["unverified warmth", {}, {warmth: null}, {}, false],
    ["unverified Firestore warmth sentinel", {}, {warmth: 0}, {}, false],
    ["uncertain wind and precipitation", {weather: {snapshot: {
      minTempC: 12, maxTempC: 20, willRain: false, willSnow: false, isWindy: false,
    }}}, {}, {}, false],
    ["compromise", {}, {}, {compromises: ["not as suitable"]}, false],
    ["prior compromise", {}, {}, {priorCompromise: true}, false],
    ["new context in request", {}, {}, {request: "Daj mi inu mikinu na svadbu"}, false],
    ["structural retry", {}, {}, {retry: true}, false],
  ];
  for (const [label, contextPatch, garmentPatch, options, fast] of cases) {
    await t.test(label, async () => {
      const fixture = inputFor([
        item("old", "hoodie", options.oldPatch), item("new", garmentPatch.canonicalType || "hoodie", garmentPatch),
      ]);
      let selectorCalls = 0;
      let judgeCalls = 0;
      const pipeline = createStylistSelectionPipelineV2({logger: {},
        selector: {async select() {
          ++selectorCalls;
          if (options.retry && selectorCalls === 1) return output(["fake"]);
          return output(["new"], null, options.compromises || []);
        }},
        judge: {async judge() { ++judgeCalls; return {verdict: "pass"}; }},
      });
      const result = await pipeline.resolve({
        ...fixture, intentSummary: options.request || "Mozes mi k tomu dat inu mikinu?",
        action: "edit_outfit", singleReplacementOnly: true,
        session: {
          context: {activity: {id: "theatre"}, environment: "indoor", ...contextPatch},
          currentOutfit: {itemIds: ["old"], selectionReasonsByItemId: {},
            compromises: options.priorCompromise ? ["previous limitation"] : []},
        },
        toolResults: {authorizedEditScope: {
          replaceItemIds: ["old"], retainItemIds: [], allowedSlots: ["upper_body"],
          allowedCategories: [], allowRemovalOnly: false,
        }},
      });
      assert.deepEqual(result.selection.selectedItemIds, ["new"]);
      assert.equal(judgeCalls, fast ? 0 : 1);
      assert.equal(selectorCalls, options.retry ? 2 : 1);
    });
  }
});

test("real callable sequence uses saved explanation, preserves cards, checks shaky swaps", async (t) => {
  for (const [label, weather] of [
    ["ordinary indoor", null],
    ["cold outside the theatre", {locationProviderId: "martin", dateKey: "2026-09-16",
      timeWindowKey: "evening", fetchedAt: "2026-09-16T08:00:00Z", source: "open_meteo", snapshot: {
      minTempC: 1, maxTempC: 3, willRain: false, willSnow: false, isWindy: false,
    }}],
  ]) {
    await t.test(label, async () => {
      const repository = createMemoryStylistSessionRepositoryV2({now: () => 1_789_000_000_000});
      const wardrobe = [item("top", "t_shirt"), item("another-top", "t_shirt"),
        item("pants", "jeans"), item("shoes", "sneakers")];
      const calls = [];
      const state = structuredClone(createEmptySessionStateV2("latency-bridge"));
      state.context = {...state.context, activity: {id: "theatre", label: "divadlo", source: "user"},
        environment: "indoor", date: {dateKey: "2026-09-16", source: "user"},
        timeWindow: {key: "evening", source: "user"}, weather};
      state.currentOutfit = {...state.currentOutfit, itemIds: ["top", "pants", "shoes"],
        selectionReasonsByItemId: {top: "Light base.", pants: "Neutral trousers.", shoes: "Clean sneakers."}};
      await repository.ensure({uid: "user", chatId: "latency-bridge", bootstrapState: state});
      const handler = createStylistChatV2Handler({
        db: {}, admin: {}, logger: {}, resolveOpenAISecret: () => "unused", sessionRepository: repository,
        brainFactory: () => ({async brainTurn() { assert.fail("These two requests do not need the planner"); }}),
        selectorFactory: () => ({async select(context) {
          calls.push("selector");
          assert.deepEqual(context.singleReplacement, {targetId: "top", candidateIds: ["another-top"]});
          return output(["another-top", "pants", "shoes"]);
        }}),
        judgeFactory: () => ({async judge() { calls.push("judge"); return {verdict: "pass"}; }}),
        languageFactory: () => ({async render() { calls.push("language"); return "Menim len tricko."; }}),
        wardrobeToolFactory: () => ({
          async retrieve() { return structuredClone(wardrobe); },
          async materialize(ids, reasons) {
            return ids.map((id) => ({...wardrobe.find((entry) => entry.id === id), stylistSelectionReason: reasons[id]}));
          },
        }),
        locationResolver: {async resolve() { return null; }},
        weatherTool: {async getForecast() { return null; }},
        shoppingToolFactory: () => ({async search() { return {candidateIds: [], appliedHardConstraints: []}; }}),
      });
      const base = {v2SessionId: "latency-bridge", shoppingEnabled: false,
        clientContext: {todayDateKey: "2026-09-16", tomorrowDateKey: "2026-09-17", timezoneOffsetMinutes: 120}};
      const auth = {auth: {uid: "user"}};
      const reason = await handler({...base, turnId: "explain-1",
        message: "Preco si vybral prave tieto nohavice?"}, auth);
      assert.equal(reason.reply, "Neutral trousers.");
      assert.equal(reason.outfitChanged, false);
      assert.deepEqual(calls, []);

      const edit = await handler({...base, turnId: "edit-1",
        message: "Mozes mi k tomu dat ine tricko?"}, auth);
      assert.equal(edit.action, "edit_outfit");
      assert.deepEqual(edit.resultingOutfitItemIds, ["another-top", "pants", "shoes"]);
      assert.deepEqual(edit.displayItems.map((entry) => entry.id), ["another-top"]);
      assert.equal(edit.resultingOutfitItems.find((entry) => entry.id === "pants").stylistSelectionReason, "Neutral trousers.");
      const stored = await repository.get({uid: "user", chatId: "latency-bridge"});
      assert.deepEqual(stored.state.currentOutfit.itemIds, ["another-top", "pants", "shoes"]);
      assert.deepEqual(calls, weather ? ["selector", "judge", "language"] : ["selector", "language"]);
    });
  }
});

test("focused outfit review keeps an independent pass, complete shortlist metadata and selected photos", async () => {
  const {createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");
  const wardrobe = [item("shirt", "t_shirt"), item("pants", "jeans"), item("boots", "chelsea_boots"),
    item("other", "sneakers"), item("layer", "hoodie")];
  const base = inputFor(wardrobe);
  const c = buildSelectionContextV2({...base, intentSummary: "An outfit for theater", session: {
    ...base.session, context: {...base.session.context, activity: {id: "theatre"}, environment: "mixed",
      weather: {snapshot: {minTempC: 1, maxTempC: 3, maxWindKph: 12, precipitationProbabilityMax: 10,
        willRain: false, willSnow: false, isWindy: false}}},
  }});
  const stages = [];
  const judge = createOpenAiOutfitQualityJudgeV2({logger: {}, async executeStructured(request, trace) {
    const content = request.input[1].content;
    stages.push([request.reasoningEffort, trace.modelAttempt, content.filter((part) => part.type === "input_image").length]);
    assert.deepEqual(JSON.parse(content[0].text).contract.candidateItems.map((part) => part.id),
      wardrobe.map((part) => part.id));
    return {verdict: "pass", problems: [], retryGuidance: null};
  }});
  const result = await judge.judge(c, output(["shirt", "pants", "boots"]));
  assert.equal(result.verdict, "pass");
  assert.deepEqual(stages, [["medium", 1, 3]]);
});

test("focused uncertainty, provider failure or malformed pass escalates and complex contexts use full review", async (t) => {
  const {createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");
  const cases = [
    ["explicit uncertainty", {}, {}, "uncertain", ["focused", "full"]],
    ["failed quick call", {}, {}, "provider", ["focused", "full"]],
    ["inconsistent pass", {}, {}, "inconsistent", ["focused", "full"]],
    ["extra fields on pass", {}, {}, "extra", ["focused", "full"]],
    ["malformed retry problems", {}, {}, "bad_retry", ["focused", "full"]],
    ["definite issue", {}, {}, "retry", ["focused"]],
    ["hike", {activity: {id: "hiking"}}, {}, null, ["full"]],
    ["wedding", {activity: {id: "wedding"}}, {}, null, ["full"]],
    ["terrain", {terrain: {condition: "snow"}}, {}, null, ["full"]],
    ["weather required and missing", {groundingRequirements: {weatherRequired: true}}, {}, null, ["full"]],
    ["ice", {weather: {snapshot: {minTempC: -2, maxTempC: 1, maxWindKph: 8,
      precipitationProbabilityMax: 0, willRain: false, willSnow: false, isWindy: false}}}, {}, null, ["full"]],
    ["uncertain weather", {weather: {snapshot: {minTempC: 5, maxTempC: 12, maxWindKph: 8,
      willRain: false, willSnow: false, isWindy: false}}}, {}, null, ["full"]],
    ["missing selected picture", {}, {imageUrl: ""}, null, ["full"]],
  ];
  for (const [label, patch, garment, first, expected] of cases) {
    await t.test(label, async () => {
      const fixture = inputFor([item("top", "t_shirt", garment), item("pants", "jeans"),
        item("boots", "winter_boots"), item("spare", "sneakers")]);
      const c = buildSelectionContextV2({...fixture, intentSummary: "Priprav mi outfit.",
        session: {...fixture.session, context: {
          activity: {id: "cinema"}, environment: "indoor", ...patch,
        }}});
      const effort = [];
      const judge = createOpenAiOutfitQualityJudgeV2({logger: {}, async executeStructured(request) {
        assert.equal(request.reasoningEffort, "medium");
        const focused = request.schemaName === "stylist_v2_focused_quality_judgment";
        effort.push(focused ? "focused" : "full");
        if (focused) {
          if (first === "uncertain") return {verdict: "review_full", problems: ["unclear"], retryGuidance: null};
          if (first === "provider") throw new Error("temporary provider error");
          if (first === "inconsistent") return {verdict: "pass", problems: ["material issue"], retryGuidance: null};
          if (first === "extra") return {verdict:"pass",problems:[],retryGuidance:null,unknown:true};
          if (first === "bad_retry") return {verdict:"retry",problems:[""],retryGuidance:"repair"};
          if (first === "retry") return {verdict: "retry", problems: ["bad fit"], retryGuidance: "check fit"};
        }
        return {verdict: "pass", problems: [], retryGuidance: null};
      }});
      const result = await judge.judge(c, output(["top", "pants", "boots"]));
      assert.equal(result.verdict, first === "retry" ? "retry" : "pass");
      assert.deepEqual(effort, expected);
    });
  }
});

test("an ordinary exact clothing swap with optional weather reviews only the outfit and outgoing piece", async (t) => {
  const {createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");
  const wardrobe = [item("top", "t_shirt"), item("mid", "hoodie"), item("old", "jeans"),
    item("feet", "sneakers"), item("new", "trousers"),
    ...Array.from({length: 5}, (_, i) => item(`alternative${i}`, "jeans"))];
  const contract = {
    action: "edit_outfit", intentSummary: "Mozes mi k tomu dat ine nohavice?", requestedConstraints: [],
    context: {activity: {id: "city_walk"}, environment: "outdoor", groundingRequirements: {weatherRequired: false}},
    currentOutfit: {itemIds: ["top", "mid", "old", "feet"], compromises: [], missingWardrobeNeeds: []},
    candidateItems: wardrobe,
  };
  const base = buildSelectionContextV2(inputFor(wardrobe, {action: contract.action,
    intentSummary: contract.intentSummary, singleReplacementOnly: true,
    session: {context: contract.context, currentOutfit: {...contract.currentOutfit,
      selectionReasonsByItemId: {top: "Base.", mid: "Warm layer.", old: "Jeans.", feet: "Sneakers."}}},
    toolResults: {authorizedEditScope: {replaceItemIds: ["old"], retainItemIds: [],
      allowedSlots: ["lower_body"], allowedCategories: [], allowRemovalOnly: false}},
  }));
  assert.equal(base.singleReplacement?.targetId, "old");
  assert.ok(base.singleReplacement.candidateIds.includes("new"));
  const cases = [
    ["ordinary trousers", {}, {}, "trousers", false, false, [5]],
    ["uncertainty escalates", {}, {}, "trousers", true, false, [5, 10]],
    ["explicit full repair review", {}, {}, "trousers", false, true, [10]],
    ["required forecast missing", {groundingRequirements: {weatherRequired: true}}, {}, "trousers", false, false, [10]],
    ["hiking", {activity: {id: "hiking"}}, {}, "trousers", false, false, [10]],
    ["unknown occasion", {activity: null}, {}, "trousers", false, false, [10]],
    ["outdoor compromises", {}, {compromises: ["compromise"]}, "trousers", false, false, [10]],
    ["shorts instead of trousers", {}, {}, "shorts", false, false, [10]],
  ];
  for (const [label, patch, selectionPatch, newType, uncertain, forceFull, expected] of cases) {
    await t.test(label, async () => {
      const items = wardrobe.map((entry) => entry.id === "new" ? item("new", newType) : entry);
      const ctx = {...base, candidateItems: items,
        selection: {...base.selection, context: {...contract.context, ...patch}, candidateItems: items}};
      const stages = [];
      const judge = createOpenAiOutfitQualityJudgeV2({logger: {}, async executeStructured(request) {
        const content = request.input[1].content;
        assert.equal(request.reasoningEffort, "medium");
        assert.deepEqual(JSON.parse(content[0].text).contract.candidateItems.map((entry) => entry.id), items.map((entry) => entry.id));
        stages.push(content.filter((entry) => entry.type === "input_image").length);
        if (stages.at(-1) === 5) {
          const captions = content.filter((entry) => entry.type === "input_text").slice(1).map((entry) => entry.text);
          assert.ok(captions.some((caption) => caption.endsWith("itemId old:")));
          assert.ok(captions.every((caption) => !caption.includes("alternative")));
          if (uncertain) return {verdict: "review_full", problems: [], retryGuidance: null};
        }
        return {verdict: "pass", problems: [], retryGuidance: null};
      }});
      const selection = {...output(["top", "mid", "new", "feet"]), ...selectionPatch};
      assert.equal((await judge.judge(ctx, selection, {forceFull})).verdict, "pass");
      assert.deepEqual(stages, expected);
    });
  }
  const {focusedJudgeAllowedV2} = require("./openai_outfit_quality_judge_v2");
  const footwear = [...wardrobe, item("newFeet", "sneakers")];
  const footwearEdit = {...base, candidateItems: footwear, singleReplacement: {targetId: "feet", candidateIds: ["newFeet"]}};
  assert.equal(focusedJudgeAllowedV2(footwearEdit, output(["top", "mid", "old", "newFeet"])), false);
  const midlayer = [...wardrobe, item("newMid", "sweatshirt")];
  const midEdit = {...base, candidateItems: midlayer, singleReplacement: {targetId: "mid", candidateIds: ["newMid"]}};
  assert.equal(focusedJudgeAllowedV2(midEdit, output(["top", "newMid", "old", "feet"])), true);
});

test("plain verified swap renders actual replacement and original reason without a language provider", async () => {
  const language = createOpenAiStylistLanguageV2({logger: {}, async executeStructured() {
    assert.fail("no language call is needed for a clear, uncompromised swap");
  }});
  const context = {selection: {action: "edit_outfit", intentSummary: "Mozes mi k tomu dat ine topanky?",
    currentOutfit: {itemIds: ["top", "old"]}},
  singleReplacement: {targetId: "old", candidateIds: ["new"]},
  candidateItems: [{id: "new", name: "Cierne cizmy"}]};
  const selection = output(["top", "new"], {new: "Lepsie ladia s kabatom."});
  const message = await language.render(context, selection);
  assert.match(message, /Cierne cizmy/);
  assert.match(message, /Lepsie ladia s kabatom/);
});

test("verified fast swap speaks plain Slovak without touching the actual wardrobe label", async () => {
  const language = createOpenAiStylistLanguageV2({logger: {}, async executeStructured() {
    assert.fail("wording polish must not spend an extra model call");
  }});
  const context = {selection: {action: "edit_outfit", intentSummary: "Vymen iba nohavice.",
    currentOutfit: {itemIds: ["top", "old"]}},
  singleReplacement: {targetId: "old", candidateIds: ["new"]},
  candidateItems: [{id: "new", name: "Casual Outfit Denim"}]};
  const selection = output(["top", "new"], {new: "Tmavomodra dobre doplni casual outfit."},
      ["Povodne teplaky uz boli urcene na loungewear."], []);
  const message = await language.render(context, selection);
  assert.match(message, /Casual Outfit Denim/);
  assert.match(message, /neform\u00e1lny outfit/);
  assert.match(message, /na dom\u00e1ce nosenie/);
  assert.doesNotMatch(message, /loungewear/);
});

test("actually applied swap never says no alternative and preserves the documented compromise", async () => {
  let calls = 0;
  const language = createOpenAiStylistLanguageV2({logger: {}, async executeStructured() {
    ++calls;
    return {assistantText: "V satniku nemas vhodnu alternativu na vymenu."};
  }});
  const context = {selection: {action: "edit_outfit", intentSummary: "Mozes mi k tomu dat ine topanky? A prosim, vysvetli mi aj to, preco su lepsie.",
    currentOutfit: {itemIds: ["top", "old"]}},
  singleReplacement: {targetId: "old", candidateIds: ["new"]},
  candidateItems: [{id: "new", name: "Cierne cizmy"}]};
  const selection = output(["top", "new"], {new: "Lepsie ladia s kabatom."},
    ["Nie su idealne do silneho dazda."], ["Nepremokava obuv"]);
  const message = await language.render(context, selection);
  assert.match(message, /Cierne cizmy/);
  assert.match(message, /Nie su idealne do silneho dazda/);
  assert.doesNotMatch(message, /nemas vhodnu alternativu/);
  assert.equal(calls, 1);
});

test("a structurally valid but rejected repair never silently replaces the first owned outfit", async () => {
  const calls = [];
  let selectionCalls = 0;
  const pipeline = createStylistSelectionPipelineV2({logger: {},
    selector: {async select() { return output(++selectionCalls === 1 ? ["top-a", "pants", "shoes"] :
      ["top-b", "pants", "shoes"]); }},
    judge: {async judge(_context, selection, options) {
      calls.push([selection.selectedItemIds[0], options?.forceFull === true]);
      return {verdict: "retry", problems: ["not suitable"], retryGuidance: "check fit"};
    }},
  });
  const result = await pipeline.resolve(inputFor([item("top-a", "t_shirt"), item("top-b", "t_shirt"),
    item("pants", "jeans"), item("shoes", "sneakers")]));
  assert.deepEqual(calls, [["top-a", false], ["top-b", true]]);
  assert.deepEqual(result.selection.selectedItemIds, ["top-a", "pants", "shoes"]);
  assert.equal(result.selection.qualityReviewUnresolved, true);
  const language = createOpenAiStylistLanguageV2({logger: {}, async executeStructured() {
    assert.fail("Unresolved review must use an explicit grounded caveat.");
  }});
  assert.match(await language.render(result.context, result.selection), /kompromis/u);
});

test("a repair that fixes the problem is accepted only after it passes the full second review", async () => {
  const calls = [];
  let selectionCalls = 0;
  const pipeline = createStylistSelectionPipelineV2({logger: {},
    selector: {async select() { return output(++selectionCalls === 1 ? ["top-a", "pants", "shoes"] :
      ["top-b", "pants", "shoes"]); }},
    judge: {async judge(_context, selection, options) {
      calls.push([selection.selectedItemIds[0], options?.forceFull === true]);
      return selection.selectedItemIds.includes("top-b") ? {verdict: "pass", problems: [], retryGuidance: null} :
        {verdict: "retry", problems: ["not suitable"], retryGuidance: "check fit"};
    }},
  });
  const result = await pipeline.resolve(inputFor([item("top-a", "t_shirt"), item("top-b", "t_shirt"),
    item("pants", "jeans"), item("shoes", "sneakers")]));
  assert.deepEqual(calls, [["top-a", false], ["top-b", true]]);
  assert.deepEqual(result.selection.selectedItemIds, ["top-b", "pants", "shoes"]);
  assert.notEqual(result.selection.qualityReviewUnresolved, true);
});

test("an identical rejected retry does not pay for the same quality verdict twice", async () => {
  let judgeCalls = 0;
  let selectorCalls = 0;
  const pipeline = createStylistSelectionPipelineV2({logger: {},
    selector: {async select() { ++selectorCalls; return output(["tee", "pants", "boots"]); }},
    judge: {async judge() { ++judgeCalls; return {verdict: "retry", problems: ["not suitable"], retryGuidance: "check fit"}; }},
  });
  const result = await pipeline.resolve(inputFor([item("tee", "t_shirt"), item("pants", "jeans"), item("boots", "chelsea_boots")]));
  assert.equal(result.selection.qualityReviewUnresolved, true);
  assert.equal(selectorCalls, 2);
  assert.equal(judgeCalls, 1);
});

test("indoor-only comfort compromises can still be checked in focus and spoken without contradictory omission", async () => {
  const {createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");
  const wardrobe = [item("shirt", "t_shirt"), item("pants", "jeans"), item("shoes", "sneakers")];
  const base = inputFor(wardrobe);
  const c = buildSelectionContextV2({...base, intentSummary: "Na doma bez pocasia.",
    session: {...base.session, context: {activity: {id: "movie_night", label: "film doma"},
      environment: "indoor", groundingRequirements: {weatherRequired: false}}}});
  const selected = output(["shirt", "pants", "shoes"], null,
    ["Tenisky su kompromis na doma."], ["Papuce"]);
  const judge = createOpenAiOutfitQualityJudgeV2({logger: {}, async executeStructured(request) {
    assert.equal(request.schemaName, "stylist_v2_focused_quality_judgment");
    return {verdict: "pass", problems: [], retryGuidance: null};
  }});
  assert.equal((await judge.judge(c, selected)).verdict, "pass");
  const language = createOpenAiStylistLanguageV2({logger: {}, async executeStructured() {
    return {assistantText: "Biele tenisky by som doma vynechal."};
  }});
  const reply = await language.render(c, selected);
  assert.match(reply, /shoes/u);
  assert.match(reply, /kompromis/u);
  assert.doesNotMatch(reply, /vynechal/u);
});

test("home-only request omits unsuitable outdoor shoes without affecting events, travel, edits or indoor slippers", () => {
  const wardrobe = [item("top", "t_shirt"), item("pants", "jeans"), item("shoes", "sneakers"),
    item("slippers", "sandals", {name: "Papuce"})];
  const base = inputFor(wardrobe);
  const scope = (message, overrides = {}) => buildSelectionContextV2({...base, request: {latestUserInput: message},
    session: {...base.session, context: {...base.session.context, environment: "indoor"}},
    ...overrides});
  const home = "Som doma a vecer vobec nejdem von. Vyber mi pohodlny outfit, bez pocasia.";
  const c = scope(home);
  assert.equal(c.selection.explicitIndoorOnly, true);
  assert.deepEqual(c.candidateItems.map((part) => part.id), ["top", "pants", "slippers"]);
  for (const message of [
    "Som doma a zajtra idem do divadla.",
    "Som doma a nejdem von, ale vyber mi topanky.",
    "Som doma. Vyber mi oblecenie do prace.",
  ]) {
    assert.equal(scope(message).selection.explicitIndoorOnly, undefined, message);
    assert.deepEqual(scope(message).candidateItems.map((part) => part.id), ["top", "pants", "shoes", "slippers"]);
  }
  assert.equal(scope(home, {action: "edit_outfit"}).selection.explicitIndoorOnly, undefined);
});

test("large pinned edit keeps all IDs but balances a smaller image payload across roles", () => {
  const groups = [
    {replaceItemIds: ["tee"], canonicalType: "t_shirt", slot: "upper_body"},
    {replaceItemIds: ["pants"], canonicalType: "jeans", slot: "lower_body"},
    {replaceItemIds: ["shoes"], canonicalType: "sneakers", slot: "feet"},
  ].map((g) => ({...g, candidateIds: Array.from({length: 9}, (_, i) => g.replaceItemIds[0] + i)}));
  const wardrobe = [item("lock", "blazer"), ...groups.flatMap((g) =>
    [...g.replaceItemIds, ...g.candidateIds].map((id) => item(id, g.canonicalType)))];
  const current = ["lock", "tee", "pants", "shoes"];
  const ctx = buildSelectionContextV2(inputFor(wardrobe, {
    wardrobeItems: wardrobe, action: "edit_outfit",
    session: {...inputFor([]).session, currentOutfit: {itemIds: current, selectionReasonsByItemId: {}}},
    toolResults: {pinnedEdit: {pinnedId: "lock", groups}, authorizedEditScope: {
      replaceItemIds: current.slice(1), retainItemIds: ["lock"], allowedSlots: groups.map((g) => g.slot),
      allowedCategories: [], allowRemovalOnly: false,
    }},
  }));
  assert.equal(ctx.candidateItems.length, 31);
  assert.equal(ctx.visualEvidence.length, 12);
  for (const id of [...current, ...groups.flatMap((g) => g.candidateIds.slice(0, 2))]) {
    assert.ok(ctx.visualEvidence.some((e) => e.id === id), id);
  }
  assert.ok(judgeVisualEvidenceV2(ctx, {selectedItemIds: ["lock", "tee8", "pants8", "shoes8"]})
    .some((e) => e.id === "pants8"), "a selected alternative outside the selector sample still reaches the judge");
});

test("routine full outfits use a faster first selector, but retain images and independent medium review", async () => {
  const submitted = [];
  const selectedIds = ["shirt", "pants", "shoes"];
  const selector = createOpenAiOutfitSelectorV2({logger: {}, async executeStructured(request) {
    submitted.push(request);
    return output(selectedIds);
  }});
  const base = inputFor([item("shirt", "t_shirt"), item("pants", "jeans"), item("shoes", "sneakers"), item("layer", "hoodie")]);
  const weather = {snapshot: {minTempC: 6, maxTempC: 12, maxWindKph: 10, precipitationProbabilityMax: 10,
    willRain: false, willSnow: false, isWindy: false}};
  const review = [];
  const judge = require("./openai_outfit_quality_judge_v2").createOpenAiOutfitQualityJudgeV2({logger: {}, async executeStructured(request) {
    review.push(request);
    return {verdict: "pass", problems: [], retryGuidance: null};
  }});
  const fixture = (patch, change = {}) => ({...base, intentSummary: "An outfit", ...change,
    session: {...base.session, context: {...base.session.context, activity: {id: "city_walk"},
      environment: "mixed", weather, ...patch}}});
  const pipeline = createStylistSelectionPipelineV2({selector, judge, logger: {}});
  const live = await pipeline.resolve(fixture({}));
  assert.deepEqual(live.selection.selectedItemIds, selectedIds);
  assert.equal(submitted[0].reasoningEffort, "low");
  assert.equal(review[0].reasoningEffort, "medium");
  const ctx = live.context;
  await selector.select(ctx, {attempt: 2, feedback: {source: "quality_judge"}});
  assert.equal(submitted.at(-1).reasoningEffort, "medium");
  const pictures = (call) => call.input[1].content.filter((entry) => entry.type === "input_image");
  assert.deepEqual(pictures(submitted[0]), pictures(submitted[1]));
  for (const [patch, change] of [
    [{activity: {id: "hiking"}}, {}],
    [{weather: {snapshot: {...weather.snapshot, minTempC: -2}}}, {}],
    [{weather: {snapshot: {...weather.snapshot, willRain: true}}}, {}],
    [{weather: null}, {}],
    [{terrain: {surface: "grass"}}, {}],
    [{}, {intentSummary: "outfit for a festival"}],
    [{}, {requestedConstraints: ["white shoes only"]}],
  ]) {
    await selector.select(buildSelectionContextV2(fixture(patch, change)));
    assert.equal(submitted.at(-1).reasoningEffort, "medium");
  }
  await selector.select(buildSelectionContextV2(fixture({activity: {id: "home"}, environment: "indoor", weather: null})));
  assert.equal(submitted.at(-1).reasoningEffort, "low");
});

const fullPassForValidity = {verdict: "pass", problems: [], retryGuidance: null};
const fullRetryForValidity = {verdict: "retry", problems: ["material mismatch"], retryGuidance: "Correct the mismatch."};
const incompleteJudgeSentinel = {stylistComment: "", resultingOutfitItemIds: null, displayItemIds: null};

test("full judge accepts only complete internally consistent terminal verdicts", async () => {
  const context = buildSelectionContextV2(inputFor([item("tee", "t_shirt"), item("pants", "jeans"), item("boots", "boots")]));
  for (const result of [fullPassForValidity, fullRetryForValidity]) {
    let calls = 0;
    const judge = createOpenAiOutfitQualityJudgeV2({logger: {}, async executeStructured() { calls++; return result; }});
    assert.deepEqual(await judge.judge(context, output(["tee", "pants", "boots"]), {forceFull: true}), result);
    assert.equal(calls, 1);
  }
  for (const result of [incompleteJudgeSentinel, null, {verdict: "pass"}, {...fullPassForValidity, problems: ["mismatch"]},
    {...fullPassForValidity, retryGuidance: "replace"}, {...fullRetryForValidity, problems: [" "]},
    {...fullRetryForValidity, retryGuidance: null}, {...fullRetryForValidity, verdict: "review_full"},
    {...fullPassForValidity, other: true}, {...fullRetryForValidity, problems: [null]}]) {
    let calls = 0;
    const judge = createOpenAiOutfitQualityJudgeV2({logger: {}, async executeStructured() { calls++; return result; }});
    await assert.rejects(judge.judge(context, output(["tee", "pants", "boots"]), {forceFull: true}),
      {code: "stylist_quality_review_invalid"});
    assert.equal(calls, 1);
  }
});

test("real incomplete provider result leaves the initial outfit unreviewed without extra selection", async () => {
  const wardrobe = [item("tee", "t_shirt"), item("pants", "jeans"), item("boots", "boots")];
  const before = inputFor(wardrobe);
  const logs = [];
  let requests = 0;
  let selects = 0;
  const executeStructured = createOpenAiSimpleAgentExecutorV1({logger: {}, resolveOpenAISecret: () => "test",
    async fetchImpl() {
      requests++;
      return {ok: true, status: 200, json: async () => ({status: "incomplete", output_text: JSON.stringify(fullPassForValidity)})};
    }});
  const judge = createOpenAiOutfitQualityJudgeV2({executeStructured, logger: {}});
  const pipeline = createStylistSelectionPipelineV2({logger: {info(event, data) {logs.push([event, data]);}},
    selector: {async select() {selects++; return output(["tee", "pants", "boots"]);}}, judge});
  const result = await pipeline.resolve({...before, session: {...before.session, context: {activity: {id: "work_event"}}}});
  assert.equal(result.selection.qualityReviewUnresolved, true);
  assert.equal(result.selection.qualityReviewUnavailable, true);
  assert.equal(requests, 1);
  assert.equal(selects, 1);
  assert.equal(logs.find(([event]) => event === "STYLIST_V2_SELECTION_FROZEN")[1].judgeVerdict, "unavailable");
  const language = createOpenAiStylistLanguageV2({logger: {}, async executeStructured() {assert.fail("Unavailable review is rendered locally.");}});
  assert.match(await language.render(result.context, result.selection), /nepodarilo overi\u0165/u);
});

test("an incomplete full recheck never approves the proposed repair", async () => {
  const wardrobe = [item("top-a", "t_shirt"), item("top-b", "t_shirt"), item("pants", "jeans"), item("boots", "boots")];
  const before = inputFor(wardrobe);
  let requests = 0;
  let selects = 0;
  const judge = createOpenAiOutfitQualityJudgeV2({logger: {}, async executeStructured() {
    return ++requests === 1 ? fullRetryForValidity : incompleteJudgeSentinel;
  }});
  const pipeline = createStylistSelectionPipelineV2({logger: {}, judge,
    selector: {async select() {return output([++selects === 1 ? "top-a" : "top-b", "pants", "boots"]);}}});
  const result = await pipeline.resolve({...before, session: {...before.session, context: {activity: {id: "work_event"}}}});
  assert.deepEqual(result.selection.selectedItemIds, ["top-a", "pants", "boots"]);
  assert.equal(result.selection.qualityReviewUnresolved, true);
  assert.equal(result.selection.qualityReviewUnavailable, true);
  assert.equal(requests, 2);
  assert.equal(selects, 2);
});


test("selector QA compares identical full visual requests, leaves repair, edits and default unchanged", async () => {
  const context = buildSelectionContextV2(inputFor([item("tee", "t_shirt"), item("pants", "trousers"), item("shoes", "sneakers")]));
  const calls = [], logs = [];
  let allocations = 0;
  const make = (slot, env = {}) => createOpenAiOutfitSelectorV2({env, logger: {info(_, values) {logs.push(values);}},
    takeSelectorQa: async () => {allocations++; return slot;}, async executeStructured(request) {
      calls.push(request); return output(["tee", "pants", "shoes"]);
    }});
  await make("A").select(context);
  await make("B").select(context);
  assert.deepEqual(calls.map(x => x.model), ["gpt-5.6-terra", "gpt-6.1-terra"]);
  assert.deepEqual({...calls[0], model: undefined}, {...calls[1], model: undefined});
  assert.equal(logs[0].qaCandidateFingerprint, logs[1].qaCandidateFingerprint);
  assert.deepEqual(logs.map(x => x.qaSlot), ["A", "B"]);
  await make("B").select(context, {attempt: 2, feedback: {reason: "repair"}});
  await make(false).select(context);
  assert.equal(calls[2].model, SELECTOR_MODEL);
  assert.equal(calls[3].model, SELECTOR_MODEL);
  assert.equal(allocations, 3);
  assert.equal(logs[2].qaSlot, undefined);
  assert.equal(logs[3].qaSlot, undefined);
});

test("localized event wording preserves the wardrobe and weather facts", () => {
  const {naturalizeVenueWordingV2, languagePromptV2} = require("./openai_stylist_language_v2");
  assert.equal(naturalizeVenueWordingV2("Na indoor koncert sa hodia čižmy. Vonku bude 6,5 °C."),
    "Na koncert v interiéri sa hodia čižmy. Vonku bude 6,5 °C.");
  assert.equal(naturalizeVenueWordingV2("Na outdoor festival zober bundu."), "Na festival vonku zober bundu.");
  assert.equal(naturalizeVenueWordingV2("Model Indoor Court je z tvojho šatníka."), "Model Indoor Court je z tvojho šatníka.");
  assert.match(languagePromptV2(), /(?:indoor|outdoor)/);
});

test("new occasion in the same chat can reuse garments with fresh independently reviewed reasons", async () => {
  const wardrobe = [item('top','t_shirt'),item('pants','jeans'),item('shoe','sneakers'),item('hood','hoodie'),item('coat','bomber_jacket')];
  const repo = createMemoryStylistSessionRepositoryV2({now:()=>1789000000000});
  let phase=0, judgeCalls=0, renders=0;
  const pipeline=createStylistSelectionPipelineV2({selector:{async select(ctx){
    assert.deepEqual(ctx.selection.currentOutfit.itemIds,[]);
    const ids=phase?['top','pants','shoe']:['top','pants','shoe','hood','coat'];
    return {selectedItemIds:ids,selectionReasons:ids.map(itemId=>({itemId,reason:(phase?'dinner':'gallery')+' '+itemId})),compromises:[],missingWardrobeNeeds:[]};
  }},judge:{async judge(){judgeCalls++;return {verdict:'pass',problems:[],retryGuidance:null};}},logger:{info(){},warn(){}}});
  const engine=createStylistOneBrainEngineV2({sessionRepository:repo,wardrobeTool:{async retrieve(){return wardrobe;}},locationResolver:{async resolve(){return null;}},weatherTool:{async getForecast(){return null;}},shoppingTool:{async search(){return {candidateIds:[],appliedHardConstraints:[]};}},stylistBrain:{async brainTurn(){return {kind:'tool_request',pendingReplyDisposition:'none',statePatch:{scenarioMode:'new',context:{activity:{id:phase?'restaurant':'museum'},environment:'indoor',groundingRequirements:{weatherRequired:false,weatherLocationField:null,terrainRequiredFields:[]}}},requests:[{tool:'wardrobe',scope:'full_relevant',category:null,editScope:null}],selectionHandoffIntent:'generate_outfit',selectionAction:'generate_outfit',selectionIntentSummary:phase?'dinner':'gallery',selectionConstraints:[]};}},selectionPipeline:pipeline,languageGenerator:{async render(){renders++;return 'Outfit ready.';}},logger:{info(){},warn(){}}});
  const req=(turn,revision,text)=>({chatId:'chat',turnId:turn,expectedSessionRevision:revision,latestUserInput:text,explicitUiActionId:null,freshClientObservations:{},clientCapabilities:{shoppingEnabled:false,supportsProgress:false,todayDateKey:'2026-12-23',tomorrowDateKey:'2026-12-24',timezoneOffsetMinutes:60,recentHistory:[]}});
  const first=await engine.resolveTurn({uid:'user',request:req('gallery',0,'Prosim outfit do galerie. Cestu neries.'),bootstrapInput:{currentOutfitItemIds:[],persistedSelectionReasonsByItemId:{},knownExplicitDurableChoices:{}}});
  assert.equal(first.action,'generate_outfit');
  phase=1;
  const second=await engine.resolveTurn({uid:'user',request:req('dinner',1,'Co si mam obliect na veceru v restauracii? Smart casual. Cestu neries.')});
  assert.equal(second.action,'generate_outfit');
  assert.deepEqual(second.resultingOutfit.selectionReasonsByItemId,{top:'dinner top',pants:'dinner pants',shoe:'dinner shoe'});
  assert.equal(judgeCalls,2); assert.equal(renders,2);
  const persisted=await repo.get({uid:'user',chatId:'chat'});
  assert.deepEqual(persisted.state.currentOutfit.selectionReasonsByItemId,second.resultingOutfit.selectionReasonsByItemId);
  assert.equal(persisted.state.context.groundingRequirements.weatherRequired,false);
  const snapshots=persisted.state.scenarioMemory.snapshots;
  assert.equal(snapshots.length,2);
  assert.deepEqual(snapshots[0].outfit.selectionReasonsByItemId,first.resultingOutfit.selectionReasonsByItemId);
  assert.deepEqual(snapshots[1].outfit.selectionReasonsByItemId,second.resultingOutfit.selectionReasonsByItemId);
});

test('current-only planner edit retrieval is upgraded without widening mutation scope',async()=>{
 const {clone,createEmptySessionStateV2}=require('./stylist_session_state_v2');
 const {executeRequestedToolsV2}=require('./stylist_one_brain_engine_v2');
 const state=clone(createEmptySessionStateV2('edit-retrieve'));state.currentOutfit.itemIds=['jean','top'];state.currentOutfit.selectionReasonsByItemId={jean:'old jean',top:'old top'};
 const wardrobe=[{id:'jean',bodySlots:['lower_body'],category:'bottoms'},{id:'top',bodySlots:['upper_body'],category:'tops'},{id:'alt',bodySlots:['lower_body'],category:'bottoms'},{id:'shoes',bodySlots:['feet'],category:'footwear'}];
 const editScope={replaceItemIds:['jean'],retainItemIds:[],allowedSlots:['lower_body'],allowedCategories:['bottoms'],allowRemovalOnly:false};
 const calls=[];const tools=await executeRequestedToolsV2({envelope:{requests:[{tool:'wardrobe',scope:'current_outfit',category:null,editScope}]},state,knownWardrobeItems:wardrobe.slice(0,2),resumeAction:'edit_outfit',wardrobeTool:{async retrieve(args){calls.push(args);return wardrobe.slice(0,3);}},locationResolver:{resolve:assert.fail},weatherTool:{getForecast:assert.fail}});
 assert.equal(calls.length,1);assert.equal(calls[0].scope,'current_outfit_plus_category');assert.equal(calls[0].category,'lower_body');assert.deepEqual(tools.toolResults.authorizedEditScope,editScope);assert.deepEqual(tools.wardrobeItems.map(x=>x.id),['jean','top','alt']);
});

test('no actual eligible replacement returns unchanged marker without AI calls',async()=>{
 const wardrobe=[item('jean','jeans'),item('top','t_shirt'),item('shoes','sneakers')];
 const input=inputFor(wardrobe,{action:'edit_outfit',session:{...inputFor(wardrobe).session,currentOutfit:{itemIds:wardrobe.map(x=>x.id),selectionReasonsByItemId:{jean:'jean reason',top:'top reason',shoes:'shoe reason'}}},toolResults:{authorizedEditScope:{replaceItemIds:['jean'],retainItemIds:[],allowedSlots:['lower_body'],allowedCategories:[],allowRemovalOnly:false}}});
 const p=createStylistSelectionPipelineV2({selector:{select:assert.fail},judge:{judge:assert.fail},logger:{}});const result=await p.resolve(input);assert.equal(result.selection.noReplacementAvailable,true);
});

test('expanded single-target read cannot accidentally authorize a different body role',async()=>{
 const {clone,createEmptySessionStateV2}=require('./stylist_session_state_v2');const {executeRequestedToolsV2}=require('./stylist_one_brain_engine_v2');
 const state=clone(createEmptySessionStateV2('bad-scope'));state.currentOutfit.itemIds=['jean'];state.currentOutfit.selectionReasonsByItemId={jean:'old jean'};
 const wardrobe=[{id:'jean',bodySlots:['lower_body'],category:'bottoms'},{id:'boots',bodySlots:['feet'],category:'footwear'}];const editScope={replaceItemIds:['jean'],retainItemIds:[],allowedSlots:['feet'],allowedCategories:['footwear'],allowRemovalOnly:false};
 const result=await executeRequestedToolsV2({envelope:{requests:[{tool:'wardrobe',scope:'current_outfit',category:null,editScope}]},state,knownWardrobeItems:wardrobe.slice(0,1),resumeAction:'edit_outfit',wardrobeTool:{async retrieve(){return wardrobe;}},locationResolver:{resolve:assert.fail},weatherTool:{getForecast:assert.fail}});
 assert.deepEqual(result.wardrobeItems.map(x=>x.id),['jean']);assert.deepEqual(result.toolResults.authorizedEditScope,editScope);
});

test("semantic prefix follows independent review and precedes language continuation; rejected reservation stays atomic", async () => {
  const wardrobe = [item('top','t_shirt'),item('pants','jeans'),item('shoe','sneakers'),item('hood','hoodie'),item('coat','bomber_jacket')];
  const repo = createMemoryStylistSessionRepositoryV2({now:()=>1789000000000});
  let phase=0, judgeCalls=0, renders=0, committed=null;
  const pipeline=createStylistSelectionPipelineV2({selector:{async select(ctx){
    assert.deepEqual(ctx.selection.currentOutfit.itemIds,[]);
    const ids=phase?['top','pants','shoe']:['top','pants','shoe','hood','coat'];
    return {selectedItemIds:ids,selectionReasons:ids.map(itemId=>({itemId,reason:(phase?'dinner':'gallery')+' '+itemId})),compromises:[],missingWardrobeNeeds:[]};
  }},judge:{async judge(){judgeCalls++;return {verdict:'pass',problems:[],retryGuidance:null};}},logger:{info(){},warn(){}}});
  const engine=createStylistOneBrainEngineV2({sessionRepository:repo,wardrobeTool:{async retrieve(){return wardrobe;}},locationResolver:{async resolve(){return null;}},weatherTool:{async getForecast(){return null;}},shoppingTool:{async search(){return {candidateIds:[],appliedHardConstraints:[]};}},stylistBrain:{async brainTurn(){return {kind:'tool_request',pendingReplyDisposition:'none',statePatch:{scenarioMode:'new',context:{activity:{id:phase?'restaurant':'museum'},environment:'indoor',groundingRequirements:{weatherRequired:false,weatherLocationField:null,terrainRequiredFields:[]}}},requests:[{tool:'wardrobe',scope:'full_relevant',category:null,editScope:null}],selectionHandoffIntent:'generate_outfit',selectionAction:'generate_outfit',selectionIntentSummary:phase?'dinner':'gallery',selectionConstraints:[]};}},selectionPipeline:pipeline,reserveSemanticPrefix:async ({result})=>{assert.equal(judgeCalls,phase+1); if(phase)return false; committed=result.assistantText;return true;},languageGenerator:{async render(_context,_selection,{committedPrefix}){renders++;assert.equal(committedPrefix,phase?null:committed);return 'Outfit ready.';}},logger:{info(){},warn(){}}});
  const req=(turn,revision,text)=>({chatId:'chat',turnId:turn,expectedSessionRevision:revision,latestUserInput:text,explicitUiActionId:null,freshClientObservations:{},clientCapabilities:{shoppingEnabled:false,supportsProgress:false,todayDateKey:'2026-12-23',tomorrowDateKey:'2026-12-24',timezoneOffsetMinutes:60,recentHistory:[]}});
  const first=await engine.resolveTurn({uid:'user',request:req('gallery',0,'Prosim outfit do galerie. Cestu neries.'),bootstrapInput:{currentOutfitItemIds:[],persistedSelectionReasonsByItemId:{},knownExplicitDurableChoices:{}}});
  assert.equal(first.action,'generate_outfit'); assert.ok(committed); assert.equal(first.assistantText,committed+' Outfit ready.');
  phase=1;
  const second=await engine.resolveTurn({uid:'user',request:req('dinner',1,'Co si mam obliect na veceru v restauracii? Smart casual. Cestu neries.')});
  assert.equal(second.action,'generate_outfit'); assert.equal(second.assistantText,'Outfit ready.');
  assert.deepEqual(second.resultingOutfit.selectionReasonsByItemId,{top:'dinner top',pants:'dinner pants',shoe:'dinner shoe'});
  assert.equal(judgeCalls,2); assert.equal(renders,2);
  const persisted=await repo.get({uid:'user',chatId:'chat'});
  assert.deepEqual(persisted.state.currentOutfit.selectionReasonsByItemId,second.resultingOutfit.selectionReasonsByItemId);
  assert.equal(persisted.state.context.groundingRequirements.weatherRequired,false);
  const snapshots=persisted.state.scenarioMemory.snapshots;
  assert.equal(snapshots.length,2);
  assert.deepEqual(snapshots[0].outfit.selectionReasonsByItemId,first.resultingOutfit.selectionReasonsByItemId);
  assert.deepEqual(snapshots[1].outfit.selectionReasonsByItemId,second.resultingOutfit.selectionReasonsByItemId);
});

test("clicked outfit swap binds exact active ID and independently reviews a same-role replacement", async () => {
  const {planClickedSwapV2} = require("./stylist_clicked_swap_v2");
  const wardrobe = [item("top","t_shirt"),item("pants","jeans"),item("shoe","sneakers"),
    item("old","hoodie",{name:"Mikina"}), item("new","zip_hoodie",{name:"Mikina"}),
    item("wrong","bomber_jacket",{name:"Mikina"}),item("other","t_shirt")];
  const ids = ["top","pants","shoe","old"];
  const plan = planClickedSwapV2({id:"old",currentIds:ids,wardrobeItems:wardrobe});
  assert.deepEqual(plan.editScope.replaceItemIds,["old"]);
  assert.deepEqual(plan.replacementItemIds,["new"]);
  assert.equal(planClickedSwapV2({id:"wrong",currentIds:ids,wardrobeItems:wardrobe}),null);
  const repo=createMemoryStylistSessionRepositoryV2({now:()=>1789000000000});
  const state=structuredClone(createEmptySessionStateV2("click"));
  state.currentOutfit.itemIds=ids;
  state.currentOutfit.revision=1;
  state.currentOutfit.selectionReasonsByItemId=Object.fromEntries(ids.map(id=>[id,"Original reason"]));
  await repo.ensure({uid:"user",chatId:"click",bootstrapState:state});
  let selections=0, reviews=0;
  let scopes=[];
  const pipeline=createStylistSelectionPipelineV2({
    selector:{async select(ctx){selections++;assert.deepEqual(ctx.selection.candidateItems.map(x=>x.id).sort(),[...ids,"new"].sort());
      return output(["top","pants","shoe","new"]);}},
    judge:{async judge(){reviews++;return {verdict:"pass",problems:[],retryGuidance:null};}},
    logger:{info(){},warn(){}}
  });
  const engine=createStylistOneBrainEngineV2({sessionRepository:repo,
    wardrobeTool:{async retrieve(args){scopes.push(args.scope);return wardrobe;}},
    locationResolver:{async resolve(){assert.fail("no location lookup");}},weatherTool:{async getForecast(){assert.fail("no weather lookup");}},
    shoppingTool:{async search(){assert.fail("no shopping");}},stylistBrain:{async brainTurn(){assert.fail("no planner");}},
    selectionPipeline:pipeline,languageGenerator:{async render(){return "Mením len mikinu.";}},
    logger:{info(){},warn(){}}
  });
  const req=(turn,revision,target)=>({chatId:"click",turnId:turn,expectedSessionRevision:revision,
    latestUserInput:"Chcem vymeniť tento kúsok: Mikina.",explicitUiActionId:"swap_item:"+target,
    freshClientObservations:{},clientCapabilities:{shoppingEnabled:false,supportsProgress:false,todayDateKey:"2026-12-23",tomorrowDateKey:"2026-12-24",timezoneOffsetMinutes:60,recentHistory:[]}});
  const result=await engine.resolveTurn({uid:"user",request:req("one",0,"old"),knownWardrobeItems:wardrobe});
  assert.equal(result.action,"edit_outfit");
  assert.deepEqual(result.resultingOutfit.itemIds,["top","pants","shoe","new"]);
  assert.deepEqual(result.display.itemIds,["new"]);
  assert.equal(selections,1);assert.equal(reviews,1);
  assert.deepEqual(scopes,["current_outfit_plus_category"]);
  const stale=await engine.resolveTurn({uid:"user",request:req("two",1,"old"),knownWardrobeItems:wardrobe});
  assert.equal(stale.action,"chat"); assert.equal(selections,1);
  assert.deepEqual((await repo.get({uid:"user",chatId:"click"})).state.currentOutfit.itemIds,["top","pants","shoe","new"]);
  const fullRequest={...req("three",2,"old"),explicitUiActionId:null,latestUserInput:"Ukáž mi celý outfit"};
  const entire=await engine.resolveTurn({uid:"user",request:fullRequest,knownWardrobeItems:wardrobe});
  assert.equal(entire.action,"show_items");
  assert.deepEqual(entire.display.itemIds,["top","pants","shoe","new"]);
  assert.deepEqual(entire.resultingOutfit.itemIds,["top","pants","shoe","new"]);
  assert.equal(selections,1); assert.equal(reviews,1);
});

test("language prompt distinguishes ideal full look from actual wardrobe compromise",()=>{
 const prompt=languagePromptV2();
 assert.match(prompt,/start the response with a separate complete sentence about the ideal complete combination/u);
 assert.match(prompt,/white collared shirt can be a restrained, formal accent/u);
 assert.match(prompt,/outfit lacks it, not that the user does not own it/u);
 assert.match(prompt,/do not add a generic disclaimer/i);
 assert.match(prompt,/safety-critical situation retain the actual safety limitation/u);
});
