"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  bestOpenMeteoResultV2,
  createGuardedOpenMeteoLocationResolverV2,
  isActivityOnlyLocationQueryV2,
  semanticLocationQueryCandidatesV2,
} = require("./guarded_location_resolver_v2");

function jsonResponse(body, ok = true) {
  return {ok, status: ok ? 200 : 500, async json() { return body; }};
}

test("activity-only Slovak words are never sent to the geocoder", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return jsonResponse({results: [{
      id: 999,
      name: "Ţāhrū’ī",
      admin1: "Hormozgan Province",
      country: "Irán",
      latitude: 27.1,
      longitude: 56.2,
    }]});
  };
  const resolver = createGuardedOpenMeteoLocationResolverV2({fetchImpl});

  assert.equal(isActivityOnlyLocationQueryV2("túru"), true);
  assert.equal(isActivityOnlyLocationQueryV2("koncert"), true);
  assert.equal(isActivityOnlyLocationQueryV2("svadbu"), true);
  assert.equal(await resolver.resolve("túru"), null);
  assert.equal(calls.length, 0);
});

test("real geographic targets still delegate to Open-Meteo", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return jsonResponse({results: [{
      id: 123,
      name: "Vysoké Tatry",
      admin1: "Prešovský kraj",
      country: "Slovensko",
      latitude: 49.14,
      longitude: 20.22,
    }]});
  };
  const resolver = createGuardedOpenMeteoLocationResolverV2({fetchImpl});
  const location = await resolver.resolve("Vysoké Tatry");

  assert.equal(isActivityOnlyLocationQueryV2("Vysoké Tatry"), false);
  assert.equal(location.providerId, "openmeteo:123");
  assert.equal(location.countryCode, null);
  assert.equal(calls.length, 1);
});

test("generic Tatry stays broad rather than assuming a mountain region or a Czech namesake", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const parsed = new URL(String(url));
    calls.push(parsed.searchParams.get("name"));
    return jsonResponse({results: [
      {
        id: 111,
        name: "Tatry",
        admin1: "Juhočeský kraj",
        country: "Česko",
        country_code: "CZ",
        latitude: 49.18,
        longitude: 14.11,
        population: 80,
      },
      {
        id: 222,
        name: "Vysoké Tatry",
        admin1: "Prešovský kraj",
        country: "Slovensko",
        country_code: "SK",
        latitude: 49.14,
        longitude: 20.22,
        population: 4000,
      },
    ]});
  };
  const resolver = createGuardedOpenMeteoLocationResolverV2({fetchImpl});
  const location = await resolver.resolve("do Tatier");

  assert.equal(semanticLocationQueryCandidatesV2("do Tatier")[0], "Tatry");
  assert.equal(location.providerId, "local-range:tatras");
  assert.equal(location.granularity,"range");
  assert.equal(location.countryCode,null);
  assert.equal(location.label,"Tatry");
  assert.deepEqual(calls, []);
  assert.equal((await resolver.resolve("v Nízkych Tatrách")).granularity,"range");
  assert.equal((await resolver.resolve("Vysoké Tatry")).providerId,"openmeteo:222");
});

test("explicit Low Tatras are not rewritten to High Tatras", () => {
  assert.equal(semanticLocationQueryCandidatesV2("Nízke Tatry")[0], "Nízke Tatry");
});

test("same-name global places use population only as a relevance tie-breaker", () => {
  const best = bestOpenMeteoResultV2({results: [
    {
      id: 10,
      name: "Paris",
      admin1: "Texas",
      country: "United States",
      latitude: 33.66,
      longitude: -95.55,
      population: 25000,
    },
    {
      id: 20,
      name: "Paris",
      admin1: "Île-de-France",
      country: "France",
      latitude: 48.85,
      longitude: 2.35,
      population: 2100000,
    },
  ]}, "Paris");

  assert.equal(best.id, 20);
});

test("range-scoped geocoder rejects a distant namesake and unrelated airport, uses verified resort", async ()=>{
 const {geographicRangeMentionV2,geographicRangeContainsV2}=require("./guarded_location_resolver_v2");
 const parent=geographicRangeMentionV2("V sobotu idem na wellness do Tatier, čo na seba?");
 assert.equal(parent?.providerId,"local-range:tatras");
 const calls=[];
 const resolver=createGuardedOpenMeteoLocationResolverV2({fetchImpl:async url=>{
   const u=new URL(String(url));calls.push(u);
   if(u.hostname==="geocoding-api.open-meteo.com")return jsonResponse({results:[
     {id:1,name:"Jasna",country_code:"PL",latitude:54.01,longitude:19.31,feature_code:"PPL"},
     {id:2,name:"Jasna",country_code:"SK",latitude:49.05,longitude:19.51,feature_code:"AIRF"},
   ]});
   return jsonResponse([
    {name:"Jasná",category:"aeroway",type:"aerodrome",lat:"49.048",lon:"19.509",address:{country_code:"sk"}},
    {name:"Jasná",category:"place",type:"hamlet",display_name:"Jasná, Demänovská Dolina, Slovensko",osm_type:"node",osm_id:3,lat:"48.968",lon:"19.582",address:{country_code:"sk"}},
    {name:"Jasná",category:"place",type:"locality",display_name:"Jasná, Demänovská Dolina, Slovensko",osm_type:"node",osm_id:4,lat:"48.967",lon:"19.581",address:{country_code:"sk"}},
   ]);
 }});
 const loc=await resolver.resolve("Jasná",{parentRange:parent});
 assert.equal(loc.countryCode,"SK");
 assert.match(loc.label,/Demänovská Dolina/u);
 assert.equal(geographicRangeContainsV2(parent,loc),true);
 assert.equal(geographicRangeContainsV2(parent,{lat:54.01,lng:19.31,countryCode:"PL"}),false);
 assert.equal(calls[1].searchParams.get("bounded"),"1");
 assert.equal(geographicRangeMentionV2("Idem do Álp na výlet").providerId,"local-range:alps");
 assert.equal(geographicRangeMentionV2("Idem do Nízkych Tatier").providerId,"local-range:low-tatras");
});
