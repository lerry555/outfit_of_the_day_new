"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {createGroundedStylistChatV2Handler} = require("./stylist_production_grounding_guard_v2");
const {createGuardedOpenMeteoLocationResolverV2} = require("./guarded_location_resolver_v2");
const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {createOpenAiStylistLanguageV2} = require("./openai_stylist_language_v2");
const {explicitTerrainHazardsV2} = require("./stylist_outdoor_context_v2");
const {createOpenMeteoWeatherToolV2, localCountryLocationHintV2} = require("./open_meteo_ports_v2");

const clock = () => Date.parse("2026-09-10T16:30:00Z"); // Friday in Melbourne, Thursday in Slovakia
const places = [
  ["Melbourne", "AU", "Victoria", -37.81, 144.96, "Australia/Melbourne"],
  ["Melbourne", "US", "Florida", 28.08, -80.61, "America/New_York"],
  ["Olinda", "BR", "Pernambuco", -8.01, -34.85, "America/Recife"],
  ["Olinda", "AU", "Victoria", -37.86, 145.36, "Australia/Melbourne"],
  ["Martin", "SK", "Žilinský kraj", 49.06, 18.92, "Europe/Bratislava"],
  ["Martin", "US", "Tennessee", 36.34, -88.85, "America/Chicago"],
  ["Springfield", "US", "Illinois", 39.78, -89.65, "America/Chicago"],
  ["Springfield", "US", "Missouri", 37.21, -93.29, "America/Chicago"],
  ["Bratislava", "SK", "Bratislava", 48.15, 17.11, "Europe/Bratislava"],
].map(([name, country_code, admin1, latitude, longitude, timezone], index) =>
  ({id: index + 10, name, country_code, admin1, latitude, longitude, timezone,
    feature_code: "PPL", population: 150000 - index * 10000}));
const clothes = [
  {id: "top", name: "Tričko", category: "tops", bodySlots: ["upper_body"], canonicalType: "t_shirt"},
  {id: "long", name: "Nohavice", category: "bottoms", bodySlots: ["lower_body"], canonicalType: "pants"},
  {id: "pair", name: "Tenisky", category: "footwear", bodySlots: ["feet"], canonicalType: "sneakers"},
];
const wardrobeRequest = {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null};
const forest = "Čo si mám obliecť na huby do lesa?";
const city = "Bude to v lese pri Melbourne v Austrálii.";

