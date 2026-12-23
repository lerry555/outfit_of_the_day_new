"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {createStylistOneBrainEngineV2} = require("./stylist_one_brain_engine_v2");
const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {RepairableStructuralTurnError} = require("./stylist_turn_validator_v2");
const {createOpenAiOneBrainModelPortV2} = require("./openai_one_brain_model_port_v2");
const {finalEnvelope} = require("./openai_stylist_model_port_v2");
const {createGroundedStylistChatV2Handler} = require("./stylist_production_grounding_guard_v2");
const {parseCountryScopedLocationQueryV2} = require("./guarded_location_resolver_v2");
const {
  createStylistChatV2Handler,
} = require("./stylist_production_bridge_one_brain_v2");

const NOW = Date.parse("2026-09-10T08:00:00.000Z");

function wardrobeItems() {
  return [
    {id: "tee", category: "tops", bodySlots: ["upper_body"], canonicalType: "t_shirt"},
    {id: "pants", category: "bottoms", bodySlots: ["lower_body"], canonicalType: "pants"},
    {id: "shoes", category: "footwear", bodySlots: ["feet"], canonicalType: "sneakers"},
  ];
}

function request({chatId, turnId, revision, message}) {
  return {
    chatId,
    turnId,
    expectedSessionRevision: revision,
    latestUserInput: message,
    explicitUiActionId: null,
    freshClientObservations: {},
    clientCapabilities: {
      shoppingEnabled: false,
      supportsProgress: true,
      todayDateKey: "2026-09-10",
      tomorrowDateKey: "2026-09-11",
      timezoneOffsetMinutes: 120,
      recentHistory: [],
    },
  };
}

function fakePorts({brain, location = null, calls = {}}) {
  const items = wardrobeItems();
  return {
    wardrobeTool: {
      async retrieve(args) {
        calls.wardrobe = (calls.wardrobe || 0) + 1;
        calls.lastWardrobeArgs = args;
        return items;
      },
      async materialize(ids, reasons) {
        return ids.map((id) => ({id, selectionReason: reasons[id] || null}));
      },
    },
    locationResolver: {
      async resolve(query) {
        calls.location = (calls.location || 0) + 1;
        calls.lastLocationQuery = query;
        return location;
      },
    },
    weatherTool: {
      async getForecast({location: target, date, timeWindow}) {
        calls.weather = (calls.weather || 0) + 1;
        return {
          locationProviderId: target.providerId,
          dateKey: date.dateKey,
          timeWindowKey: timeWindow.key,
          fetchedAt: "2026-09-10T08:00:00.000Z",
          source: "fake-weather",
          snapshot: {representativeTempC: 14, willRain: false, willSnow: false},
        };
      },
    },
    shoppingTool: {
      async search(context) {
        calls.shopping = (calls.shopping || 0) + 1;
        return {candidateIds: [], appliedHardConstraints: context.hardConstraints || [], reply: "Pozrel som možnosti."};
      },
    },
    stylistBrain: brain,
  };
}

test("One Brain: Austria hike -> confirmed Innsbruck answer cannot trigger a second clarification", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brainInputs: []};
  const scripts = [
    {
      kind: "final",
      statePatch: {
        context: {
          activity: {id: "hiking", label: "túra", source: "user"},
          date: {dateKey: "2026-09-11", source: "user"},
          timeWindow: {key: "day", label: "cez deň", source: "one_brain_default"},
          environment: "outdoor",
          groundingRequirements: {
            weatherRequired: true,
            weatherLocationField: "destination",
            terrainRequiredFields: [],
          },
        },
      },
      result: {
        action: "clarify",
        assistantText: "Kam približne v Rakúsku ideš?",
        clarification: {
          field: "destination",
          question: "Kam približne v Rakúsku ideš?",
          actionId: "clarify_destination",
        },
        display: {kind: "none", itemIds: []},
      },
    },
    {
      kind: "tool_request",
      statePatch: {
        context: {
          groundingRequirements: {
            weatherRequired: true,
            weatherLocationField: "destination",
            terrainRequiredFields: [],
          },
        },
      },
      requests: [
        {tool: "location", query: "Innsbruck, Rakúsko", targetField: "destination"},
        {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null},
      ],
    },
    {
      kind: "final",
      statePatch: {},
      result: {
        action: "generate_outfit",
        assistantText: "Na túru by som išiel do funkčného trička, praktických nohavíc a najlepších tenisiek, ktoré máš. Keďže nepoznáme presný terén, topánky ber ako konzervatívny kompromis a na technickú alebo mokrú trasu by som chcel turistickú obuv.",
        resultingOutfit: {
          itemIds: ["tee", "pants", "shoes"],
          selectionReasonsByItemId: {
            tee: "ľahká vrstva na pohyb",
            pants: "praktický spodný diel",
            shoes: "najpraktickejšia dostupná obuv",
          },
          compromises: ["tenisky namiesto turistickej obuvi"],
          missingWardrobeNeeds: [],
        },
        display: {kind: "outfit", itemIds: ["tee", "pants", "shoes"]},
      },
    },
  ];
  const brain = {
    async brainTurn(input) {
      calls.brainInputs.push(JSON.parse(JSON.stringify(input)));
      return scripts.shift();
    },
  };
  const ports = fakePorts({
    brain,
    calls,
    location: {
      providerId: "openmeteo:innsbruck",
      label: "Innsbruck, Rakúsko",
      lat: 47.2,
      lng: 12.2,
      source: "fake-location",
      granularity: "locality",
    },
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});

  const first = await engine.resolveTurn({
    uid: "u1",
    request: request({
      chatId: "chat_alps",
      turnId: "t1",
      revision: 0,
      message: "zajtra chcem ísť do Rakúska na túru potrebujem outfit",
    }),
    bootstrapInput: {
      currentOutfitItemIds: [],
      persistedSelectionReasonsByItemId: {},
      knownExplicitDurableChoices: {},
    },
  });
  assert.equal(first.action, "clarify");
  assert.equal(first.clarification.field, "destination");

  const second = await engine.resolveTurn({
    uid: "u1",
    request: request({chatId: "chat_alps", turnId: "t2", revision: 1, message: "do Innsbrucku"}),
  });
  assert.equal(second.action, "generate_outfit");
  assert.deepEqual(second.resultingOutfit.itemIds, ["tee", "pants", "shoes"]);
  assert.equal(calls.location, 1);
  assert.equal(calls.weather, 1);
  assert.equal(calls.wardrobe, 1);

  const secondTurnInputs = calls.brainInputs.slice(1);
  assert.equal(secondTurnInputs.length, 2);
  assert.equal(secondTurnInputs[0].stage, "tools");
  assert.equal(secondTurnInputs[0].runtimeConstraints.allowClarification, true);
  assert.equal(secondTurnInputs[0].runtimeConstraints.pendingReplyRequired, true);
  assert.equal(secondTurnInputs[1].stage, "answer");
  assert.equal(secondTurnInputs[1].runtimeConstraints.allowClarification, false);
  assert.equal(scripts.length, 0);
});

test("One Brain: country-level hike is narrowed deterministically before the answer stage", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brainInputs: []};
  const brain = {
    async brainTurn(input) {
      calls.brainInputs.push(JSON.parse(JSON.stringify(input)));
      return {
        kind: "tool_request",
        statePatch: {
          context: {
            activity: {id: "hiking", label: "turistika", source: "user"},
            date: {dateKey: "2026-09-17", source: "user"},
            timeWindow: {key: "day", label: "cez deň", source: "one_brain_default"},
            environment: "outdoor",
            groundingRequirements: {
              weatherRequired: true,
              weatherLocationField: "destination",
              terrainRequiredFields: [],
            },
          },
        },
        requests: [
          {tool: "location", query: "Rakúsko", targetField: "destination"},
          {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null},
        ],
      };
    },
  };
  const ports = fakePorts({
    brain,
    calls,
    location: {
      providerId: "openmeteo:austria",
      label: "Rakúsko",
      lat: 47.5,
      lng: 14.5,
      source: "fake-location",
      granularity: "country",
    },
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  const result = await engine.resolveTurn({
    uid: "u_country",
    request: request({
      chatId: "chat_country_hike",
      turnId: "t1",
      revision: 0,
      message: "budúci štvrtok ideme do Rakúska na turistiku a neviem čo si mám obliecť",
    }),
    bootstrapInput: {
      currentOutfitItemIds: [],
      persistedSelectionReasonsByItemId: {},
      knownExplicitDurableChoices: {},
    },
  });
  assert.equal(result.action, "clarify");
  assert.equal(result.clarification.field, "destination");
  assert.match(result.assistantText, /dosť široké/);
  assert.match(result.assistantText, /Kam približne/);
  assert.equal(calls.location || 0, 0, "broad-country guard must not depend on external geocoder");
  assert.equal(calls.wardrobe || 0, 0, "country preflight must clarify before reading the wardrobe");
  assert.equal(calls.weather || 0, 0);
  assert.equal(calls.brainInputs.length, 1, "Brain parses the original scenario once; runtime still owns the deterministic broad-country clarification");
  const stored = await repository.get({uid: "u_country", chatId: "chat_country_hike"});
  assert.equal(stored.state.conversationMemory.pendingQuestion.resumeAction, "generate_outfit");
});

