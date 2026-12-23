"use strict";
const test=require('node:test');const assert=require('node:assert/strict');
const {teamCityContextHintV2,verifiedTeamCityV2}=require('./stylist_event_locality_v2');
const {countryScopedLocativeFallbackQueriesV2,createGuardedOpenMeteoLocationResolverV2}=require('./guarded_location_resolver_v2');
const {locationQueryCandidatesV2}=require('./open_meteo_ports_v2');
const context=(priorInput,latestInput='United, zapas zacina o 18:00.',acceptedDetail='Fandím tímu Manchester United. zapas zacina o 18:00.')=>teamCityContextHintV2({priorInput,latestInput,acceptedDetail});
test('country hint requires independent explicit matching city and selected known club',()=>{
 const hint=context('Zajtra idem na futbal do Manchestru.');assert.equal(hint.query,'__ootd_country__:GB|Manchester');
 assert.ok(verifiedTeamCityV2({label:'Manchester, England, UK',granularity:'locality',countryCode:'GB',lat:53.48,lng:-2.24},hint));
 assert.equal(verifiedTeamCityV2({label:'Manchester, USA',granularity:'locality',countryCode:'US',lat:42,lng:-71},hint),null);
 assert.equal(verifiedTeamCityV2({label:'Manchester Airport',granularity:'poi',countryCode:'GB',lat:53.4,lng:-2.2},hint),null);
 assert.equal(context('Idem na futbal do mencestru.').countryCode,'GB');
 assert.equal(context('Idem na futbal do menčestru.').countryCode,'GB');
 assert.equal(context('Idem na futbal do Liverpolu.','Liverpool, o 18:00.','Liverpool, o 18:00.').countryCode,'GB');
 assert.equal(context('Idem na futbal do mencestru.','Chelsea, o 18:00.','Chelsea, o 18:00.'),null);
 assert.equal(context('Idem na futbal.'),null);assert.equal(context('Idem na futbal do Londyna.'),null);
 assert.equal(context('Idem na futbal do Manchestru v Kanade.'),null);
 assert.equal(context('Idem na futbal do Manchestru alebo Londyna.'),null);
 assert.equal(context('Idem na futbal do Manchestru.','United, ale zápas bude v Liverpoole.'),null);
 assert.equal(context('Idem na futbal do Manchestru.','United vs City.'),null);
 assert.equal(context('Idem na futbal do Manchestru.','Neutrálne.','Chcem neutrálne farby.'),null);
 assert.equal(context('Idem na futbal do Liverpoolu.','Liverpool, o 18:00.','Liverpool, o 18:00.').countryCode,'GB');
 assert.equal(context('Idem na zápas do Londýna.','Chelsea, o 18:00.','Chelsea, o 18:00.').countryCode,'GB');
});
test('productive country-scoped foreign inflections produce bounded candidates, unscoped guesses do not',()=>{
 assert.equal(locationQueryCandidatesV2('do Manchestru')[0],'Manchester');
 assert.ok(countryScopedLocativeFallbackQueriesV2('Liverpoolu','GB').includes('Liverpool'));
 assert.ok(countryScopedLocativeFallbackQueriesV2('San Franciscu','US').includes('San Francisco'));
 assert.ok(countryScopedLocativeFallbackQueriesV2('New Yorku','US').includes('New York'));
 assert.deepEqual(countryScopedLocativeFallbackQueriesV2('Liverpoolu',null),[]);
});
test('derived candidate requires exact provider locality, not a fuzzy or wrong-country match',async()=>{
 const calls=[];const resolver=createGuardedOpenMeteoLocationResolverV2({fetchImpl:async url=>{const parsed=new URL(url);const name=parsed.searchParams.get('name')||parsed.searchParams.get('q');calls.push(name);if(parsed.hostname.includes('open-meteo')&&name==='Liverpool')return {ok:true,json:async()=>({results:[{id:1,name:'Liverpool Heights',admin1:'England',country_code:'GB',latitude:53,longitude:-2,feature_code:'PPL',population:10000}]})};return {ok:true,json:async()=>parsed.hostname.includes('open-meteo')?{results:[]}:[]};}});
 assert.equal(await resolver.resolve('__ootd_country__:GB|Liverpoolu'),null);assert.ok(calls.includes('Liverpool'));
});