function setup({plannedPlace, missingWeather = false, missingHistory = false, unsafe = false,
  hallucination, initialPatch = {}, withTimezone = true, withGps = true} = {}) {
  const repository = createMemoryStylistSessionRepositoryV2({now: clock});
  const calls = {geo: [], rejected: 0, weather: [], wardrobes: 0, selection: [], brains: 0, judgments: 0};
  const json = (body) => ({ok: true, json: async () => body});
  // Record rejections outside the catch-and-fallback boundary. The fake accepts *only*
  // clean locality names. Return wrong-country hits first to exercise hard scoping.
  async function fetchImpl(value) {
    const {hostname, searchParams: p} = new URL(value);
    if (hostname === "geocoding-api.open-meteo.com") {
      const name = p.get("name");
      const hits = places.filter((place) => place.name === name);
      calls.geo.push([name, p.get("countryCode")]);
      if (!hits.length) calls.rejected++;
      return json({results: hits.map((place) => withTimezone ? place : {...place, timezone: undefined})});
    }
    if (hostname !== "api.open-meteo.com") {
      calls.rejected++;
      return json([]);
    }
    const match = places.find((place) => place.latitude === Number(p.get("latitude")) &&
      place.longitude === Number(p.get("longitude")));
    const start = p.get("start_date");
    const end = p.get("end_date");
    calls.weather.push({name: match?.name, region: match?.admin1, start, end, zone: p.get("timezone")});
    if (missingWeather || !match) return {ok: false, status: 503};
    const time = Array.from({length: 24 + (Date.parse(end) - Date.parse(start)) / 3600000}, (_, i) =>
      new Date(Date.parse(start) + i * 3600000).toISOString().slice(0, 16));
    const snowy = match.name === "Martin";
    const blank = () => time.map(() => 0);
    const hourly = {time, temperature_2m: time.map((_, i) => snowy ? -1 : i % 24),
      precipitation_probability: blank(), wind_speed_10m: blank(), weather_code: blank(),
      rain: blank(), showers: blank(), snowfall: blank(), snow_depth: time.map(() => snowy ? 0.06 : 0)};
    if (snowy) hourly.snowfall[time.length - 44] = 4;
    else hourly.rain[time.length - 44] = 12;
    if (missingHistory) {
      hourly.rain[time.length - 62] = null;
      hourly.snowfall[time.length - 52] = null;
      hourly.snow_depth = null;
    }
    return json({timezone: match.timezone, hourly});
  }
  const handler = createGroundedStylistChatV2Handler({
    sessionRepository: repository, db: {}, logger: {}, clock, fetchImpl,
    resolveOpenAISecret: () => {throw new Error("offline only");},
    locationResolver: createGuardedOpenMeteoLocationResolverV2({fetchImpl}),
    weatherTool: createOpenMeteoWeatherToolV2({fetchImpl, clock}),
    shoppingToolFactory: () => ({}),
    wardrobeToolFactory: () => ({
      async retrieve() {calls.wardrobes++; return clothes;},
      async materialize(ids) {return clothes.filter((item) => ids.includes(item.id));},
    }),
    brainFactory: () => ({async brainTurn(input) {
      calls.brains++;
      const pending = input.session.conversationMemory.pendingQuestion;
      if (pending && !plannedPlace) {
        return {kind: "final", pendingReplyDisposition: "answer", statePatch: {},
          result: {action: "chat", assistantText: "Rozumiem.", display: {kind: "none", itemIds: []}}};
      }
      return {kind: "tool_request", selectionAction: "generate_outfit",
        pendingReplyDisposition: pending ? "answer" : "none",
        statePatch: pending ? {} : {context: {...initialPatch, ...(unsafe ? {
          terrain: {surface: "forest_floor", condition: "muddy", difficulty: "steep"},
        } : {})}},
        requests: [wardrobeRequest, ...(pending && plannedPlace ? [
          {tool: "location", query: plannedPlace, targetField: "destination"},
        ] : [])]};
    }}),
    selectorFactory: () => ({async select(context) {
      calls.selection.push(context.selection);
      return {selectedItemIds: clothes.map((item) => item.id),
        selectionReasons: clothes.map(({id}) => ({itemId: id, reason: "Pohodlný strih."})),
        compromises: [], missingWardrobeNeeds: []};
    }}),
    judgeFactory: () => ({async judge() {calls.judgments++; return {verdict: "pass"};}}),
    languageFactory: () => createOpenAiStylistLanguageV2({logger: {},
      executeStructured: async () => ({assistantText: hallucination || "Vrstvu si prispôsob pohybu."})}),
  });
  const uid = "synthetic";
  const chatId = "outdoors";
  const state = async () => (await repository.get({uid, chatId})).state;
  let serial = 0;
  async function send(message) {
    const response = await handler({message, chatId, v2SessionId: chatId, turnId: "turn-" + ++serial,
      clientContext: {todayDateKey: "2026-09-10", tomorrowDateKey: "2026-09-11", timezoneOffsetMinutes: 120,
        ...(withGps ? {userGpsLocation: "Martin", latitude: 49.06, longitude: 18.92} : {})},
      supportsIndependentDisplayItems: true}, {auth: {uid}});
    assert.equal(response.failClosed, false);
    return response;
  }
  async function ask(message, field) {
    const response = await send(message);
    assert.equal(response.action, "clarify");
    assert.equal((await state()).conversationMemory.pendingQuestion?.field, field);
    assert.equal(response.reply.match(/\?/g)?.length, 1);
    assert.equal(response.displayItemIds.length, 0);
    return response;
  }
  return {calls, send, ask, state};
}

test("Slovak locatives of countries ending in -ia retain an ISO scope", () => {
  for (const [label, code] of [["Austrálii", "AU"], ["Australii", "AU"], ["Brazílii", "BR"], ["Indii", "IN"]]) {
    assert.equal(localCountryLocationHintV2(label)?.countryCode, code);
  }
});

