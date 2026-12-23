"use strict";
const {outingPlaceV2}=require('./stylist_outing_context_v2');
const {canonicalLocationQueryV2,foldLocationAliasKeyV2}=require('./open_meteo_ports_v2');
const {locationRegionScopeV2,scopedLocationQueryV2,countryScopedLocativeFallbackQueriesV2}=require('./guarded_location_resolver_v2');
// Stable home-city references are disambiguation hints only. The user must
// independently state that very city, select the exact club and not specify
// a conflicting country/place; a guarded geocoder still has to verify it.
const HOME_CITY_HINTS=[
 {city:'Manchester',country:'GB',teams:['Manchester United','Manchester City']},
 {city:'Liverpool',country:'GB',teams:['Liverpool','Liverpool FC','Everton']},
 {city:'London',country:'GB',teams:['Chelsea','Chelsea FC','Arsenal','Arsenal FC','Tottenham','Tottenham Hotspur','West Ham','West Ham United']},
 {city:'Madrid',country:'ES',teams:['Real Madrid','Atletico Madrid','Atlético Madrid']},
 {city:'Barcelona',country:'ES',teams:['Barcelona','FC Barcelona']},
 {city:'Munich',country:'DE',aliases:['Mníchov','München','Munchen'],teams:['Bayern Munich','Bayern München','Bayern Mnichov']},
 {city:'Dortmund',country:'DE',teams:['Borussia Dortmund']},
];
// Only compare a bounded explicit place token to a known candidate. A close
// spelling is not a location fact: callers must corroborate it with team
// affiliation and exact country-scoped provider verification (or ask).
function editDistanceV2(a,b){
 let prev=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=1;i<=a.length;i++){
  const row=[i];for(let j=1;j<=b.length;j++)row[j]=Math.min(row[j-1]+1,prev[j]+1,prev[j-1]+Number(a[i-1]!==b[j-1]));
  prev=row;
 }return prev[b.length];
}
function cityLexicalMatchV2(query,row){
 const aliases=[row.city,...(row.aliases||[])].map(foldLocationAliasKeyV2);
 const variants=[canonicalLocationQueryV2(query),...countryScopedLocativeFallbackQueriesV2(query,row.country)].map(foldLocationAliasKeyV2);
 if(variants.some(name=>aliases.includes(name)))return 'exact';
 return variants.some(name=>/^[a-z]{7,30}$/u.test(name)&&aliases.some(target=>/^[a-z]{7,30}$/u.test(target)&&editDistanceV2(name,target)<=(target.length>=9?2:1)))?'near':null;
}
function explicitKnownCityLexicalMatchV2(input,city){
 const prior=String(input||''),fold=foldLocationAliasKeyV2(prior);
 if(/\b(?:alebo|oprava|nakoniec|namiesto|proti|vs|versus|nie)\b/u.test(fold))return null;
 const place=outingPlaceV2(prior,false,null);
 if(!place||place.correction||place.nearby)return null;
 const scope=locationRegionScopeV2(place.query);
 const row=HOME_CITY_HINTS.find(row=>row.city===city);
 if(!row||scope.region||scope.countryCode&&scope.countryCode!==row.country||place.countryCode&&place.countryCode!==row.country)return null;
 const candidates=HOME_CITY_HINTS.filter(candidate=>cityLexicalMatchV2(scope.query,candidate));
 return candidates.length===1&&candidates[0]===row?cityLexicalMatchV2(scope.query,row):null;
}
function unconfirmedTeamCitySpellingV2({priorInput,latestInput}){
 const raw=String(latestInput||'');
 if(outingPlaceV2(raw,false,null)||/\b(?:ale|vlastne|oprava|nakoniec|namiesto|proti|vs|versus|alebo)\b/u.test(foldLocationAliasKeyV2(raw)))return null;
 const rows=HOME_CITY_HINTS.filter(row=>explicitKnownCityLexicalMatchV2(priorInput,row.city)==='near');
 return rows.length===1?{city:rows[0].city,countryCode:rows[0].country}:null;
}
function explicitTeamCityContextV2({priorInput,latestInput,acceptedDetail}){
 const raw=String(latestInput||''), prior=String(priorInput||''),accepted=String(acceptedDetail||'');
 // A new explicitly named place, opposition/neutrality, or changed plan is
 // handled by the normal correction route. Do not anchor to an old city.
 const fold=foldLocationAliasKeyV2(raw);
 const priorFold=foldLocationAliasKeyV2(prior);
 if(/\b(?:alebo|oprava|nakoniec|namiesto|proti|vs|versus|nie)\b/u.test(priorFold))return null;
 const namedPlaces=[...prior.matchAll(/\b(?:v|vo|do|pri)\s+\p{Lu}[\p{L}\p{M}.'-]+/gu)];
 if(namedPlaces.length>1)return null;
 if(!raw||/\b(?:ale|vlastne|oprava|nakoniec|namiesto|proti|vs|versus|nefandim|neutraln\w*|nie|alebo)\b/u.test(fold)||outingPlaceV2(raw,false,null))return null;
 const priorPlace=outingPlaceV2(prior,false,null);
 if(!priorPlace||priorPlace.countryCode||priorPlace.correction||priorPlace.nearby)return null;
 const scope=locationRegionScopeV2(priorPlace.query);
 if(scope.countryCode||scope.region||!scope.query)return null;
 const cityName=foldLocationAliasKeyV2(canonicalLocationQueryV2(scope.query));
 // Accepted detail comes from occasionAnswerV2, not a model. Prefer explicit
 // full selected club over raw shorthand; never infer country from club alone.
 const selected=accepted.match(/^Fandím tímu\s+([^.!?]+)[.!?]/iu)?.[1]?.trim()||raw.split(/[,;.!?]/u)[0].trim().replace(/^(?:fand[ií]m|podporujem|som fan[uú][sš]ik)\s+(?:t[ií]mu\s+)?/iu,'');
 const team=foldLocationAliasKeyV2(selected);
 if(!team||team.length>80||!/[\p{L}]/u.test(team)||/\b(?:neutraln\w*|neviem|ziadn\w*)\b/u.test(team))return null;
 return {query:scope.query,cityName,cue:selected,team};
}
function teamCityContextHintV2(input){
 const explicit=explicitTeamCityContextV2(input);
 if(!explicit)return null;
 const {team,query}=explicit;
 for(const row of HOME_CITY_HINTS){
  if(!row.teams.map(foldLocationAliasKeyV2).includes(team))continue;
  const acceptedCities=[row.city,...(row.aliases||[])].map(foldLocationAliasKeyV2);
  const matchingCities=HOME_CITY_HINTS.filter(candidate=>cityLexicalMatchV2(query,candidate));
  if(matchingCities.length===1&&matchingCities[0]===row)return {query:scopedLocationQueryV2(row.city,row.country),city:row.city,countryCode:row.country,aliases:acceptedCities};
 }
 return null;
}
function verifiedTeamCityV2(place,hint){
 return place?.granularity==='locality'&&place.countryCode===hint.countryCode&&
  hint.aliases.includes(foldLocationAliasKeyV2(String(place.label||'').split(',')[0]))&&
  Number.isFinite(place.lat)&&Number.isFinite(place.lng)?place:null;
}
module.exports={explicitTeamCityContextV2,teamCityContextHintV2,verifiedTeamCityV2,explicitKnownCityLexicalMatchV2,unconfirmedTeamCitySpellingV2};
