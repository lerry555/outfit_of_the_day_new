"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createOpenMeteoLocationResolverV2, createOpenMeteoWeatherToolV2} = require("./open_meteo_ports_v2");
const {createGuardedOpenMeteoLocationResolverV2} = require("./guarded_location_resolver_v2");
const never = () => new Promise(() => {});
const melbourne = {osm_type: "node", osm_id: 48, class: "place", type: "city",
  display_name: "Melbourne, Victoria, Australia", lat: "-37.81", lon: "144.96",
  address: {city: "Melbourne", country_code: "au", state: "Victoria"}};
const reply = (data) => ({ok: true, json: async () => data});
const forecastTarget = {location: {providerId: "test", lat: 49, lng: 18},
  date: {dateKey: "2026-12-21"}, timeWindow: {key: "day"}};

test("production geocoder aborts stalled primary response body, then accepts country-scoped alternate", async () => {
  let primary;
  const calls = [];
  const resolver = createGuardedOpenMeteoLocationResolverV2({providerTimeoutMs: 20, lookupBudgetMs: 1200,
    fetchImpl: async (target, {signal}) => {
      const url = new URL(target);
      calls.push(url);
      if (url.hostname === "geocoding-api.open-meteo.com") {
        primary = signal;
        return {ok: true, json: never};
      }
      return reply([melbourne]);
    }});
  const result = await resolver.resolve("__ootd_country__:AU|Melbourne");
  assert.equal(primary.aborted, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].searchParams.get("countrycodes"), "au");
  assert.equal(result.countryCode, "AU");
});

test("production geocoder does not treat an alternate outside the requested country as a match", async () => {
  const calls = [];
  const resolver = createGuardedOpenMeteoLocationResolverV2({providerTimeoutMs: 20, lookupBudgetMs: 1200,
    fetchImpl: async (target, {signal}) => {
      calls.push(new URL(target).hostname);
      assert.ok(signal instanceof AbortSignal);
      if (calls.at(-1) === "geocoding-api.open-meteo.com") return {ok: false, status: 503};
      return reply([{...melbourne, address: {...melbourne.address, country_code: "us"}}]);
    }});
  assert.equal(await resolver.resolve("__ootd_country__:AU|Melbourne"), null);
  assert.ok(calls.includes("nominatim.openstreetmap.org"));
});

test("geocoder exhausts its lookup budget instead of waiting indefinitely across aliases", async () => {
  for (const create of [createGuardedOpenMeteoLocationResolverV2, createOpenMeteoLocationResolverV2]) {
    const signals = [];
    const resolver = create({lookupBudgetMs: 25, providerTimeoutMs: 100,
      fetchImpl: (_target, {signal}) => { signals.push(signal); return never(); }});
    assert.equal(await resolver.resolve("Pri Martine"), null);
    assert.ok(signals.length > 0);
    assert.ok(signals.every((signal) => signal.aborted));
  }
});

test("forecast aborts stalled headers or body and rejects instead of fabricating conditions", async () => {
  for (const fetchResponse of [never, async () => ({ok: true, json: never})]) {
    let requestSignal;
    const weather = createOpenMeteoWeatherToolV2({forecastTimeoutMs: 15,
      fetchImpl: (target, {signal}) => { requestSignal = signal; return fetchResponse(); }});
    await assert.rejects(weather.getForecast(forecastTarget), {code: "stylist_forecast_timeout"});
    assert.equal(requestSignal.aborted, true);
  }
});