for (const [label, plannedPlace] of [["no location tool", null], ["unqualified model query", "Melbourne"],
  ["whole sentence from model", city]]) {
  test("forest, place, day, time through grounded callable with " + label, async () => {
    const {ask, send, calls, state} = setup({plannedPlace});
    await ask(forest, "destination");
    assert.deepEqual(calls.geo, []);
    await ask(city, "date");
    assert.deepEqual(calls.geo, [["Melbourne", "AU"]]);
    assert.equal(calls.rejected, 0);
    await ask("zajtra", "timeWindow");
    assert.equal(calls.weather.length, 0);
    assert.equal(calls.wardrobes, 0);
    const final = await send("14:00–16:00");
    assert.equal(final.action, "generate_outfit");
    assert.equal(calls.selection.length, 1);
    assert.equal(calls.judgments, 1);
    assert.equal(calls.wardrobes, 1);
    assert.deepEqual(calls.weather, [{name: "Melbourne", region: "Victoria",
      start: "2026-09-08", end: "2026-09-12", zone: "auto"}]);
    const context = (await state()).context;
    assert.equal(context.activity.id, "foraging");
    assert.deepEqual(context.weather.snapshot.localHours, [14, 15, 16]);
    assert.equal(context.weather.snapshot.recentRainMm, 12);
    assert.equal(calls.selection[0].context.weather.snapshot.modeledRainPreviousTwoDaysMm, 12);
    assert.match(final.reply, /okol|orientač|oblasť/iu);
    assert.match(final.reply, /mokr|vlhk|blat/iu);
    assert.match(final.reply, /kompromis|na such|len na/iu);
    assert.doesNotMatch(final.reply, /\?|zaručen|určite je|bezpečné do blata/iu);
  });
}

test("missing geocoder timezone uses the forecast's local date before selection", async () => {
  const {ask, send, state, calls} = setup({withTimezone: false});
  await ask(forest, "destination");
  await ask(city, "date");
  await ask("zajtra", "timeWindow");
  const reply = await send("14:00–16:00");
  assert.equal(reply.action, "generate_outfit");
  assert.equal(calls.weather.at(-1).end, "2026-09-12");
  assert.equal((await state()).context.weather.dateKey, "2026-09-12");
  assert.equal(calls.selection.length, 1);
  assert.equal(calls.judgments, 1);
});

test("one complete forest request uses its scoped place without a planner query", async () => {
  const {send, calls, state} = setup();
  const reply = await send("Čo si mám obliecť zajtra na huby do lesa pri Melbourne v Austrálii od 14:00 do 16:00?");
  assert.equal(reply.action, "generate_outfit");
  assert.deepEqual(calls.geo, [["Melbourne", "AU"]]);
  assert.equal(calls.rejected, 0);
  assert.equal(calls.weather[0].end, "2026-09-12");
  assert.deepEqual((await state()).context.weather.snapshot.localHours, [14, 15, 16]);
});

test("evening sledding carries through a later location and date, without asking time again", async () => {
  const {ask, send, calls, state} = setup();
  await ask("Čo si mám obliecť večer na sánky s dcérou?", "destination");
  assert.equal((await state()).context.timeWindow?.key, "evening");
  await ask("Bude to na kopci pri Martine na Slovensku.", "date");
  const reply = await send("zajtra");
  assert.equal(reply.action, "generate_outfit");
  assert.deepEqual(calls.geo, [["Martin", "SK"]]);
  assert.equal(calls.weather[0].end, "2026-09-11");
  assert.deepEqual((await state()).context.weather.snapshot.localHours, [17, 18, 19, 20, 21, 22]);
  assert.equal(calls.selection[0].context.weather.snapshot.modeledSnowfallPreviousTwoDaysCm, 4);
  assert.match(reply.reply, /sneh|snež/iu);
  assert.match(reply.reply, /over|odhad|môže|nemusí/iu);
  assert.doesNotMatch(reply.reply, /určite|zaručen|bezpečn[áé]/iu);
});

test("date and evening stated upfront survive scenario reset, only location is requested", async () => {
  const {ask, send, calls} = setup();
  await ask("Zajtra večer idem s dcérou na sánky, čo si mám obliecť?", "destination");
  const reply = await send("V okolí mesta Martin na Slovensku.");
  assert.equal(reply.action, "generate_outfit");
  assert.equal(calls.weather.length, 1);
  assert.equal(calls.weather[0].end, "2026-09-11");
});

