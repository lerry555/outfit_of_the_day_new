"use strict";

const {
  localCountryLocationHintV2,
  locationQueryCandidatesV2,
  nominatimLocationFromJsonV2,
  openMeteoLocationFromJsonV2,
  resolveNominatimLocationCandidateV2,
  validCoordinatesV2,
  withinProviderTimeV2,
} = require("./open_meteo_ports_v2");

const COUNTRY_SCOPE_PREFIX_V2 = "__ootd_country__:";
const BROAD_RANGES_V2 = [
  ["tatras", "Tatry", /^(?:tatry|tatier|tatrach|tatras|tatra mountains)$/, ["SK", "PL"]],
  ["low-tatras", "Nízke Tatry", /^(?:nizke tatry|nizkych tatier|nizkych tatrach|low tatras)$/, ["SK"]],
  ["alps", "Alpy", /^(?:alp|alpy|alpach|alps|alpen|austrian alps|rakuske alpy)$/, ["AT", "CH", "DE", "FR", "IT", "LI", "MC", "SI"]],
  ["pyrenees", "Pyreneje", /^(?:pyreneje|pyrenejach|pyrenej|pyrenees|pirineos)$/, ["AD", "ES", "FR"]],
  ["dolomites", "Dolomity", /^(?:dolomity|dolomitov|dolomitoch|dolomites|dolomiti)$/, ["IT"]],
  ["carpathians", "Karpaty", /^(?:karpaty|karpat|karpatoch|carpathians)$/, ["AT", "CZ", "HU", "PL", "RO", "RS", "SK", "UA"]],
  ["himalayas", "Himaláje", /^(?:himalaje|himalajach|himalaj|himalayas)$/, ["BT", "CN", "IN", "NP", "PK"]],
];

function normalizeLocationIntentTextV2(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\u00df/g, "ss")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// undefined: not a recognized range; null: known range outside the chosen
// country. A range is a useful context but never a forecast coordinate.
function broadGeographicRangeHintV2(value, countryCode = null) {
  const name = normalizeLocationIntentTextV2(value).replace(/^(?:v |vo |do |na )/, "");
  const range = BROAD_RANGES_V2.find(([, , pattern]) => pattern.test(name));
  if (!range) return undefined;
  if (countryCode && !range[3].includes(countryCode)) return null;
  return {providerId: `local-range:${range[0]}`, label: range[1], countryCode,
    source: "user_broad_location", granularity: "range"};
}


// Broad mountain regions are geographic scope, not a forecast point. Bounds
// are deliberately generous and used only to reject distant namesakes.
const RANGE_BOUNDS_V2 = {
  "tatras":[48.7,18.9,49.5,20.6], "low-tatras":[48.7,18.9,49.25,20.2],
  "alps":[43.4,4.7,48.7,17.2], "pyrenees":[41.8,-2.5,43.7,3.8],
  "dolomites":[45.5,10.8,47.3,13.2], "carpathians":[44.2,16.0,50.7,27.5],
  "himalayas":[25.0,72.0,36.5,98.5],
};
function geographicRangeMentionV2(text) {
  const words=normalizeLocationIntentTextV2(text).split(" ");
  const ranges=[];
  for(let i=0;i<words.length;i++) {
    if(!["v","vo","do","na","pri"].includes(words[i]))continue;
    for(let n=3;n>=1;n--){
      const hint=broadGeographicRangeHintV2(words.slice(i+1,i+1+n).join(" "));
      if(hint){ranges.push(hint);break;}
    }
  }
  return ranges.length && new Set(ranges.map(x=>x.providerId)).size===1 ? ranges[0] : null;
}
function rangeScopeV2(location) {
  if(location?.granularity!=="range")return null;
  const row=BROAD_RANGES_V2.find(r=>"local-range:"+r[0]===location.providerId);
  const bounds=row&&RANGE_BOUNDS_V2[row[0]];
  return bounds?{bounds,countries:location.countryCode?[location.countryCode]:row[3]}:null;
}
function fitsRangeScopeV2(scope, lat, lng, country) {
  if(!scope)return true;
  if(!validCoordinatesV2(lat,lng))return false;
  const [south,west,north,east]=scope.bounds;
  return Number(lat)>=south&&Number(lat)<=north&&Number(lng)>=west&&Number(lng)<=east&&
    scope.countries.includes(String(country||"").toUpperCase());
}
function geographicRangeContainsV2(parent,child) {
  const scope=rangeScopeV2(parent);
  return !!scope&&fitsRangeScopeV2(scope,child?.lat,child?.lng,child?.countryCode);
}

