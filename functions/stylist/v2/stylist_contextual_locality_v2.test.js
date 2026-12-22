"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const {createGuardedOpenMeteoLocationResolverV2, contextualLocalityEvidenceV2} = require("./guarded_location_resolver_v2");

const hit = (name, city, country_code, state) => ({name, lat: "51.48", lon: "-0.18", address: {city, country_code, state}});
const ambiguous = {granularity: "ambiguous", label: "London", countryCode: null};
const fixture = (hits, geo = {id: 1, name: "London", admin1: "England", country_code: "GB", country: "United Kingdom", feature_code: "PPLC", population: 9000000, latitude: 51.5, longitude: -0.12}) => {
  const calls = [];
  const resolver = createGuardedOpenMeteoLocationResolverV2({async fetchImpl(url) {
    calls.push(new URL(url));
    return {ok: true, async json() {return url.includes("nominatim") ? hits : {results: [geo]};}};
  }});
  return {resolver, calls};
};

test("explicit club plus city must be verified by two providers; same principle for museums", async () => {
  for (const cue of ["Chelsea", "Science Museum"]) {
    const {resolver, calls} = fixture([hit(cue, "Greater London", "gb", "England")]);
    const result = await resolver.resolveContextualLocality("London", ambiguous, cue, `outfit for ${cue} in London tomorrow`);
    assert.equal(result?.countryCode, "GB");
    assert.equal(result?.granularity, "locality");
    assert.equal(calls.length, 2);
    assert.equal(calls[1].searchParams.get("countryCode"), "GB");
  }
});

test("invented cue, ambiguous city alone, explicit country and provider conflict cannot override question", async () => {
  const {resolver, calls} = fixture([hit("Chelsea", "London", "gb", "England")]);
  assert.equal(await resolver.resolveContextualLocality("London", ambiguous, "Chelsea", "outfit for London tomorrow"), null);
  assert.equal(await resolver.resolveContextualLocality("London", ambiguous, "London", "outfit for London tomorrow"), null);
  assert.equal(await resolver.resolveContextualLocality("London, Canada", ambiguous, "Chelsea", "Chelsea in London, Canada"), null);
  assert.equal(await resolver.resolveContextualLocality("London", ambiguous, "Chelsea", "Chelsea in London, Canada"), null);
  assert.equal(await resolver.resolveContextualLocality("London", ambiguous, "Chelsea", "not Chelsea in London"), null);
  assert.equal(await resolver.resolveContextualLocality("London", ambiguous, "Chelsea", "Chelsea in London in Canada"), null);
  assert.equal(calls.length, 0);
  assert.equal(contextualLocalityEvidenceV2([hit("Chelsea", "London", "gb", "England"), hit("Chelsea", "London", "ca", "Ontario")], ["London"], "Chelsea"), null);
  assert.equal(contextualLocalityEvidenceV2([hit("Chelsea", "Toronto", "ca", "Ontario")], ["London"], "Chelsea"), null);
  assert.equal(contextualLocalityEvidenceV2([hit("Chelsea Square", "London", "gb", "England")], ["London"], "Chelsea"), null);
});

test("no invented city or broad result after provider verification", async () => {
  const {resolver} = fixture([hit("Chelsea", "London", "gb", "England")], {id: 42, name: "London Colney", admin1: "England", feature_code: "PPL", country_code: "GB", latitude: 51.7, longitude: -0.3});
  assert.equal(await resolver.resolveContextualLocality("London", ambiguous, "Chelsea", "Chelsea in London"), null);
});

test("provider deadline returns null instead of hanging", async () => {
  const resolver = createGuardedOpenMeteoLocationResolverV2({providerTimeoutMs: 20, lookupBudgetMs: 30, fetchImpl: async () => new Promise(() => {})});
  assert.equal(await resolver.resolveContextualLocality("London", ambiguous, "Chelsea", "Chelsea in London"), null);
});