test("One Brain: neviem permanently consumes the pending field for that continuation", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brainInputs: []};
  const scripts = [
    {
      kind: "final",
      statePatch: {
        context: {
          activity: {id: "hiking", label: "túra", source: "user"},
          date: {dateKey: "2026-09-11", source: "user"},
          groundingRequirements: {
            weatherRequired: true,
            weatherLocationField: "destination",
            terrainRequiredFields: [],
          },
        },
      },
      result: {
        action: "clarify",
        assistantText: "Kam približne ideš?",
        clarification: {
          field: "destination",
          question: "Kam približne ideš?",
          actionId: "clarify_destination",
        },
        display: {kind: "none", itemIds: []},
      },
    },
    {
      kind: "tool_request",
      statePatch: {
        context: {
          groundingRequirements: {
            weatherRequired: false,
            weatherLocationField: null,
            terrainRequiredFields: [],
          },
        },
      },
      requests: [
        {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null},
      ],
    },
    {
      kind: "final",
      statePatch: {},
      result: {
        action: "generate_outfit",
        assistantText: "Dám ti najpraktickejší turistický outfit z toho, čo máš, bez ďalšieho vypytovania.",
        resultingOutfit: {
          itemIds: ["tee", "pants", "shoes"],
          selectionReasonsByItemId: {
            tee: "ľahká vrstva",
            pants: "praktické nohavice",
            shoes: "najpraktickejšia dostupná obuv",
          },
          compromises: [],
          missingWardrobeNeeds: [],
        },
        display: {kind: "outfit", itemIds: ["tee", "pants", "shoes"]},
      },
    },
  ];
  const brain = {
    async brainTurn(input) {
      calls.brainInputs.push(JSON.parse(JSON.stringify(input)));
      return scripts.shift();
    },
  };
  const ports = fakePorts({brain, calls});
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});

  await engine.resolveTurn({
    uid: "u2",
    request: request({chatId: "chat_skip", turnId: "s1", revision: 0, message: "zajtra túra, potrebujem outfit"}),
    bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {}},
  });
  const result = await engine.resolveTurn({
    uid: "u2",
    request: request({chatId: "chat_skip", turnId: "s2", revision: 1, message: "neviem"}),
  });

  assert.equal(result.action, "generate_outfit");
  assert.equal(calls.location || 0, 0);
  const input = calls.brainInputs[1];
  assert.equal(input.runtimeConstraints.allowClarification, false);
  assert.ok(input.runtimeConstraints.cannotClarifyFields.includes("destination"));
  const stored = await repository.get({uid: "u2", chatId: "chat_skip"});
  assert.equal(stored.state.conversationMemory.answeredClarificationFields.destination.status, "unknown");
  assert.equal(stored.state.conversationMemory.pendingQuestion, null);
});

test("One Brain: final answer stage is structurally forbidden from asking another question", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const scripts = [
    {
      kind: "tool_request",
      statePatch: {},
      requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}],
    },
    {
      kind: "final",
      statePatch: {},
      result: {
        action: "clarify",
        assistantText: "Po akom povrchu pôjdeš?",
        clarification: {
          field: "terrain.surface",
          question: "Po akom povrchu pôjdeš?",
          actionId: "clarify_terrain_surface",
        },
        display: {kind: "none", itemIds: []},
      },
    },
  ];
  const ports = fakePorts({brain: {async brainTurn() { return scripts.shift(); }}});
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});

  await assert.rejects(() => engine.resolveTurn({
    uid: "u3",
    request: request({chatId: "chat_no_loop", turnId: "x1", revision: 0, message: "daj mi outfit na túru"}),
    bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {}},
  }), (error) => error instanceof RepairableStructuralTurnError && /cannot start another questionnaire/.test(error.message));
});

test("production One-Brain bridge uses one substantive Brain and never creates fast-chat routing", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  let brainCalls = 0;
  const handler = createStylistChatV2Handler({
    db: {},
    admin: {},
    logger: {warn() {}, info() {}},
    resolveOpenAISecret: async () => "unused",
    clock: () => NOW,
    sessionRepository: repository,
    brainFactory: () => ({
      async brainTurn(input) {
        brainCalls += 1;
        assert.equal(input.stage, "tools");
        return {
          kind: "final",
          statePatch: {},
          result: {
            action: "chat",
            assistantText: "K modrej sa hodí biela, sivá aj béžová.",
            display: {kind: "none", itemIds: []},
          },
        };
      },
    }),
    wardrobeToolFactory: () => ({
      async retrieve() { throw new Error("wardrobe_must_not_run"); },
      async materialize() { return []; },
    }),
    locationResolver: {async resolve() { throw new Error("location_must_not_run"); }},
    weatherTool: {async getForecast() { throw new Error("weather_must_not_run"); }},
    shoppingToolFactory: () => ({async search() { throw new Error("shopping_must_not_run"); }}),
  });

  const response = await handler({
    v2SessionId: "one_brain_chat",
    turnId: "one_1",
    message: "Aké farby sa hodia k modrej?",
    history: [],
    currentOutfitItemIds: [],
    currentSelectionReasons: [],
    shoppingEnabled: false,
    clientContext: {},
  }, {auth: {uid: "u4"}});

  assert.equal(response.ok, true);
  assert.equal(response.modelPath, "stylist_v2_one_brain");
  assert.equal(response.action, "chat");
  assert.equal(brainCalls, 1);
});


test("duplicate delivery after the turn and concurrent retries publish completion only once", {timeout: 5000}, async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const uid = "notif-owner";
  const chatId = "notif-chat";
  const pushes = [];
  const jobWrites = [];
  let brainCalls = 0;
  let unblock;
  const bothEntered = new Promise((resolve) => { unblock = resolve; });
  const db = {collection(name) {
    assert.equal(name, "users");
    return {doc(owner) {
      assert.equal(owner, uid);
      return {
        async get() { return {data: () => ({fcmTokens: ["test-device"]})}; },
        collection(path) {
          assert.equal(path, "stylistJobs");
          return {doc(job) { return {async set(value) { jobWrites.push([job, value]); }}; }};
        },
      };
    }};
  }};
  const admin = {messaging: () => ({async sendEachForMulticast(value) {
    pushes.push(value);
  }})};
  const handler = createStylistChatV2Handler({db, admin, logger: {},
    resolveOpenAISecret: async () => "unused", clock: () => NOW, sessionRepository: repository,
    brainFactory: () => ({async brainTurn() {
      brainCalls += 1;
      if (brainCalls === 2) unblock();
      await bothEntered;
      return {kind: "final", statePatch: {}, result: {
        action: "chat", assistantText: "Biela ladi s modrou.", display: {kind: "none", itemIds: []},
      }};
    }}),
    wardrobeToolFactory: () => ({async retrieve() { return []; }, async materialize() { return []; }}),
    locationResolver: {async resolve() { return null; }},
    weatherTool: {async getForecast() { return null; }},
    shoppingToolFactory: () => ({async search() { return {candidateIds: [], appliedHardConstraints: []}; }}),
  });
  const payload = {v2SessionId: chatId, chatId, turnId: "same-turn", notifyJobId: "same-job",
    message: "Ake farby sa hodia k modrej?"};
  const auth = {auth: {uid}};
  const results = await Promise.all([handler(payload, auth), handler(payload, auth)]);
  results.push(await handler(payload, auth));
  assert.equal(brainCalls, 2, "a later replay should reuse the accepted response without another model call");
  assert.ok(results.every((result) => result.ok && result.reply === "Biela ladi s modrou."));
  assert.equal(jobWrites.length, 1, "a duplicate must not recreate or overwrite an already consumable job");
  assert.equal(jobWrites[0][0], "same-job");
  assert.equal(pushes.length, 1);
  assert.deepEqual(pushes[0].data, {type: "stylist_reply", jobId: "same-job", chatId});
  assert.equal(pushes[0].android.notification.tag, "stylist_reply_same-job");
});

function pendingDestinationClarifyEnvelope() {
  return {
    kind: "final",
    statePatch: {
      context: {
        activity: {id: "hiking", label: "túra", source: "user"},
        date: {dateKey: "2026-09-11", source: "user"},
        groundingRequirements: {weatherRequired: true, weatherLocationField: "destination", terrainRequiredFields: []},
      },
    },
    result: {
      action: "clarify",
      assistantText: "Kam približne ideš?",
      clarification: {
        field: "destination", question: "Kam približne ideš?", actionId: "clarify_destination",
        resumeAction: "generate_outfit",
      },
      display: {kind: "none", itemIds: []},
    },
  };
}

function wardrobeToolRequestEnvelope(disposition = "none") {
  return {
    kind: "tool_request",
    pendingReplyDisposition: disposition,
    statePatch: {context: {groundingRequirements: {weatherRequired: false, weatherLocationField: null, terrainRequiredFields: []}}},
    requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}],
  };
}

function simpleOutfitEnvelope() {
  return {
    kind: "final",
    statePatch: {},
    result: {
      action: "generate_outfit",
      assistantText: "Vybral som najpraktickejší outfit z tvojho šatníka.",
      resultingOutfit: {
        itemIds: ["tee", "pants", "shoes"],
        selectionReasonsByItemId: {tee: "vrch", pants: "spodok", shoes: "obuv"},
        compromises: [],
        missingWardrobeNeeds: [],
      },
      display: {kind: "outfit", itemIds: ["tee", "pants", "shoes"]},
    },
  };
}

test("production bridge: Andorra followed by do Álp asks for clarification instead of generating", async () => {
  const sessionRepository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const seenQueries = [];
  let forecastCalls = 0;
  let wardrobeReads = 0;
  const handler = createGroundedStylistChatV2Handler({
    sessionRepository,
    clock: () => NOW,
    db: {},
    admin: {},
    logger: {},
    resolveOpenAISecret: () => { throw new Error("model provider must stay mocked"); },
    brainFactory: ({turnId}) => ({
      async brainTurn({stage}) {
        if (turnId === "a1") return pendingDestinationClarifyEnvelope();
        if (stage === "answer") return simpleOutfitEnvelope();
        return {
          ...wardrobeToolRequestEnvelope("answer"),
          requests: [
            {tool: "location", query: turnId === "a2" ? "Alpy" : "Comapedrosa", targetField: "destination"},
            {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null},
          ],
        };
      },
    }),
    wardrobeToolFactory: () => ({
      async retrieve() { wardrobeReads += 1; return wardrobeItems(); },
      async materialize(ids) { return ids.map((id) => ({id})); },
    }),
    locationResolver: {
      async resolve(raw) {
        const query = parseCountryScopedLocationQueryV2(raw);
        seenQueries.push(query);
        if (query.countryCode === "AD" && query.query === "Comapedrosa") {
          return {
            providerId: "test:comapedrosa", label: "Comapedrosa, Andorra", countryCode: "AD",
            lat: 42.59, lng: 1.44, source: "fixture", granularity: "region",
          };
        }
        return query.countryCode === "AD" ? null : {
          providerId: "test:alps", label: "Alpy, Rakúsko", countryCode: "AT",
          lat: 47.2, lng: 12.2, source: "fixture", granularity: "region",
        };
      },
    },
    weatherTool: {async getForecast({location, date, timeWindow}) {
      forecastCalls += 1;
      assert.equal(location.providerId, "test:comapedrosa");
      return {
        locationProviderId: location.providerId, dateKey: date.dateKey, timeWindowKey: timeWindow.key,
        fetchedAt: new Date(NOW).toISOString(), source: "fake-weather",
        snapshot: {representativeTempC: 14, willRain: false, willSnow: false},
      };
    }},
    shoppingToolFactory: () => ({async search() { throw new Error("shopping must not run"); }}),
  });
  const auth = {auth: {uid: "andorra_user"}};
  const data = {v2SessionId: "andorra_chat", clientContext: {}, history: []};
  const first = await handler({
    ...data, turnId: "a1", message: "O dva dni ideme do Andorry na turistiku, čo si mám obliecť?",
  }, auth);
  assert.equal(first.action, "clarify");
  assert.match(first.reply, /Andorra/);
  const second = await handler({...data, turnId: "a2", message: "do Álp"}, auth);
  assert.equal(second.action, "clarify");
  assert.match(second.reply, /Andorra/);
  assert.match(second.reply, /cieľ/);
  assert.deepEqual(second.displayItemIds, []);
  assert.deepEqual(seenQueries, [], "known incompatible range does not go to the geocoder");
  assert.equal(forecastCalls, 0);
  assert.equal(wardrobeReads, 0);
  const stored = await sessionRepository.get({uid: "andorra_user", chatId: "andorra_chat"});
  assert.equal(stored.state.context.destination.countryCode, "AD");
  assert.equal(stored.state.conversationMemory.pendingQuestion.resumeAction, "generate_outfit");
  const third = await handler({
    ...data, turnId: "a3", message: "Comapedrosa",
  }, auth);
  assert.equal(third.action, "generate_outfit");
  assert.equal(third.resolvedContext.weatherAvailable, true);
  assert.equal(forecastCalls, 1);
  assert.deepEqual(seenQueries[0], {query: "Comapedrosa", countryCode: "AD"});
});