test("place correction during a time question replaces coordinates but keeps day and activity", async () => {
  const {ask, send, calls, state} = setup();
  await ask(forest, "destination");
  await ask(city, "date");
  await ask("zajtra", "timeWindow");
  await ask("Nakoniec to bude v lese pri Olinda, Victoria, Austrália.", "timeWindow");
  assert.deepEqual(calls.geo, [["Melbourne", "AU"], ["Olinda", "AU"]]);
  assert.equal((await state()).context.date.dateKey, "2026-09-12");
  assert.equal(calls.weather.length, 0);
  assert.equal((await send("14:00–16:00")).action, "generate_outfit");
  assert.equal(calls.weather[0].name, "Olinda");
  assert.equal(calls.weather[0].region, "Victoria");
  assert.equal(calls.weather[0].end, "2026-09-12");
  assert.equal(calls.selection[0].context.activity.id, "foraging");
});

test("ambiguous city never grounds a forecast until region is given", async () => {
  const {ask, send, calls} = setup();
  await ask("Čo si obliecť zajtra večer na sánky?", "destination");
  await ask("V okolí Springfield v USA.", "destination");
  assert.equal(calls.weather.length, 0);
  const reply = await send("Springfield, Missouri.");
  assert.deepEqual(calls.geo, [["Springfield", "US"], ["Springfield", "US"]]);
  assert.equal(calls.weather[0].region, "Missouri");
  assert.equal(reply.action, "generate_outfit");
});

test("explicit terrain facts are distinct from negation, hypotheticals and forecast", () => {
  assert.deepEqual(explicitTerrainHazardsV2("Nie je strmý ani blatistý. Možno bude pršať."), {});
  assert.deepEqual(explicitTerrainHazardsV2("Ak bude zľadovatený, nejdeme."), {});
  assert.deepEqual(explicitTerrainHazardsV2("Bez blata, ale chodník je zľadovatený."), {condition: "ice"});
  assert.deepEqual(explicitTerrainHazardsV2("Je to náročný terén."), {difficulty: "technical"});
});

for (const unsafe of [true, false]) {
  test("an explicit dangerous forest never gets a normal sneaker endorsement, planner terrain " + unsafe, async () => {
    const {ask, send, calls, state} = setup({unsafe});
    await ask("Čo si obliecť zajtra večer na huby do strmého blatistého lesa?", "destination");
    const final = await send("Olinda, Victoria, Austrália");
    assert.equal((await state()).context.terrain.difficulty, "steep");
    assert.equal((await state()).context.terrain.condition, "muddy");
    assert.equal(final.action, "show_items");
    assert.equal(final.outfitChanged, false);
    assert.ok(final.displayItemIds.every((id) => clothes.some((item) => item.id === id)));
    assert.match(final.reply, /neodporúčam|nestač|neber/iu);
    assert.equal(calls.selection.length, 0);
  });
}

for (const mode of ["missingWeather", "missingHistory"]) {
  test(mode + " is not proof of dry ground or snow cover", async () => {
    const {ask, send} = setup({[mode]: true,
      hallucination: "Na kopci je určite dosť snehu a tvoje tenisky sú na ľad bezpečné."});
    await ask("Čo si mám obliecť dnes večer na sánky?", "destination");
    const reply = await send("Pri Martine na Slovensku.");
    assert.doesNotMatch(reply.reply, /určite dosť|na ľad bezpečné/iu);
    assert.match(reply.reply, /over|neviem|nemám|chýba/iu);
  });
}

for (const place of ["V Martine", "Pri Martine"]) {
  test("Mushroom picking accepts city or its surroundings without asking for a forest: " + place, async () => {
    const { ask, send, calls } = setup({plannedPlace: null});
    await ask(forest, "destination");
    await ask(place, "date");
    await ask("Zajtra", "timeWindow");
    const result = await send("14:00-16:00");
    assert.equal(result.action, "generate_outfit");
    assert.match(result.resolvedContext.weatherLocationLabel, /^Martin(?:,|$)/);
    assert.deepEqual(calls.geo.map(([name]) => name), ["Martin"]);
    assert.equal(calls.weather[0].name, "Martin");
  });
}