function isActivityOnlyLocationQueryV2(value) {
  const normalized = normalizeLocationIntentTextV2(value);
  if (!normalized) return false;
  if (/^(?:oslav[auy](?: narodenin)?|narodeninov[au] oslav[au]|rodinn[au] oslav[au])$/u.test(normalized)) return true;
  if (/^(?:(?:na|do|v) )?(?:huby(?: do lesa)?|les[ae]?|sank\w*(?: s dcerou)?|kopec|kopci|svah)(?: (?:vecer|rano|poobede))?$/.test(normalized)) return true;
  return /^(?:tura|turu|turistika|turistiku|hiking|trek|treking|vylet|vyletu|dovolenka|dovolenku|koncert|koncertu|festival|festivalu|svadba|svadbu|pohovor|ples|lyzovacka|lyzovacku|divadlo|divadla|divadle|kino|kina|kine|cirkus|cirkusu|cirkuse)$/.test(normalized);
}

function scopedLocationQueryV2(query, countryCode) {
  const raw = String(query || "").trim().slice(0, 240);
  const code = String(countryCode || "").trim().toUpperCase();
  if (!raw || !/^[A-Z]{2}$/.test(code)) return raw;
  return `${COUNTRY_SCOPE_PREFIX_V2}${code}|${raw}`;
}

function parseCountryScopedLocationQueryV2(value) {
  const raw = String(value || "").trim().slice(0, 320);
  if (!raw.startsWith(COUNTRY_SCOPE_PREFIX_V2)) return {query: raw, countryCode: null};
  const rest = raw.slice(COUNTRY_SCOPE_PREFIX_V2.length);
  const splitAt = rest.indexOf("|");
  if (splitAt <= 0) return {query: raw, countryCode: null};
  const countryCode = rest.slice(0, splitAt).trim().toUpperCase();
  const query = rest.slice(splitAt + 1).trim();
  if (!query || !/^[A-Z]{2}$/.test(countryCode)) return {query: raw, countryCode: null};
  return {query, countryCode};
}

function embeddedCountryLocationScopeV2(value) {
  const raw = String(value || "").trim().replace(/\s+/g, " ").slice(0, 320);
  if (!raw) return {query: raw, countryCode: null};
  const separators = [...raw.matchAll(/,\s*|\s+(?:do|v|vo|na|in)\s+/giu)];
  for (let index = separators.length - 1; index >= 0; index -= 1) {
    const separator = separators[index];
    const place = raw.slice(0, separator.index).trim();
    const countryText = raw.slice(separator.index + separator[0].length).trim();
    if (!place || !countryText) continue;
    if (countryText.length === 2 && !/^[A-Z]{2}$/.test(countryText)) continue;
    const country = localCountryLocationHintV2(countryText);
    const countryCode = String(country?.countryCode || "").trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(countryCode)) return {query: place, countryCode};
  }
  return {query: raw, countryCode: null};
}

function effectiveCountryLocationScopeV2(value) {
  const prefixed = parseCountryScopedLocationQueryV2(value);
  const embedded = embeddedCountryLocationScopeV2(prefixed.query);
  if (embedded.countryCode) return embedded;
  return prefixed;
}

// Providers search for a locality name. Treat the region as an additional
// hard constraint, even if a more populous namesake is returned first.
function locationRegionScopeV2(value) {
  const {query, countryCode} = effectiveCountryLocationScopeV2(value);
  const parts = query.split(/\s*(?:,|\bv\s+(?:štáte|state|regióne|regione|provincii)\s+)\s*/iu);
  return {query: parts[0].trim(), countryCode, region: parts.slice(1).join(", ").trim() || null};
}

function matchesRegionV2(region, ...labels) {
  if (!region) return true;
  const names = labels.filter(Boolean).map(normalizeLocationIntentTextV2);
  return region.split(",").every((part) => names.includes(normalizeLocationIntentTextV2(part)));
}

