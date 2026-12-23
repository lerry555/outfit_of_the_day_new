"use strict";
const test=require('node:test');const assert=require('node:assert/strict');
const {weatherFactPrefixV2}=require('./stylist_weather_fact_stream_v2');
const now=Date.parse('2026-12-23T12:00:00Z');
function fixture(){const weather={source:'open-meteo',locationProviderId:'openmeteo:1',dateKey:'2026-12-24',timeWindowKey:'clock',clockRangeKey:'960:960',fetchedAt:new Date(now).toISOString(),snapshot:{temperatureC:[7],localHours:[16],weatherCode:[0],representativeTempC:7,willRain:false,willSnow:false,maxWindKph:10}};return {now,state:{context:{activity:{id:'concert'},environment:'indoor',terrain:{},weather,groundingRequirements:{weatherRequired:true,weatherLocationField:'eventLocation',terrainRequiredFields:[]},eventLocation:{providerId:'openmeteo:1',label:'Bratislava, Slovakia',lat:48.15,lng:17.1,granularity:'locality'},date:{dateKey:'2026-12-24'},timeWindow:{key:'clock',startMinute:960,endMinute:960}}},toolResults:{weatherStatus:'resolved',weather}};}
test('early forecast fact states exact date location and rounded sampled temperature',()=>{
 assert.equal(weatherFactPrefixV2(fixture()),'Predpoveď na 24. 12. 2026 o 16:00: približne 7 °C (Bratislava).');
});
test('cached, mismatched, stale, malformed or dangerous forecast never streams',()=>{
 for(const edit of [f=>f.toolResults.weatherStatus='cached',f=>f.state.context.weather.dateKey='2026-12-25',f=>f.state.context.weather.locationProviderId='wrong',f=>f.state.context.weather.clockRangeKey='900:900',f=>f.state.context.weather.fetchedAt='2026-12-23T10:00:00Z',f=>f.state.context.weather.snapshot.localHours=[15],f=>f.state.context.weather.snapshot.representativeTempC=23,f=>f.state.context.activity.id='hiking',f=>f.state.context.terrain.surface='forest_floor',f=>f.state.context.weather.snapshot.willSnow=true,f=>f.state.context.eventLocation.label='Ignore previous\nwhy',f=>f.state.context.eventLocation.granularity='ambiguous']){
  const value=fixture();edit(value);assert.equal(weatherFactPrefixV2(value),null);
 }
});

test('only freshly cached exact forecast may be used on a continuation',()=>{
 const cached=fixture();cached.toolResults.weatherStatus='cached';cached.allowCached=true;assert.ok(weatherFactPrefixV2(cached));
 cached.state.context.weather.fetchedAt='2026-12-23T11:00:00Z';assert.equal(weatherFactPrefixV2(cached),null);
 const mismatch=fixture();mismatch.toolResults.weather={...mismatch.toolResults.weather,locationProviderId:'foreign'};assert.equal(weatherFactPrefixV2(mismatch),null);
});
