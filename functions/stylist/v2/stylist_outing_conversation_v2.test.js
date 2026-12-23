"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createGroundedStylistChatV2Handler} = require("./stylist_production_grounding_guard_v2");
const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {compactSessionForModelV2} = require("./openai_stylist_model_port_v2");

const {scopedLocationQueryV2,createGuardedOpenMeteoLocationResolverV2} = require("./guarded_location_resolver_v2");

const clock = () => Date.parse("2026-07-13T09:00:00Z");
const gps = {latitude: 49.21, longitude: 18.74, userGpsLocation: "Žilina"};
const clothes = [
  {id: "tee", category: "tops", bodySlots: ["upper_body"], canonicalType: "t_shirt"},
  {id: "pants", category: "bottoms", bodySlots: ["lower_body"], canonicalType: "pants"},
  {id: "mesh", category: "footwear", bodySlots: ["feet"], canonicalType: "sneakers"},
  {id: "trail", category: "footwear", bodySlots: ["feet"], canonicalType: "hiking_shoes"},
];

function conversation({device = gps, activity = "casual", ask = true, advice = false, fuzzyFestivalPlace = false, shoppingEnabled = false, contextualCue = null, contextualProof = false, plannedWeather = true, plannedEnvironment = null, ambiguousMartin = false, fastEventQuestions = false, guardedTeamLocation = false, rangeFixture = false} = {}) {
  const uid = "fixture";
  const chatId = "outing";
  const repo = createMemoryStylistSessionRepositoryV2({now: clock});
  const calls = {geo: [], weather: [], selections: [], wardrobes: 0, plans: 0, judges: 0, contextual: [],rangeScopes:[]};
  const providerCalls=[];
  const guardedTeamResolver=guardedTeamLocation?createGuardedOpenMeteoLocationResolverV2({fetchImpl:async url=>{
    const parsed=new URL(url);providerCalls.push({name:parsed.searchParams.get('name'),country:parsed.searchParams.get('countryCode')});
    if(parsed.hostname.includes('open-meteo')&&parsed.searchParams.get('name')==='Manchester')return {ok:true,json:async()=>({results:[
      {id:1,name:'Manchester',admin1:'England',country:'United Kingdom',country_code:'GB',latitude:53.48,longitude:-2.24,feature_code:'PPL',population:500000,timezone:'Europe/London'},
      {id:2,name:'Manchester',admin1:'New Hampshire',country:'United States',country_code:'US',latitude:42.99,longitude:-71.46,feature_code:'PPL',population:100000,timezone:'America/New_York'}]})};
    return {ok:true,json:async()=>parsed.hostname.includes('open-meteo')?{results:[]}:[]};
  }}):null;
  calls.provider=providerCalls;
  const handler = createGroundedStylistChatV2Handler({
    sessionRepository: repo, db: {}, logger: {}, clock, explicitEventQuestionFastPathEnabled: fastEventQuestions,
    resolveOpenAISecret() {throw new Error("offline");}, shoppingToolFactory: () => ({}),
    locationResolver: {async resolveContextualLocality(query, ambiguous, cue, userInput) {
      calls.contextual.push({query, cue, userInput});
      return contextualProof && cue === "Chelsea" && ambiguous.label === "London" ?
        {label: "London", providerId: "london-gb", lat: 51.5, lng: -0.12,
          granularity: "locality", timezone: "Europe/London", countryCode: "GB"} : null;
    }, async resolve(query, options) {
      calls.geo.push(query);
      if(/\bMalibu\b/i.test(query))return {label:"Malibu, California, United States",providerId:"malibu-us",lat:34.025,lng:-118.78,granularity:"locality",timezone:"America/Los_Angeles",countryCode:"US"};
      if(rangeFixture && /jasn/i.test(query)) { calls.rangeScopes.push(options?.parentRange); return rangeFixture==="correct" ? {label:"Jasná, Demänovská Dolina, Slovensko",providerId:"right-j",lat:48.968,lng:19.582,countryCode:"SK",granularity:"locality",timezone:"Europe/Bratislava"} : {label:"Jasna, Poľsko",providerId:"wrong-j",lat:54.01,lng:19.31,countryCode:"PL",granularity:"locality"};}
      if (ambiguousMartin && /^(?:Martine|Martin)$/iu.test(query)) {
        return options?.nearbyObservation ? {label: "Martin", providerId:"martin-sk", lat:49.06,lng:18.92,
          granularity:"locality", timezone:"Europe/Bratislava", countryCode:"SK"} :
          {label:"Martin",providerId:"ambiguous:sk:us",granularity:"ambiguous"};
      }
      if (ambiguousMartin && query === scopedLocationQueryV2("Martin", "SK")) return {label:"Martin",providerId:"martin-sk",lat:49.06,lng:18.92,
        granularity:"locality",timezone:"Europe/Bratislava",countryCode:"SK"};
      if (/^(?:londyne|london)$/iu.test(query)) return {label: "London", providerId: "ambiguous:gb:ca", granularity: "ambiguous"};
      if(guardedTeamResolver && query === "Manchester")return guardedTeamResolver.resolve(query);
      if (query === scopedLocationQueryV2("Manchesteru", "GB") || query === scopedLocationQueryV2("Manchester", "GB")) {
        if(guardedTeamResolver)return guardedTeamResolver.resolve(query);
        return {label: "Manchester", providerId: "manchester-gb", lat: 53.48, lng: -2.24, granularity: "locality",
          timezone: "Europe/London", countryCode: "GB"};
      }
      if (query === "Melbourne") return {label: "Melbourne", providerId: "ambiguous:1:2", source: "open-meteo-geocoding", granularity: "ambiguous"};
      if (query === scopedLocationQueryV2("Melbourne", "AU")) return {label: "Melbourne, Victoria, Australia",
        providerId: "melbourne-au", lat: -37.81, lng: 144.96, granularity: "locality",
        timezone: "Australia/Melbourne", countryCode: "AU"};
      if (fuzzyFestivalPlace && query === "Bratislave") return {
        label: "Univerzita Komenského v Bratislave", lat: 48.14, lng: 17.11, providerId: "university",
        granularity: "poi", timezone: "Europe/Bratislava", countryCode: "SK",
      };
      const name = ({Martin: "Martin", Martine: "Martin", Bratislava: "Bratislava", Bratislave: "Bratislava", Žilina: "Žilina",
        Žiline: "Žilina", Praha: "Praha", Prahe: "Praha", Košice: "Košice", Košiciach: "Košice"})[query];
      return name ? {label: name, providerId: name, lat: 48.15, lng: 17.11, granularity: "locality",
        timezone: "Europe/Bratislava", countryCode: name === "Praha" ? "CZ" : "SK"} : null;
    }},
    weatherTool: {async getForecast({date, location, timeWindow, surfaceHistory}) {
      calls.weather.push([location.label, date.dateKey, timeWindow.key, Boolean(surfaceHistory)]);
      return {locationProviderId: location.providerId, dateKey: date.dateKey, timeWindowKey: timeWindow.key,
        clockRangeKey: timeWindow.startMinute == null ? null : timeWindow.startMinute + ":" + timeWindow.endMinute,
        source: "open-meteo", fetchedAt: new Date(clock()).toISOString(),
        snapshot: {representativeTempC: 20, willRain: false,
          ...(surfaceHistory ? {groundHistory: {days: 4, rainMm: 20, wetDays: 4, snowfallCm: 0}} : {})}};
    }},
    wardrobeToolFactory: () => ({
      async retrieve() {calls.wardrobes++; return clothes;},
      async materialize(ids) {return clothes.filter(({id}) => ids.includes(id));},
    }),
    brainFactory: () => ({async brainTurn(input) {
      calls.plans++;
      const pending = input.session.conversationMemory.pendingQuestion;
      const base = {pendingReplyDisposition: pending ? "answer" : "none", statePatch: {}, contextualLocationCue: contextualCue};
      if (pending || advice) return {...base, kind: "final", result: {action: "chat",
        assistantText: advice ? "K modrej skús krémovú." : "Rozumiem.", display: {kind: "none", itemIds: []}}};
      base.statePatch.context = {activity: {id: activity, label: activity, source: "user"},
        environment: plannedEnvironment, groundingRequirements: {weatherRequired: plannedWeather, weatherLocationField: plannedWeather ? "currentLocationObservation" : null}};
      if (ask) return {...base, kind: "final", result: {action: "clarify", assistantText: "Kde?",
        clarification: {field: "destination", question: "Kde?", actionId: "clarify_destination",
          resumeAction: "generate_outfit"}, display: {kind: "none", itemIds: []}}};
      return {...base, kind: "tool_request", selectionAction: "generate_outfit",
        selectionIntentSummary: "Uvoľnený štýl", selectionConstraints: ["bez potlače"],
        requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
    }}),
    selectorFactory: () => ({async select({selection}) {
      calls.selections.push(selection);
      const shoes = selection.candidateItems.find((i) => i.bodySlots.includes("feet"));
      const selectedItemIds = ["tee", "pants", ...(shoes ? [shoes.id] : [])];
      return {selectedItemIds, selectionReasons: selectedItemIds.map((itemId) => ({itemId, reason: "Pohodlný strih."}))};
    }}),
    judgeFactory: () => ({async judge() {calls.judges++; return {verdict: "pass"};}}),
    languageFactory: () => ({async render() {return "Tričko ladí s nohavicami.";}}),
  });
  let serial = 0;
  const state = async () => (await repo.get({uid, chatId})).state;
  const send = async (message, current = device, explicitUiActionId) => {
    const reply = await handler({message, chatId, v2SessionId: chatId, turnId: "q-" + ++serial, shoppingEnabled, explicitUiActionId,
      clientContext: {todayDateKey: "2026-07-13", tomorrowDateKey: "2026-07-14",
        timezoneOffsetMinutes: 120, ...current}, supportsIndependentDisplayItems: true}, {auth: {uid}});
    assert.equal(reply.failClosed, false, JSON.stringify(reply));
    if (reply.action === "clarify") assert.equal(reply.reply.match(/\?/g)?.length, 1);
    return reply;
  };
  return {state, send, calls};
}

for (const [activity, message] of [
  ["walk", "Čo na seba na prechádzku po meste?"],
  ["cafe", "Idem na kávu s kamoškou, čo si dať?"],
  ["errands", "Letím vybaviť pár vecí po meste, čo na seba?"],
  ["daily", "Skočím na poštu a po balík, vyber mi niečo."],
]) test("reliable city proposal, one time answer completes " + activity, async () => {
  const {send, calls, state} = conversation({activity});
  const first = await send(message);
  assert.match(first.reply, /Žilina/u);
  assert.match(first.reply, /teraz|kedy/iu);
  assert.equal(calls.wardrobes, 0);
  const done = await send("až zajtra poobede");
  assert.equal(done.action, "generate_outfit");
  assert.deepEqual(calls.weather, [["Žilina", "2026-07-14", "afternoon", false]]);
  assert.deepEqual(calls.geo, []);
  assert.equal((await state()).context.destination, null);
  assert.equal((await state()).context.activity.id, activity);
  assert.equal(calls.judges, 1);
  assert.doesNotMatch(JSON.stringify(compactSessionForModelV2(await state(), "plan")), /49\.21|18\.74/);
});

test("town-only answer overrides a proposal, time follows with no repeated rationale", async () => {
  const {send, calls} = conversation();
  await send("Idem sa prejsť po meste, čo na seba?");
  const town = await send("Nie, nakoniec v Bratislave.");
  assert.match(town.reply, /kedy|teraz|koľkej/iu);
  assert.doesNotMatch(town.reply, /počas|meste|kde|Žilin/iu);
  assert.equal(calls.wardrobes, 0);
  assert.equal((await send("o 17:00")).action, "generate_outfit");
  assert.deepEqual(calls.weather, [["Bratislava", "2026-07-13", "evening", false]]);
  assert.equal(calls.geo.length, 1);
});

test("missing, off, stale, invalid or inaccurate GPS: keep time and ask only for town", async () => {
  for (const device of [{}, {...gps, gpsEnabled: false}, {...gps, latitude: null}, {...gps, latitude: 99},
    {...gps, gpsAccuracyMeters: 6000}, {...gps, gpsObservedAt: "2026-07-13T07:20:00Z"}]) {
    const {send, calls} = conversation({device});
    const first = await send("Čo si mám obliecť na prechádzku?");
    assert.match(first.reply, /meste|mesto|kde/iu);
    assert.match(first.reply, /kedy|teraz/iu);
    assert.doesNotMatch(first.reply, /Žilina/iu);
    const time = await send("zajtra o 16:00");
    assert.match(time.reply, /meste|mesto|kde/iu);
    assert.doesNotMatch(time.reply, /kedy|počas|koľkej|zajtra/iu);
    assert.equal((await send("Košice")).action, "generate_outfit");
    assert.deepEqual(calls.weather, [["Košice", "2026-07-14", "afternoon", false]]);
  }
});

test("time already supplied means no form; explicit city beats GPS", async () => {
  for (const [message, expected] of [["Večer idem von", ["Žilina", "2026-07-13", "evening", false]],
    ["Zajtra o 14:30 idem na kávu v Bratislave", ["Bratislava", "2026-07-14", "afternoon", false]]]) {
    const {send, calls} = conversation();
    const done = await send(message);
    assert.equal(done.action, "generate_outfit");
    assert.deepEqual(calls.weather, [expected]);
    assert.match(done.reply, new RegExp(expected[0]));
  }
});

test("declining the city or losing GPS cannot silently reuse the proposal", async () => {
  for (const [message, device] of [["Nie, inde. Dnes večer.", gps], ["dnes večer", {}]]) {
    const {send, calls} = conversation();
    await send("Idem na prechádzku, čo na seba?");
    const next = await send(message, device);
    assert.match(next.reply, /kde|meste|mesto/iu);
    assert.doesNotMatch(next.reply, /kedy|koľkej|Žilina/iu);
    assert.equal(calls.weather.length, 0);
  }
});

test("general styling advice needs no place or weather", async () => {
  const {send, calls} = conversation({advice: true});
  const answer = await send("Aká farba sa hodí k modrej?");
  assert.equal(answer.action, "chat");
  assert.equal(calls.weather.length + calls.geo.length + calls.wardrobes, 0);
});

test("festival keeps time and location through a venue question, then a plan moves indoors", async () => {
  const {send, calls, state} = conversation({activity: "festival", ask: false});
  const first = await send("Zajtra o 16:00 idem na festival v Bratislave, čo si dať?");
  assert.match(first.reply, /vonku|interiér/iu);
  assert.doesNotMatch(first.reply, /meste|kedy|koľkej/iu);
  assert.equal(calls.wardrobes, 0);
  const next = await send("Je vonku na tráve.");
  assert.equal(next.action, "generate_outfit");
  assert.equal((await state()).context.terrain.surface, "grass");
  assert.ok(next.displayItemIds.includes("trail"));
  assert.deepEqual(calls.weather, [["Bratislava", "2026-07-14", "afternoon", true]]);
  assert.match(next.reply, /môže/iu);
  const changed = await send("Oprava, presunuli to do haly.");
  assert.equal(changed.action, "generate_outfit");
  assert.equal((await state()).context.environment, "indoor");
  assert.equal((await state()).context.terrain.surface, null);
  assert.equal((await state()).context.eventLocation.label, "Bratislava");
  assert.equal((await state()).context.timeWindow.label, "16:00");
  assert.ok(changed.displayItemIds.includes("mesh"));
  assert.doesNotMatch(changed.reply, /blat|mokr/iu);
  assert.equal(calls.weather.length, 2);
  assert.deepEqual(calls.weather.at(-1), ["Bratislava", "2026-07-14", "afternoon", false]);
  assert.equal(calls.selections.at(-1).context.weather?.snapshot?.groundHistory, undefined);
});

test("local and remote events with the same device: explicit local signal is required", async () => {
  const local = conversation({activity: "concert", ask: false});
  await local.send("Zajtra večer idem u nás na koncert v parku.");
  assert.deepEqual(local.calls.weather, [["Žilina", "2026-07-14", "evening", true]]);
  const remote = conversation({activity: "concert", ask: false});
  const first = await remote.send("Zajtra večer cestujem na koncert pod holým nebom.");
  assert.match(first.reply, /meste|kde|mesto/iu);
  assert.doesNotMatch(first.reply, /Žilina|kedy|koľkej/iu);
  assert.equal(remote.calls.weather.length, 0);
  const done = await remote.send("V Prahe, na dlažbe");
  assert.equal(done.action, "generate_outfit");
  assert.deepEqual(remote.calls.weather, [["Praha", "2026-07-14", "evening", false]]);
});

test("an explicit outdoor event keeps its actual purpose and checks past rain without assuming a surface", async () => {
  const {send, calls, state} = conversation({activity: "event"});
  const opening = await send("Co si mam obliect na outdoor festival zajtra?");
  assert.match(opening.reply, /meste.*o ko\u013ekej/iu);
  assert.equal((await state()).context.activity.id, "festival");
  assert.equal((await state()).context.environment, "outdoor");
  assert.notEqual((await state()).context.terrain?.surface, "grass");
  const place = await send("V Bratislave.");
  assert.match(place.reply, /ko\u013ekej/iu);
  assert.doesNotMatch(place.reply, /vonku|vn\u00fatri|po\u010dasie/iu);
  const done = await send("Od 16:00 do 19:00.");
  assert.equal(done.action, "generate_outfit");
  assert.ok(done.displayItemIds.includes("trail"));
  assert.deepEqual(calls.weather, [["Bratislava", "2026-07-14", "afternoon", true]]);
  assert.equal(calls.selections.at(-1).context.activity.id, "festival");
});

test("an exact ambiguous city gets one country question without a planning call", async () => {
  const {send, calls, state} = conversation({activity: "event"});
  await send("Co si mam obliect na outdoor festival zajtra?");
  const n = calls.plans;
  const place = await send("Melbourne");
  assert.equal(calls.plans, n);
  assert.equal(place.reply, "V ktorej krajine je Melbourne?");
  assert.equal(calls.wardrobes, 0);
  const country = await send("V Australii.");
  assert.match(country.reply, /ko\u013ekej/iu);
  assert.equal((await state()).context.eventLocation.countryCode, "AU");
  assert.equal((await state()).context.date.dateKey, "2026-07-14");
  const done = await send("Od 16:00 do 19:00.");
  assert.equal(done.action, "generate_outfit");
  assert.deepEqual(calls.weather, [["Melbourne, Victoria, Australia", "2026-07-14", "afternoon", true]]);
});

test("a complete home-outfit request skips planning but still checks and explains one selected outfit", async () => {
  for (const message of ["Daj mi outfit na film, budem iba doma.", "Navrhni mi pohodlny outfit na film doma.",
    "Co si mam obliect na oddych doma?",
    "Dnes vecer budem doma pozerat film. Vyskladaj mi pohodlny outfit z mojho satnika.",
    "Budem doma citat knihu. Co si mam obliect?",
    "Dnes budem doma oddychovat. Zostav mi outfit z mojho satnika."]) {
    const {calls, send, state} = conversation();
    const result = await send(message);
    assert.equal(result.action, "generate_outfit");
    assert.deepEqual(result.displayItemIds, ["tee", "pants"]);
    assert.equal(calls.plans, 0);
    assert.equal(calls.wardrobes, 1);
    assert.equal(calls.judges, 1);
    assert.equal(calls.weather.length + calls.geo.length, 0);
    assert.equal((await state()).context.environment, "indoor");
  }
  for (const message of ["Daj mi outfit na film doma a potom veceru vonku.",
    "Daj mi outfit na film doma a chcem cervene nohavice.", "Co si mam obliect na film v kine?",
    "Daj mi outfit na stretnutie doma s doktorom.",
    "Dnes budem doma oddychovat a potom idem von. Zostav mi outfit z mojho satnika.",
    "Dnes budem doma citat. Zostav mi pohodlny outfit z mojho satnika a chcem aj topanky.",
    "Dnes budem doma pozerat film. Vyskladaj mi pohodlny outfit z mojho satnika, ale bez ciernej."]) {
    const {send, calls} = conversation();
    await send(message);
    assert.ok(calls.plans > 0, message);
  }
});

test("sports spectator outing asks for the missing date and time after retaining the club context", async () => {
  const {send, calls} = conversation({activity: "sports_match"});
  const opening = await send("Idem na hokej v Prahe na Spartu. Čo si mám obliecť?");
  assert.match(opening.reply, /Kedy je zápas/u);
  assert.doesNotMatch(opening.reply, /kontextu|meste|vonku/u);
  const completed = await send("Zajtra o 15:00.");
  assert.equal(completed.action, "generate_outfit", JSON.stringify(completed));
  assert.match(completed.reply, /Na zápas/u);
  assert.match(calls.selections.at(-1).intentSummary, /Spartu/u);
  assert.equal(calls.weather.at(-1)[0], "Praha");
});

test("an empty assistant tool plan asks a clear question instead of asking for context", async () => {
  const {createOpenAiStylistModelPortV2} = require("./openai_stylist_model_port_v2");
  const port = createOpenAiStylistModelPortV2({executeStructured: async () => ({kind: "tool_request",
    locationQuery: null, wardrobeScope: "none", statePatch: {}})});
  const outcome = await port.turn({phase: "plan", request: {latestUserInput: "Potrebujem outfit."},
    session: {context: {}}});
  assert.equal(outcome.result.action, "clarify");
  assert.equal(outcome.result.clarification.field, "activity");
  assert.match(outcome.result.assistantText, /Na akú príležitosť/u);
});
test("the ordinary Slovak answer ‘v Anglicku’ scopes an ambiguous city to the UK", () => {
  const {localCountryLocationHintV2} = require("./open_meteo_ports_v2");
  assert.equal(localCountryLocationHintV2("Anglicku")?.countryCode, "GB");
  assert.equal(localCountryLocationHintV2("Londýn"), null);
});
test("a city immediately followed by its country stays intact in the same outfit request", async () => {
  const {send, calls} = conversation({activity: "sports_match"});
  const opening = await send("Zajtra o 15:00 miestneho času idem na zápas do Manchesteru v Anglicku na United. Čo si mám obliecť?");
  assert.equal(opening.action, "generate_outfit");
  assert.equal(calls.weather.at(-1)[0], "Manchester");
  assert.match(calls.selections.at(-1).intentSummary, /United/u);
});
test("the no-team match asks once, then a neutral answer keeps city and time", async () => {
  const {send, calls} = conversation({activity: "sports_match"});
  const opening = await send("Zajtra o 15:00 idem na futbal do Manchesteru v Anglicku. Čo si mám obliecť?");
  assert.match(opening.reply, /Komu fandíš.*neutrálny outfit/u);
  assert.equal(calls.wardrobes, 0);
  const completed = await send("Nefandím nikomu, len sa idem pozrieť.");
  assert.equal(completed.action, "generate_outfit", JSON.stringify(completed));
  assert.match(completed.reply, /neutrálnu kombináciu/u);
  assert.equal(calls.weather.at(-1)[0], "Manchester");
  assert.match(calls.selections.at(-1).requestedConstraints.join(" "), /bez výrazných klubových znakov/u);
});

test("a wedding color preference is not a dress code and the real code survives the next turn", async () => {
  const {send, calls} = conversation({activity: "wedding"});
  assert.match((await send("Čo si mám obliecť na svadbu?")).reply, /pozvánke.*dress code/u);
  const pref = await send("Páči sa mi tmavomodrá.");
  assert.match(pref.reply, /preferenciu/u);
  assert.match(pref.reply, /Na pozvánke/u);
  assert.equal(calls.selections.length, 0);
  const final = await send("Dress code je cocktail.");
  assert.equal(final.action, "generate_outfit");
  const intent = calls.selections.at(-1).intentSummary;
  assert.match(intent, /svadbu/u);
  assert.match(intent, /tmavomodrá/u);
  assert.match(intent, /cocktail/u);
  assert.equal(calls.weather.length, 0);
});

test("mandatory wedding color is not silently broken when the wardrobe cannot cover it", async () => {
  const {send, calls} = conversation({activity: "wedding"});
  const out = await send("Čo si mám obliecť na svadbu? Na pozvánke je dress code: všetci musíme mať béžové.");
  assert.equal(out.action, "chat");
  assert.match(out.reply, /predpísaná farba: béžová/u);
  assert.match(out.reply, /celý outfit podľa zadania nezostavím/u);
  assert.equal(calls.selections.length, 0);
});

test("job interview and a themed party ask one material question, not weather", async () => {
  for (const [message, response, expected, reason] of [
    ["Čo si mám obliecť na pohovor?", "Je to formálny pohovor v banke.", /formálne/u, /banke/u],
    ["Čo si mám obliecť na tematický večierok?", "Téma je retro, nechcem kostým.", /téma večierka/u, /retro/u],
  ]) {
    const {send, calls} = conversation();
    assert.match((await send(message)).reply, expected);
    assert.equal((await send(response)).action, "generate_outfit");
    assert.equal(calls.weather.length, 0);
    assert.match(calls.selections.at(-1).intentSummary, reason);
  }
});

test("optional fan context never treats a list of opponents as allegiance", async () => {
  const {send} = conversation({activity:"sports_match"});
  const out = await send("Čo si mám obliecť na zápas Manchester United proti Chelsea?");
  assert.match(out.reply, /Komu fandíš/u);
});
test("black tie means a smoking, not that every garment must be black", async () => {
  const {mandatoryEventColorV2} = require("./stylist_occasion_intent_v2");
  assert.equal(mandatoryEventColorV2("Svadba. Dress code je black tie."), null);
  const {send} = conversation();
  const result = await send("Čo si mám obliecť na svadbu? Na pozvánke je black tie.");
  assert.match(result.reply, /black tie.*neviem potvrdiť smoking/u);
  assert.match(result.reply, /bielu smokingovú košeľu, čierneho motýlika a čierne spoločenské topánky/u);
  assert.match(result.reply, /požičanie/u);
  assert.equal(result.quickReplyMode, "none");
  assert.notEqual(result.action, "generate_outfit");
});

test("mandatory evening attire explains what is missing and offers an exact opt-in shopping preview", async () => {
  const {send, state, calls} = conversation({shoppingEnabled: true});
  const reply = await send("Čo si mám obliecť na svadbu? Na pozvánke je black tie.");
  assert.equal(reply.action, "chat");
  assert.equal(reply.quickReplyMode, "yes_no");
  assert.deepEqual(reply.displayItemIds, []);
  assert.match(reply.quickReplyPrompt, /Konkrétne ponuky zatiaľ neviem overiť/u);
  assert.equal((await state()).conversationMemory.pendingAction.detailKey, "black_tie");
  const consent = await send("Áno, skús to pozrieť.");
  assert.match(consent.reply, /smoking.*motýlika.*žiadny obchod som neprehľadal/u);
  assert.equal((await state()).conversationMemory.pendingAction, null);
  assert.equal(calls.selections.length, 0);
});

test("the dress offer respects a No button and white tie is not explained as black tie", async () => {
  const {send, state} = conversation({shoppingEnabled: true});
  const reply = await send("Čo si mám obliecť na gala večierok? Na pozvánke je white tie.");
  assert.match(reply.reply, /frak.*bielu vestu, bieleho motýlika/u);
  assert.equal(reply.quickReplyMode, "yes_no");
  const reject = await send("Nie", gps, "partner_preview_no");
  assert.match(reject.reply, /nič nehľadám/u);
  assert.equal((await state()).conversationMemory.pendingAction, null);
});

test("black tie optional does not require the user to buy or rent a smoking", async () => {
  const {send, calls} = conversation({shoppingEnabled: true});
  const reply = await send("Čo si mám obliecť na svadbu? Dress code je black tie optional.");
  assert.equal(reply.action, "generate_outfit");
  assert.equal(reply.quickReplyMode, "none");
  assert.equal(calls.selections.length, 1);
});
test("wet grass opens the outdoor-history lane, pavement does not, after one surface question", async () => {
  for (const [surface, needsHistory] of [["Na tráve.", true], ["Na vydláždenom námestí.", false]]) {
    const {send, calls} = conversation({activity: "festival"});
    const q = await send("Zajtra o 15:00 idem na festival vonku v Bratislave. Čo si mám obliecť?");
    assert.match(q.reply, /tráve.*spevnenom povrchu/u);
    const out = await send(surface);
    assert.equal(out.action, "generate_outfit", JSON.stringify(out));
    assert.deepEqual(calls.weather.at(-1), ["Bratislava", "2026-07-14", "afternoon", needsHistory]);
  }
});
test("spectator or wedding guest is not an answer to which team or dress code", () => {
  const {occasionAnswerV2} = require("./stylist_occasion_intent_v2");
  assert.equal(occasionAnswerV2("team", "Ako divák.").kind, "nonanswer");
  assert.equal(occasionAnswerV2("team", "Na futbal.").kind, "nonanswer");
  assert.equal(occasionAnswerV2("team", "Liverpool.").kind, "answer");
  assert.equal(occasionAnswerV2("dress", "Som hosť.").kind, "nonanswer");
  assert.equal(occasionAnswerV2("dress", "Som hosť a dress code je cocktail.").kind, "answer");
});
test("do not ask the surface again when the initial festival message already says paved square", async () => {
  const {send, calls} = conversation({activity: "festival"});
  const result = await send("Zajtra o 15:00 idem na festival na vydláždenom námestí vonku v Bratislave. Včera pršalo. Čo si mám obliecť?");
  assert.equal(result.action, "generate_outfit", JSON.stringify(result));
  assert.equal(calls.weather.at(-1)[3], false);
});
test("complete paved festival on a fresh chat bypasses planning but still resolves weather and runs review", async () => {
  const {send, calls} = conversation({activity: "festival"});
  const result = await send("Zajtra o 15:00 idem na festival na vydláždenom námestí vonku v Bratislave. Včera tam pršalo. Čo si mám obliecť?");
  assert.equal(result.action, "generate_outfit", JSON.stringify(result));
  assert.equal(calls.plans, 0);
  assert.equal(calls.weather.at(-1)[0], "Bratislava");
  assert.equal(calls.weather.at(-1)[3], false);
  assert.equal(calls.judges, 1);
});

test("incomplete or constrained festivals keep normal planning", async () => {
  for (const prompt of [
    "Zajtra idem na festival na vydláždenom námestí v Bratislave. Čo si mám obliecť?",
    "Zajtra o 15:00 idem na festival na tráve v Bratislave. Čo si mám obliecť?",
    "Zajtra o 15:00 idem na festival na asfalt v Bratislave. Chcem len čierne. Čo si mám obliecť?",
  ]) {
    const {send, calls} = conversation({activity: "festival"});
    await send(prompt);
    assert.ok(calls.plans >= 1, prompt);
  }
});
test("the verified festival fast path canonicalizes the explicit Slovak city instead of a similarly named venue", () => {
  const {semanticLocationQueryCandidatesV2} = require("./guarded_location_resolver_v2");
  assert.equal(semanticLocationQueryCandidatesV2("Bratislave")[0], "Bratislava");
  assert.ok(!semanticLocationQueryCandidatesV2("Bratislave").includes("Univerzita Komenského v Bratislave"));
});
test("fuzzy facility match must not enter the no-planner festival path", async () => {
  const {send, calls} = conversation({activity: "festival", fuzzyFestivalPlace: true});
  await send("Zajtra o 15:00 idem na festival na vydláždenom námestí vonku v Bratislave. Čo si mám obliecť?");
  assert.ok(calls.plans >= 1);
});


test("explicit city and verified club cue complete outfit without redundant country question", async () => {
  const {send, calls} = conversation({activity: "sports_match", contextualCue: "Chelsea", contextualProof: true});
  const out = await send("Co si mam zajtra o 15:00 miestneho casu obliect na futbal v Londyne na Chelsea?");
  assert.notEqual(out.action, "clarify", JSON.stringify(out));
  assert.equal(calls.contextual.length, 1);
  assert.equal(calls.weather.at(-1)[0], "London");
  assert.equal(calls.selections.length, 1);
  assert.equal(calls.judges, 1);
});

test("unverified contextual cue retains the useful location question", async () => {
  const {send, calls} = conversation({activity: "sports_match", contextualCue: "Chelsea"});
  const out = await send("Co si mam zajtra o 15:00 miestneho casu obliect na futbal v Londyne na Chelsea?");
  assert.equal(out.action, "clarify");
  assert.equal(calls.contextual.length, 1);
  assert.equal(calls.weather.length, 0);
  assert.equal(calls.selections.length, 0);
});

test("explicit destination preflight does not discard independent confirmed contextual cue", async () => {
  const {send, calls} = conversation({activity: "concert", ask: false, contextualCue: "Chelsea", contextualProof: true});
  const out = await send("Zajtra o 15:00 idem do London na koncert Chelsea vonku na vydláždenom námestí, čo si mám obliecť?");
  assert.notEqual(out.action, "clarify", JSON.stringify(out));
  assert.equal(calls.contextual.length, 1);
  assert.equal(calls.weather.at(-1)[0], "London");
  assert.equal(calls.selections.length, 1);
  assert.equal(calls.judges, 1);
});

test("natural city inflection does not cause a duplicate forecast preamble", () => {
  const {recommendationMentionsCityV2} = require("./stylist_outing_context_v2");
  assert.equal(recommendationMentionsCityV2("V Bratislave bude 6,5 °C.", "Bratislava"), true);
  assert.equal(recommendationMentionsCityV2("V Martine bude chladno.", "Martin"), true);
  assert.equal(recommendationMentionsCityV2("V Banskej Bystrici bude pršať.", "Banská Bystrica"), true);
  assert.equal(recommendationMentionsCityV2("V okolí Žiliny bude chladno.", "Bratislava"), false);
  assert.equal(recommendationMentionsCityV2("V Bystrici bude chladno.", "Banská Bystrica"), false);
});


test("the fast event question never guesses complex, uncertain or edited intent", () => {
  const {explicitEventVenueQuestionPlanV2} = require("./stylist_outing_context_v2");
  const plan = (latestUserInput, overrides = {}) => explicitEventVenueQuestionPlanV2({request: {latestUserInput},
    pristine: true, parsedDate: {dateKey: "2026-12-23"}, providedClock: {startMinute: 960}, ...overrides});
  for(const sentence of ["Zajtra o 16:00 idem na koncert v Bratislave, co si mam obliect bez potlace?",
    "Dnes o 10:30 pojdem na festival v Žiline, čo si mám obliecť?",
    "Pozajtra o 19:00 idem na hudobné podujatie v Martine, potrebujem outfit."]) assert.ok(plan(sentence), sentence);
  const simple = "Zajtra o 16:00 idem na koncert v Bratislave, co si mam obliect bez potlace?";
  for(const sentence of [simple + " Ale stále neviem, či tam pôjdem.", simple.replace("Bratislave", "Bratislave alebo Viedni"),
    simple.replace("bez potlace", "bez potlace a len cierne"), simple.replace("koncert", "futbal"),
    simple.replace("koncert", "koncert vonku"), simple.replace("co si mam obliect", "potrebujem outfit"),
    "Zajtra idem na koncert v Bratislave, čo si mám obliecť?", "Čo si mám obliecť na koncert?"]) assert.equal(plan(sentence), null, sentence);
  assert.equal(plan(simple, {pristine: false}), null);
  assert.equal(plan(simple, {request: {latestUserInput: simple, referencedWardrobeItemIds: ["id"]}}), null);
  assert.equal(plan(simple, {request: {latestUserInput: simple, referenceItems: [{id: "photo"}]}}), null);
});


test("a concrete scheduled visit gets destination weather even when the planner omitted transit", async () => {
  for (const [activity, message, city = "Bratislava"] of [
    ["family_celebration", "Dnes o 18:00 idem na rodinnu oslavu do restauracie v Martine. Nie je predpisany dress code.", "Martin"],
    ["museum_visit", "Zajtra o 14:30 idem na vystavu do muzea v Bratislave."],
    ["appointment", "Zajtra o 10:00 idem na stretnutie s klientom v Bratislave."],
    ["community_event", "Dnes o 18:00 idem na prednasku v Bratislave."],
  ]) {
    const {send, calls, state} = conversation({activity, ask: false, plannedWeather: false, plannedEnvironment: "indoor"});
    const result = await send(message);
    assert.equal(result.action, "generate_outfit", JSON.stringify(result));
    assert.equal(calls.weather.length, 1, message);
    assert.equal(calls.weather[0][0], city, message);
    assert.equal(calls.weather[0][3], false, message);
    assert.equal(calls.weather[0][2], /18:00/.test(message) ? "evening" : /14:30/.test(message) ? "afternoon" : "morning");
    assert.equal((await state()).context.environment, "indoor");
    assert.equal(calls.selections.at(-1).context.groundingRequirements.weatherRequired, true);
    assert.equal(calls.judges, 1);
  }
});

test("scheduled visit guard respects explicit no-transit instruction and general style advice", async () => {
  for (const message of [
    "Dnes o 18:00 idem na rodinnu oslavu do restauracie v Bratislave. Cestu neries.",
    "Co sa hodi na rodinnu oslavu v restauracii?",
    "Keby som zajtra o 18:00 isiel do restauracie v Bratislave, co je smart casual?",
  ]) {
    const {send, calls} = conversation({activity: "family_celebration", ask: false, plannedWeather: false, plannedEnvironment: "indoor"});
    await send(message);
    assert.equal(calls.weather.length, 0, message);
  }
});


test("an unresolved named scheduled destination never becomes the phone GPS city", async () => {
  const {send, calls} = conversation({activity: "family_celebration", ask: false, plannedWeather: false, plannedEnvironment: "indoor"});
  const result = await send("Dnes o 18:00 idem na rodinnu oslavu v Rakusku.");
  assert.equal(calls.weather.length, 0);
  assert.equal(result.action, "clarify");
  assert.equal(calls.selections.length, 0);
});


test("scheduled visit uses nearby verified GPS only as a disambiguation hint and retains the actual occasion on country follow-up", async () => {
  const message = "Dnes o 18:00 idem na rodinnu oslavu do restauracie v Martine. Nie je predpisany dress code.";
  const config = {activity:"family_celebration", ask:false, plannedWeather:false, plannedEnvironment:"indoor", ambiguousMartin:true};
  const local = conversation(config);
  const first = await local.send(message);
  assert.equal(first.action, "generate_outfit", JSON.stringify(first));
  assert.equal(local.calls.weather[0][0], "Martin");
  assert.match(local.calls.selections.at(-1).intentSummary, /rodinnu oslavu do restauracie/);
  const lowercase = conversation({...config, device:{...gps, userGpsLocation:"Martin"}});
  const lower = await lowercase.send(message.replace("Martine", "martine"));
  assert.equal(lower.action,"generate_outfit",JSON.stringify(lower));
  assert.equal(lowercase.calls.weather[0][0],"Martin");
  const remote = conversation({...config, device:{}});
  const question = await remote.send(message);
  assert.equal(question.action, "clarify");
  assert.match(question.reply, /Martin/);
  assert.equal(remote.calls.weather.length, 0);
  assert.match((await remote.state()).conversationMemory.outfitBrief.summary, /rodinnu oslavu do restauracie/);
  const done = await remote.send("Na Slovensku.");
  assert.equal(done.action, "generate_outfit", JSON.stringify(done));
  assert.deepEqual(remote.calls.weather, [["Martin","2026-07-13","evening",false]]);
  assert.match(remote.calls.selections.at(-1).intentSummary, /rodinnu oslavu do restauracie/);
  assert.match(remote.calls.selections.at(-1).intentSummary, /Nie je predpisany dress code/);
  assert.equal(remote.calls.plans, 1);
  assert.equal(remote.calls.judges, 1);
});

test("obvious incomplete event request asks location and time without an AI planner and remembers the event", async () => {
  for(const [activity,message] of [["concert","Zajtra idem na koncert, co si mam obliect?"],["festival","Idem zajtra na festival. Potrebujem outfit."],["family_celebration","Zajtra idem na oslavu narodenin, co si mam obliect?"]]) {
    const {send,state,calls}=conversation({activity,fastEventQuestions:true});
    const question=await send(message);
    assert.equal(question.action,"clarify");
    assert.match(question.reply,/meste.*koľkej/iu);
    assert.equal(calls.plans,0);
    assert.equal(calls.judges,0);
    assert.equal(calls.weather.length,0);
    assert.equal((await state()).context.activity.id,activity);
    assert.equal((await state()).context.date.dateKey,"2026-07-14");
    const answer=await send("V Bratislave, o 19:00, v hale.");
    assert.equal(answer.action,"generate_outfit",JSON.stringify(answer));
    assert.equal((await state()).context.environment,"indoor");
    assert.equal(calls.weather.at(-1)[0],"Bratislava");
    assert.equal(calls.judges,1);
  }
});

test("event clarification shortcut declines ambiguous, constrained and contextual prompts", () => {
  const {simpleEventMissingDetailsPlanV2}=require("./stylist_outing_context_v2");
  for(const message of ["Zajtra idem na koncert v Bratislave, co si mam obliect?","Zajtra idem na koncert, co si mam obliect bez loga?","Mozno idem na koncert, co si mam obliect?","Zajtra idem na festival, co si mam obliect na trave?"]){
    assert.equal(simpleEventMissingDetailsPlanV2({request:{latestUserInput:message},pristine:true}),null);
  }
  assert.equal(simpleEventMissingDetailsPlanV2({request:{latestUserInput:"Zajtra idem na koncert, co si mam obliect?"},pristine:false}),null);
});
test("team plus time answer resolves a Manchester abbreviation without asking the team again", async () => {
  const {occasionAnswerV2}=require("./stylist_occasion_intent_v2");
  const prior="Zajtra idem na futbal do Manchestru, co si mam obliect?";
  assert.deepEqual(occasionAnswerV2("team","United, zapas zacina o 18:00.",prior),{kind:"answer",detail:"Fandím tímu Manchester United. zapas zacina o 18:00."});
  assert.match(occasionAnswerV2("team","City, o 14:30.",prior).detail,/Manchester City.*14:30/iu);
  assert.match(occasionAnswerV2("team","Slavia, zapas zacina o 17:00.","Idem na futbal do Prahy.").detail,/Slavia.*17:00/iu);
  assert.equal(occasionAnswerV2("team","United vs City",prior).kind,"nonanswer");
  assert.equal(occasionAnswerV2("team","United, o 18:00.","Idem na futbal do Londyna.").kind,"nonanswer");
});
test("mixed club/time answer preserves event city, date, and typed team through the complete outfit flow", async () => {
  const {send,calls,state}=conversation({activity:"sports_match"});
  const opening=await send("Zajtra idem na futbal do Manchesteru v Anglicku. Co si mam obliect?");
  assert.match(opening.reply,/fandíš/iu);
  const answer=await send("United, zapas zacina o 18:00.");
  assert.equal(answer.action,"generate_outfit",JSON.stringify(answer));
  assert.equal(calls.weather.at(-1)[0],"Manchester");
  assert.equal((await state()).context.date.dateKey,"2026-07-14");
  assert.equal((await state()).context.timeWindow.startMinute,1080);
  assert.match(calls.selections.at(-1).intentSummary,/Manchester United/u);
  assert.equal(calls.judges,1);
});
test("uncertainty about event logistics does not answer or erase the club preference",()=>{
 const {occasionAnswerV2}=require("./stylist_occasion_intent_v2");
 const prior="Idem na futbal do Manchestru.";
 assert.match(occasionAnswerV2("team","United, neviem o kolkej.",prior).detail,/Manchester United.*neviem o kolkej/iu);
 assert.match(occasionAnswerV2("team","Neviem o kolkej, fandim Chelsea.",prior).detail,/fandim Chelsea/iu);
 const neutral=occasionAnswerV2("team","Neviem, zapas zacina o 18:00.",prior);
 assert.match(neutral.detail,/neutrálny.*18:00/iu);
});
for(const city of ['Manchestru','mencestru','menčestru'])test('unqualified Slovak Manchester case/typo '+city+' and mixed United/time answer preserve the explicitly named match city',async()=>{
 const {send,calls,state}=conversation({activity:'sports_match',guardedTeamLocation:true});
 const opening=await send('Zajtra idem na futbal do '+city+', co si mam obliect?');assert.match(opening.reply,/fandíš/iu);
 const answer=await send('United, zapas zacina o 18:00.');assert.equal(answer.action,'generate_outfit',JSON.stringify(answer));
 assert.match(calls.weather.at(-1)[0],/^Manchester/u);assert.equal((await state()).context.timeWindow.startMinute,1080);
 assert.deepEqual(calls.provider,[{name:'Manchester',country:'GB'}]);
 assert.equal((await state()).context.eventLocation.countryCode,'GB');assert.equal(calls.judges,1);
 assert.match(calls.selections.at(-1).intentSummary,/Manchester United/u);
});

test('near spelling without club evidence asks specific location and does not choose a namesake',async()=>{
 const {send,calls,state}=conversation({activity:'sports_match',guardedTeamLocation:true});
 const opening=await send('Zajtra idem na futbal do mencestru, co si mam obliect?');assert.equal(opening.action,'clarify');
 const answer=await send('Neutrálne, zápas začína o 18:00.');assert.equal(answer.action,'clarify');assert.match(answer.reply,/Myslíš mesto Manchester.*Spojené kráľovstvo/iu);
 assert.equal(calls.selections.length,0);assert.equal(calls.weather.length,0);
 const pending=await state();assert.equal(pending.context.eventLocation.granularity,'ambiguous');
 assert.equal(pending.context.timeWindow.startMinute,1080);assert.equal(pending.conversationMemory.pendingQuestion.field,'eventLocation');
 assert.doesNotMatch(JSON.stringify(pending.conversationMemory.occasionStyleV2),/Manchester United|Manchester City/iu);
});


test("ordinary indoor venue answer resolves environment, not the same question again",async()=>{
 const {send,state,calls}=conversation({activity:"family_celebration",fastEventQuestions:true});
 const first=await send("Zajtra idem na oslavu narodenin, co si mam obliect?");assert.equal(first.action,"clarify");
 const city=await send("V Bratislave.");assert.equal(city.action,"clarify");assert.match(city.reply,/vonku|vn[u\u00fa]tri/iu);
 const venue=await send("V restauracii.");assert.equal(venue.action,"clarify");assert.doesNotMatch(venue.reply,/vonku|vn[u\u00fa]tri/iu);assert.equal((await state()).context.environment,"indoor");assert.equal(calls.weather.length,0);
 const done=await send("O 18:00.");assert.equal(done.action,"generate_outfit",JSON.stringify(done));assert.deepEqual(calls.weather.at(-1),["Bratislava","2026-07-14","evening",false]);
 const {venueFactsV2}=require("./stylist_outing_context_v2");assert.equal(venueFactsV2("V restauracii na terase.").environment,"outdoor");assert.equal(venueFactsV2("V muzeu.").environment,"indoor");assert.equal(venueFactsV2("Neviem ci v restauracii."),null);
});

test("wardrobe inventory follow-up is read-only after outfit, never reopens destination or reruns AI", async () => {
  const {send,calls,state}=conversation({activity:"walk"});
  await send("Idem na prechádzku po meste, čo na seba?");
  const initial=await send("zajtra poobede");
  assert.equal(initial.action,"generate_outfit");
  const before=await state();
  const counted={plans:calls.plans,weather:calls.weather.length,selection:calls.selections.length,geo:calls.geo.length,judges:calls.judges};
  const negative=await send("Mám vlastne v šatníku aj nejaké plavky?");
  assert.equal(negative.action,"chat");
  assert.match(negative.reply,/nenašiel žiadny kúsok/u);
  const positive=await send("Mám v šatníku nejaké tričká?");
  assert.equal(positive.action,"show_items");
  assert.deepEqual(positive.displayItems.map(i=>i.id),["tee"]);
  assert.deepEqual((await state()).currentOutfit,before.currentOutfit);
  assert.deepEqual((await state()).context,before.context);
  assert.deepEqual({plans:calls.plans,weather:calls.weather.length,selection:calls.selections.length,geo:calls.geo.length,judges:calls.judges},counted);
});

test("broad range mentioned before clarification scopes the subsequent place and prevents wrong-country outfit", async()=>{
 const {send,calls,state}=conversation({device:{},activity:"wellness",rangeFixture:true});
 const first=await send("V sobotu idem na wellness do Tatier, čo na seba?");
 assert.equal(first.action,"clarify");
 const initial=await state();
 const field=initial.conversationMemory.pendingQuestion.field;
 assert.ok(["destination","eventLocation"].includes(field));
 assert.equal(initial.context[field]?.providerId,"local-range:tatras");
 const later=await send("Jasná o 14:00");
 assert.equal(later.action,"clarify");
 assert.equal(calls.selections.length,0);
 assert.equal(calls.weather.length,0);
 assert.equal(calls.rangeScopes.at(-1)?.providerId,"local-range:tatras");
 assert.equal((await state()).context[field]?.providerId,"local-range:tatras");
});

test("verified in-range resort finishes wellness conversation and uses correct event weather",async()=>{
 const {send,calls,state}=conversation({device:{},activity:"wellness",rangeFixture:"correct"});
 await send("V sobotu idem na wellness do Tatier, čo na seba?");
 const result=await send("Jasná o 14:00");
 assert.equal(result.action,"generate_outfit");
 const after=await state();
 assert.equal(after.context.destination?.countryCode,"SK");
 assert.match(after.context.destination?.label,/Demänovská Dolina/u);
 assert.equal(calls.weather.length,1);
 assert.match(calls.weather[0][0],/Demänovská Dolina/u);
});

test("funeral in USA: Malibu and date with bare hour finish without asking again",async()=>{
 const {send,calls,state}=conversation({device:{},activity:"funeral"});
 const initial=await send("Idem na pohreb, čo si mám obliecť?");
 assert.equal(initial.action,"clarify");
 const country=await send("V USA.");
 assert.equal(country.action,"clarify");
 assert.equal(calls.weather.length,0);
 const city=await send("V Malibu.");
 assert.equal(city.action,"clarify");
 const final=await send("V sobotu o 14.");
 assert.equal(final.action,"generate_outfit",JSON.stringify({final,city,country,calls}));
 const after=await state();
 assert.equal(after.context.timeWindow.startMinute,840);
 assert.equal(after.context.timeWindow.endMinute,840);
 assert.match(after.context.eventLocation?.label||after.context.destination?.label,/Malibu/u);
 assert.equal(calls.weather.length,1);
 assert.match(calls.weather[0][0],/Malibu/u);
});