test("One Brain: 'nechaj tak' can never be consumed as a pending destination", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brainInputs: []};
  const scripts = [pendingDestinationClarifyEnvelope(), wardrobeToolRequestEnvelope("none"), simpleOutfitEnvelope()];
  const ports = fakePorts({
    calls,
    brain: {async brainTurn(input) { calls.brainInputs.push(JSON.parse(JSON.stringify(input))); return scripts.shift(); }},
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  await engine.resolveTurn({
    uid: "u_skip_phrase",
    request: request({chatId: "skip_phrase", turnId: "p1", revision: 0, message: "zajtra túra, potrebujem outfit"}),
    bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {}},
  });
  const result = await engine.resolveTurn({
    uid: "u_skip_phrase",
    request: request({chatId: "skip_phrase", turnId: "p2", revision: 1, message: "nechaj tak"}),
  });
  assert.equal(result.action, "generate_outfit");
  assert.equal(calls.location || 0, 0);
  assert.equal(calls.brainInputs[1].runtimeConstraints.pendingReplyRequired, false);
  const stored = await repository.get({uid: "u_skip_phrase", chatId: "skip_phrase"});
  assert.equal(stored.state.conversationMemory.answeredClarificationFields.destination.status, "unknown");
  assert.equal(stored.state.context.destination, null);
});

test("One Brain: theatre weather question explains rather than outfit-generating, until explicitly skipped", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brainInputs: []};
  const pending = pendingDestinationClarifyEnvelope();
  pending.statePatch.context.activity = {id: "theatre", label: "divadlo", source: "user"};
  pending.statePatch.context.groundingRequirements.weatherLocationField = "eventLocation";
  const question = "V ktorom meste je divadlo a o koľkej sa začína?";
  pending.result.assistantText = question;
  pending.result.clarification = {
    field: "eventLocation", question, actionId: "clarify_event_location", resumeAction: "generate_outfit",
  };
  const scripts = [pending, wardrobeToolRequestEnvelope("none"), simpleOutfitEnvelope()];
  const ports = fakePorts({
    calls,
    brain: {async brainTurn(input) { calls.brainInputs.push(input); return scripts.shift(); }},
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  const uid = "u_theatre_context";
  const chatId = "theatre_context";
  await engine.resolveTurn({
    uid,
    request: request({chatId, turnId: "t1", revision: 0, message: "Čo si mám dať do divadla?"}),
    bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {}},
  });

  for (const [index, message] of ["či to nie je jedno", "A nie je to jedno?", "Prečo potrebuješ vedieť mesto?"].entries()) {
    const revision = index + 1;
    const result = await engine.resolveTurn({
      uid,
      request: request({chatId, turnId: `t${revision + 1}`, revision, message}),
    });
    assert.equal(result.action, "chat", message);
    assert.match(result.assistantText, /Mesto a čas.*bund[ua] a obuv/);
    assert.deepEqual(result.display.itemIds, []);
    assert.equal(calls.brainInputs.length, 1, "explanation spends no model usage");
    const stored = await repository.get({uid, chatId});
    assert.equal(stored.state.conversationMemory.pendingQuestion.field, "eventLocation");
    assert.equal(stored.state.conversationMemory.answeredClarificationFields.eventLocation, undefined);
  }
  const result = await engine.resolveTurn({
    uid,
    request: request({chatId, turnId: "t5", revision: 4, message: "Pokračuj bez počasia."}),
  });
  assert.equal(result.action, "generate_outfit");
  assert.equal(calls.location || 0, 0);
  assert.equal(calls.weather || 0, 0);
  const stored = await repository.get({uid, chatId});
  assert.equal(stored.state.conversationMemory.pendingQuestion, null);
});

test("One Brain: a meta question preserves the pending destination and never geocodes the meta text", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brainInputs: []};
  const scripts = [
    pendingDestinationClarifyEnvelope(),
    {
      kind: "final",
      pendingReplyDisposition: "meta",
      statePatch: {scenarioMode: "current"},
      result: {action: "chat", assistantText: "Kvôli počasiu v oblasti, aby som vedel lepšie zvoliť vrstvy.", display: {kind: "none", itemIds: []}},
    },
  ];
  const ports = fakePorts({
    calls,
    brain: {async brainTurn(input) { calls.brainInputs.push(JSON.parse(JSON.stringify(input))); return scripts.shift(); }},
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  await engine.resolveTurn({
    uid: "u_meta",
    request: request({chatId: "meta", turnId: "m1", revision: 0, message: "zajtra túra, potrebujem outfit"}),
    bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {}},
  });
  const result = await engine.resolveTurn({
    uid: "u_meta",
    request: request({chatId: "meta", turnId: "m2", revision: 1, message: "načo ti to je?"}),
  });
  assert.equal(result.action, "chat");
  assert.equal(calls.location || 0, 0);
  const stored = await repository.get({uid: "u_meta", chatId: "meta"});
  assert.equal(stored.state.conversationMemory.pendingQuestion.field, "destination");
  assert.equal(stored.state.context.destination, null);
});

test("One Brain: unrelated topic abandons the old pending field instead of treating new text as its value", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brainInputs: []};
  const scripts = [
    pendingDestinationClarifyEnvelope(),
    {
      kind: "final",
      pendingReplyDisposition: "unrelated",
      statePatch: {scenarioMode: "new"},
      result: {action: "chat", assistantText: "K modrej sa hodí biela, sivá aj béžová.", display: {kind: "none", itemIds: []}},
    },
  ];
  const ports = fakePorts({
    calls,
    brain: {async brainTurn(input) { calls.brainInputs.push(JSON.parse(JSON.stringify(input))); return scripts.shift(); }},
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  await engine.resolveTurn({
    uid: "u_topic",
    request: request({chatId: "topic", turnId: "q1", revision: 0, message: "zajtra túra, potrebujem outfit"}),
    bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {}},
  });
  const result = await engine.resolveTurn({
    uid: "u_topic",
    request: request({chatId: "topic", turnId: "q2", revision: 1, message: "inak aká farba sa hodí k modrej?"}),
  });
  assert.equal(result.action, "chat");
  assert.equal(calls.location || 0, 0);
  const stored = await repository.get({uid: "u_topic", chatId: "topic"});
  assert.equal(stored.state.conversationMemory.pendingQuestion, null);
  assert.equal(stored.state.context.destination, null);
});

test("One Brain: classified destination answer may resolve the pending location but cannot ask a second continuation question", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brainInputs: []};
  const scripts = [
    pendingDestinationClarifyEnvelope(),
    {
      kind: "tool_request",
      pendingReplyDisposition: "answer",
      statePatch: {context: {groundingRequirements: {weatherRequired: true, weatherLocationField: "destination", terrainRequiredFields: []}}},
      requests: [
        {tool: "location", query: "Innsbruck, Rakúsko", targetField: "destination"},
        {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null},
      ],
    },
    simpleOutfitEnvelope(),
  ];
  const ports = fakePorts({
    calls,
    location: {providerId: "openmeteo:innsbruck", label: "Innsbruck, Rakúsko", lat: 47.2, lng: 12.2, source: "test", granularity: "locality"},
    brain: {async brainTurn(input) { calls.brainInputs.push(JSON.parse(JSON.stringify(input))); return scripts.shift(); }},
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  await engine.resolveTurn({
    uid: "u_answer",
    request: request({chatId: "answer", turnId: "a1", revision: 0, message: "zajtra túra, potrebujem outfit"}),
    bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {}},
  });
  const result = await engine.resolveTurn({
    uid: "u_answer",
    request: request({chatId: "answer", turnId: "a2", revision: 1, message: "do Innsbrucku"}),
  });
  assert.equal(result.action, "generate_outfit");
  assert.equal(calls.location, 1);
  assert.equal(calls.lastLocationQuery, "Innsbruck, Rakúsko");
  assert.equal(calls.brainInputs[1].runtimeConstraints.pendingReplyRequired, true);
  assert.equal(calls.brainInputs[2].runtimeConstraints.allowClarification, false);
  assert.equal(calls.brainInputs[2].runtimeConstraints.requiredAnswerAction, "generate_outfit");
});