function countryScopedLocativeFallbackQueriesV2(query, countryCode) {
  const raw = String(query || "").trim().replace(/\s+/g, " ");
  const code = String(countryCode || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || !raw) return [];
  const words=raw.split(" ");
  if(words.length>4 || words.some(word=>!/^\p{L}[\p{L}\p{M}''.\-]*$/u.test(word)))return [];
  const last=words.at(-1), before=words.slice(0,-1).join(" ");
  if(last.length<4)return [];
  const variants = [];
  // Productive foreign-place cases: Lyon-e, Liverpool-u, Frankfurt-u.
  // Dropped unstressed e before r is another conservative search candidate.
  // None of these candidates establishes an unverified geographic fact.
  if (/e$/iu.test(last) || /u$/iu.test(last) || /i$/iu.test(last) && last.length>=6) {
    const stem=last.slice(0,-1).trim();
    if(stem.length>=3) variants.push(stem);
    if(/[^aeiouy]r$/iu.test(stem)&&stem.length>=5) variants.unshift(stem.slice(0,-1)+"er");
    if(/u$/iu.test(last)&&stem.length>=4)variants.push(stem+"o");
  }
  return [...new Set(variants.map(value=>[before,value].filter(Boolean).join(" ")))];
}

function semanticLocationQueryCandidatesV2(query) {
  // A broad region is handled separately by broadGeographicRangeHintV2.
  return [...new Set(locationQueryCandidatesV2(query).filter(Boolean))];
}

function locationResultLabelV2(result) {
  return [result?.name, result?.admin1, result?.admin2, result?.country]
    .map((value) => String(value || "").trim())
    .filter(Boolean)
    .join(" ");
}

function locationResultScoreV2(result, query, originalIndex = 0) {
  const wanted = normalizeLocationIntentTextV2(query);
  const name = normalizeLocationIntentTextV2(result?.name);
  const label = normalizeLocationIntentTextV2(locationResultLabelV2(result));
  if (!wanted || !name) return Number.NEGATIVE_INFINITY;

  let score = 0;
  if (name === wanted) score += 1000;
  else if (name.startsWith(wanted) || wanted.startsWith(name)) score += 550;
  else if (name.includes(wanted) || wanted.includes(name)) score += 300;

  const wantedTokens = new Set(wanted.split(" ").filter((token) => token.length > 1));
  const labelTokens = new Set(label.split(" ").filter(Boolean));
  let matchedTokens = 0;
  for (const token of wantedTokens) if (labelTokens.has(token)) matchedTokens += 1;
  if (wantedTokens.size) score += (matchedTokens / wantedTokens.size) * 300;
  if (label === wanted) score += 200;

  const population = Math.max(0, Number(result?.population) || 0);
  score += Math.min(120, Math.log10(population + 1) * 15);
  score -= originalIndex * 0.001;
  return score;
}

function bestOpenMeteoResultV2(json, query, countryCode = null) {
  const results = Array.isArray(json?.results) ? json.results : [];
  const expectedCountryCode = String(countryCode || "").trim().toUpperCase();
  let best = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (!validCoordinatesV2(result?.latitude, result?.longitude)) continue;
    const resultCountryCode = String(result?.country_code || "").trim().toUpperCase();
    if (expectedCountryCode && resultCountryCode !== expectedCountryCode) continue;
    const score = locationResultScoreV2(result, query, index);
    if (score > bestScore) {
      best = result;
      bestScore = score;
    }
  }
  return best;
}

