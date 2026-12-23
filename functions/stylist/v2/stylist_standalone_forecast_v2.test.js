"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {standaloneForecastRequestV2, standaloneForecastDecisionV2} =
  require("./stylist_standalone_forecast_v2");

const todayDateKey = "2026-12-23";
const now = Date.parse("2026-12-23T09:00:00Z");
const gps = {source: "device_gps", observedAt: "2026-12-23T08:55:00Z",
  providerId: "gps:49.07,18.92", label: "Martin", lat: 49.07, lng: 18.92};
const latestUserInput = "Aké hlásia počasie na zajtra ráno?";
const forecast = {snapshot: {minTempC: -5.3, maxTempC: -2.0, willSnow: true,
  precipitationProbabilityMax: 70, maxWindGustKph: 36}};

test("standalone Slovak tomorrow-morning question uses fresh GPS and matching window", async () => {
  const calls = [];
  const decision = await standaloneForecastDecisionV2({latestUserInput, todayDateKey, now,
    currentLocationObservation: gps,
    locationResolver: {resolve() { assert.fail("GPS should not be geocoded"); }},
    weatherTool: {async getForecast(input) { calls.push(input); return forecast; }},
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].location, gps);
  assert.equal(calls[0].date.dateKey, "2026-12-24");
  assert.equal(calls[0].timeWindow.key, "morning");
  assert.equal(decision.action, "chat");
  assert.deepEqual(decision.display, {kind: "none", itemIds: []});
  assert.match(decision.assistantText, /Martin, 24\. 12\. ráno: -5 až -2 °C/);
  assert.match(decision.assistantText, /snežiť.+70 %.+36 km\/h/);
});

test("explicit city overrides GPS and an exact hour is retained", async () => {
  const city = {providerId: "city-bratislava", label: "Bratislava", lat: 48.15, lng: 17.11, granularity: "city"};
  const decision = await standaloneForecastDecisionV2({latestUserInput: "Aké bude počasie v Bratislave zajtra o 07:30?",
    todayDateKey, now, currentLocationObservation: gps, locationResolver: {async resolve(place) {
      assert.equal(place, "Bratislave"); return city;
    }}, weatherTool: {async getForecast({location, timeWindow}) {
      assert.equal(location, city);
      assert.equal(timeWindow.startMinute, 450);
      return {snapshot: {minTempC: 5, maxTempC: 5, weatherCode: [2]}};
    }},
  });
  assert.match(decision.assistantText, /Bratislava.+07:30: 5 °C, polooblačno/);
});

test("missing or stale location asks for a city instead of occasion", async () => {
  const decision = await standaloneForecastDecisionV2({latestUserInput, todayDateKey,
    now: now + 60 * 60 * 1000, currentLocationObservation: gps,
    weatherTool: {getForecast() { assert.fail("no location"); }},
  });
  assert.match(decision.assistantText, /Pre ktoré mesto/);
  assert.doesNotMatch(decision.assistantText, /príležitos/i);
  assert.deepEqual(decision.forecastPendingV2, {
    kind: "forecast_place", date: {dateKey: "2026-12-24"},
    timeWindow: {key: "morning", label: "ráno"},
  });
});

test("immediate place answer preserves the original date and morning window", async () => {
  const prompt = await standaloneForecastDecisionV2({latestUserInput, todayDateKey, now});
  const decision = await standaloneForecastDecisionV2({latestUserInput: "Martin",
    todayDateKey: "2026-12-24", pending: prompt.forecastPendingV2, now,
    currentLocationObservation: {...gps, label: "Žilina"},
    locationResolver: {async resolve(place) {
      assert.equal(place, "Martin"); return {...gps, label: "Martin", granularity: "city"};
    }},
    weatherTool: {async getForecast({date, timeWindow}) {
      assert.equal(date.dateKey, "2026-12-24");
      assert.equal(timeWindow.key, "morning");
      return forecast;
    }},
  });
  assert.equal(decision.forecastPendingV2, undefined);
  assert.match(decision.assistantText, /Martin, 24\. 12\. ráno/);
  for (const answer of ["Čo si mám dať?", "neviem", "Ďakujem", "Zajtra", "Idem na huby"]) {
    assert.equal(await standaloneForecastDecisionV2({latestUserInput: answer,
      todayDateKey, pending: prompt.forecastPendingV2, now}), null, answer);
  }
});

test("do not fabricate provider data or route mixed outfit questions as weather-only", async () => {
  const decision = await standaloneForecastDecisionV2({latestUserInput, todayDateKey, now,
    currentLocationObservation: gps, weatherTool: {async getForecast() { throw new Error("offline"); }},
  });
  assert.match(decision.assistantText, /nepodarilo načítať/);
  assert.doesNotMatch(decision.assistantText, /°C/);
  for (const text of [
    "Čo si mám obliecť na zajtra ráno podľa počasia?",
    "Aké bude počasie a čo mám na seba?",
    "Prečo sa pýtaš na počasie?",
    "Chcem ísť do divadla.",
  ]) assert.equal(standaloneForecastRequestV2(text, todayDateKey), null, text);
});