test("One Brain model contract classifies pending replies and uses Terra medium", async () => {
  const specs = [];
  const brain = createOpenAiOneBrainModelPortV2({
    executeStructured: async (spec) => {
      specs.push(spec);
      return {
        kind: "final",
        action: "chat",
        assistantText: "Jasné.",
        pendingReplyDisposition: "unrelated",
        clarificationField: null,
        clarificationQuestion: null,
        scenarioMode: "new",
        scenarioReferenceId: null,
        locationQuery: null,
        locationTargetField: "none",
        wardrobeScope: "none",
        wardrobeCategory: null,
        replaceItemIds: [], retainItemIds: [], allowedSlots: [], allowedCategories: [], allowRemovalOnly: false,
        patch: {
          activityId: null, activityLabel: null, dateKey: null, timeWindowKey: null,
          environment: "unknown", terrainSurface: "unknown", terrainDifficulty: "unknown", terrainCondition: "unknown",
          replaceGroundingRequirements: false, weatherRequired: false, weatherLocationField: "none", terrainRequiredFields: [],
        },
      };
    },
  });
  const envelope = await brain.brainTurn({
    stage: "tools",
    request: {chatId: "c", turnId: "t", latestUserInput: "niečo iné", explicitUiActionId: null, clientCapabilities: {}},
    session: {context: {}, currentOutfit: {itemIds: [], selectionReasonsByItemId: {}}, conversationMemory: {pendingQuestion: {field: "destination"}}},
    toolResults: {wardrobeItems: []},
    runtimeConstraints: {allowClarification: true, pendingReplyRequired: true, pendingReplyField: "destination"},
  });
  assert.equal(specs.length, 1);
  assert.equal(specs[0].model, "gpt-5.6-terra");
  assert.equal(specs[0].reasoningEffort, "medium");
  assert.ok(specs[0].schema.required.includes("pendingReplyDisposition"));
  assert.deepEqual(specs[0].schema.properties.pendingReplyDisposition.enum, ["none", "answer", "skip", "meta", "unrelated"]);
  const systemPrompt = specs[0].messages[0].content;
  assert.match(systemPrompt, /kamoš, ktorý sa vyzná v oblečení/);
  assert.match(systemPrompt, /nezačínaj holým rozkazom/iu);
  assert.match(systemPrompt, /Emoji používaj striedmo/);
  assert.match(systemPrompt, /silno pokazený alebo preklepový/);
  assert.equal(envelope.pendingReplyDisposition, "unrelated");

  await brain.brainTurn({
    stage: "answer",
    request: {chatId: "c", turnId: "t2", latestUserInput: "do Alp", explicitUiActionId: null, clientCapabilities: {}},
    session: {
      context: {terrain: {surface: null, difficulty: null, condition: null}},
      currentOutfit: {itemIds: [], selectionReasonsByItemId: {}},
      conversationMemory: {},
    },
    toolResults: {wardrobeItems: wardrobeItems(), authorizedEditScope: null},
    runtimeConstraints: {allowClarification: false, requiredAnswerAction: "generate_outfit"},
  });
  assert.deepEqual(specs[1].schema.properties.action.enum, ["generate_outfit"]);
  assert.match(specs[1].messages[0].content, /MUSÍŠ dokončiť pôvodnú požiadavku/);
  assert.match(specs[1].messages[0].content, /absencia turistických topánok safety hard-stop/);
});

test("shopping need is the authoritative CTA signal even if offerShopping is false", () => {
  const envelope = finalEnvelope({
    action: "generate_outfit",
    assistantText: "Tenisky sú tu najlepší dostupný kompromis.",
    resultingOutfitItemIds: ["tee", "pants", "shoes"],
    selectionReasons: [
      {itemId: "tee", reason: "vrch"},
      {itemId: "pants", reason: "spodok"},
      {itemId: "shoes", reason: "obuv"},
    ],
    displayKind: "outfit",
    displayItemIds: ["tee", "pants", "shoes"],
    editReplaceItemIds: [], editRetainItemIds: [], editAllowedSlots: [], editAllowedCategories: [], editAllowRemovalOnly: false,
    clarificationField: null, clarificationQuestion: null,
    offerShopping: false,
    shoppingNeedLabel: "turistická obuv",
    shoppingNeedCanonicalType: "hiking_shoes",
    shoppingHardConstraints: [], shoppingSoftPreferences: [],
  }, {
    request: {turnId: "cta_1"},
    session: {context: {environment: "outdoor"}, currentOutfit: {itemIds: [], selectionReasonsByItemId: {}}},
    toolResults: {},
  });
  assert.equal(envelope.result.quickReplies.length, 2);
  assert.deepEqual(envelope.result.quickReplies.map((entry) => entry.label), ["Áno", "Nie"]);
  assert.equal(envelope.statePatch.shopping.missingNeed.label, "turistická obuv");
});

test("preloaded full wardrobe is visible to the Brain and reused without another read", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brainInputs: [], wardrobe: 0};
  const items = wardrobeItems();
  const ports = fakePorts({
    calls,
    brain: {
      async brainTurn(input) {
        calls.brainInputs.push(JSON.parse(JSON.stringify(input)));
        return {kind: "final", pendingReplyDisposition: "none", statePatch: {}, result: {action: "chat", assistantText: "Vidím celý šatník.", display: {kind: "none", itemIds: []}}};
      },
    },
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  const result = await engine.resolveTurn({
    uid: "u_preload",
    request: request({chatId: "preload", turnId: "w1", revision: 0, message: "daj mi iné tričko"}),
    bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {}},
    knownWardrobeItems: items,
  });
  assert.equal(result.action, "chat");
  assert.equal(calls.wardrobe, 0);
  assert.deepEqual(calls.brainInputs[0].toolResults.wardrobeItems.map((item) => item.id), ["tee", "pants", "shoes"]);
});

test("production Firebase entrypoint is wired to the One-Brain bridge", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "..", "index_v2.js"), "utf8");
  assert.match(source, /stylist_production_bridge_one_brain_v2/);
  assert.doesNotMatch(source, /require\("\.\/stylist\/v2\/stylist_production_bridge_v2"\)/);
});


test("hardening: deterministic relative date survives Brain patch and grounds weather to the exact day", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brainInputs: []};
  const scripts = [
    {
      kind: "tool_request",
      statePatch: {
        context: {
          activity: {id: "city_walk", label: "výlet", source: "user"},
          date: {dateKey: "2026-09-30", source: "model_wrong_on_purpose"},
          timeWindow: {key: "day", label: "cez deň", source: "one_brain_default"},
          environment: "outdoor",
          groundingRequirements: {weatherRequired: true, weatherLocationField: "destination", terrainRequiredFields: []},
        },
      },
      requests: [
        {tool: "location", query: "Paríž", targetField: "destination"},
        {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null},
      ],
    },
    {
      kind: "final",
      statePatch: {context: {date: {dateKey: "2026-09-29", source: "model_wrong_again"}}},
      result: {
        action: "generate_outfit",
        assistantText: "Na výlet beriem ľahké tričko, nohavice a tenisky podľa počasia.",
        resultingOutfit: {
          itemIds: ["tee", "pants", "shoes"],
          selectionReasonsByItemId: {tee: "ľahký vrch", pants: "praktické nohavice", shoes: "pohodlná obuv"},
          compromises: [], missingWardrobeNeeds: [],
        },
        display: {kind: "outfit", itemIds: ["tee", "pants", "shoes"]},
      },
    },
  ];
  const brain = {async brainTurn(input) { calls.brainInputs.push(JSON.parse(JSON.stringify(input))); return scripts.shift(); }};
  const ports = fakePorts({
    brain,
    calls,
    location: {providerId: "openmeteo:paris", label: "Paríž, Francúzsko", lat: 48.8566, lng: 2.3522,
      source: "fake-location", granularity: "locality", countryCode: "FR"},
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  const result = await engine.resolveTurn({
    uid: "u_date_hardening",
    request: request({chatId: "chat_date_hardening", turnId: "t1", revision: 0,
      message: "o dva dni idem do Pariza na vylet a potrebujem outfit"}),
    bootstrapInput: {currentOutfitItemIds: [], persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {}},
  });
  assert.equal(result.action, "generate_outfit");
  const stored = await repository.get({uid: "u_date_hardening", chatId: "chat_date_hardening"});
  assert.equal(stored.state.context.date.dateKey, "2026-09-12");
  assert.equal(stored.state.context.date.source, "deterministic_user_text");
  assert.equal(stored.state.context.weather.dateKey, "2026-09-12");
  assert.equal(calls.weather, 1);
  assert.equal(scripts.length, 0);
});

test("hardening: clear replace-one-item request bypasses free-form planning and preserves every other item", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const allItems = [
    {id: "hoodie", name: "Čierna mikina", category: "tops", bodySlots: ["upper_body"], layerPosition: "mid", canonicalType: "hoodie"},
    {id: "hoodie2", name: "Modrá mikina", category: "tops", bodySlots: ["upper_body"], layerPosition: "mid", canonicalType: "hoodie"},
    {id: "tee", name: "Sivé tričko", category: "tops", bodySlots: ["upper_body"], layerPosition: "base", canonicalType: "t_shirt"},
    {id: "pants", name: "Tepláky", category: "bottoms", bodySlots: ["lower_body"], canonicalType: "sweatpants"},
    {id: "shoes", name: "Tenisky", category: "footwear", bodySlots: ["feet"], canonicalType: "sneakers"},
  ];
  const expectedScope = {
    replaceItemIds: ["hoodie"], retainItemIds: [], allowedSlots: ["upper_body"],
    allowedCategories: ["tops"], allowRemovalOnly: false,
  };
  const calls = {brainInputs: []};
  const brain = {
    async brainTurn(input) {
      calls.brainInputs.push(JSON.parse(JSON.stringify(input)));
      assert.equal(input.stage, "answer");
      assert.equal(input.runtimeConstraints.requiredAnswerAction, "edit_outfit");
      assert.deepEqual(input.toolResults.authorizedEditScope, expectedScope);
      return {
        kind: "final", statePatch: {},
        result: {
          action: "edit_outfit",
          assistantText: "Jasné, čiernu mikinu mením za modrú a zvyšok nechávam.",
          resultingOutfit: {
            itemIds: ["hoodie2", "tee", "pants", "shoes"],
            selectionReasonsByItemId: {
              hoodie2: "vhodná náhradná vrstva", tee: "pôvodný dôvod trička",
              pants: "pôvodný dôvod nohavíc", shoes: "pôvodný dôvod obuvi",
            }, compromises: [], missingWardrobeNeeds: [],
          },
          editScope: expectedScope,
          display: {kind: "outfit", itemIds: ["hoodie2", "tee", "pants", "shoes"]},
        },
      };
    },
  };
  const ports = fakePorts({brain, calls});
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  const result = await engine.resolveTurn({
    uid: "u_edit_hardening",
    request: request({chatId: "chat_edit_hardening", turnId: "t1", revision: 0,
      message: "mohol by si mi zmenit mikinu za nieco ine?"}),
    knownWardrobeItems: allItems,
    bootstrapInput: {
      currentOutfitItemIds: ["hoodie", "tee", "pants", "shoes"],
      persistedSelectionReasonsByItemId: {
        hoodie: "pôvodný dôvod mikiny", tee: "pôvodný dôvod trička",
        pants: "pôvodný dôvod nohavíc", shoes: "pôvodný dôvod obuvi",
      },
      knownExplicitDurableChoices: {},
    },
  });
  assert.equal(result.action, "edit_outfit");
  assert.deepEqual(result.resultingOutfit.itemIds, ["hoodie2", "tee", "pants", "shoes"]);
  assert.deepEqual(result.editScope, expectedScope);
  assert.equal(calls.brainInputs.length, 1);
});


