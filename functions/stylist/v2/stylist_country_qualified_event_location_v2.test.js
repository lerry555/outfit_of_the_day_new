"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createGuardedOpenMeteoLocationResolverV2,
  countryScopedLocativeFallbackQueriesV2,
  embeddedCountryLocationScopeV2,
} = require("./guarded_location_resolver_v2");
const {
  explicitStylingDestinationCandidateV2,
} = require("./stylist_one_brain_engine_v2");
const {
  normalizeActivityFirstLocationOrderV2,
} = require("./stylist_production_grounding_guard_v2");

test("wedding in Lyon France becomes a country-scoped event-location candidate", () => {
  const normalized = normalizeActivityFirstLocationOrderV2(
    "zajtra idem na svadbu v Lyone vo Francúzsku a potrebujem outfit",
  );
  assert.equal(
    normalized,
    "zajtra idem v Lyone vo Francúzsku na svadbu a potrebujem outfit",
  );

  const candidate = explicitStylingDestinationCandidateV2(normalized);
  assert.deepEqual(candidate, {
    query: "Lyone vo Francúzsku",
    targetField: "eventLocation",
    resumeAction: "generate_outfit",
  });
  assert.deepEqual(embeddedCountryLocationScopeV2(candidate.query), {
    query: "Lyone",
    countryCode: "FR",
  });
  assert.deepEqual(countryScopedLocativeFallbackQueriesV2("Lyone", "FR"), ["Lyon"]);
});

test("guarded resolver retries a Slovak locative city form inside the explicit country only", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    if (parsed.hostname.includes("open-meteo")) {
      const name = parsed.searchParams.get("name");
      calls.push(`open:${name}:${parsed.searchParams.get("countryCode")}`);
      assert.equal(parsed.searchParams.get("countryCode"), "FR");
      if (name === "Lyone") {
        return {ok: true, async json() { return {results: []}; }};
      }
      assert.equal(name, "Lyon");
      return {
        ok: true,
        async json() {
          return {results: [{
            id: 2996944,
            name: "Lyon",
            admin1: "Auvergne-Rhône-Alpes",
            country: "Francúzsko",
            country_code: "FR",
            latitude: 45.74846,
            longitude: 4.84671,
            population: 522250,
            feature_code: "PPLA",
          }]};
        },
      };
    }

    assert.equal(parsed.hostname, "nominatim.openstreetmap.org");
    calls.push(`nominatim:${parsed.searchParams.get("q")}:${parsed.searchParams.get("countrycodes")}`);
    assert.equal(parsed.searchParams.get("q"), "Lyone");
    assert.equal(parsed.searchParams.get("countrycodes"), "fr");
    return {ok: true, async json() { return []; }};
  };

  const resolver = createGuardedOpenMeteoLocationResolverV2({fetchImpl});
  const result = await resolver.resolve("Lyone vo Francúzsku");
  assert.equal(result.countryCode, "FR");
  assert.match(result.label, /Lyon/iu);
  assert.deepEqual(calls, [
    "open:Lyone:FR",
    "nominatim:Lyone:fr",
    "open:Lyon:FR",
  ]);
});

test("a real city name ending in e is not stripped when the original resolves", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    if (!parsed.hostname.includes("open-meteo")) {
      throw new Error("Nominatim must not be needed for an exact Nice hit");
    }
    const name = parsed.searchParams.get("name");
    calls.push(name);
    assert.equal(name, "Nice");
    assert.equal(parsed.searchParams.get("countryCode"), "FR");
    return {
      ok: true,
      async json() {
        return {results: [{
          id: 2990440,
          name: "Nice",
          admin1: "Provence-Alpes-Côte d'Azur",
          country: "Francúzsko",
          country_code: "FR",
          latitude: 43.70313,
          longitude: 7.26608,
          population: 342669,
          feature_code: "PPLA",
        }]};
      },
    };
  };

  const resolver = createGuardedOpenMeteoLocationResolverV2({fetchImpl});
  const result = await resolver.resolve("Nice vo Francúzsku");
  assert.equal(result.countryCode, "FR");
  assert.match(result.label, /Nice/iu);
  assert.deepEqual(calls, ["Nice"]);
});

test("a region and a city with the same name are returned as ambiguous, not as forecast coordinates", async () => {
  const calls = [];
  const resolver = createGuardedOpenMeteoLocationResolverV2({
    async fetchImpl(url) {
      const parsed = new URL(url);
      calls.push(parsed.searchParams.get("name"));
      assert.equal(parsed.searchParams.get("countryCode"), "US");
      return {ok: true, async json() {
        return {results: [
          {id: 1, name: "Washington", admin1: "District of Columbia", country_code: "US",
            feature_code: "PPLC", latitude: 38.9, longitude: -77, population: 700000},
          {id: 2, name: "Washington", admin1: "Washington", country_code: "US",
            feature_code: "ADM1", latitude: 47.4, longitude: -120.7, population: 7000000},
        ]};
      }};
    },
  });
  const result = await resolver.resolve("__ootd_country__:US|Washington");
  assert.equal(result.granularity, "ambiguous");
  assert.equal(result.label, "Washington");
  assert.equal(result.countryCode, "US");
  assert.equal(result.lat, undefined);
  assert.deepEqual(calls, ["Washington"]);
});

