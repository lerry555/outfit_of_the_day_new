"use strict";
const {matchesWeatherWindowV2,locationIsTooBroadForWeatherV2,validCoordinatesV2,windowHours}=require('./open_meteo_ports_v2');
const {safePrefixV2}=require('./stylist_semantic_stream_v2');
const ORDINARY=new Set(['concert','restaurant','dinner','cafe','theatre','theater','museum','gallery','cinema','city_walk','urban_walk','walk','walking','everyday','casual','outing','errands','daily','shopping']);
const TIME_LABELS={morning:'ráno',noon:'okolo obeda',afternoon:'popoludní',evening:'večer',night:'v noci',day:'počas dňa'};
function timeLabelV2(window){
 const minute=v=>Number.isInteger(v)&&v>=0&&v<1440;
 const hhmm=v=>`${String(Math.floor(v/60)).padStart(2,'0')}:${String(v%60).padStart(2,'0')}`;
 if(minute(window?.startMinute)){
  const end=minute(window.endMinute)?window.endMinute:window.startMinute;
  if(end<window.startMinute||end>1380)return null;
  return end===window.startMinute?`o ${hhmm(end)}`:`od ${hhmm(window.startMinute)} do ${hhmm(end)}`;
 }
 return Object.hasOwn(TIME_LABELS,window?.key)?TIME_LABELS[window.key]:null;
}
function weatherFactPrefixV2({state,toolResults,now=Date.now(),allowCached=false}={}){
 const context=state?.context,weather=context?.weather,grounding=context?.groundingRequirements;
 if (!context||!ORDINARY.has(context.activity?.id)||!['indoor','outdoor','mixed'].includes(context.environment)||
     !grounding?.weatherRequired||!['eventLocation','destination','currentLocationObservation'].includes(grounding.weatherLocationField)||
     grounding.terrainRequiredFields?.length||state?.conversationMemory?.referenceWardrobeIds?.length||
     !weather||weather.source!=='open-meteo'||!(toolResults?.weatherStatus==='resolved'||allowCached&&toolResults?.weatherStatus==='cached')||
     JSON.stringify(toolResults.weather)!==JSON.stringify(weather))return null;
 const terrain=context.terrain||{};
 if((terrain.surface!=null&&terrain.surface!=='paved')||terrain.difficulty!=null||
    ['muddy','snow','ice'].includes(terrain.condition))return null;
 const place=context[grounding.weatherLocationField],date=context.date?.dateKey,window=context.timeWindow;
 const label=place?.label;
 if(!place?.providerId||locationIsTooBroadForWeatherV2(place)||place.granularity==='region'||!validCoordinatesV2(place.lat,place.lng)||weather.locationProviderId!==place.providerId||
    typeof label!=='string'||label.length<2||label.length>100||!/^[\p{L}\p{M}\p{N} ,.'’()\-]+$/u.test(label)||
    !/^\d{4}-\d{2}-\d{2}$/u.test(date||'')||weather.dateKey!==date||!matchesWeatherWindowV2(weather,window))return null;
 const dateTimestamp=Date.parse(date+"T00:00:00Z");
 if(!Number.isFinite(dateTimestamp)||new Date(dateTimestamp).toISOString().slice(0,10)!==date)return null;
 const fetched=Date.parse(weather.fetchedAt);
 if(!Number.isFinite(fetched)||fetched>now+30000||now-fetched>15*60000)return null;
 const snap=weather.snapshot,temps=snap?.temperatureC,temp=snap?.representativeTempC;
 if(!Array.isArray(temps)||!temps.length||temps.length>24||temps.some(x=>typeof x!=='number'||!Number.isFinite(x)||x<-45||x>55)||
    !Array.isArray(snap.localHours)||snap.localHours.length!==temps.length||snap.localHours.some(h=>!Number.isInteger(h)||h<0||h>23)||
    new Set(snap.localHours).size!==snap.localHours.length||typeof temp!=='number'||!Number.isFinite(temp)||
    Math.abs(temp-temps.reduce((a,b)=>a+b,0)/temps.length)>0.1||temp<-10||temp>35||snap.willSnow!==false||
    !Array.isArray(snap.weatherCode)||snap.weatherCode.length!==temps.length||snap.weatherCode.some(code=>!Number.isInteger(code)||code<0||code>99||[56,57,66,67,71,73,75,77,85,86,95,96,99].includes(code))||
    !Number.isFinite(snap.maxWindKph)||snap.maxWindKph>=50||(Number.isFinite(snap.maxWindGustKph)&&snap.maxWindGustKph>=65))return null;
 const time=timeLabelV2(window);if(!time)return null;
 const start=window.startMinute,end=Number.isInteger(window.endMinute)?window.endMinute:start;
 const expectedHours=Number.isInteger(start)?Array.from({length:Math.ceil(end/60)-Math.floor(start/60)+1},(_,i)=>Math.floor(start/60)+i):windowHours(window.key);
 if(JSON.stringify(snap.localHours)!==JSON.stringify(expectedHours)||Math.min(...temps)<-15||Math.max(...temps)>40)return null;
 const [year,month,day]=date.split('-');
 const city=label.split(',')[0].trim();
 const country=typeof place.countryCode==='string' && /^[A-Z]{2}$/u.test(place.countryCode) && place.countryCode!=='SK' ? ', '+place.countryCode : '';
 const prefix=`Predpoveď na ${Number(day)}. ${Number(month)}. ${year} ${time}: približne ${Math.round(temp)} °C (${city}${country}).`;
 return safePrefixV2(prefix)?prefix:null;
}
module.exports={weatherFactPrefixV2,timeLabelV2};