test("a polite sweatshirt edit accepts another sweatshirt subtype without changing the jacket", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const allItems = [
    {id: "jacket", name: "Čierna bunda", category: "tops", bodySlots: ["upper_body"], layerPosition: "outer", canonicalType: "jacket"},
    {id: "jacket2", name: "Modrá bunda", category: "tops", bodySlots: ["upper_body"], layerPosition: "outer", canonicalType: "jacket"},
    {id: "hoodie", name: "Čierna mikina", category: "tops", bodySlots: ["upper_body"], layerPosition: "mid", canonicalType: "hoodie"},
    {id: "hoodie2", name: "Modrá mikina", category: "tops", bodySlots: ["upper_body"], layerPosition: "mid", canonicalType: "hoodie"},
    {id: "tee", name: "Sivé tričko", category: "tops", bodySlots: ["upper_body"], layerPosition: "base", canonicalType: "t_shirt"},
    {id: "pants", name: "Nohavice", category: "bottoms", bodySlots: ["lower_body"], canonicalType: "pants"},
    {id: "shoes", name: "Tenisky", category: "footwear", bodySlots: ["feet"], canonicalType: "sneakers"},
  ];
  const expectedScope = {
    replaceItemIds: ["hoodie"], retainItemIds: [], allowedSlots: ["upper_body"],
    allowedCategories: ["tops"], allowRemovalOnly: false,
  };
  const brain = {
    async brainTurn(input) {
      assert.equal(input.stage, "answer");
      const ids = input.toolResults.wardrobeItems.map((item) => item.id);
      assert.ok(ids.includes("jacket"), "current jacket must remain visible as preserved context");
      assert.equal(input.toolResults.wardrobeItems.find((item) => item.id === "hoodie2")?.canonicalType,
        "zip_hoodie", "the other sweatshirt subtype must reach the selector");
      assert.ok(!ids.includes("jacket2"), "unrequested jacket alternative must not enter the edit candidate scope");
      assert.deepEqual(input.toolResults.authorizedEditScope, expectedScope);
      return {
        kind: "final", statePatch: {},
        result: {
          action: "edit_outfit",
          assistantText: "Jasné, mikinu mením za modrú a bundu nechávam.",
          resultingOutfit: {
            itemIds: ["jacket", "hoodie2", "tee", "pants", "shoes"],
            selectionReasonsByItemId: {
              jacket: "pôvodný dôvod bundy", hoodie2: "náhradná mikina", tee: "pôvodný dôvod trička",
              pants: "pôvodný dôvod nohavíc", shoes: "pôvodný dôvod obuvi",
            }, compromises: [], missingWardrobeNeeds: [],
          },
          editScope: expectedScope,
          display: {kind: "outfit", itemIds: ["jacket", "hoodie2", "tee", "pants", "shoes"]},
        },
      };
    },
  };
  const calls = {brainInputs: []};
  const ports = fakePorts({brain, calls});
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  const result = await engine.resolveTurn({
    uid: "u_edit_layer_isolation",
    request: request({chatId: "chat_edit_layer_isolation", turnId: "t1", revision: 0,
      message: "môžeš mi k tomu dať inú mikinu?"}),
    knownWardrobeItems: allItems.map((item) => item.id === "hoodie2" ? {...item, canonicalType: "zip_hoodie"} : item),
    bootstrapInput: {
      currentOutfitItemIds: ["jacket", "hoodie", "tee", "pants", "shoes"],
      persistedSelectionReasonsByItemId: {
        jacket: "pôvodný dôvod bundy", hoodie: "pôvodný dôvod mikiny", tee: "pôvodný dôvod trička",
        pants: "pôvodný dôvod nohavíc", shoes: "pôvodný dôvod obuvi",
      },
      knownExplicitDurableChoices: {},
    },
  });
  assert.equal(result.action, "edit_outfit");
  assert.deepEqual(result.resultingOutfit.itemIds, ["jacket", "hoodie2", "tee", "pants", "shoes"]);
});

test("planner may explicitly retain the rest of the outfit without invalidating a one-item edit", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const allItems = [...wardrobeItems(),
    {id: "hoodie", category: "tops", bodySlots: ["upper_body"], canonicalType: "hoodie"},
    {id: "hoodie2", category: "tops", bodySlots: ["upper_body"], canonicalType: "hoodie"}];
  const previous = ["tee", "hoodie", "pants", "shoes"];
  const scope = {
    replaceItemIds: ["hoodie"], retainItemIds: ["tee", "pants", "shoes"],
    allowedSlots: ["upper_body"], allowedCategories: ["hoodie"], allowRemovalOnly: false,
  };
  const ports = fakePorts({brain: {async brainTurn({stage}) {
    assert.equal(stage, "tools");
    return {
      kind: "tool_request", statePatch: {}, pendingReplyDisposition: "none", selectionAction: "edit_outfit",
      requests: [{tool: "wardrobe", scope: "current_outfit_plus_category", category: "hoodie", editScope: scope}],
    };
  }}});
  const next = ["tee", "hoodie2", "pants", "shoes"];
  const engine = createStylistOneBrainEngineV2({
    sessionRepository: repository, ...ports, clock: () => NOW, logger: {},
    selectionPipeline: {async resolve() {
      return {context: {}, selection: {selectedItemIds: ["hoodie2", "shoes", "tee", "pants"],
        selectionReasons: [{itemId: "hoodie2", reason: "Náhradná mikina"}], compromises: [], missingWardrobeNeeds: []}};
    }},
    languageGenerator: {async render() { return "Mikinu by som vymenil, ostatné nechám."; }},
  });
  const result = await engine.resolveTurn({
    uid: "u_protected_edit", knownWardrobeItems: allItems,
    request: request({chatId: "protected_edit", turnId: "t1", revision: 0, message: "Something different in the mid layer, please."}),
    bootstrapInput: {
      currentOutfitItemIds: previous,
      persistedSelectionReasonsByItemId: Object.fromEntries(previous.map((id) => [id, `Pôvodný dôvod: ${id}`])),
      knownExplicitDurableChoices: {},
    },
  });
  assert.equal(result.action, "edit_outfit");
  assert.deepEqual(result.resultingOutfit.itemIds, next);
  assert.equal(result.resultingOutfit.selectionReasonsByItemId.pants, "Pôvodný dôvod: pants");
});

test("a known wardrobe with no other hoodie preserves the outfit without a model retry", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const allItems = [...wardrobeItems(),
    {id: "hoodie", category: "tops", bodySlots: ["upper_body"], canonicalType: "hoodie"}];
  const previous = ["tee", "hoodie", "pants", "shoes"];
  const ports = fakePorts({brain: {async brainTurn() { throw new Error("no model is needed"); }}});
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW, logger: {}});
  const result = await engine.resolveTurn({
    uid: "u_no_alternative", knownWardrobeItems: allItems,
    request: request({chatId: "no_alternative", turnId: "t1", revision: 0, message: "môžeš mi k tomu dať inú mikinu?"}),
    bootstrapInput: {
      currentOutfitItemIds: previous, persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {},
    },
  });
  assert.equal(result.action, "chat");
  assert.match(result.assistantText, /nevidím vhodnú náhradu/);
  assert.deepEqual(result.resultingOutfit.itemIds, previous);
});

function remoteEventPlan(disposition, field, query = null) {
  return {
    ...wardrobeToolRequestEnvelope(disposition),
    statePatch: {
      context: {
        activity: {id: "theatre", label: "divadlo", source: "user"},
        groundingRequirements: {weatherRequired: true, weatherLocationField: field, terrainRequiredFields: []},
      },
    },
    selectionAction: "generate_outfit",
    requests: [
      ...(query ? [{tool: "location", query, targetField: field}] : []),
      {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null},
    ],
  };
}

