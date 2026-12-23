"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {partnerOfferV2, partnerPreviewTurnV2, partnerNeedV2, planPartnerSearchTargetsV2} =
  require("./stylist_partner_preview_v2");
const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {createStylistChatV2Handler} = require("./stylist_production_bridge_one_brain_v2");
const {recordFootwearEvidenceV2} = require("./stylist_work_footwear_gap_v2");
const {enrichIdentity} = require("../../wardrobe_ontology_v2");

const catalog = [
  {id: "official-nike", name: "Nike", enabled: true},
  {id: "sports-shop", name: "Sportisimo", enabled: true},
  {id: "mountain-shop", name: "Mountain Shop", enabled: true, aliases: ["Mountain"]},
  {id: "disabled", name: "Vypnutý", enabled: false},
];
const initial = () => partnerOfferV2("hiking_shoes").pending;

test("button and typed consent ask only for a missing EU size, rejection does not query", () => {
  for (const [message, action] of [["Áno", null], ["", "partner_preview_yes"], ["Jasné, môžeš pozrieť.", null]]) {
    const yes = partnerPreviewTurnV2(initial(), message, action);
    assert.equal(yes.pending.stage, "size");
    assert.equal(yes.query, undefined);
    assert.match(yes.reply, /veľkosť/iu);
  }
  for (const message of ["Nie", "Zatiaľ nie, ďakujem.", "Nechcem, nič nehľadaj.", "Áno, ale radšej nehľadaj."]) {
    const no = partnerPreviewTurnV2(initial(), message);
    assert.equal(no.pending, null);
    assert.equal(no.query, undefined);
    assert.match(no.reply, /nič nehľadám/u);
  }
  assert.equal(partnerPreviewTurnV2(initial(), "Čo si mám obliecť na svadbu?"), null);
});

test("Nike store is not Nike brand, and omitted store means all enabled partners", () => {
  const merchant = partnerPreviewTurnV2(initial(), "Áno, prehľadaj, ale len v obchode Nike");
  assert.equal(merchant.pending.filters.merchant, "Nike");
  const sized = partnerPreviewTurnV2(merchant.pending, "Nosím 42,5.");
  assert.deepEqual(sized.query, {category: "hiking_shoes", merchantScope: {mode: "only", name: "Nike"},
    brand: null, size: {system: "EU", value: 42.5}});
  assert.deepEqual(planPartnerSearchTargetsV2(sized.query, catalog).map((p) => p.partnerId), ["official-nike"]);
  const brand = partnerPreviewTurnV2(initial(), "Áno, chcem len topánky Nike, veľkosť 42");
  assert.deepEqual(brand.query, {category: "hiking_shoes", merchantScope: {mode: "all"},
    brand: "Nike", size: {system: "EU", value: 42}});
  const targets = planPartnerSearchTargetsV2(brand.query, catalog);
  assert.deepEqual(targets.map((p) => p.partnerId), ["official-nike", "sports-shop", "mountain-shop"]);
  assert.ok(targets.every((p) => p.brand === "Nike"));
  assert.match(brand.reply, /test.*neprehľadal/u);
});

test("both filters compose; unknown shops do not silently broaden; invalid size stays pending", () => {
  const both = partnerPreviewTurnV2(initial(), "Pozri v obchode Mountain Shop a iba značku Salomon, veľkosť 43");
  assert.deepEqual(both.query, {category: "hiking_shoes", merchantScope: {mode: "only", name: "Mountain Shop"},
    brand: "Salomon", size: {system: "EU", value: 43}});
  assert.deepEqual(planPartnerSearchTargetsV2(both.query, catalog).map((p) => p.partnerId), ["mountain-shop"]);
  assert.equal(planPartnerSearchTargetsV2({...both.query, merchantScope: {mode: "only", name: "Inde"}}, catalog).length, 0);
  const started = partnerPreviewTurnV2(initial(), "Hej");
  assert.equal(partnerPreviewTurnV2(started.pending, "Veľkosť 99").pending.stage, "size");
  const skipped = partnerPreviewTurnV2(started.pending, "Bez veľkosti");
  assert.equal(skipped.query.size, null);
  const jacket = partnerPreviewTurnV2(partnerOfferV2("outerwear").pending, "Áno");
  assert.equal(jacket.query.category, "outerwear");
  assert.equal(jacket.pending, null);
});

