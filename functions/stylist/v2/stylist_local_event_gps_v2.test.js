"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {nearbyNamedEventCueV2} = require("./stylist_one_brain_engine_v2");
const {createGuardedOpenMeteoLocationResolverV2} = require("./guarded_location_resolver_v2");
const observation = {source: "device_gps", lat: 49.05, lng: 18.9, label: "Locality"};
const locationRequest = {query: "Martin", targetField: "eventLocation"};
test("explicit near event city can use the existing GPS ranking cue across activities", () => {
  for (const userInput of ["Co si mam dnes vecer obliect do divadla v Martine?",
    "Chcem outfit na koncert v Martine", "Vyber mi nieco na svadbu v Martine"]) {
    assert.equal(nearbyNamedEventCueV2({locationRequest, observation, userInput}), observation);
  }
  assert.equal(nearbyNamedEventCueV2({locationRequest: {query: "Paris", targetField: "eventLocation"},
    observation, userInput: "What should I wear v Paris?"}), observation);
});
test("no cue for invented city, no observed GPS, explicit countries, correction or travel", () => {
  for (const userInput of ["Co si mam obliect do divadla?", "Chcem outfit v Ziline",
    "Letim za koncertom v Martine", "Nie v Martine", "Pardon, v Martine", "V Martine v USA"]) {
    assert.equal(nearbyNamedEventCueV2({locationRequest, observation, userInput}), null, userInput);
  }
  const userInput = "Chcem outfit na koncert v Martine";
  assert.equal(nearbyNamedEventCueV2({locationRequest, observation: null, userInput}), null);
  assert.equal(nearbyNamedEventCueV2({locationRequest: {...locationRequest, query: "Martin, USA"}, observation, userInput}), null);
  assert.equal(nearbyNamedEventCueV2({locationRequest, observation, userInput, pendingLocationParent: {field:"eventLocation"}}), null);
});
test("real guarded resolver only uses unique nearby exact candidates and never guesses when GPS unavailable or far away", async () => {
  const results = [{name:"Martin",id:1,country_code:"SK",admin1:"Zilinsky",population:55000,feature_code:"PPLA2",latitude:49.06,longitude:18.92},
    {name:"Martin",id:2,country_code:"US",admin1:"Tennessee",population:10000,feature_code:"PPL",latitude:36.34,longitude:-88.85}];
  const resolver = createGuardedOpenMeteoLocationResolverV2({fetchImpl:async(url)=>({ok:true,json:async()=>({results})})});
  assert.equal((await resolver.resolve("Martin")).granularity,"ambiguous");
  assert.equal((await resolver.resolve("Martin",{nearbyObservation:observation})).countryCode,"SK");
  assert.equal((await resolver.resolve("Martin",{nearbyObservation:{...observation,lat:0,lng:0}})).granularity,"ambiguous");
});

test("tool execution passes nearby GPS only for the explicit named event and resolves real forecast", async () => {
  const {clone, createEmptySessionStateV2} = require("./stylist_session_state_v2");
  const {executeRequestedToolsV2} = require("./stylist_one_brain_engine_v2");
  const states = [observation, null, {...observation,lat:0,lng:0}];
  for (const gps of states) {
    const state = clone(createEmptySessionStateV2("local-event"));
    state.context.currentLocationObservation = gps ? {...gps,providerId:"gps:test",observedAt:"2026-09-10T09:00:00Z"} : null;
    state.context.date = {dateKey:"2026-09-10",source:"user"};
    state.context.timeWindow = {key:"evening",label:"vecer",source:"user"};
    state.context.activity = {id:"theatre",source:"user"};
    state.context.groundingRequirements = {weatherRequired:true,weatherLocationField:"eventLocation",terrainRequiredFields:[]};
    const results = [{name:"Martin",id:1,country_code:"SK",admin1:"Zilinsky",population:55000,feature_code:"PPLA2",latitude:49.06,longitude:18.92},
      {name:"Martin",id:2,country_code:"US",admin1:"Tennessee",population:10000,feature_code:"PPL",latitude:36.34,longitude:-88.85}];
    const locationResolver = createGuardedOpenMeteoLocationResolverV2({fetchImpl:async()=>({ok:true,json:async()=>({results})})});
    let weatherReads = 0;
    const answer = await executeRequestedToolsV2({envelope:{requests:[{tool:"location",...locationRequest}]},state,
      userInput:"Co si mam dnes vecer obliect do divadla v Martine?",requiredRemoteField:"eventLocation",resumeAction:"generate_outfit",
      wardrobeTool:{async retrieve(){return []}},locationResolver,weatherTool:{async getForecast({location,date,timeWindow}){
        weatherReads++; return {locationProviderId:location.providerId,dateKey:date.dateKey,timeWindowKey:timeWindow.key,
          fetchedAt:"2026-09-10T09:01:00Z",source:"test-weather",snapshot:{representativeTempC:14}};}}});
    if (gps === observation) {
      assert.equal(answer.workingState.context.eventLocation.countryCode,"SK");
      assert.equal(weatherReads,1);
    } else {
      assert.equal(answer.workingState.context.eventLocation.granularity,"ambiguous");
      assert.equal(answer.clarification.action,"clarify");
      assert.equal(weatherReads,0);
    }
  }
});


test("explicit city before another sentence remains usable without inferring a remote destination", () => {
  const destination = {...locationRequest, targetField:"destination"};
  const userInput = "Dnes o 18:00 idem na rodinnu oslavu do restauracie v Martine. Nie je predpisany dress code.";
  assert.equal(nearbyNamedEventCueV2({locationRequest:destination,observation,userInput,allowLocalDestination:true}),observation);
  assert.equal(nearbyNamedEventCueV2({locationRequest:destination,observation,userInput}),null);
  for(const sentence of ["Zajtra letim na akciu v Martine. Cestu neries.", "Idem na oslavu v Martine v USA. Chcem koselu.", "Idem na oslavu v Martine. Nakoniec v Prahe.", "Idem do restauracie v Prahe. Chcem smart casual."]){
    assert.equal(nearbyNamedEventCueV2({locationRequest:destination,observation,userInput:sentence,allowLocalDestination:true}),null,sentence);
  }
});