test("production bridge: America → USA → Washington state → DC preserves 16:00 and waits for a city", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const forecasts = [];
  let wardrobeReads = 0;
  let answerCalls = 0;
  const handler = createGroundedStylistChatV2Handler({
    sessionRepository: repository,
    clock: () => NOW, db: {}, admin: {}, logger: {},
    resolveOpenAISecret: () => { throw new Error("model provider must stay mocked"); },
    brainFactory: ({turnId}) => ({
      async brainTurn({stage}) {
        if (stage === "answer") {
          answerCalls += 1;
          return simpleOutfitEnvelope();
        }
        // Deliberately attempts selection even while none of these are a city.
        const plan = remoteEventPlan(turnId === "e1" ? "none" : "answer", "eventLocation", {
          e2: "Amerika",
          e3: "USA",
          e4: "Washington",
          e5: "Washington DC",
        }[turnId]);
        if (turnId === "e1") delete plan.statePatch.context.groundingRequirements;
        return plan;
      },
    }),
    wardrobeToolFactory: () => ({
      async retrieve() { wardrobeReads += 1; return wardrobeItems(); },
      async materialize(ids) { return ids.map((id) => ({id})); },
    }),
    locationResolver: {
      async resolve(raw) {
        const {query} = parseCountryScopedLocationQueryV2(raw);
        if (query === "Washington" || query === "Washington DC") {
          return {
            providerId: `test:${query}`, label: query, countryCode: "US", lat: 38.9, lng: -77,
            source: "fixture", granularity: query === "Washington" ? "region" : "locality",
          };
        }
        return null;
      },
    },
    weatherTool: {async getForecast({location, date, timeWindow}) {
      forecasts.push({location: location.label, date: date.dateKey, time: timeWindow.key});
      return {
        locationProviderId: location.providerId, dateKey: date.dateKey, timeWindowKey: timeWindow.key,
        fetchedAt: new Date(NOW).toISOString(), source: "fixture", snapshot: {},
      };
    }},
    shoppingToolFactory: () => ({async search() { throw new Error("shopping must not run"); }}),
  });
  const auth = {auth: {uid: "theatre-user"}};
  const data = {v2SessionId: "theatre-dc", clientContext: {todayDateKey: "2026-09-10"}, history: []};
  for (const [index, message] of [
    "Zajtra idem do divadla, vyber mi outfit", "bude to v Amerike okolo 16:00",
    "USA", "bude to vo Washingtone", "DC",
  ].entries()) {
    const result = await handler({...data, turnId: `e${index + 1}`, message}, auth);
    const state = (await repository.get({uid: "theatre-user", chatId: "theatre-dc"})).state;
    if (index < 4) {
      assert.equal(result.action, "clarify", message);
      assert.equal(state.conversationMemory.pendingQuestion.field, "eventLocation");
      assert.deepEqual(result.displayItemIds, []);
      assert.equal(wardrobeReads, 0);
      assert.equal(answerCalls, 0);
      assert.deepEqual(forecasts, []);
    } else {
      assert.equal(result.action, "generate_outfit");
      assert.deepEqual(result.displayItemIds, ["tee", "pants", "shoes"]);
      assert.equal(wardrobeReads, 1);
      assert.equal(answerCalls, 1);
    }
    if (index >= 1) assert.equal(state.context.timeWindow.key, "afternoon", message);
  }
  assert.deepEqual(forecasts, [{location: "Washington DC", date: "2026-09-11", time: "afternoon"}]);
});

for (const [lastMessage, expectedPlace, expectedWindow] of [
  ["tak nakoniec ideme sem Klosterwappen Schneeberg", "klosterwappen", "day"],
  ["z Viedne okolo 7:00", "glockner", "day"],
  ["začneme o 9:00", "glockner", "morning"],
  ["ja neviem", "glockner", "day"],
]) test(`One Brain: advance hike without repeating a question after "${lastMessage}"`, async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {};
  const phrased = [];
  const ports = fakePorts({calls, brain: {async brainTurn({stage, request: turn}) {
    if (stage === "answer") return simpleOutfitEnvelope();
    assert.ok(!["h2", "h3", "h4"].includes(turn.turnId) &&
      !(turn.turnId === "h6" && (lastMessage.startsWith("z Viedne") || expectedPlace === "klosterwappen")),
    "Known broad geography, a clear destination correction and departure are handled before planning");
    const [disposition, query] = ({
      h1: ["none", null],
      h2: ["answer", "Rakúsko"],
      h3: ["answer", "Pyreneje"],
      h4: ["answer", "Ötztalské Alpy"],
      h5: ["answer", "Grossglockner"],
      h6: [lastMessage === "ja neviem" ? "none" : "answer", null],
      h7: ["none", null],
    })[turn.turnId];
    const plan = remoteEventPlan(disposition, "destination", query);
    plan.statePatch.context.activity = {id: "hiking", label: "túra", source: "user"};
    return plan;
  }}});
  ports.locationResolver = {async resolve(query) {
    return ({
      Pyreneje: {providerId: "pyrenees", label: query, countryCode: "FR", source: "fixture", granularity: "range"},
      Alpy: {providerId: "alps", label: query, countryCode: "AT", source: "fixture", granularity: "range"},
      Grossglockner: {providerId: "glockner", label: query, countryCode: "AT", source: "fixture", granularity: "poi", lat: 47.07, lng: 12.69},
      "Klosterwappen Schneeberg": {providerId: "klosterwappen", label: query, countryCode: "AT", source: "fixture", granularity: "poi", lat: 47.77, lng: 15.8},
    })[query] || null;
  }};
  const engine = createStylistOneBrainEngineV2({
    sessionRepository: repository, ...ports, clock: () => NOW, logger: {},
    clarificationLanguage: async (facts) => {
      phrased.push(facts);
      return facts.place === "Alpy" ? "Jasné, Alpy. Na ktorý vrchol máte namierené?" : null;
    },
  });
  const uid = "hike-user", chatId = "hike-schneeberg";
  const clarifications = [];
  for (const [index, message] of [
    "Ahoj v pondelok pôjdem na túru potrebujem outfit",
    "vieš čo bude to v Rakúsku", "Pyreneje", "pardon myslel som alpy", "grobglockner",
    lastMessage, ...(expectedPlace === "klosterwappen" ? ["ja neviem"] : []),
  ].entries()) {
    const result = await engine.resolveTurn({
      uid, request: request({chatId, turnId: `h${index + 1}`, revision: index, message}),
    });
    const state = (await repository.get({uid, chatId})).state;
    assert.equal(state.context.date.dateKey, "2026-09-14");
    if (index < 5 || index === 5 && expectedPlace === "klosterwappen") {
      assert.equal(result.action, "clarify", message);
      assert.equal(state.conversationMemory.pendingQuestion.field, index < 4 ? "destination" : "timeWindow");
      clarifications.push(result.assistantText);
      assert.equal(calls.wardrobe || 0, 0);
      assert.equal(calls.weather || 0, 0);
    } else {
      assert.equal(result.action, "generate_outfit");
      assert.equal(calls.wardrobe, 1);
      assert.equal(calls.weather, 1);
      assert.equal(state.context.weather.locationProviderId, expectedPlace);
      assert.equal(state.context.weather.timeWindowKey, expectedWindow);
      assert.equal(state.conversationMemory.pendingQuestion, null);
    }
  }
  assert.match(clarifications[1], /Rakúsko/);
  assert.equal(clarifications[3], "Jasné, Alpy. Na ktorý vrchol máte namierené?");
  assert.notEqual(clarifications[1], clarifications[3]);
  assert.match(clarifications[4], /Grossglockner/);
  assert.deepEqual(phrased.map(({place, missingField, date}) => [place, missingField, date]), [
    ["Rakúsko", "destination", "2026-09-14"],
    ["Alpy", "destination", "2026-09-14"],
    ["Grossglockner", "timeWindow", "2026-09-14"],
  ]);
});

test("live regression: answer to time question cannot replace America with Prague", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brain: 0};
  const ports = fakePorts({calls,
    location: {providerId: "prague", label: "Praha", countryCode: "CZ",
      lat: 50.08, lng: 14.42, source: "fixture", granularity: "locality"},
    brain: {async brainTurn({stage, request: turn}) {
      calls.brain += 1;
      if (stage === "answer") return simpleOutfitEnvelope();
      if (turn.turnId === "mobile1") {
        const {statePatch} = remoteEventPlan("none", "eventLocation");
        const question = "Približne o koľkej predstavenie začína?";
        return {kind: "final", pendingReplyDisposition: "none", statePatch,
          result: {action: "clarify", assistantText: question, display: {kind: "none", itemIds: []},
            clarification: {field: "timeWindow", question, actionId: "clarify_timeWindow"}}};
      }
      // Exact wrong place observed in the real app. Even a geocoder that
      // successfully resolves the invented city must not make it user input.
      return remoteEventPlan("answer", "eventLocation", "Praha");
    }},
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW, logger: {}});
  const uid = "mobile-live-repro", chatId = "mobile-time-first";
  await engine.resolveTurn({uid, request: request({
    chatId, turnId: "mobile1", revision: 0, message: "Zajtra idem do divadla. Co si mam obliect",
  })});
  const result = await engine.resolveTurn({uid, request: request({
    chatId, turnId: "mobile2", revision: 1, message: "Bude to v Amerike okolo 16:00",
  })});
  const state = (await repository.get({uid, chatId})).state;
  assert.equal(result.action, "clarify");
  assert.match(result.assistantText, /krajin.*mest/i);
  assert.deepEqual(result.display.itemIds, []);
  assert.equal(state.context.eventLocation?.label, "Amerika", JSON.stringify(state.context));
  assert.equal(state.context.date.dateKey, "2026-09-11");
  assert.equal(state.context.timeWindow.key, "afternoon");
  assert.equal(calls.brain, 1, "broad follow-up requires no model call");
  assert.equal(calls.location || 0, 0);
  assert.equal(calls.weather || 0, 0);
  assert.equal(calls.wardrobe || 0, 0);
});

test("a model-expanded city qualifier does not replace the user's plain place answer", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = [];
  const ports = fakePorts({brain: {async brainTurn({stage, request: turn}) {
    if (stage === "answer") return simpleOutfitEnvelope();
    if (turn.turnId === "raw1") {
      const {statePatch} = remoteEventPlan("none", "eventLocation");
      const question = "V ktorom meste sa to koná?";
      return {kind: "final", pendingReplyDisposition: "none", statePatch,
        result: {action: "clarify", assistantText: question, display: {kind: "none", itemIds: []},
          clarification: {field: "eventLocation", question, actionId: "clarify_eventLocation",
            resumeAction: "generate_outfit"}}};
    }
    return remoteEventPlan("answer", "eventLocation", "Washington DC");
  }}});
  ports.locationResolver = {async resolve(query) {
    calls.push(query);
    if (query === "Washington") return {providerId: "ambiguity", label: query, source: "fixture",
      countryCode: "US", granularity: "ambiguous"};
    return {providerId: "capital", label: query, source: "fixture",
      countryCode: "US", granularity: "locality", lat: 38.9, lng: -77};
  }};
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW, logger: {}});
  const uid = "raw-place", chatId = "raw-washington";
  const send = (index, message) => engine.resolveTurn({
    uid, request: request({chatId, turnId: `raw${index + 1}`, revision: index, message}),
  });
  await send(0, "Zajtra idem do divadla o 16:00 a potrebujem outfit");
  assert.equal((await send(1, "bude to vo Washington")).action, "clarify");
  assert.deepEqual(calls, ["Washington"]);
  assert.equal((await send(2, "DC")).action, "generate_outfit");
  assert.deepEqual(calls, ["Washington", "Washington DC"]);
});