const outfit = [
  {id: "tee", category: "tops", bodySlots: ["upper_body"], canonicalType: "t_shirt", layerPosition: "base"},
  {id: "pants", category: "bottoms", bodySlots: ["lower_body"], canonicalType: "jeans"},
  {id: "shoes", category: "footwear", bodySlots: ["feet"], canonicalType: "sneakers"},
];
const weather = ({location,date,timeWindow}) => ({locationProviderId: location.providerId, dateKey: date.dateKey,
  timeWindowKey: timeWindow.key, source: "open-meteo", fetchedAt: "2026-07-14T08:00:00Z",
  snapshot: {representativeTempC: 19, minTempC: 16, maxTempC: 20, willRain: false, willSnow: false, isWindy: false,
    maxWindKph: 10, precipitationProbabilityMax: 10}});

function productionFixture({offered = true, hardHike = false, enabled = true, capture = null,
  gap = "Spoločenské kožené poltopánky", verified = true, hasDressShoes = false,
  compromise = "Tenisky sú na slávnostný večer kompromis."} = {}) {
  const repo = createMemoryStylistSessionRepositoryV2({now: () => Date.parse("2026-07-14T08:00:00Z")});
  const items = outfit.map((item) => ({...enrichIdentity(item.canonicalType), ...item,
    formality: 2, styles: ["casual"], occasionFit: ["casual"]}));
  if (hasDressShoes) items.push({...enrichIdentity("oxford_shoes"), id: "ox", category: "footwear", formality: 7});
  if (verified) recordFootwearEvidenceV2(items, items);
  const auth = {uid: "fixture"};
  const calls = {shop: 0, planner: 0, geo: 0, judge: 0};
  const handler = createStylistChatV2Handler({db: {}, logger: {}, sessionRepository: repo,
    clock: () => Date.parse("2026-07-14T08:00:00Z"), resolveOpenAISecret() {throw Error("no live API");},
    wardrobeToolFactory: () => ({retrieve: async ({scope, itemIds}) => scope === "current_outfit" ?
      items.filter((item) => itemIds.includes(item.id)) : items,
    materialize: async (ids) => outfit.filter(i => ids.includes(i.id))}),
    shoppingToolFactory: () => ({async search() {calls.shop++; throw Error("preview must not search");}}),
    locationResolver: {async resolve() {calls.geo++; return {label: "Martin", providerId: "martin",
      granularity: "locality", countryCode: "SK", timezone: "Europe/Bratislava", lat: 49, lng: 18};}},
    weatherTool: {async getForecast(input) {return weather(input);}},
    brainFactory: () => ({async brainTurn(input) {
      calls.planner++;
      if (capture) {
        capture(input);
        return {kind: "final", result: {action: "chat", assistantText: "K týmto kúskom by som dal neutrálny vrch.",
          display: {kind: "none", itemIds: []}}};
      }
      return {kind: "tool_request", selectionAction: "generate_outfit",
        statePatch: {context: {activity: {id: hardHike ? "hiking" : /divadl/u.test(input.request.latestUserInput) ? "theatre" : "casual", source: "user"},
          environment: hardHike ? "outdoor" : "indoor",
          terrain: hardHike ? {surface: "rock", difficulty: "technical", condition: null} : {surface: null, difficulty: null, condition: null},
          groundingRequirements: {weatherRequired: false, weatherLocationField: null, terrainRequiredFields: []}}},
        requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
    }}),
    selectorFactory: () => ({async select() {return {selectedItemIds: outfit.map(i => i.id),
      selectionReasons: outfit.map(i => ({itemId:i.id, reason: "Dostupný kúsok."})),
      missingWardrobeNeeds: offered && gap ? [gap] : [],
      compromises: offered ? [compromise] : []};}}),
    judgeFactory: () => ({async judge() {calls.judge++; return {verdict: "pass"};}}),
    languageFactory: () => ({async render() {return offered ? compromise : "Tieto veci spolu ladia.";}}),
  });
  let turn = 0;
  const send = async (message, options = {}) => handler({message, chatId: "shop", turnId: "turn-" + ++turn,
    shoppingEnabled: enabled, clientContext: {todayDateKey: "2026-07-14"}, supportsIndependentDisplayItems: true, ...options}, {auth});
  const state = async () => (await repo.get({uid: auth.uid, chatId: "shop"})).state;
  return {send, state, calls};
}

test("actual callable returns buttons after outfit, persists intake, routes typed text without model or partner calls", async () => {
  const {send, state, calls} = productionFixture();
  const offer = await send("Čo si mám obliecť na slávnostný večer v divadle? Stačí bez počasia.");
  assert.equal(offer.failClosed, false);
  assert.equal(offer.quickReplyMode, "yes_no");
  assert.equal(offer.displayItemIds.length, 3);
  assert.match(offer.quickReplyPrompt, /obchodoch/iu);
  assert.match(offer.quickReplyPrompt, /spoločenské poltopánky/u);
  assert.doesNotMatch(offer.quickReplyPrompt, /vhodná obuv|povinn|dress code/u);
  assert.deepEqual((await state()).conversationMemory.pendingAction.referenceItemIds, ["tee", "pants"]);
  const before = (await state()).currentOutfit.itemIds;
  const count = calls.planner;
  const answer = await send("Áno, ale len v obchode Nike.");
  assert.match(answer.reply, /EU veľkosť/u);
  assert.equal((await state()).conversationMemory.pendingAction.filters.merchant, "Nike");
  assert.equal((await state()).conversationMemory.pendingAction.detailKey, "formal_shoes");
  assert.deepEqual((await state()).conversationMemory.pendingAction.referenceItemIds, ["tee", "pants"]);
  const done = await send("Mám 42");
  assert.match(done.reply, /iba v obchode Nike.*42.*žiadny obchod som neprehľadal/u);
  assert.equal(done.quickReplyMode, "none");
  assert.deepEqual((await state()).currentOutfit.itemIds, before);
  assert.equal((await state()).conversationMemory.pendingAction, null);
  assert.equal(calls.planner, count);
  assert.equal(calls.shop, 0);
});

test("theatre and a sneaker comment do not authorize a generic or unsupported shoe offer", async () => {
  for (const options of [
    {gap: "vhodná obuv"}, {gap: null}, {gap: "spoločenské topánky netreba"},
    {gap: "spoločenské topánky", hasDressShoes: true}, {gap: "spoločenské topánky", verified: false},
    {gap: "spoločenské topánky", compromise: "Tenisky stačia, spoločenské topánky nepotrebuješ."},
  ]) {
    const app = productionFixture(options);
    const answer = await app.send("Čo si mám dnes obliecť do divadla? Vyber bez počasia.");
    assert.equal(answer.action, "generate_outfit");
    assert.equal(answer.displayItemIds.length, 3);
    assert.match(answer.reply, /Tenisky/u);
    assert.equal(answer.quickReplyMode, "none");
    assert.equal(answer.quickReplyPrompt, null);
    assert.equal((await app.state()).conversationMemory.pendingAction, null);
    assert.equal(app.calls.judge, 1);
    assert.equal(app.calls.shop, 0);
  }
});

test("a rainy trip to the theatre is not itself a missing footwear claim", () => {
  const state = {context: {activity: {id: "theatre"}, environment: "mixed", terrain: {},
    weather: {snapshot: {representativeTempC: 5, willRain: true}}}};
  const result = {action: "generate_outfit", display: {itemIds: ["shoes"]},
    resultingOutfit: {compromises: ["Tenisky sú kompromis."], missingWardrobeNeeds: ["vhodná obuv", "bunda do dažďa"]}};
  assert.equal(partnerNeedV2(result, state, outfit), null);
  result.resultingOutfit.missingWardrobeNeeds = ["nepremokavé topánky netreba"];
  assert.equal(partnerNeedV2(result, state, outfit), null);
  result.resultingOutfit.missingWardrobeNeeds = ["obuv do dažďa"];
  assert.equal(partnerNeedV2(result, state, outfit), "shoes");
});

test("negative button does not alter outfit; no offer for adequate wardrobe or disabled feature", async () => {
  const app = productionFixture();
  await app.send("Vyber mi niečo vhodné.");
  const no = await app.send("Nie");
  assert.match(no.reply, /nič nehľadám/u);
  assert.equal(no.outfitChanged, false);
  assert.equal(app.calls.shop, 0);
  for (const options of [{offered: false}, {enabled: false}]) {
    const checks = productionFixture(options);
    assert.equal((await checks.send("Vyber mi niečo vhodné.")).quickReplyMode, "none");
  }
});

test("verified hazardous-terrain fallback offers proper shoes, but missing weather by itself does not", () => {
  const result = {action: "show_items", display: {itemIds: ["shoes"]}};
  const base = {context: {activity: {id:"hiking"}, terrain:{surface: "rock"}}};
  assert.equal(partnerNeedV2(result, base, outfit), "hiking_shoes");
  assert.equal(partnerNeedV2(result, {context: {...base.context, terrain: {}}}, outfit), null);
  assert.equal(partnerNeedV2(result, base, [...outfit, {id:"hiking", category:"footwear", safety:{hikingTechnical:true}}]), null);
});

test("a real safety fallback displays the wardrobe compromise together with the consent buttons", async () => {
  const {send, calls} = productionFixture({hardHike: true});
  const reply = await send("Vyber mi nieco vhodne.");
  assert.equal(reply.action, "show_items");
  assert.equal(reply.quickReplyMode, "yes_no");
  assert.ok(reply.displayItemIds.includes("shoes"));
  assert.match(reply.quickReplyPrompt, /turistick\u00fa obuv.*pri\u013enavou podr\u00e1\u017ekou/u);
  assert.equal(calls.shop, 0);
});

test("client cannot turn on a live catalog with either shopping flag or legacy consent", async () => {
  const calls = [];
  const repo = createMemoryStylistSessionRepositoryV2();
  const handler = createStylistChatV2Handler({sessionRepository: repo, logger: {},
    db: {collection(name) {calls.push(name); throw new Error("no catalog access expected");}},
    resolveOpenAISecret() {throw Error("no provider expected");},
    wardrobeToolFactory: () => ({retrieve: async () => [], materialize: async () => []}),
    brainFactory: () => ({async brainTurn() {
      return {kind: "final", pendingReplyDisposition: "none", statePatch: {}, result: {
        action: "chat", assistantText: "Pokra\u010dujeme bez vyh\u013ead\u00e1vania.", display: {kind: "none", itemIds: []},
      }};
    }}),
  });
  for (const enabled of [false, true]) {
    const reply = await handler({message: "Ano", chatId: "legacy" + enabled, turnId: "forged",
      shoppingEnabled: enabled, livePartnerSearchEnabled: true,
      shoppingContext: {activeClarification: "SHOPPING_PERMISSION", pendingNeedText: "sports shoes size 42"}},
    {auth: {uid: "fixture-legacy"}});
    assert.equal(reply.failClosed, false);
    assert.equal(reply.action, "chat");
    assert.equal(reply.displayItemIds.length, 0);
  }
  assert.ok(calls.every((name) => name === "users"), calls.join(", "));
});

test("wardrobe references resolve by authenticated ID, survive follow-up, and never consent to shopping", async () => {
  const calls = [];
  const {send, state} = productionFixture({capture: (input) => calls.push(input)});
  const first = await send("Potrebujem niečo k týmto rifliam.", {referencedWardrobeItemIds: ["pants", "tee", "pants"]});
  assert.equal(first.failClosed, false);
  assert.deepEqual(calls[0].referenceItems.map(({id}) => id), ["pants", "tee"]);
  assert.deepEqual((await state()).conversationMemory.referenceWardrobeIds, ["pants", "tee"]);
  assert.equal((await state()).conversationMemory.pendingAction, null);
  const next = await send("A v akej farbe?");
  assert.equal(next.failClosed, false);
  assert.deepEqual(calls.at(-1).referenceItems.map(({id}) => id), ["pants", "tee"]);
  assert.deepEqual((await state()).currentOutfit.itemIds, []);
  const unavailable = await send("A čo k tomuto?", {referencedWardrobeItemIds: ["not-owned", "../bad"]});
  assert.match(unavailable.reply, /vybrať zo šatníka znova/u);
  assert.deepEqual((await state()).conversationMemory.referenceWardrobeIds, []);
  assert.equal(calls.length, 2);
});

test("vague search clarifies source and category, then simulated shopping uses consent and anchor plus size", async () => {
  const {send, state, calls} = productionFixture();
  const first = await send("Potrebujem nájsť niečo k týmto rifliam.", {referencedWardrobeItemIds: ["pants"]});
  assert.match(first.reply, /šatníku alebo v partnerských obchodoch/u);
  assert.deepEqual((await state()).conversationMemory.pendingAction.referenceItemIds, ["pants"]);
  const source = await send("V partnerských obchodoch.");
  assert.match(source.reply, /Čo mám v obchodoch hľadať/u);
  const category = await send("Tenisky");
  assert.match(category.reply, /EU veľkosť/u);
  const result = await send("Veľkosť 42, len v obchode Nike.");
  assert.match(result.reply, /iba v obchode Nike.*42.*priloženými kúskami.*žiadny obchod som neprehľadal/u);
  assert.equal(calls.shop, 0);
  assert.equal((await state()).conversationMemory.pendingAction, null);
});

test("direct branded shopping preview needs no duplicate permission and retains product vs store", async () => {
  const {send, calls} = productionFixture();
  const preview = await send("Chcem kúpiť iba topánky Nike k týmto rifliam, EU 42.",
    {referencedWardrobeItemIds: ["pants"]});
  assert.match(preview.reply, /vo všetkých zapojených obchodoch.*iba značka Nike, veľkosť EU 42.*priloženými kúskami/u);
  const followup = await send("Chcem kúpiť iba topánky Nike k nim, veľkosť 42.");
  assert.match(followup.reply, /iba značka Nike, veľkosť EU 42.*priloženými kúskami/u);
  assert.doesNotMatch(followup.reply, /značka Nike k nim/u);
  assert.equal(calls.shop, 0);
  const reject = await send("Nie, prosím, nič nehľadaj.");
  assert.doesNotMatch(reject.reply, /Hľadal by som/u);
});

test("approved garment photos are attached in stable reference ID order, not original photos", async () => {
  const {createOpenAiOneBrainModelPortV2} = require("./openai_one_brain_model_port_v2");
  const {createEmptySessionStateV2} = require("./stylist_session_state_v2");
  const {createOpenAiSimpleAgentExecutorV1} = require("../simple_stylist_agent_v1");
  const stop = new Error("fixture intercepted exactly one provider call");
  let providerInput;
  const brain = createOpenAiOneBrainModelPortV2({executeStructured: createOpenAiSimpleAgentExecutorV1({
    resolveOpenAISecret: () => "unused-fixture-secret",
    async fetchImpl(_url, options) {
      providerInput = JSON.parse(options.body);
      throw stop;
    },
  })});
  await assert.rejects(brain.brainTurn({
    stage: "tools", session: createEmptySessionStateV2("visual-proof"),
    request: {latestUserInput: "Ako skombinovať tieto rifle a top?"},
    referenceItems: [{...outfit[1], catalogEvidenceUrl: "https://approved.example/pants"},
      {...outfit[0], originalImageUrl: "https://private.example/original"},
      {...outfit[2], catalogEvidenceUrl: "https://approved.example/shoes"}],
  }), (error) => error === stop);
  const content = providerInput.input[1].content;
  const payload = JSON.parse(content[0].text);
  assert.deepEqual(payload.referenceImageIds, ["pants", "shoes"]);
  assert.deepEqual(payload.selectedWardrobeReferences.map(({id}) => id), ["pants", "tee", "shoes"]);
  assert.deepEqual(content.filter((part) => part.type === "input_image").map((part) => [part.type, part.image_url]),
    [["input_image", "https://approved.example/pants"], ["input_image", "https://approved.example/shoes"]]);
  assert.doesNotMatch(JSON.stringify(providerInput), /private\.example/);
});

test("the offer names the relevant properties and keeps them after consent and size", () => {
  const {partnerOfferV2, partnerPreviewTurnV2, planPartnerSearchTargetsV2} = require("./stylist_partner_preview_v2");
  const offer = partnerOfferV2("hiking_shoes", {terrain: {condition: "muddy"}});
  assert.match(offer.prompt, /uzavretú turistickú obuv s priľnavou podrážkou do blata/u);
  const approved = partnerPreviewTurnV2(offer.pending, "Áno, len v obchode Nike.");
  assert.match(approved.reply, /veľkosť/u);
  const done = partnerPreviewTurnV2(approved.pending, "42");
  assert.match(done.reply, /iba v obchode Nike.*do blata.*EU 42/u);
  assert.match(done.reply, /žiadny obchod som neprehľadal/u);
  assert.deepEqual(done.query.criteria, ["closed_toe", "trail_traction", "mud"]);
  assert.deepEqual(planPartnerSearchTargetsV2(done.query,
    [{id: "nike", name: "Nike", enabled: true}, {id:"other", name:"Other", enabled: true}])[0].criteria,
  done.query.criteria);
  const lightRain = partnerOfferV2("outerwear", {weather: {snapshot: {willRain: true}}});
  assert.match(lightRain.prompt, /bundu, ktorá ochráni pred dažďom/u);
  const generic = partnerOfferV2("shoes", {weather: {snapshot: {representativeTempC: 19}}});
  assert.doesNotMatch(generic.prompt, /blat|sneh|priľnav/u);
});
test("a real footwear gap at a work event names the social alternative", () => {
  const {partnerOfferV2} = require("./stylist_partner_preview_v2");
  const offer = partnerOfferV2("shoes", {activity: {id: "work_event"}});
  assert.match(offer.prompt, /spoločenské poltopánky/u);
  assert.doesNotMatch(offer.prompt, /vhodná obuv/u);
});

test("automatic footwear offer retains only other outfit pieces internally through size", () => {
  const {outfitPartnerOfferV2, partnerPreviewTurnV2, planPartnerSearchTargetsV2} =
    require("./stylist_partner_preview_v2");
  const offer = outfitPartnerOfferV2("shoes", {activity: {id: "work_event"}},
    ["tee", "pants", "shoes", "not_owned"], outfit);
  assert.deepEqual(offer.pending.referenceItemIds, ["tee", "pants"]);
  const yes = partnerPreviewTurnV2(offer.pending, "Áno");
  assert.equal(yes.pending.stage, "size");
  const answer = partnerPreviewTurnV2(yes.pending, "42");
  assert.deepEqual(answer.query.referenceItemIds, ["tee", "pants"]);
  assert.match(answer.reply, /ladilo s ostatnými kúskami z outfitu.*žiadny obchod som neprehľadal/u);
  const [partner] = planPartnerSearchTargetsV2(answer.query, [{id: "partner", name: "Partner", enabled: true}]);
  assert.equal(partner.referenceItemIds, undefined);
  assert.equal(partner.size.value, 42);
  assert.equal(partnerPreviewTurnV2(offer.pending, "Nie").query, undefined);
  assert.equal(partnerPreviewTurnV2(yes.pending, "Čo si mám obliecť na iný outfit?"), null);
});
test("do not offer another jacket for a dry ordinary match when the outfit already contains outerwear", () => {
  const {partnerNeedV2} = require("./stylist_partner_preview_v2");
  const result = {action: "generate_outfit", display: {itemIds: ["jacket"]},
    resultingOutfit: {missingWardrobeNeeds: ["ľahká nepremokavá bunda"]}};
  const wardrobe = [{id: "jacket", name: "Zimná bunda", canonicalType: "winter_jacket", layerPosition: "outer"}];
  const state = {context: {activity: {id: "sports_match"}, weather: {snapshot: {
    representativeTempC: 8, willRain: false, willSnow: false, isWindy: false,
  }}}};
  assert.equal(partnerNeedV2(result, state, wardrobe), null);
  state.context.weather.snapshot.willRain = true;
  assert.equal(partnerNeedV2(result, state, wardrobe), "outerwear");
});

test("an explicit wardrobe gap makes the shop question concrete beyond fixed occasion categories", () => {
  const occasion = {activity: {id: "theatre"}, environment: "indoor"};
  const grounded = partnerOfferV2("shoes", occasion,
      {missingWardrobeNeeds: ["Spolo\u010densk\u00e9 ko\u017een\u00e9 top\u00e1nky"]});
  assert.equal(grounded.pending.detailKey, "formal_shoes");
  assert.match(grounded.prompt, /poltop/u);
  for (const gap of ["vhodn\u00e1 obuv", "spolo\u010densk\u00e9 top\u00e1nky netreba"]) {
    assert.equal(partnerOfferV2("shoes", occasion, {missingWardrobeNeeds: [gap]}).pending.detailKey, undefined);
  }
  assert.equal(partnerOfferV2("shoes", {activity: {id: "foraging"}, weather: {snapshot: {willRain: true}}},
      {missingWardrobeNeeds: ["vhodn\u00e1 obuv"]}).pending.detailKey, "rain_shoes");
});

test("an at-home wardrobe swap can disclose a comfort tradeoff without upselling", () => {
  const state = {context: {activity: {id: "home"}, environment: "indoor"}};
  const items = [{id: "jeans", category: "bottoms", bodySlots: ["lower_body"]}];
  const result = {action: "edit_outfit", display: {itemIds: ["jeans"]},
    resultingOutfit: {missingWardrobeNeeds: ["Pohodlne nohavice na doma"],
      compromises: ["Rifle su menej pohodlne ako teplaky."]}};
  assert.equal(partnerNeedV2(result, state, items), null);
  assert.equal(partnerNeedV2(result, {context: {...state.context, activity: {id: "work_event"}}}, items), null);
});


test("ordinary wardrobe outfit does not invent a shopping gap from cosmetic tradeoffs", () => {
  const {partnerNeedV2} = require("./stylist_partner_preview_v2");
  const state = {context: {activity:{id:"concert"},environment:"indoor",groundingRequirements:{weatherRequired:true},weather:{snapshot:{representativeTempC:6,willRain:false,willSnow:false,isWindy:false}}},conversationMemory:{outfitBrief:{summary:"Zajtra idem na koncert, čo si mám obliecť bez potlače?",source:"user_request"}}};
  const wardrobe = [{id:"jacket",category:"outerwear",canonicalType:"winter_jacket",layerPosition:"outer"}, {id:"top",category:"tops",bodySlots:["upper_body"]},{id:"pants",category:"bottoms",bodySlots:["lower_body"]}];
  for(const [role, description] of [["jacket","Bunda má malé logo"],["top","Tričko nie je úplne bez loga"],["pants","Nohavice majú malý značkový prvok"]]) {
    const result={action:"generate_outfit",display:{itemIds:wardrobe.map(i=>i.id)},resultingOutfit:{compromises:[description],missingWardrobeNeeds:[]}};
    assert.equal(partnerNeedV2(result,state,wardrobe),null,role);
    result.resultingOutfit.missingWardrobeNeeds=[role === "jacket" ? "Bunda bez loga" : role === "top" ? "Tričko bez loga" : "Nohavice bez loga"];
    assert.equal(partnerNeedV2(result,state,wardrobe),null,role);
  }
  const actualGap={action:"generate_outfit",display:{itemIds:["jacket","top","pants"]},resultingOutfit:{missingWardrobeNeeds:["nepremokavá bunda do dažďa"],compromises:["Zobrazená bunda nemá overenú ochranu pred dažďom"]}};
  assert.equal(partnerNeedV2(actualGap,state,wardrobe),null);
  state.context.weather.snapshot.willRain=true;
  assert.equal(partnerNeedV2(actualGap,state,wardrobe),"outerwear");
  const {partnerOfferV2}=require("./stylist_partner_preview_v2");
  assert.equal(partnerOfferV2("outerwear",state.context,actualGap.resultingOutfit).pending.detailKey,"rain_layer");
  actualGap.resultingOutfit.missingWardrobeNeeds=["nepremokavá bunda do dažďa bez loga"];
  assert.equal(partnerNeedV2(actualGap,state,wardrobe),"outerwear");
  const {automaticPartnerOutfitV2}=require("./stylist_partner_preview_v2");
  assert.equal(partnerOfferV2("outerwear",state.context,automaticPartnerOutfitV2(actualGap.resultingOutfit,state)).pending.detailKey,"rain_layer");
});


test("explicit visual requirements and weather gaps still offer a concrete item in every relevant role", () => {
  const {partnerNeedV2, automaticPartnerOutfitV2, partnerOfferV2} = require("./stylist_partner_preview_v2");
  const state={context:{activity:{id:"concert"},environment:"indoor",groundingRequirements:{weatherRequired:true},weather:{snapshot:{representativeTempC:4,willRain:false,willSnow:false}}}};
  const items=[{id:"jacket",layerPosition:"outer"},{id:"tee",bodySlots:["upper_body"]},{id:"pants",bodySlots:["lower_body"]}];
  for(const [role,line,detail] of [["outerwear","Bunda bez loga","logo_free_outerwear"],["top","Tričko bez loga","logo_free_top"],["bottom","Nohavice bez loga","logo_free_bottom"]]){
    const result={action:"generate_outfit",display:{itemIds:items.map(i=>i.id)},resultingOutfit:{missingWardrobeNeeds:[line]}};
    assert.equal(partnerNeedV2(result,state,items,{latestUserInput:"Chcem outfit bez loga."}),role);
    const filtered=automaticPartnerOutfitV2(result.resultingOutfit,state,{latestUserInput:"Chcem outfit bez loga."});
    assert.equal(partnerOfferV2(role,state.context,filtered).pending.detailKey,detail);
    assert.equal(partnerNeedV2(result,state,items,{latestUserInput:"Chcem outfit bez potlače."}),null);
  }
  const warmth={action:"generate_outfit",display:{itemIds:items.map(i=>i.id)},resultingOutfit:{missingWardrobeNeeds:["Teplejšia mikina"]}};
  assert.equal(partnerNeedV2(warmth,state,items),"top");
  assert.equal(partnerOfferV2("top",state.context,warmth.resultingOutfit).pending.detailKey,"thermal_top");
  const other={...warmth,resultingOutfit:{missingWardrobeNeeds:["Teplejšie nohavice"]}};
  assert.equal(partnerNeedV2(other,state,items),"bottom");
  assert.equal(partnerOfferV2("bottom",state.context,other.resultingOutfit).pending.detailKey,"thermal_bottom");
});

test("declining strict formalwear search does not conflate black tie and white tie or repeat the sales pitch", () => {
  const {dressCodePartnerOfferV2,partnerPreviewTurnV2}=require("./stylist_partner_preview_v2");
  for(const code of ["black tie","white tie"]){
    const pending=dressCodePartnerOfferV2(code).pending;
    for(const input of ["Nie","Dakujem, ale nie"]){
      const declined=partnerPreviewTurnV2(pending,input);
      assert.equal(declined.pending,null);
      assert.equal(declined.reply,"Jasné, nič nehľadám.");
      assert.equal(declined.query,undefined);
    }
  }
});