test("country-only follow-up scopes Melbourne without asking for the same city again", async () => {
  const { ask, send, calls } = setup({plannedPlace: null});
  await ask(forest, "destination");
  await ask("Melbourne", "destination");
  assert.equal(calls.weather.length, 0);
  await ask("V Australii", "date");
  await ask("Zajtra", "timeWindow");
  const result = await send("14:00-16:00");
  assert.equal(result.action, "generate_outfit");
  assert.deepEqual(calls.geo, [["Melbourne", null], ["Melbourne", "AU"]]);
  assert.equal(calls.weather[0].name, "Melbourne");
  assert.equal(calls.weather[0].region, "Victoria");
});

test("uncertain country never replaces the city or triggers a forecast", async () => {
  const { ask, calls, state } = setup({plannedPlace: null});
  await ask(forest, "destination");
  await ask("Melbourne", "destination");
  await ask("V Rakusku", "destination");
  assert.equal((await state()).context.destination.label, "Melbourne");
  assert.equal(calls.weather.length, 0);
  assert.equal(calls.wardrobes, 0);
  await ask("V Australii", "date");
});

test("country confirmation completes a trip that already has a date and time", async () => {
  const { ask, send, calls } = setup({plannedPlace: null});
  await ask("Čo si mám obliecť zajtra od 14:00 do 16:00 na huby do lesa?", "destination");
  await ask("Melbourne", "destination");
  const result = await send("V Australii");
  assert.equal(result.action, "generate_outfit");
  assert.equal(calls.weather[0].name, "Melbourne");
  assert.equal(calls.weather[0].region, "Victoria");
});

test("a shared city name without device position still asks instead of assuming", async () => {
  const { ask, calls } = setup({plannedPlace: null, withGps: false});
  await ask(forest, "destination");
  const before = calls.brains;
  await ask("Pri Martine", "destination");
  assert.equal(calls.brains, before);
  assert.deepEqual(calls.geo, [["Martin", null]]);
  assert.equal(calls.weather.length, 0);
  await ask("Na Slovensku", "date");
});

test("a unique exact nearby locality is reused without a second geocoder or planner", async () => {
  const {ask, send, calls, state} = setup({plannedPlace: null, withGps: false});
  await ask("Co si mam zajtra o 08:00 obliect na huby?", "destination");
  const before = calls.brains;
  const result = await send("Pri Bratislave");
  assert.equal(result.action, "generate_outfit");
  assert.equal(calls.brains, before);
  assert.deepEqual(calls.geo, [["Bratislava", null]]);
  assert.equal(calls.weather[0].name, "Bratislava");
  assert.equal((await state()).context.timeWindow.startMinute, 480);
});

test("a same-city country and 8 rano answer are both retained before choosing the outfit", async () => {
  const {ask, send, calls, state} = setup({plannedPlace: null, withGps: false});
  await ask("Co si mam zajtra obliect na huby?", "destination");
  await ask("Pri Martine", "destination");
  const result = await send("Je to Martin na Slovensku, o 8 rano.");
  assert.equal(result.action, "generate_outfit", JSON.stringify(result));
  assert.deepEqual(calls.geo, [["Martin", null], ["Martin", "SK"]]);
  assert.equal(calls.weather[0].name, "Martin");
  assert.equal((await state()).context.timeWindow.startMinute, 480);
});

test("a time-only 8 rano answer stores the clock without a model call or guessing the country", async () => {
  const {ask, send, calls, state} = setup({plannedPlace: null, withGps: false});
  await ask("Co si mam zajtra obliect na huby?", "destination");
  await ask("Pri Martine", "destination");
  const before = calls.brains;
  const result = await send("O 8 rano.");
  assert.equal(result.action, "clarify");
  assert.equal(calls.brains, before);
  assert.equal(calls.weather.length, 0);
  assert.equal((await state()).context.timeWindow.startMinute, 480);
});

test("a time-only answer while an ambiguous city is pending saves the clock without guessing the city", async () => {
  const {ask, send, calls, state} = setup();
  await ask("Chcem outfit zajtra na sanky.", "destination");
  await ask("V okoli Springfield v USA.", "destination");
  const clarify = await send("Zajtra o 17:00");
  assert.equal(clarify.action, "clarify");
  assert.match(clarify.reply, /Springfield/);
  assert.equal((await state()).context.timeWindow.startMinute, 17 * 60);
  assert.equal(calls.weather.length, 0);
  const result = await send("Springfield, Missouri.");
  assert.equal(result.action, "generate_outfit");
  assert.equal(calls.weather[0].region, "Missouri");
});