test("unknown peak start shows owned items as a separate compromise when footwear is unsuitable", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {};
  const ports = fakePorts({calls,
    location: {providerId: "test-klosterwappen", label: "Klosterwappen, Rakúsko", countryCode: "AT",
      lat: 47.77, lng: 15.8, source: "fixture", granularity: "poi"},
    brain: {async brainTurn({stage, request: turn}) {
      assert.equal(stage, "tools", "unsafe selection must not start another model call");
      const plan = remoteEventPlan("none", "destination", turn.turnId === "hike-safe-1" ? "Klosterwappen" : null);
      plan.statePatch.context.activity = {id: "hiking", label: "túra", source: "user"};
      plan.statePatch.context.terrain = {surface: null, difficulty: null, condition: "snow"};
      return plan;
    }},
  });
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW, logger: {}});
  const uid = "safety-user", chatId = "hike-safety";
  const send = (index, message) => engine.resolveTurn({
    uid, request: request({chatId, turnId: `hike-safe-${index + 1}`, revision: index, message}),
  });
  const first = await send(0, "Zajtra na zasnežený Klosterwappen chcem outfit na túru");
  assert.equal(first.clarification.field, "timeWindow");
  assert.equal(calls.wardrobe || 0, 0);
  const response = await send(1, "Ja neviem");
  assert.equal(response.action, "show_items");
  assert.match(response.assistantText, /Klosterwappen.*Dokúp vhodnú turistickú obuv/);
  assert.deepEqual(response.display.itemIds, ["tee", "pants", "shoes"]);
  assert.match(response.display.selectionReasonsByItemId.shoes, /priľnavosť/);
  assert.equal(calls.wardrobe, 1);
  const state = (await repository.get({uid, chatId})).state;
  assert.equal(state.context.weather.locationProviderId, "test-klosterwappen");
  assert.equal(state.context.weather.timeWindowKey, "day");
  assert.equal(state.context.date.dateKey, "2026-09-11");
  assert.equal(state.conversationMemory.pendingQuestion, null);
  assert.deepEqual(state.currentOutfit.itemIds, []);
});


test("a plain why-this-piece uses the saved reason without AI or changing the outfit", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const fixture = [
    {id: "shirt", name: "Shirt", bodySlots: ["upper_body"], canonicalType: "t_shirt"},
    {id: "pants", name: "Chinos", bodySlots: ["lower_body"], canonicalType: "chinos"},
  ];
  const ports = fakePorts({brain: {async brainTurn() { assert.fail("planner not necessary"); }}});
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW});
  const reason = "Siva farba ladi s bielou koselou.";
  const result = await engine.resolveTurn({
    uid: "u_explain", knownWardrobeItems: fixture,
    request: request({chatId: "quick_explain", turnId: "t1", revision: 0,
      message: "Preco si vybral prave tieto nohavice?"}),
    bootstrapInput: {
      currentOutfitItemIds: ["shirt", "pants"], persistedSelectionReasonsByItemId: {pants: reason},
      knownExplicitDurableChoices: {},
    },
  });
  assert.equal(result.action, "chat");
  assert.equal(result.assistantText, reason);
  assert.deepEqual(result.resultingOutfit.itemIds, ["shirt", "pants"]);
  assert.deepEqual(result.display.itemIds, []);
});

test("asking for a different tee when only a hoodie is worn does not replace the hoodie", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const allItems = [{id: "hoodie", name: "Mikina", category: "tops", bodySlots: ["upper_body"], layerPosition: "mid", canonicalType: "hoodie"}, ...wardrobeItems()];
  const ports = fakePorts({brain: {async brainTurn() { assert.fail("This is an unambiguous absent swap target"); }}});
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW, logger: {}});
  const previous = ["hoodie", "pants", "shoes"];
  const result = await engine.resolveTurn({
    uid: "u_missing_tee", knownWardrobeItems: allItems,
    request: request({chatId: "missing_tee", turnId: "t1", revision: 0, message: "Mozes mi k tomu dat ine tricko?"}),
    bootstrapInput: {
      currentOutfitItemIds: previous, persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {},
    },
  });
  assert.equal(result.action, "chat");
  assert.match(result.assistantText, /tak.*k.*sok teraz nie je/);
  assert.deepEqual(result.resultingOutfit.itemIds, previous);
  assert.deepEqual(result.display.itemIds, []);
});

test("plain advice uses Luna low without exposing a mutating action or consuming the wardrobe", async () => {
  const calls = [];
  const brain = createOpenAiOneBrainModelPortV2({async executeStructured(spec) {
    calls.push(spec);
    return {outcome: "answer", assistantText: "Biela sa so sivou dobre kombinuje.",
      scenarioMode: "new", patch: {activityId: "theatre", activityLabel: "test"}};
  }});
  const result = await brain.brainTurn({stage: "tools", request: {
    latestUserInput: "Hodi sa biela kosela k sivym nohaviciam? Chcem len radu, nie novy outfit.",
  }, session: {context: {}, currentOutfit: {itemIds: []}, conversationMemory: {}}, runtimeConstraints: {}});
  assert.equal(result.kind, "final");
  assert.equal(result.result.action, "chat");
  assert.equal(result.result.assistantText, "Biela sa so sivou dobre kombinuje.");
  assert.deepEqual(result.statePatch, {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "gpt-5.6-luna");
  assert.equal(calls[0].reasoningEffort, "low");
  assert.deepEqual(calls[0].schema.required, ["outcome", "assistantText"]);
});

test("plain-advice routing defers held outfit, pending question, terrain and shopping to standard logic", () => {
  const {useQuickStyleAdviceV2} = require("./openai_one_brain_model_port_v2");
  const input = {request: {latestUserInput: "Hodi sa biela kosela k sivym nohaviciam?"},
    session: {currentOutfit: {itemIds: []}, conversationMemory: {}}, runtimeConstraints: {}};
  assert.equal(useQuickStyleAdviceV2(input, "tools"), true);
  assert.equal(useQuickStyleAdviceV2(input, "answer"), false);
  assert.equal(useQuickStyleAdviceV2({...input, runtimeConstraints: {pendingReplyRequired: true}}, "tools"), false);
  assert.equal(useQuickStyleAdviceV2({...input, session: {currentOutfit: {itemIds: ["known-tee"]}}}, "tools"), false);
  for (const message of ["Hodi sa toto na turu v snehu?", "Hodi sa tato kosela dnes do divadla?",
    "Hodi sa k nej tenisky? Najdi mi obchod.", "Hodi sa? Vytvor outfit zo satnika."]) {
    assert.equal(useQuickStyleAdviceV2({...input, request: {latestUserInput: message}}, "tools"), false, message);
  }
});

test("an advice preview that requests a tool defers to the standard planner", async () => {
  const efforts = [];
  const brain = createOpenAiOneBrainModelPortV2({async executeStructured(spec) {
    efforts.push(spec.reasoningEffort);
    if (spec.reasoningEffort === "low") return {outcome: "defer", assistantText: ""};
    return {kind: "final", action: "chat", assistantText: "Svetlosivá a biela spolu pôsobia jemne.",
      pendingReplyDisposition: "none", selectionHandoffIntent: "non_mutating", selectionAction: "none"};
  }});
  const result = await brain.brainTurn({stage: "tools", request: {latestUserInput: "Hodi sa biela kosela k sivej?"},
    session: {currentOutfit: {itemIds: []}, conversationMemory: {}}, runtimeConstraints: {}});
  assert.deepEqual(efforts, ["low", "medium"]);
  assert.equal(result.result.action, "chat");
});

test("plain thanks stays local on the active V2 bridge and preserves the outfit", async () => {
  const {standaloneThanksReplyV2} = require("./stylist_production_bridge_v2");
  assert.ok(standaloneThanksReplyV2("Dakujem pekne!"));
  assert.equal(standaloneThanksReplyV2("Dakujem, ale chcem inu mikinu"), null);
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const state = structuredClone(require("./stylist_session_state_v2").createEmptySessionStateV2("local-courtesy"));
  state.currentOutfit.itemIds = ["pants", "tee"];
  state.currentOutfit.selectionReasonsByItemId = {pants: "Hodia sa.", tee: "Zaklad."};
  await repository.ensure({uid: "user", chatId: "local-courtesy", bootstrapState: state});
  const handler = createStylistChatV2Handler({db: {}, admin: {}, logger: {}, sessionRepository: repository,
    resolveOpenAISecret() { assert.fail("A thank-you may not read model credentials."); },
    brainFactory() { assert.fail("A thank-you may not call the planner."); },
    wardrobeToolFactory() { assert.fail("A thank-you does not look up the wardrobe."); },
    shoppingToolFactory() { assert.fail("A thank-you does not enter shopping."); }});
  const result = await handler({v2SessionId: "local-courtesy", turnId: "thanks-1", message: "Dakujem."},
    {auth: {uid: "user"}});
  assert.equal(result.modelPath, "stylist_v2_local_chat");
  assert.match(result.reply, /^Rado sa stalo/u);
  assert.equal(result.outfitChanged, false);
  assert.deepEqual(result.displayItemIds, []);
  const existing = await repository.get({uid: "user", chatId: "local-courtesy"});
  assert.deepEqual(existing.state.currentOutfit.itemIds, ["pants", "tee"]);
});

test("outdoor outfit: missing place, then date, then time do not spend a selector call or become an edit", async () => {
  const repository = createMemoryStylistSessionRepositoryV2({now: () => NOW});
  const calls = {brain: 0, selected: 0};
  const items = wardrobeItems();
  const location = {providerId: "test-melbourne", label: "Melbourne, Australia", lat: -37.8, lng: 145,
    source: "fake-location", granularity: "locality"};
  const ports = fakePorts({calls, location, brain: {async brainTurn(input) {
    calls.brain += 1;
    const pending = input.session.conversationMemory.pendingQuestion;
    assert.ok(!pending || pending.field === "destination", "short dates and times must not call the planner");
    return {kind: "tool_request", selectionAction: "generate_outfit",
      ...(pending ? {pendingReplyDisposition: "answer"} : {}),
      requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null},
        ...(pending ? [{tool: "location", query: "Melbourne, Australia", targetField: "destination"}] : [])]};
  }}});
  const originalWeather = ports.weatherTool.getForecast;
  ports.weatherTool.getForecast = async (target) => {
    calls.lastWeatherTarget = target;
    return originalWeather(target);
  };
  const engine = createStylistOneBrainEngineV2({sessionRepository: repository, ...ports, clock: () => NOW,
    selectionPipeline: {async resolve(args) {
      calls.selected += 1;
      assert.equal(args.action, "generate_outfit");
      assert.deepEqual(args.wardrobeItems.map((item) => item.id), items.map((item) => item.id));
      return {context: {}, selection: {selectedItemIds: items.map((item) => item.id),
        selectionReasons: items.map((item) => ({itemId: item.id, reason: "Dostupny vhodny kus."})),
        compromises: [], missingWardrobeNeeds: []}};
    }},
    languageGenerator: {async render() {return "Toto je outfit zo satnika na popoludnie.";}},
  });
  const uid = "outdoor_schedule";
  const chatId = "outdoor_schedule";
  const send = (revision, message) => engine.resolveTurn({uid,
    request: request({chatId, turnId: "t" + revision, revision, message}),
    ...(revision === 0 ? {bootstrapInput: {currentOutfitItemIds: [],
      persistedSelectionReasonsByItemId: {}, knownExplicitDurableChoices: {}}} : {})});
  assert.equal((await send(0, "Co si mam obliect na huby do lesa?")).clarification.field, "destination");
  assert.equal((await send(1, "Bude to v lese pri Melbourne v Australii.")).clarification.field, "date");
  assert.equal((await send(2, "Zajtra.")).clarification.field, "timeWindow");
  assert.equal(calls.selected, 0);
  assert.equal(calls.weather || 0, 0);
  assert.equal(calls.wardrobe || 0, 0);
  const result = await send(3, "Od 14:00 do 16:00.");
  assert.equal(result.action, "generate_outfit");
  assert.equal(calls.selected, 1);
  assert.equal(calls.wardrobe, 1);
  assert.equal(calls.weather, 1);
  assert.equal(calls.brain, 2);
  assert.equal(calls.lastWeatherTarget.location.providerId, "test-melbourne");
  assert.equal(calls.lastWeatherTarget.date.dateKey, "2026-09-11");
  assert.equal(calls.lastWeatherTarget.timeWindow.startMinute, 840);
  assert.equal(calls.lastWeatherTarget.timeWindow.endMinute, 960);
});

