"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {createGroundedStylistChatV2Handler} = require("./stylist_production_grounding_guard_v2");
const {createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");
const {categoryMatches} = require("./firestore_wardrobe_tool_v2");
const {validateAuthoritativeTurnV2} = require("./stylist_turn_validator_v2");
const {planPinnedEditV2} = require("./stylist_pinned_edit_v2");
const {STYLIST_MODEL_DEADLINE_CODE_V2} = require("./stylist_model_deadline_v2");

const original = ["tee", "hood", "jacket", "pants", "shoes"];
const clock = () => Date.parse("2026-09-10T10:00:00Z");
const items = [
  ["tee", "Tričko", "t_shirt", "upper_body", "tops", "base"],
  ["hood", "Mikina", "hoodie", "upper_body", "tops", "mid"],
  ["jacket", "Čierna bunda", "jacket", "upper_body", "outerwear", "outer"],
  ["pants", "Nohavice", "pants", "lower_body", "bottoms", "base"],
  ["shoes", "Tenisky", "sneakers", "feet", "footwear", "base"],
].flatMap(([id, name, canonicalType, slot, category, layerPosition]) => {
  const item = {id, name, canonicalType, category, bodySlots: [slot], layerPosition, colors: ["black"]};
  return [item, {...item, id: id + "2", name: id === "jacket" ? "Modrá bunda" : name + " modrá", colors: ["blue"]}];
});
const constraints = ["bez výrazných farieb"];
const purpose = "Večerný koncert pod holým nebom";
function harness({absent = [], twoJackets = false, corrupt = null, reject = false, blankReasons = false, deadline = null,
  partial = false, judgeIssue = false, cap = false, activity = "concert", paved = false, providerLimit = false} = {}) {
  function failOnce(feature) {
    if (deadline !== feature) return;
    deadline = null;
    throw Object.assign(new Error("timeout"), {code: STYLIST_MODEL_DEADLINE_CODE_V2, feature});
  }
  const uid = "fixture";
  const chatId = "evening";
  const repository = createMemoryStylistSessionRepositoryV2({now: clock});
  const inventory = items.filter(({id}) => !absent.includes(id));
  const calls = {reads: [], forecast: 0, location: 0, planner: 0, selections: [], judges: 0, language: 0};
  const state = async () => (await repository.get({uid, chatId})).state;
  const handler = createGroundedStylistChatV2Handler({
    sessionRepository: repository, db: {}, admin: {}, logger: {}, clock,
    resolveOpenAISecret() {throw new Error("offline only");}, shoppingToolFactory: () => ({}),
    locationResolver: {async resolve() {
      calls.location++;
      return {providerId: "prague", label: "Praha, Česko", source: "fixture",
        lat: 50, lng: 14.4, countryCode: "CZ", timezone: "Europe/Prague", granularity: "locality"};
    }},
    weatherTool: {async getForecast({location, date, timeWindow}) {
      calls.forecast++;
      return {locationProviderId: location.providerId, dateKey: date.dateKey, timeWindowKey: timeWindow.key,
        fetchedAt: new Date(clock()).toISOString(), source: "fixture", snapshot: {representativeTempC: 12, willRain: true}};
    }},
    wardrobeToolFactory: () => ({
      async retrieve({scope, category, itemIds}) {
        calls.reads.push({scope, category});
        const matches = inventory.filter((item) => scope === "full_relevant" || itemIds.includes(item.id) ||
          category && categoryMatches(item, category));
        return cap && scope === "full_relevant" ? matches.slice(0, 200) : matches;
      },
      async materialize(ids, reasons) {
        return inventory.filter((item) => ids.includes(item.id)).map((item) => ({
          ...item, stylistSelectionReason: reasons[item.id],
        }));
      },
    }),
    brainFactory: () => ({async brainTurn() {
      calls.planner++;
      return {kind: "tool_request", selectionAction: "generate_outfit",
        selectionIntentSummary: purpose, selectionConstraints: constraints,
        statePatch: {context: {activity: {id: activity, label: activity, source: "user"},
          environment: "outdoor", ...(paved ? {terrain: {surface: "paved", difficulty: "easy", condition: "dry"}} : {}), groundingRequirements: {
            weatherRequired: true, weatherLocationField: "eventLocation", terrainRequiredFields: [],
          }}},
        requests: [{tool: "location", query: "Praha", targetField: "eventLocation"},
          {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
    }}),
    selectorFactory: () => ({async select(context, {attempt}) {
      const selection = context.selection;
      const scope = selection.authorizedEditScope;
      calls.selections.push({context: structuredClone(context), attempt});
      let ids = twoJackets ? [...original, "jacket2"] : [...original];
      if (scope) {
        failOnce("stylist_v2_selector");
        if (providerLimit) throw Object.assign(new Error("limit"), {code: "simple_agent_provider_failed", providerStatus: 429});
        if (reject === "all") return {decision: "reject_all"};
        if (reject) return {selectedItemIds: [], selectionReasons: [], compromises: [], missingWardrobeNeeds: []};
        const onlyPants = partial === true || partial === "repair" && attempt === 2;
        ids = ids.map((id) => scope.replaceItemIds.includes(id) && (!onlyPants || id === "pants") ? id + "2" : id);
        if (corrupt === "pin") ids = ids.map((id) => id === "jacket" ? "jacket2" : id);
        if (corrupt === "id") ids[0] = "not-in-wardrobe";
        if (corrupt === "role") ids = ids.map((id) => id === "pants2" ? "other-shoes" : id);
      }
      return {selectedItemIds: ids, selectionReasons: ids.map((id) => ({
        itemId: id, reason: (scope ? "Nový" : "Pôvodný") + " dôvod " + id + ".",
      })), compromises: [], missingWardrobeNeeds: []};
    }}),
    judgeFactory: () => ({async judge(context, selection) {
      calls.judges++;
      if (context.selection.pinnedEdit) {
        failOnce("stylist_v2_quality_judge");
        if (judgeIssue === "offline") throw new Error("unavailable");
        if (judgeIssue === "malformed") return createOpenAiOutfitQualityJudgeV2({logger: {},
          async executeStructured() {return {verdict: "pass"};},
        }).judge(context, selection, {forceFull: true});
        if (judgeIssue && selection.selectedItemIds.includes("shoes2")) {
          return {verdict: "retry", problems: ["footwear"], retryGuidance: "Preserve original footwear."};
        }
      }
      return {verdict: "pass"};
    }}),
    languageFactory: () => ({async render(context) {
      calls.language++;
      return context.selection.action === "edit_outfit" ? "Nové kúsky spolu ladia." : "Tieto vrstvy sa hodia na koncert.";
    }}),
  });
  const inputIds = twoJackets ? [...original, "jacket2"] : original;
  if (corrupt === "role") inventory.push({...items.at(-1), id: "other-shoes"});
  let serial = 0;
  async function send(message, chat = chatId) {
    return handler({message, chatId: chat, v2SessionId: chat, turnId: "turn-" + ++serial,
      clientContext: {todayDateKey: "2026-09-10", tomorrowDateKey: "2026-09-11", timezoneOffsetMinutes: 120},
      ...(blankReasons ? {currentOutfitItemIds: inputIds} : {}), supportsIndependentDisplayItems: true},
    {auth: {uid}});
  }
  async function outfit() {
    const turn = await send("Navrhni mi outfit na koncert zajtra o 18:00 v Prahe bez výrazných farieb.");
    assert.equal(turn.action, "generate_outfit");
    assert.deepEqual(new Set(turn.resultingOutfitItemIds), new Set(inputIds));
    assert.equal(calls.forecast, 1);
    return state();
  }
  return {calls, send, outfit, state, inventory, repository};
}

for (const [phrase, keep] of [
  ["Tá bunda sa mi páči, ostatné zmeň.", "jacket"],
  ["Ta bunda sa mi stale paci, ostatne skus zmenit.", "jacket"],
  ["Mikinu nechaj, ostatne by si mohla zmenit.", "hood"],
  ["Vsetko okrem nohavic prosim vymen.", "pants"],
  ["Nechaj bundu a zmeň zvyšok.", "jacket"],
  ["Ponechaj mi mikinu, ostatné vymeň.", "hood"],
  ["Zmeň všetko okrem nohavíc.", "pants"],
  ["Topánky nechaj a zvyšok vyber znova.", "shoes"],
]) {
  test("grounded callable locks the exact item and rebuilds around " + keep + " in " + phrase, async () => {
    const {calls, send, outfit, state} = harness();
    const before = await outfit();
    const reply = await send(phrase);
    const after = await state();
    assert.equal(reply.action, "edit_outfit");
    const expected = original.map((id) => id === keep ? id : id + "2");
    assert.deepEqual(after.currentOutfit.itemIds, expected);
    assert.deepEqual(new Set(reply.displayItemIds), new Set(expected));
    assert.deepEqual(after.context, before.context);
    assert.equal(after.currentOutfit.selectionReasonsByItemId[keep], before.currentOutfit.selectionReasonsByItemId[keep]);
    assert.equal(calls.forecast, 1);
    assert.equal(calls.location, 1);
    assert.equal(calls.planner, 1);
    assert.equal(calls.selections.length, 2);
    assert.equal(calls.judges, 2);
    assert.equal(calls.language, 2);
    const contract = calls.selections[1].context.selection;
    assert.deepEqual(contract.authorizedEditScope.retainItemIds, [keep]);
    assert.deepEqual(contract.requestedConstraints, constraints);
    assert.equal(contract.originalIntentSummary, purpose);
    assert.equal(contract.context.weather.locationProviderId, "prague");
    assert.equal(contract.context.activity.id, "concert");
    assert.equal(contract.context.date.dateKey, "2026-09-11");
    assert.equal(contract.context.timeWindow.startMinute, 1080);
    assert.equal(reply.reply.includes("?"), false);
  });
}

for (const partial of [true, "repair"]) {
  test("a safe scoped trousers change survives unsuitable alternatives with pin, " + partial, async () => {
    const {send, outfit, state, calls} = harness({partial, judgeIssue: partial === "repair"});
    const before = await outfit();
    const reply = await send("Tá bunda sa mi páči, ostatné zmeň.");
    const after = await state();
    assert.equal(reply.action, "edit_outfit");
    assert.deepEqual(after.currentOutfit.itemIds, ["tee", "hood", "jacket", "pants2", "shoes"]);
    assert.deepEqual(after.context, before.context);
    assert.deepEqual(after.currentOutfit.requestedConstraints, constraints);
    assert.deepEqual(after.replay.turns.at(-1).result.editScope.replaceItemIds, ["pants"]);
    assert.match(reply.reply, /tričko/iu);
    assert.match(reply.reply, /mikina/iu);
    assert.match(reply.reply, /tenisky/iu);
    assert.match(reply.reply, /Takto by som kombináciu obmenil: Nohavice/iu);
    assert.doesNotMatch(reply.reply.split("Pri ďalších kúskoch")[0], /tenisky/iu);
    assert.equal(calls.language, 1);
    assert.equal(calls.selections.length, partial === true ? 2 : 3);
    assert.equal(calls.judges, partial === true ? 2 : 3);
    assert.equal(calls.planner, 1);
  });
}

for (const [kind, options] of [["invalid IDs", {corrupt: "id"}], ["review retry", {judgeIssue: true}],
  ["judge unavailable", {judgeIssue: "offline"}], ["malformed pass", {judgeIssue: "malformed"}]]) {
  test("unsuccessful pin is not blamed on missing clothes: " + kind, async () => {
    const {send, outfit, state} = harness(options);
    const before = await outfit();
    const reply = await send("Nechaj bundu a zmeň zvyšok.");
    assert.equal(reply.action, "chat");
    assert.deepEqual((await state()).currentOutfit, before.currentOutfit);
    assert.doesNotMatch(reply.reply, /nemám|nenašiel|chýba/iu);
    assert.match(reply.reply, /overiť|potvrdiť|skontrolovať/iu);
  });
}

test("missing alternative is named, retained and excluded from the authorized change", async () => {
  const {send, outfit, state, calls} = harness({absent: ["pants2"]});
  await outfit();
  const reply = await send("Tá bunda sa mi páči, ostatné zmeň.");
  assert.equal(reply.action, "edit_outfit");
  assert.deepEqual((await state()).currentOutfit.itemIds, ["tee2", "hood2", "jacket", "pants", "shoes2"]);
  assert.match(reply.reply, /nohavic/iu);
  assert.match(reply.reply, /náhrad|alternat|in[ée] nem|nemám/iu);
  assert.deepEqual(new Set(calls.selections[1].context.selection.authorizedEditScope.retainItemIds),
    new Set(["jacket", "pants"]));
});

test("no replacements does not ask a model to invent any or change the pinned jacket", async () => {
  const {send, outfit, state, calls} = harness({absent: ["tee2", "hood2", "pants2", "shoes2"]});
  const before = await outfit();
  const reply = await send("Nechaj bundu a zmeň zvyšok.");
  assert.equal(reply.action, "chat");
  assert.match(reply.reply, /náhrad|nemám|chýba/iu);
  assert.deepEqual((await state()).currentOutfit, before.currentOutfit);
  assert.equal(calls.selections.length, 1);
});

test("ambiguous pin asks only which jacket and a color reply resumes that exact edit", async () => {
  const {send, outfit, state, calls} = harness({twoJackets: true});
  const before = await outfit();
  const clarify = await send("Nechaj bundu a zmeň zvyšok.");
  assert.equal(clarify.action, "clarify");
  assert.equal(clarify.reply.match(/\?/g)?.length, 1);
  assert.match(clarify.reply, /čiern/iu);
  assert.match(clarify.reply, /modr/iu);
  assert.doesNotMatch(clarify.reply, /kedy|kam|príležitosť/iu);
  assert.equal(calls.selections.length, 1);
  assert.deepEqual((await state()).currentOutfit, before.currentOutfit);
  const reply = await send("Tú čiernu.");
  assert.equal(reply.action, "edit_outfit");
  const after = await state();
  assert.ok(after.currentOutfit.itemIds.includes("jacket"));
  assert.ok(after.currentOutfit.itemIds.includes("pants2"));
  assert.deepEqual(after.context, before.context);
  assert.equal(calls.planner, 1);
});

for (const deadline of ["stylist_v2_selector", "stylist_v2_quality_judge"]) {
  test("retry after " + deadline + " retains the pending jacket question and exact color answer", async () => {
    const {send, outfit, state, calls} = harness({twoJackets: true, deadline});
    await outfit();
    assert.equal((await send("Nechaj bundu a zmeň zvyšok.")).action, "clarify");
    const pending = await state();
    const failure = await send("Tú čiernu.");
    assert.equal(failure.retryableOutfitTimeout, true);
    assert.equal(failure.outfitChanged, false);
    assert.deepEqual(failure.displayItemIds, []);
    assert.deepEqual(await state(), pending);
    const success = await send("Tú čiernu.");
    assert.equal(success.action, "edit_outfit");
    assert.ok(success.resultingOutfitItemIds.includes("jacket"));
    assert.ok(success.resultingOutfitItemIds.includes("pants2"));
    assert.deepEqual((await state()).context, pending.context);
    assert.equal(calls.planner, 1);
  });
}

for (const corrupt of ["pin", "role", "id"]) {
  test("a selector cannot change a lock, swap roles or invent an ID - " + corrupt, async () => {
    const {send, outfit, state, calls} = harness({corrupt});
    const before = await outfit();
    const response = await send("Tá bunda sa mi páči, ostatné zmeň.");
    assert.equal(response.outfitChanged, false);
    assert.deepEqual(response.displayItemIds, []);
    assert.deepEqual((await state()).currentOutfit, before.currentOutfit);
    assert.deepEqual((await state()).context, before.context);
    assert.equal(calls.selections.length, 3, "one bounded correction only");
    assert.equal(calls.judges, 1);
  });
}

test("final validator independently rejects an altered original plan", async () => {
  const {outfit, send, state, inventory} = harness();
  const before = await outfit();
  await send("Nechaj bundu a zmeň zvyšok.");
  const after = await state();
  const rawResult = after.replay.turns.at(-1).result;
  const {pinnedEdit, authorizedEditScope} = planPinnedEditV2("jacket", original, inventory, () => true);
  const validate = (result) => validateAuthoritativeTurnV2({
    rawResult: result, proposedState: before, previousState: before, wardrobeItems: inventory,
    authorizedEditScope, preserveOutfitContext: true, pinnedEdit,
  });
  assert.doesNotThrow(() => validate(rawResult));
  const switched = structuredClone(rawResult);
  const replace = (id) => id === "jacket" ? "jacket2" : id;
  switched.resultingOutfit.itemIds = switched.resultingOutfit.itemIds.map(replace);
  switched.display.itemIds = switched.display.itemIds.map(replace);
  const reasons = switched.resultingOutfit.selectionReasonsByItemId;
  reasons.jacket2 = reasons.jacket;
  delete reasons.jacket;
  assert.throws(() => validate(switched), {code: "SAFETY_CRITICAL", message: /pinned ID/});
  const altered = structuredClone(rawResult);
  altered.resultingOutfit.intentSummary = "Nový plán";
  assert.throws(() => validate(altered), {code: "SAFETY_CRITICAL", message: /original intent/});
  for (const field of ["activity", "date", "eventLocation", "timeWindow", "weather"]) {
    const tampered = structuredClone(before);
    tampered.context[field] = null;
    assert.throws(() => validateAuthoritativeTurnV2({
      rawResult, proposedState: tampered, previousState: before, wardrobeItems: inventory,
      authorizedEditScope: rawResult.editScope, preserveOutfitContext: true,
    }), {code: "SAFETY_CRITICAL"});
  }
});

for (const [phrase, change, category] of [
  ["Vymeň nohavice.", "pants", "lower_body"],
  ["Daj mi inú mikinu.", "hood", "layer"],
  ["Vymeň obuv.", "shoes", "footwear"],
  ["Vymeň bundu, ostatné nechaj.", "jacket", "layer"],
]) {
  test("ordinary single swap reads only current plus " + category + " and changes " + change, async () => {
    const {send, outfit, state, calls} = harness();
    const before = await outfit();
    calls.reads.length = 0;
    const reply = await send(phrase);
    assert.equal(reply.action, "edit_outfit");
    const after = await state();
    assert.deepEqual(after.currentOutfit.itemIds, original.map((id) => id === change ? id + "2" : id));
    assert.deepEqual(before.context, after.context);
    assert.deepEqual(calls.reads, [{scope: "current_outfit_plus_category", category}]);
    assert.equal(calls.planner, 1);
    const context = calls.selections[1].context;
    assert.deepEqual(context.singleReplacement, {targetId: change, candidateIds: [change + "2"]});
    assert.deepEqual(context.selection.requestedConstraints, constraints);
    assert.deepEqual(new Set(context.candidateItems.map((item) => item.id)), new Set([...original, change + "2"]));
    assert.equal(calls.forecast, 1);
  });
}

test("piece explanation uses only current IDs and does not redisplay or change the outfit", async () => {
  const {send, outfit, state, calls} = harness();
  const before = await outfit();
  calls.reads.length = 0;
  const reply = await send("Prečo tieto nohavice?");
  assert.equal(reply.action, "chat");
  assert.deepEqual(reply.displayItemIds, []);
  assert.equal(reply.reply, before.currentOutfit.selectionReasonsByItemId.pants);
  assert.equal(calls.planner, 1);
  assert.deepEqual((await state()).currentOutfit, before.currentOutfit);
  assert.deepEqual(calls.reads, [{scope: "current_outfit", category: null}]);
});

test("legacy pinned jacket without a reason allows a scoped replacement beyond the global cap", async () => {
  const {calls, send, outfit, inventory, repository} = harness({cap: true,
    absent: ["tee2", "hood2", "shoes2"]});
  const legacy = structuredClone(await outfit());
  legacy.chatId = "legacy";
  legacy.currentOutfit.selectionReasonsByItemId.jacket = null;
  await repository.ensure({uid: "fixture", chatId: "legacy", bootstrapState: legacy});
  const pants2 = inventory.splice(inventory.findIndex((i) => i.id === "pants2"), 1)[0];
  const filler = {...inventory.find((i) => i.id === "jacket2")};
  inventory.push(...Array.from({length: 205}, (_, n) => ({...filler, id: "filler-" + n})), pants2);
  assert.ok(inventory.findIndex((i) => i.id === "pants2") >= 200);
  calls.reads.length = 0;
  const reply = await send("Tuto bundu nechaj, ostatne zmen.", "legacy");
  assert.equal(reply.action, "edit_outfit");
  assert.deepEqual(new Set(reply.resultingOutfitItemIds), new Set(["tee", "hood", "jacket", "pants2", "shoes"]));
  assert.ok(calls.reads.some(({scope, category}) => scope === "current_outfit_plus_category" && category === "lower_body"));
  assert.ok(!calls.reads.some(({scope}) => scope === "full_relevant"));
  const after = (await repository.get({uid: "fixture", chatId: "legacy"})).state;
  assert.equal(after.currentOutfit.selectionReasonsByItemId.jacket, null);
  assert.ok(after.currentOutfit.selectionReasonsByItemId.pants2);
});

test("an ordinary outfit gets one independently judged alternative even if selector rejects every group", async () => {
  const {send, outfit, calls, inventory} = harness({reject: "all", activity: "city_walk", paved: true,
    absent: ["hood2", "shoes2"]});
  Object.assign(inventory.find((item) => item.id === "pants2"), {canonicalType: "chinos", category: ""});
  await outfit();
  const decision = await send("Tuto bundu nechaj, ostatne zmen.");
  assert.equal(decision.action, "edit_outfit");
  assert.deepEqual(new Set(decision.resultingOutfitItemIds), new Set(["tee", "hood", "jacket", "pants2", "shoes"]));
  assert.equal(calls.judges, 2);
});

test("provider limit preserves pinned outfit and does not blame wardrobe suitability", async () => {
  const {send, outfit, state, calls} = harness({providerLimit: true});
  const before = await outfit();
  const reply = await send("Tuto bundu nechaj, ostatne zmen.");
  assert.equal(reply.action, "chat");
  assert.equal(reply.retryableOutfitTimeout, undefined);
  assert.deepEqual((await state()).currentOutfit, before.currentOutfit);
  assert.match(reply.reply, /teraz nevie/);
  assert.doesNotMatch(reply.reply, /nepasuje|nemam v satniku/);
  assert.equal(calls.selections.length, 2);
  assert.equal(calls.judges, 1);
});

test("retained pieces get a natural partial-edit explanation and a free contextual follow-up", async () => {
  const {send, outfit, state, calls} = harness({partial:true});
  await outfit();
  const changed=await send("Ta bunda sa mi paci, ostatne zmen.");
  assert.match(changed.reply,/Jasn[ée]! Čierna bunda zostáva/iu);
  assert.match(changed.reply,/Takto by som kombináciu obmenil: Nohavice/iu);
  assert.match(changed.reply,/nepodarilo overiť/iu);
  const current=(await state()).currentOutfit;
  const callCount={planner:calls.planner, language:calls.language, selections:calls.selections.length, judges:calls.judges};
  const why=await send("A preco si mi nevymenila aj topanky?");
  assert.equal(why.action,"chat");
  assert.match(why.reply,/Radšej som tento kúsok ponechal/iu);
  assert.match(why.reply,/Pôvodný dôvod shoes/iu);
  assert.deepEqual((await state()).currentOutfit,current);
  assert.deepEqual({planner:calls.planner, language:calls.language, selections:calls.selections.length, judges:calls.judges},callCount);
});