"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createGroundedStylistChatV2Handler} = require("./stylist_production_grounding_guard_v2");
const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {projectWardrobeItemV2, materializeStylistCardItemV2} = require("./firestore_wardrobe_tool_v2");
const {createOpenAiOutfitSelectorV2} = require("./openai_outfit_selector_v2");
const {createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");
const {rankForGroundV2, footwearPreferenceV2, avoidInsulatedFootwearInWarmConditionsV2} = require("./stylist_ground_evidence_v2");

const clock = () => Date.parse("2026-07-13T09:00:00Z");
const wet = {days: 4, rainMm: 22, wetDays: 4, snowfallCm: 0};
const dry = {days: 4, rainMm: 0, wetDays: 0, snowfallCm: 0};
const shoe = (id, name, description, canonicalType = "sneakers") => projectWardrobeItemV2(id,
  {bodySlots: ["feet"], name, canonicalType, visual_description: description}, "fixture");
const mesh = shoe("s1", "Biele sieťované tenisky");
const closed = shoe("s2", "Čierne tenisky", "Uzavreté tenisky s hladkým zvrškom.");
const trail = shoe("s3", "Turistické topánky", "", "hiking_shoes");
const insulated = shoe("sw", "Čierne zimné čižmy", "Zateplená obuv do snehu.", "winter_boots");
const tee = {id: "tee", bodySlots: ["upper_body"], canonicalType: "t_shirt"};
const pants = {id: "pants", bodySlots: ["lower_body"], canonicalType: "jeans"};
const grass = {environment: "outdoor", terrain: {surface: "grass"},
  weather: {snapshot: {representativeTempC: 20, groundHistory: wet}}};

test("wet grass breaks a documented upper tie only, leaving unknowns, other categories and safety intact", () => {
  const unknown = shoe("u", "Tmavé tenisky");
  const items = [mesh, tee, unknown, pants, closed];
  assert.deepEqual(rankForGroundV2(items, grass), [closed, tee, unknown, pants, mesh]);
  assert.deepEqual(items, [mesh, tee, unknown, pants, closed]);
  assert.equal(footwearPreferenceV2(closed, grass), 0);
  assert.equal(closed.safety.hikingTechnical, false);
  assert.deepEqual(rankForGroundV2([mesh, unknown], grass), [mesh, unknown]);
  const performance = shoe("s7", "Performance trainers");
  assert.deepEqual(rankForGroundV2([performance, closed], grass), [performance, closed]);
  for (const description of ["Perforované tenisky", "Perforated upper"]) {
    const vented = shoe("s8", "Trainers", description);
    assert.deepEqual(rankForGroundV2([vented, closed], grass), [closed, vented]);
  }
  for (const description of ["non-mesh upper", "Plný zvršok bez sieťoviny", "Hladký kožený zvršok"]) {
    const solid = shoe("s4", "Biele tenisky", description);
    const vented = shoe("s5", "Čierne tenisky", "Light mesh upper");
    assert.deepEqual(rankForGroundV2([vented, solid], grass), [solid, vented]);
  }
  for (const description of ["Nie sú uzavreté", "Closed mesh sneakers", "Open toe, leather upper"]) {
    const other = shoe("s6", "Tmavé tenisky", description);
    assert.deepEqual(rankForGroundV2([mesh, other], grass), [mesh, other]);
  }
});

test("no new sneaker preference on a different surface, snow, unknown history or an edit", () => {
  const items = [mesh, closed];
  for (const patch of [
    {terrain: {surface: "trail"}}, {terrain: {surface: "paved"}}, {environment: "indoor"},
    {terrain: {surface: "grass", condition: "dry"}}, {weather: {snapshot: {}}},
    {weather: {snapshot: {groundHistory: {...wet, snowfallCm: 1}}}},
  ]) assert.deepEqual(rankForGroundV2(items, {...grass, ...patch}), items);
  assert.deepEqual(rankForGroundV2(items, grass, "edit_outfit"), items);
});

// Only the provider responses and I/O are fixtures. The first eligible shoe
// exposes the order delivered over the wire, not a prediction of model choice.
function festival({history = wet, shoes = [mesh, closed], chooseMesh = false, repairTop = false,
  temperature = {representativeTempC: 20}} = {}) {
  const inventory = [tee, pants, ...shoes, ...Array.from({length: 24}, (_, i) => ({...tee, id: "top" + i}))]
    .map((item) => ({...item, catalogEvidenceUrl: "https://fixture.invalid/" + item.id}));
  const selections = [], reviews = [];
  const handler = createGroundedStylistChatV2Handler({
    sessionRepository: createMemoryStylistSessionRepositoryV2({now: clock}), db: {}, clock, logger: {},
    resolveOpenAISecret() {throw new Error("offline");},
    locationResolver: {async resolve() {
      return {label: "Bratislava", providerId: "ba", lat: 48.15, lng: 17.11, granularity: "locality",
        timezone: "Europe/Bratislava", countryCode: "SK"};
    }},
    weatherTool: {async getForecast({date, location, timeWindow, surfaceHistory}) {
      return {locationProviderId: location.providerId, dateKey: date.dateKey, timeWindowKey: timeWindow.key,
        clockRangeKey: timeWindow.startMinute == null ? null : timeWindow.startMinute + ":" + timeWindow.endMinute,
        source: "open-meteo", fetchedAt: new Date(clock()).toISOString(), snapshot: {...temperature,
          willRain: false, ...(surfaceHistory ? {groundHistory: history} : {})}};
    }},
    wardrobeToolFactory: () => ({
      async retrieve() {return inventory;},
      async materialize(ids) {return ids.map((id) => materializeStylistCardItemV2(inventory.find((i) => i.id === id)));},
    }),
    brainFactory: () => ({async brainTurn(input) {
      return {kind: "tool_request", selectionAction: "generate_outfit",
        pendingReplyDisposition: input.session.conversationMemory.pendingQuestion ? "answer" : "none",
        statePatch: {context: {activity: {id: "festival", label: "festival", source: "user"}}},
        requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
    }}),
    selectorFactory: () => createOpenAiOutfitSelectorV2({logger: {}, async executeStructured(request) {
      selections.push(request);
      const contract = JSON.parse(request.input[1].content[0].text);
      if (contract.pinnedEdit) {
        return {changes: {tee: {candidateId: "top0", reason: "Strih sedí."}}, compromises: [], missingWardrobeNeeds: []};
      }
      const first = contract.candidateItems.find((item) => item.bodySlots.includes("feet"));
      const selectedItemIds = [contract.qualityFeedback ? "top0" : "tee", "pants", chooseMesh ? mesh.id : first.id];
      return {selectedItemIds, selectionReasons: selectedItemIds.map((itemId) => ({itemId, reason: "Sedí strih."})),
        compromises: [], missingWardrobeNeeds: []};
    }}),
    judgeFactory: () => createOpenAiOutfitQualityJudgeV2({logger: {}, async executeStructured(request) {
      reviews.push(request);
      if (repairTop && reviews.length === 1) {
        return {verdict: "retry", problems: ["top"], retryGuidance: "Check upper layer."};
      }
      return {verdict: "pass", problems: [], retryGuidance: null};
    }}),
    languageFactory: () => ({async render() {return "Tričko ladí s rifľami.";}}),
  });
  let id = 0;
  const send = (message) => handler({message, chatId: "grass", turnId: "t" + ++id, supportsIndependentDisplayItems: true,
    clientContext: {todayDateKey: "2026-07-13", tomorrowDateKey: "2026-07-14", timezoneOffsetMinutes: 120}},
  {auth: {uid: "fixture"}});
  return {send, selections, reviews};
}

const question = "Zajtra o 16:00 idem na festival v Bratislave, čo si dať?";
test("28 °C and wet grass: cold-weather boots stay out of the model's choices, grip is never invented", async () => {
  const f = festival({shoes: [insulated, mesh, closed], temperature: {
    representativeTempC: 28, minTempC: 25, maxTempC: 29, willSnow: false}});
  await f.send(question);
  const reply = await f.send("Je vonku na tráve.");
  assert.equal(reply.action, "generate_outfit");
  assert.ok(reply.resultingOutfitItemIds.includes(closed.id));
  assert.equal(f.reviews.length, 1);
  const input = JSON.parse(f.selections[0].input[1].content[0].text);
  assert.ok(!input.candidateItems.some((row) => row.id === insulated.id));
  assert.match(reply.reply, /ľahké uzavreté topánky s priľnavou podrážkou.*nie zateplenú obuv/u);
  assert.match(reply.reply, /neviem potvrdiť.*podrážka/u);
});

test("no warm-weather pruning when the temperature is unknown, it freezes, or no suitable alternative exists", () => {
  const warm = {representativeTempC: 28, minTempC: 25, willSnow: false, groundHistory: wet};
  const ctx = {...grass, weather: {snapshot: warm}};
  const apply = (items, overrides = {}) => avoidInsulatedFootwearInWarmConditionsV2(items,
    {context: ctx, action: "generate_outfit", ...overrides});
  const pair = [insulated, closed];
  assert.deepEqual(apply(pair), [closed]);
  assert.deepEqual(apply([insulated, mesh]), [insulated, mesh]);
  assert.deepEqual(apply([insulated, mesh, trail]), [mesh, trail]);
  assert.deepEqual(apply(pair, {action: "edit_outfit"}), pair);
  assert.deepEqual(apply(pair, {request: {latestUserInput: "Chcem zimné čižmy."}}), pair);
  assert.deepEqual(apply(pair, {context: {...ctx, activity: {id: "hiking"}}}), pair);
  for (const patch of [{minTempC: 4}, {minTempC: null}, {willSnow: true},
    {groundHistory: {...wet, snowfallCm: 2}}]) {
    assert.deepEqual(apply(pair, {context: {...ctx, weather: {snapshot: {...warm, ...patch}}}}), pair);
  }
});
test("an explicit selection and the exact pinned shoe survive wet-grass ordering", async () => {
  const {send, selections, reviews} = festival({chooseMesh: true});
  await send(question);
  const original = await send("Je vonku na tráve. Chcem tie biele tenisky.");
  assert.ok(original.resultingOutfitItemIds.includes(mesh.id));
  const edit = await send("Topánky nechaj a zvyšok vyber znova.");
  assert.equal(edit.action, "edit_outfit");
  assert.deepEqual(new Set(edit.resultingOutfitItemIds), new Set(["top0", "pants", mesh.id]));
  assert.equal(JSON.parse(selections[1].input[1].content[0].text).pinnedEdit.pinnedId, mesh.id);
  assert.equal(reviews.length, 2);
});

test("a non-footwear objection still triggers a second selection and independent recheck", async () => {
  const {send, selections, reviews} = festival({repairTop: true});
  await send(question);
  const reply = await send("Je vonku na tráve.");
  assert.equal(selections.length, 2);
  assert.equal(reviews.length, 2);
  assert.equal(reviews[1].schemaName, "stylist_v2_outfit_quality_judgment");
  assert.ok(reply.resultingOutfitItemIds.includes("top0"));
});

for (const [scenario, options, place, expected] of [
  ["wet grass", {}, "Je vonku na tráve.", closed],
  ["wet grass with trail shoes", {shoes: [mesh, closed, trail]}, "Je vonku na tráve.", trail],
  ["dry grass", {history: dry}, "Je vonku na tráve.", mesh],
  ["pavement", {}, "Je vonku na dlažbe.", mesh],
  ["indoor", {}, "Je v hale.", mesh],
]) test("grounded callable keeps visual evidence and independent review: " + scenario, async () => {
  const {send, selections, reviews} = festival(options);
  const opening = await send(question);
  assert.equal(opening.action, "clarify");
  assert.equal(selections.length, 0);
  const reply = await send(place);
  assert.equal(reply.action, "generate_outfit");
  assert.deepEqual(new Set(reply.resultingOutfitItemIds), new Set(["tee", "pants", expected.id]));
  assert.equal(selections.length, 1);
  assert.equal(reviews.length, 1);
  const images = (request) => request.input[1].content.filter((entry) => entry.type === "input_image");
  assert.equal(images(selections[0]).length, 24);
  assert.equal(images(reviews[0]).length, 16);
  assert.equal(reviews[0].reasoningEffort, "medium");
  for (const request of [...selections, ...reviews]) {
    assert.ok(images(request).some((entry) => entry.image_url === "https://fixture.invalid/" + expected.id));
  }
  if (expected === closed) {
    assert.match(reply.reply, /kompromis/iu);
    assert.doesNotMatch(reply.reply, /nepremokav|zaručen|určite/iu);
  }
});