test("explicit general advice is quick even with a saved outfit, but personal requests stay on the planner", () => {
  const {useQuickStyleAdviceV2} = require("./openai_one_brain_model_port_v2");
  const session = {currentOutfit: {itemIds: ["one"]}, conversationMemory: {}};
  const check = (latestUserInput) => useQuickStyleAdviceV2({request: {latestUserInput}, session}, "tools");
  assert.equal(check("Vo vseobecnosti, ake farby sa hodia k modrej?"), true);
  assert.equal(check("Vo vseobecnosti, hodi sa moja kosela na dnes?"), false);
  assert.equal(check("Vo vseobecnosti, ako zladit tuto koselu s mojim outfitom?"), false);
});
test("a 429 in quick advice does not launch a second model call", async () => {
  const failure = Object.assign(new Error("quota"), {code: "simple_agent_provider_failed", providerStatus: 429});
  let attempts = 0;
  const brain = createOpenAiOneBrainModelPortV2({async executeStructured() {attempts++; throw failure;}});
  await assert.rejects(() => brain.brainTurn({stage: "tools",
    request: {latestUserInput: "Hodi sa biela kosela k sivym nohaviciam?"},
    session: {currentOutfit: {itemIds: []}, conversationMemory: {}}, runtimeConstraints: {}}), failure);
  assert.equal(attempts, 1);
});


test("malformed model clarification is repaired into a grounded one-question turn without failing closed",async()=>{
 const repository=createMemoryStylistSessionRepositoryV2({now:()=>NOW});const calls={};
 const question="V ktorom meste? O kolkej?";
 const ports=fakePorts({calls,brain:{async brainTurn(){return {kind:"final",pendingReplyDisposition:"none",statePatch:{context:{activity:{id:"exhibition",label:"vystava",source:"user"},date:{dateKey:"2026-09-11",source:"user"},groundingRequirements:{weatherRequired:true,weatherLocationField:"eventLocation",terrainRequiredFields:[]}}},result:{action:"clarify",assistantText:question,clarification:{field:"eventLocation",question,actionId:"clarify_eventLocation",resumeAction:"generate_outfit"},display:{kind:"none",itemIds:[]}}};}}});
 const engine=createStylistOneBrainEngineV2({sessionRepository:repository,...ports,clock:()=>NOW,logger:{}});
 const result=await engine.resolveTurn({uid:"u",request:request({chatId:"q",turnId:"t",revision:0,message:"Zajtra idem na vystavu, co si mam obliect?"})});
 assert.equal(result.action,"clarify");assert.equal(result.clarification.field,"eventLocation");assert.equal((result.clarification.question.match(/\?/g)||[]).length,1);assert.equal(calls.weather||0,0);assert.equal(calls.wardrobe||0,0);
 const saved=await repository.get({uid:"u",chatId:"q"});assert.equal(saved.state.conversationMemory.pendingQuestion.resumeAction,"generate_outfit");assert.equal(saved.state.context.date.dateKey,"2026-09-11");
});

test('personal style inquiry shows owned examples and yes generates a complete sample without weather',async()=>{
 const repository=createMemoryStylistSessionRepositoryV2({now:()=>NOW});const calls={brain:0,selected:0};const items=wardrobeItems();
 const ports=fakePorts({calls,brain:{async brainTurn(input){calls.brain++;assert.equal(input.stage,'answer');assert.equal(input.runtimeConstraints.styleConsultation,true);assert.equal(input.toolResults.wardrobeItems.length,3);return {kind:'final',result:{action:'show_items',assistantText:'Tričko a nohavice tvoria čistú kombináciu.',display:{kind:'items',itemIds:['tee','pants']}}};}}});
 const engine=createStylistOneBrainEngineV2({sessionRepository:repository,...ports,clock:()=>NOW,selectionPipeline:{async resolve(args){calls.selected++;assert.equal(args.action,'generate_outfit');assert.equal(args.wardrobeItems.length,3);assert.match(args.intentSummary,/old money/);return {context:{},selection:{selectedItemIds:items.map(x=>x.id),selectionReasons:items.map(x=>({itemId:x.id,reason:'Vhodný kúsok.'})),compromises:[],missingWardrobeNeeds:[]}};}},languageGenerator:{async render(){return 'Tenisky sú kompromis, ale tento outfit je kompletný.';}}});
 const uid='style-consult';const chatId='style-consult';const send=(revision,message)=>engine.resolveTurn({uid,request:request({chatId,turnId:'style-'+revision,revision,message})});
 const first=await send(0,'zaujímalo by ma či by som sa vedel obliecť do old money štýlu');assert.equal(first.action,'show_items');assert.deepEqual(first.display.itemIds,['tee','pants']);assert.match(first.assistantText,/ukážkový outfit/);assert.equal(calls.selected,0);
 const second=await send(1,'áno');assert.equal(second.action,'generate_outfit');assert.equal(second.display.kind,'outfit');assert.deepEqual(second.display.itemIds,['tee','pants','shoes']);assert.equal(calls.selected,1);assert.equal(calls.brain,1);assert.equal(calls.weather||0,0);
});
test('seasonal sneaker outfit bypasses actual-day forecast while retaining attached ID',async()=>{
 const repository=createMemoryStylistSessionRepositoryV2({now:()=>NOW});const calls={selected:0};const items=wardrobeItems();const ports=fakePorts({calls,brain:{async brainTurn(){throw Error('must not ask planner');}}});
 const engine=createStylistOneBrainEngineV2({sessionRepository:repository,...ports,clock:()=>NOW,selectionPipeline:{async resolve(args){calls.selected++;assert.match(args.intentSummary,/leto/);assert.equal(args.wardrobeItems.length,3);assert.deepEqual(args.request?.referencedWardrobeItemIds||args.referenceItems?.map(i=>i.id)||[],['shoes']);return {context:{},selection:{selectedItemIds:items.map(x=>x.id),selectionReasons:items.map(x=>({itemId:x.id,reason:'Vhodný kúsok.'})),compromises:[],missingWardrobeNeeds:[]}};}},languageGenerator:{async render(){return 'Letná kombinácia.';}}});
 const r=request({chatId:'season',turnId:'season-0',revision:0,message:'daj mi k týmto teniskam outfit na leto, len tak do mesta na prechádzku'});r.referencedWardrobeItemIds=['shoes'];
 const result=await engine.resolveTurn({uid:'season',request:r});assert.equal(result.action,'generate_outfit');assert.equal(calls.selected,1);assert.equal(calls.weather||0,0);assert.equal(calls.location||0,0);
});
test('standalone weather asks place then answers the original morning forecast without wardrobe',async()=>{
 const repository=createMemoryStylistSessionRepositoryV2({now:()=>NOW});const calls={};const location={providerId:'martin',label:'Martin, Slovensko',lat:49.06,lng:18.92,source:'fake',granularity:'locality'};
 const ports=fakePorts({calls,location,brain:{async brainTurn(){throw Error('must not ask planner');}}});ports.weatherTool.getForecast=async args=>{calls.weather=(calls.weather||0)+1;assert.equal(args.date.dateKey,'2026-09-11');assert.equal(args.timeWindow.key,'morning');return {snapshot:{minTempC:4,maxTempC:9}};};
 const engine=createStylistOneBrainEngineV2({sessionRepository:repository,...ports,clock:()=>NOW});const uid='forecast';const chatId='forecast';const send=(revision,message)=>engine.resolveTurn({uid,request:request({chatId,turnId:'weather-'+revision,revision,message})});
 const first=await send(0,'aké hlásia počasie na zajtra ráno?');assert.equal(first.action,'chat');assert.match(first.assistantText,/mesto/);assert.equal(calls.weather||0,0);
 const second=await send(1,'Martin');assert.equal(second.action,'chat');assert.match(second.assistantText,/4 až 9 °C/);assert.deepEqual(second.display.itemIds,[]);assert.equal(calls.weather,1);assert.equal(calls.wardrobe||0,0);
});