function nearbyExactLocalityV2(exact, observation) {
  if (observation?.source !== "device_gps" ||
      !validCoordinatesV2(observation.lat, observation.lng)) return null;
  const radians = (value) => value * Math.PI / 180;
  const distance = (hit) => {
    const dLat = radians(hit.latitude - observation.lat);
    const dLng = radians(hit.longitude - observation.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(observation.lat)) *
      Math.cos(radians(hit.latitude)) * Math.sin(dLng / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
  };
  const ranked = exact.filter((hit) => /^PPL/i.test(hit.feature_code || ""))
    .map((hit) => ({hit, km: distance(hit)})).sort((a, b) => a.km - b.km);
  const closest = ranked[0];
  if (!closest || closest.km > 35) return null;
  const differentPlace = ranked.find((entry) => entry.hit.country_code !== closest.hit.country_code ||
    normalizeLocationIntentTextV2(entry.hit.admin1) !== normalizeLocationIntentTextV2(closest.hit.admin1));
  return !differentPlace || differentPlace.km > 100 ? closest.hit : null;
}

async function resolveRankedOpenMeteoLocationV2(fetchImpl, query, countryCode = null, regionName = null,
  nearbyObservation = null, signal, rangeScope = null) {
  const expectedCountryCode = String(countryCode || "").trim().toUpperCase();
  const params = {
    name: query,
    count: expectedCountryCode || rangeScope ? "20" : "5",
    // The Slovak endpoint localizes London as Londýn, while London Colney
    // stays literal. Once Britain is confirmed, resolve the canonical city name.
    language: expectedCountryCode === "GB" && normalizeLocationIntentTextV2(query) === "london" ? "en" : "sk",
    format: "json",
  };
  if (/^[A-Z]{2}$/.test(expectedCountryCode)) params.countryCode = expectedCountryCode;
  const url = "https://geocoding-api.open-meteo.com/v1/search?" + new URLSearchParams(params).toString();
  const response = await fetchImpl(url, {headers: {Accept: "application/json"}, signal});
  if (!response.ok) throw new Error(`open_meteo_geocoding_http_${response.status}`);
  const raw = await response.json();
  const json = {results: (Array.isArray(raw?.results) ? raw.results : []).filter((hit) =>
    matchesRegionV2(regionName, hit?.admin1, hit?.admin2) &&
    fitsRangeScopeV2(rangeScope,hit?.latitude,hit?.longitude,hit?.country_code) &&
    (!rangeScope || !/^(?:AIRF|AIRP|AIRS)$/i.test(hit?.feature_code || "")) &&
    validCoordinatesV2(hit?.latitude, hit?.longitude) &&
    (!expectedCountryCode || expectedCountryCode === String(hit.country_code || "").toUpperCase()))};
  const best = bestOpenMeteoResultV2(json, query, expectedCountryCode);
  if (!best) return null;
  const exactName = normalizeLocationIntentTextV2(query);
  const exact = json.results.filter((hit) => normalizeLocationIntentTextV2(hit.name) === exactName);
  if(rangeScope){
    if(!exact.length)return null;
    const first=exact[0];
    if(exact.some(hit=>Math.abs(hit.latitude-first.latitude)>0.13||Math.abs(hit.longitude-first.longitude)>0.18))return null;
    return openMeteoLocationFromJsonV2({results:[first]});
  }
  const region = exact.find((hit) => /^ADM1/i.test(hit.feature_code || ""));
  const otherRegionCity = exact.find((hit) => /^PPL/i.test(hit.feature_code || "") &&
    hit.admin1 && normalizeLocationIntentTextV2(hit.admin1) !== exactName);
  // A state may be absent from the provider's first page even when it shares
  // a name with several populated localities. Ignore duplicate labels within
  // an admin area and tiny hamlets, but do not silently select a major city.
  const substantialCities = exact.filter((hit) =>
    /^PPL/i.test(hit.feature_code || "") && hit.admin1 && Number(hit.population) >= 5000);
  const primary = region && otherRegionCity ? region : substantialCities[0];
  const alternative = region && otherRegionCity ? otherRegionCity :
    substantialCities.find((hit) => hit.country_code !== primary?.country_code ||
      normalizeLocationIntentTextV2(hit.admin1) !==
      normalizeLocationIntentTextV2(primary?.admin1));
  if (primary && alternative) {
    // Limit this cue to the result ranking. Device coordinates are not sent
    // to the geocoding service and never override an explicitly named region.
    const nearby = !expectedCountryCode && !regionName ?
      nearbyExactLocalityV2(exact, nearbyObservation) : null;
    if (nearby) return openMeteoLocationFromJsonV2({results: [nearby]});
    return {
      providerId: `ambiguous:${primary.id}:${alternative.id}`,
      label: primary.name,
      source: "open-meteo-geocoding",
      countryCode: primary.country_code === alternative.country_code ?
        String(primary.country_code || "").toUpperCase() : null,
      regions: [...new Set(exact.map((hit) => hit.admin1).filter(Boolean))].slice(0, 5),
      granularity: "ambiguous",
    };
  }
  return openMeteoLocationFromJsonV2({results: [best]});
}

async function resolveCountryScopedNominatimLocationV2(fetchImpl, query, countryCode, region, signal, rangeScope = null) {
  const url = "https://nominatim.openstreetmap.org/search?" + new URLSearchParams({
    q: query,
    format: "jsonv2",
    addressdetails: "1",
    limit: "5",
    ...(countryCode ? {countrycodes: countryCode.toLowerCase()} : rangeScope ? {countrycodes:rangeScope.countries.join(",").toLowerCase()} : {}),
    ...(rangeScope ? {viewbox:[rangeScope.bounds[1],rangeScope.bounds[2],rangeScope.bounds[3],rangeScope.bounds[0]].join(","),bounded:"1"} : {}),
    "accept-language": "sk,en",
  }).toString();
  const response = await fetchImpl(url, {signal, headers: {
    Accept: "application/json",
    "Accept-Language": "sk,en;q=0.8",
    "User-Agent": "OOTD-AI-Stylist-V2/1.0",
  }});
  if (!response.ok) return null;
  const raw = await response.json();
  const hits = (Array.isArray(raw) ? raw : []).filter((hit) =>
    (!countryCode || String(hit.address?.country_code || "").toUpperCase() === countryCode) &&
    matchesRegionV2(region, hit.address?.state, hit.address?.region, hit.address?.county) &&
    validCoordinatesV2(hit.lat, hit.lon));
  if(rangeScope){
    const exact=hits.filter(hit=>fitsRangeScopeV2(rangeScope,hit.lat,hit.lon,hit.address?.country_code)&&
      normalizeLocationIntentTextV2(hit.name || String(hit.display_name||"").split(",")[0])===normalizeLocationIntentTextV2(query)&&
      !["aeroway","highway","railway"].includes(hit.category));
    const first=exact[0];if(!first)return null;
    // Distinct in-range namesakes are not resolved merely by result order.
    if(exact.some(hit=>Math.abs(Number(hit.lat)-Number(first.lat))>0.13||Math.abs(Number(hit.lon)-Number(first.lon))>0.18))return null;
    return nominatimLocationFromJsonV2(exact,query);
  }
  return nominatimLocationFromJsonV2(hits, query);
}

// A contextual result is admissible only when the provider independently
// confirms BOTH the literal named venue and the city in its address. Never
// infer a country from model output or from the most populous namesake.
function contextualLocalityEvidenceV2(hits, cityNames, cue, countryCode = null) {
  const names = new Set(cityNames.map(normalizeLocationIntentTextV2).filter(Boolean));
  const wanted = normalizeLocationIntentTextV2(cue);
  const matches = (Array.isArray(hits) ? hits : []).filter((hit) => {
    const address = hit?.address || {};
    const country = String(address.country_code || "").toUpperCase();
    const venue = normalizeLocationIntentTextV2(hit?.name || String(hit?.display_name || "").split(",")[0]);
    return wanted && venue === wanted && !names.has(venue) && /^[A-Z]{2}$/.test(country) &&
      (!countryCode || country === countryCode) &&
      [address.city, address.town, address.village, address.municipality]
                .some((value) => {
          const alias = normalizeLocationIntentTextV2(value);
          // Nominatim uses formal metropolitan names in city, e.g. Greater
          // London. Accept that administrative prefix, not arbitrary substrings.
          return names.has(alias) || alias.startsWith("greater ") && names.has(alias.slice(8));
        }) &&
      validCoordinatesV2(hit?.lat, hit?.lon);
  });
  const scopes = new Set(matches.map((hit) => [hit.address.country_code.toUpperCase(),
    normalizeLocationIntentTextV2(hit.address.state || hit.address.region || "")].join("|")));
  if (scopes.size !== 1) return null;
  return {countryCode: matches[0].address.country_code.toUpperCase(),
    region: matches[0].address.state || matches[0].address.region || null,
    lat: Number(matches[0].lat), lng: Number(matches[0].lon)};
}
function createGuardedOpenMeteoLocationResolverV2({
  fetchImpl = fetch, providerTimeoutMs = 3_000, lookupBudgetMs = 7_000,
} = {}) {
  return Object.freeze({
    async resolveContextualLocality(query, ambiguous, cue, userInput) {
      const scoped = locationRegionScopeV2(query);
      if (ambiguous?.granularity !== "ambiguous" || !scoped.query || scoped.countryCode || scoped.region) return null;
      const named = normalizeLocationIntentTextV2(cue);
      const text = ` ${normalizeLocationIntentTextV2(userInput)} `;
      // Do not repair a contradiction or an explicit country qualifier by
      // choosing a location from a second cue. Leave such cases to the normal
      // clarification/correction flow even if the planner dropped a qualifier.
      if (/\b(?:nie|not|alebo|or|nakoniec|pardon|oprava|instead|rather)\b/u.test(text)) return null;
      for (const match of String(userInput || "").matchAll(/(?=(?:\b(?:v|vo|do|in)\s+|,\s*)([\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,4}))/giu)) {
        const words = match[1].split(/\s+/u);
        for (let count = 1; count <= words.length; count += 1) {
          const qualifier = words.slice(0, count).join(" ");
          if (qualifier.length < 3 && !/^[A-Z]{2}$/.test(qualifier)) continue;
          if (localCountryLocationHintV2(qualifier)) return null;
        }
      }
      if (!named || named.length < 3 || named.length > 100 || !text.includes(` ${named} `) ||
          isActivityOnlyLocationQueryV2(named) || localCountryLocationHintV2(named)) return null;
      const cityNames = [...new Set([ambiguous.label, ...semanticLocationQueryCandidatesV2(scoped.query)].filter(Boolean))];
      if (!cityNames.some((name) => text.includes(` ${normalizeLocationIntentTextV2(name)} `))) return null;
      if (cityNames.map(normalizeLocationIntentTextV2).includes(named)) return null;
      try {
        return await withinProviderTimeV2(async (signal) => {
          const params = new URLSearchParams({q: `${cue}, ${ambiguous.label}`,
            format: "jsonv2", addressdetails: "1", limit: "5", "accept-language": "en,sk"});
          const response = await fetchImpl(`https://nominatim.openstreetmap.org/search?${params}`, {
            signal, headers: {Accept: "application/json", "User-Agent": "OOTD-AI-Stylist-V2/1.0"},
          });
          if (!response.ok) return null;
          const evidence = contextualLocalityEvidenceV2(await response.json(), cityNames, cue, ambiguous.countryCode);
          if (!evidence || signal.aborted) return null;
          // Confirm the exact city with a second provider, in the verified country.
          // If the country still has multiple namesakes, do not choose one.
          for (const candidate of cityNames.slice(0, 3)) {
            let city = await resolveRankedOpenMeteoLocationV2(fetchImpl, candidate,
                evidence.countryCode, null, null, signal);
            if (city?.granularity === "ambiguous" && evidence.region && !signal.aborted) {
              city = await resolveRankedOpenMeteoLocationV2(fetchImpl, candidate,
                evidence.countryCode, evidence.region, null, signal);
            }
            if (signal.aborted) return null;
            const rad = (number) => number * Math.PI / 180;
            const h = Math.sin(rad(city?.lat - evidence.lat) / 2) ** 2 +
              Math.cos(rad(evidence.lat)) * Math.cos(rad(city?.lat)) * Math.sin(rad(city?.lng - evidence.lng) / 2) ** 2;
            const near = 12742 * Math.asin(Math.sqrt(Math.min(1, h))) <= 50;
            if (near && city?.granularity === "locality" && city.countryCode === evidence.countryCode &&
                cityNames.map(normalizeLocationIntentTextV2).includes(normalizeLocationIntentTextV2(city.label.split(",")[0]))) return city;
          }
          return null;
        }, Math.min(providerTimeoutMs, lookupBudgetMs), "stylist_contextual_geocode_timeout");
      } catch (_) {
        return null;
      }
    },
    async resolve(query, {nearbyObservation = null, parentRange = null} = {}) {
      const rangeScope=rangeScopeV2(parentRange);
      const scoped = locationRegionScopeV2(query);
      if (!scoped.query || isActivityOnlyLocationQueryV2(scoped.query)) return null;
      const broadRange = broadGeographicRangeHintV2(scoped.query, scoped.countryCode);
      if (broadRange !== undefined) return broadRange;
      const isDistrictAbbreviation = scoped.countryCode === "US" &&
        /^(?:dc|d c)$/.test(normalizeLocationIntentTextV2(scoped.query));
      const candidates = semanticLocationQueryCandidatesV2(
        isDistrictAbbreviation ? "Washington DC" : scoped.query,
      );
      const derived=new Set();
      for (const fallbackQuery of countryScopedLocativeFallbackQueriesV2(scoped.query, scoped.countryCode)) {
        for (const fallbackCandidate of semanticLocationQueryCandidatesV2(fallbackQuery)) {
          if (!candidates.includes(fallbackCandidate)) {candidates.push(fallbackCandidate);derived.add(fallbackCandidate);}
        }
      }
      // In German names users sometimes type b for the visually similar sharp S.
      // Retry only inside a confirmed German-speaking country; require an
      // exact, provider-verified named geographic feature, never a fuzzy hit.
      const spellingDerived = new Set();
      if (["AT", "DE", "CH"].includes(scoped.countryCode) && !scoped.region &&
          /^[\p{L}\p{M}]{8,50}$/u.test(scoped.query)) {
        const raw = scoped.query;
        for (let i=2;i<raw.length-2;i++) {
          if (raw[i].toLowerCase() !== "b") continue;
          const rewritten = raw.slice(0,i) + "ss" + raw.slice(i+1);
          if (!candidates.includes(rewritten)) {candidates.push(rewritten); spellingDerived.add(rewritten);}
        }
      }
      const deadlineAt = performance.now() + lookupBudgetMs;
      for (const candidate of candidates) {
        const lookups = [
          (signal) => resolveRankedOpenMeteoLocationV2(
              fetchImpl, candidate, scoped.countryCode, scoped.region, nearbyObservation, signal, rangeScope),
          (signal) => scoped.countryCode || scoped.region || rangeScope ?
            resolveCountryScopedNominatimLocationV2(fetchImpl, candidate, scoped.countryCode, scoped.region, signal, rangeScope) :
            resolveNominatimLocationCandidateV2(fetchImpl, candidate, signal),
        ];
        for (const lookup of lookups) {
          const remaining = deadlineAt - performance.now();
          if (remaining <= 0) return null;
          try {
            const place = await withinProviderTimeV2(lookup, Math.min(remaining, providerTimeoutMs),
                "stylist_geocode_timeout");
            if (place && spellingDerived.has(candidate)) {
              if (["poi", "locality"].includes(place.granularity) && place.countryCode === scoped.countryCode &&
                  normalizeLocationIntentTextV2(place.label.split(",")[0]) === normalizeLocationIntentTextV2(candidate)) return place;
              continue;
            }
            if (place && (!derived.has(candidate) ||
                ["locality","ambiguous"].includes(place.granularity) &&
                place.countryCode === scoped.countryCode &&
                normalizeLocationIntentTextV2(place.label.split(",")[0]) === normalizeLocationIntentTextV2(candidate))) return place;
          } catch (_) {
            // Keep the original country/region restrictions on the alternate
            // provider. If neither answers, leave location unverified.
          }
        }
      }
      return null;
    },
  });
}

module.exports = {
  bestOpenMeteoResultV2,
  contextualLocalityEvidenceV2,
  broadGeographicRangeHintV2,
  geographicRangeMentionV2,
  geographicRangeContainsV2,
  countryScopedLocativeFallbackQueriesV2,
  createGuardedOpenMeteoLocationResolverV2,
  effectiveCountryLocationScopeV2,
  embeddedCountryLocationScopeV2,
  isActivityOnlyLocationQueryV2,
  locationResultScoreV2,
  locationRegionScopeV2,
  normalizeLocationIntentTextV2,
  parseCountryScopedLocationQueryV2,
  scopedLocationQueryV2,
  semanticLocationQueryCandidatesV2,
};
