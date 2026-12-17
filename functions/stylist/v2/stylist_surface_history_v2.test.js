"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createOpenMeteoWeatherToolV2} = require("./open_meteo_ports_v2");
const {createEmptySessionStateV2} = require("./stylist_session_state_v2");
const {executeRequestedToolsV2} = require("./stylist_one_brain_engine_v2");
const {createStylistSelectionPipelineV2} = require("./stylist_selection_pipeline_v2");
const {outdoorRecommendationV2} = require("./stylist_outfit_compromise_v2");

async function run({activity = "festival", surface = "grass", environment = "outdoor",
  rain = [4, 6, 7, 5], snow = 0, missing = false, noShoes = false, noAlternative = false} = {}) {
  const state = structuredClone(createEmptySessionStateV2("event"));
  Object.assign(state.context, {activity: {id: activity}, environment, date: {dateKey: "2026-07-14"},
    terrain: {surface, difficulty: null, condition: null}, timeWindow: {key: "afternoon"},
    eventLocation: {providerId: "e", label: "Žilina", granularity: "locality", lat: 49.2, lng: 18.7}});
  const calls = [];
  const weatherTool = createOpenMeteoWeatherToolV2({
    clock: () => Date.parse("2026-07-09T08:00:00Z"), fetchImpl: async (url) => {
    const p = new URL(url).searchParams;
    calls.push(p.get("start_date"));
    const start = Date.parse(p.get("start_date"));
    const end = Date.parse(p.get("end_date"));
    const time = Array.from({length: 24 + (end - start) / 3600000}, (_, i) =>
      new Date(start + i * 3600000).toISOString().slice(0, 16));
    const blank = time.map(() => 0);
    const hourly = {time, temperature_2m: time.map(() => 20), weather_code: blank, snow_depth: blank,
      precipitation_probability: blank, rain: [...blank], showers: blank, snowfall: [...blank]};
    for (let i = 0; i < 4; i++) {
      const hour = (i + 1) * 24 - 12;
      if (hour < time.length - 24) hourly.rain[hour] = rain[i];
    }
    hourly.snowfall[4] = snow;
    if (missing === "hour") {
      for (const series of new Set(Object.values(hourly))) series.splice(8, 1);
    } else if (missing) hourly.rain[8] = null;
    return {ok: true, json: async () => ({timezone: "Europe/Bratislava", hourly})};
  }});
  const inventory = [
    {id: "tee", canonicalType: "t_shirt", bodySlots: ["upper_body"]},
    {id: "denim", canonicalType: "pants", bodySlots: ["lower_body"]},
    ...(!noShoes ? [{id: "mesh", name: "Biele sieťované tenisky", canonicalType: "sneakers",
      category: "footwear", bodySlots: ["feet"], colors: ["white"]}] : []),
    ...(!noShoes && !noAlternative ? [{id: "trail", name: "Turistické topánky", canonicalType: "hiking_shoes",
      category: "footwear", bodySlots: ["feet"], safety: {hikingTechnical: true}}] : []),
  ];
  const {workingState, toolResults, wardrobeItems} = await executeRequestedToolsV2({
    state, weatherTool, wardrobeTool: {retrieve: async () => inventory},
    envelope: {requests: [{tool: "wardrobe", scope: "full_relevant"}], statePatch: {}},
  });
  const observed = [];
  const pipeline = createStylistSelectionPipelineV2({logger: {},
    selector: {async select({selection}) {
      observed.push(selection.context);
      const first = selection.candidateItems.find((item) => item.bodySlots.includes("feet"));
      const ids = ["tee", "denim", ...first ? [first.id] : []];
      return {selectedItemIds: ids, selectionReasons: ids.map((itemId) => ({itemId, reason: "Sedí strih."}))};
    }},
    judge: {async judge({selection}) {observed.push(selection.context); return {verdict: "pass"};}},
  });
  const {selection} = await pipeline.resolve({session: workingState, request: {}, toolResults,
    wardrobeItems, action: "generate_outfit"});
  const reply = outdoorRecommendationV2({action: "generate_outfit", state: workingState, wardrobeItems,
    selectedIds: selection.selectedItemIds, rendered: "Tričko sa hodí k rifliam. Nepouži ich na nebez. Určite tam bude blato."});
  assert.equal(observed.length, 2);
  assert.deepEqual(observed[0], observed[1]);
  assert.equal(calls.length, 1);
  return {reply, first: selection.selectedItemIds.at(-1), context: observed[0], start: calls[0]};
}

test("same dry 20 °C, wet grass changes the shortlist before selection, including days three and four", async () => {
  const dry = await run({rain: [0, 0, 0, 0]});
  const wet = await run();
  const earlier = await run({rain: [11, 9, 0, 0]});
  assert.equal(dry.first, "mesh");
  for (const entry of [wet, earlier]) {
    assert.equal(entry.first, "trail");
    assert.equal(entry.start, "2026-07-10");
    assert.equal(entry.context.weather.snapshot.representativeTempC, 20);
    assert.equal(entry.context.weather.snapshot.willRain, false);
    assert.equal(entry.context.terrain.condition, null);
    assert.match(entry.reply, /môže|môžu/iu);
    assert.doesNotMatch(entry.reply, /určite|nebez\.|nepremokav|rukavic/iu);
  }
  assert.deepEqual(wet.context.weather.snapshot.groundHistory,
    {days: 4, rainMm: 22, wetDays: 4, snowfallCm: 0});
  assert.doesNotMatch(dry.reply, /blat|suchý povrch|nebez\./iu);
});

test("no muddy ground bias for indoor, paved, or unspecific settings", async () => {
  for (const setting of [{surface: "paved"}, {environment: "indoor"}, {surface: null, environment: null}]) {
    const entry = await run(setting);
    assert.equal(entry.first, "mesh");
    assert.equal(entry.start, "2026-07-12");
    assert.equal(entry.context.weather.snapshot.groundHistory, undefined);
    assert.doesNotMatch(entry.reply, /blat|nebez\./iu);
  }
});

test("different outdoor activities share terrain evidence without asserting actual cover", async () => {
  for (const activity of ["concert", "field", "camping", "park", "sideline", "trail_running"]) {
    const entry = await run({activity, surface: activity === "trail_running" ? "trail" : "grass"});
    assert.equal(entry.first, "trail", activity);
  }
  const snow = await run({rain: [0, 0, 0, 0], snow: 5});
  assert.match(snow.reply, /sneh|snež/iu);
  assert.doesNotMatch(snow.reply, /určite/iu);
});

test("an incomplete history stays unknown, missing footwear and compromises are named", async () => {
  const gap = await run({missing: true, rain: [0, 0, 0, 0]});
  assert.equal(gap.context.weather.snapshot.groundHistory.rainMm, null);
  assert.match(gap.reply, /neviem|chýb|nemám|neúpln/iu);
  assert.doesNotMatch(gap.reply, /such[ýáé]|určite/iu);
  assert.match((await run({missing: "hour", rain: [0, 0, 0, 0]})).reply, /neviem|chýb|nemám|neúpln/iu);
  assert.match((await run({noAlternative: true})).reply, /kompromis/iu);
  assert.match((await run({noShoes: true})).reply, /obuv.*chýba|chýba.*obuv/iu);
});