test("same-name cities remain ambiguous when the geocoder omits the state", async () => {
  const resolver = createGuardedOpenMeteoLocationResolverV2({
    async fetchImpl() {
      return {ok: true, async json() {
        return {results: [
          {id: 4140963, name: "Washington", admin1: "Federal District of Columbia", country_code: "US",
            feature_code: "PPLC", latitude: 38.9, longitude: -77, population: 689545},
          {id: 5218069, name: "Washington", admin1: "Pennsylvania", country_code: "US",
            feature_code: "PPLA2", latitude: 40.2, longitude: -80.2, population: 13497},
        ]};
      }};
    },
  });
  const result = await resolver.resolve("__ootd_country__:US|Washington");
  assert.equal(result.granularity, "ambiguous");
  assert.equal(result.label, "Washington");
  assert.equal(result.countryCode, "US");
  assert.equal(result.lat, undefined);
});

test("known large ranges cannot turn into a nearby point forecast, while a named peak can", async () => {
  const calls = [];
  const resolver = createGuardedOpenMeteoLocationResolverV2({
    async fetchImpl(url) {
      const parsed = new URL(url);
      calls.push(parsed.searchParams.get("name"));
      return {ok: true, async json() {
        return {results: [{id: 2777697, name: "Grossglockner", admin1: "Tirol",
          country_code: "AT", feature_code: "MT", latitude: 47.0744, longitude: 12.694}]};
      }};
    },
  });
  const alps = await resolver.resolve("__ootd_country__:AT|Alpy");
  assert.equal(alps.granularity, "range");
  assert.equal(alps.lat, undefined);
  assert.equal(await resolver.resolve("__ootd_country__:AT|Pyreneje"), null);
  assert.deepEqual(calls, []);
  const peak = await resolver.resolve("__ootd_country__:AT|Grossglockner");
  assert.equal(peak.granularity, "poi");
  assert.equal(peak.lat, 47.0744);
  assert.deepEqual(calls, ["Grossglockner"]);
});

test("after Britain is confirmed, London resolves to the capital instead of London Colney", async () => {
  const {createGuardedOpenMeteoLocationResolverV2, scopedLocationQueryV2} = require("./guarded_location_resolver_v2");
  const resolver = createGuardedOpenMeteoLocationResolverV2({fetchImpl: async (url) => {
    const params = new URL(url).searchParams;
    assert.equal(params.get("countryCode"), "GB");
    assert.equal(params.get("name"), "London");
    assert.equal(params.get("language"), "en");
    return {ok: true, json: async () => ({results: [
      {id: 2643738, name: "London Colney", country_code: "GB", feature_code: "PPL", admin1: "England",
        latitude: 51.72, longitude: -0.3, population: 9800},
      {id: 2643743, name: "London", country_code: "GB", feature_code: "PPLC", admin1: "England",
        latitude: 51.51, longitude: -0.12, population: 8961989},
    ]})};
  }});
  const result = await resolver.resolve(scopedLocationQueryV2("Londýne", "GB"));
  assert.equal(result.lat, 51.51);
  assert.equal(result.countryCode, "GB");
});

test("bounded spelling repair of German sharp S only accepts the exact scoped peak", async () => {
  const calls=[];
  const resolver=createGuardedOpenMeteoLocationResolverV2({fetchImpl:async url=>{
    const u=new URL(url),name=u.searchParams.get("name")||u.searchParams.get("q");
    calls.push(name.toLowerCase());
    return {ok:true,json:async()=>u.hostname.includes("open-meteo")?{results:name.toLowerCase()==="grossglockner"?[{id:2777697,name:"Grossglockner",country_code:"AT",feature_code:"MT",latitude:47.0744,longitude:12.694}]:[]}:[]};
  }});
  const place=await resolver.resolve("__ootd_country__:AT|grobglockner");
  assert.equal(place.providerId,"openmeteo:2777697");
  assert.equal(place.granularity,"poi");
  assert.equal(place.countryCode,"AT");
  assert.ok(calls.includes("grossglockner"));
  calls.length=0;assert.equal(await resolver.resolve("__ootd_country__:FR|grobglockner"),null);
  assert.ok(!calls.includes("grossglockner"));
});
test("German spelling fallback does not accept a cave or an unrelated fuzzy match",async()=>{
  const resolver=createGuardedOpenMeteoLocationResolverV2({fetchImpl:async url=>{
    const u=new URL(url),name=u.searchParams.get("name")||u.searchParams.get("q");
    return {ok:true,json:async()=>u.hostname.includes("open-meteo")?{results:name.toLowerCase()==="grossglockner"?[{id:999,name:"Grossglockner Cave",country_code:"AT",feature_code:"CAVE",latitude:47.1,longitude:12.7}]:[]}:[]};
  }});
  assert.equal(await resolver.resolve("__ootd_country__:AT|grobglockner"),null);
});
