"use strict";

const RAIN_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);

const LOCATION_ALIASES_V2 = new Map(Object.entries({
  "tatier": "Tatry",
  "vysokych tatier": "Vysoké Tatry",
  "nizkych tatier": "Nízke Tatry",
  "kosic": "Košice",
  "ziliny": "Žilina",
  "martina": "Martin",
  "martine": "Martin",
  "prahy": "Praha",
  "bratislave": "Bratislava",
  "viedne": "Viedeň",
  "budapesti": "Budapešť",
  "alp": "Alpy",
  "alpy": "Alpy",
  "alpach": "Alpy",
  "brna": "Brno",
  "manchesteru": "Manchester",
  "manchestru": "Manchester",
  "manchestri": "Manchester",
  "manchesteri": "Manchester",
  "londyna": "London",
  "londyne": "London",
  "londyn": "London",
  "pariza": "Paríž",
  "rima": "Rím",
  "milana": "Miláno",
  "mnichova": "Mníchov",
}));

// ISO codes are stable data, while localized country names come from the
// Node/ICU locale database. This keeps broad-country detection generic:
// no runtime list of country spellings is maintained.
const ISO_COUNTRY_CODES_V2 = `
AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT
MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG
UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
`.trim().split(/\s+/);

let LOCAL_COUNTRY_INDEX_V2 = null;

const COUNTRY_INPUT_ALIASES_V2 = new Map(Object.entries({
  "usa": "US", "u s a": "US", "america": "US", "amerika": "US", "ameriky": "US",
  "united states of america": "US", "spojene staty americke": "US",
  "uk": "GB", "u k": "GB", "britain": "GB", "great britain": "GB",
  "velka britania": "GB", "spojene kralovstvo": "GB",
  // England is not a separate ISO country. Use the UK as geocoder scope.
  "anglicko": "GB", "anglicka": "GB", "anglicku": "GB", "england": "GB",
  "uae": "AE", "u a e": "AE", "emiraty": "AE", "spojene arabske emiraty": "AE",
}));

function normalizeCountryNameV2(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function countryNameVariantsV2(label) {
  const normalized = normalizeCountryNameV2(label);
  if (!normalized) return [];
  const variants = new Set([normalized]);
  if (normalized.length > 3 && normalized.endsWith("o")) {
    const stem = normalized.slice(0, -1);
    for (const suffix of ["a", "u", "e", "om"]) variants.add(stem + suffix);
  }
  if (normalized.length > 3 && normalized.endsWith("a")) {
    const stem = normalized.slice(0, -1);
    for (const suffix of ["y", "e", "u", "ou"]) variants.add(stem + suffix);
    if (normalized.endsWith("ia")) variants.add(stem + "i");
  }
  return [...variants];
}

function localCountryIndexV2() {
  if (LOCAL_COUNTRY_INDEX_V2) return LOCAL_COUNTRY_INDEX_V2;
  const index = new Map();
  const skNames = new Intl.DisplayNames(["sk"], {type: "region"});
  const enNames = new Intl.DisplayNames(["en"], {type: "region"});
  for (const countryCode of ISO_COUNTRY_CODES_V2) {
    const skLabel = String(skNames.of(countryCode) || "").trim();
    const enLabel = String(enNames.of(countryCode) || "").trim();
    if (skLabel && skLabel !== countryCode) {
      for (const variant of countryNameVariantsV2(skLabel)) {
        if (!index.has(variant)) index.set(variant, {countryCode, label: skLabel});
      }
    }
    if (enLabel && enLabel !== countryCode) {
      const normalizedEnglish = normalizeCountryNameV2(enLabel);
      if (normalizedEnglish && !index.has(normalizedEnglish)) {
        index.set(normalizedEnglish, {countryCode, label: skLabel || enLabel});
      }
    }
    index.set(countryCode.toLowerCase(), {countryCode, label: skLabel || enLabel || countryCode});
  }
  LOCAL_COUNTRY_INDEX_V2 = index;
  return index;
}

function localCountryLocationHintV2(query) {
  const normalized = normalizeCountryNameV2(query);
  if (!normalized) return null;
  const compact = normalized.replace(/\s+/g, "");
  const aliasCode = COUNTRY_INPUT_ALIASES_V2.get(normalized) || COUNTRY_INPUT_ALIASES_V2.get(compact) || null;
  const match = aliasCode ? localCountryIndexV2().get(aliasCode.toLowerCase()) : localCountryIndexV2().get(normalized);
  if (!match) return null;
  return {
    providerId: `local-country:${match.countryCode}`,
    label: match.label,
    source: "local-country-index",
    granularity: "country",
    countryCode: match.countryCode,
  };
}


function finiteNumbers(values) {
  return Array.isArray(values) ? values.map(Number).filter(Number.isFinite) : [];
}

function average(values) {
  const numbers = finiteNumbers(values);
  return numbers.length ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : null;
}

function atHour(values, hour) {
  if (!Array.isArray(values)) return null;
  const value = Number(values[hour]);
  return Number.isFinite(value) ? value : null;
}

function max(values) {
  const numbers = finiteNumbers(values);
  return numbers.length ? Math.max(...numbers) : null;
}

function min(values) {
  const numbers = finiteNumbers(values);
  return numbers.length ? Math.min(...numbers) : null;
}

function offsetWeatherDateV2(dateKey, days) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey || "")) return null;
  const time = Date.parse(dateKey + "T00:00:00Z");
  return Number.isFinite(time) ? new Date(time + days * 86400000).toISOString().slice(0, 10) : null;
}

function clockRangeKeyV2(window) {
  const valid = (value) => Number.isInteger(value) && value >= 0 && value < 1440;
  if (!valid(window?.startMinute)) return null;
  return String(window.startMinute) + ":" + String(valid(window.endMinute) ? window.endMinute : window.startMinute);
}

function matchesWeatherWindowV2(weather, window) {
  return weather?.timeWindowKey === window?.key &&
    (weather?.source !== "open-meteo" || (weather.clockRangeKey ?? null) === clockRangeKeyV2(window));
}

function numericReading(values, index) {
  const value = values?.[index];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function windowHours(key) {
  if (key === "morning") return [6, 7, 8, 9, 10, 11];
  if (key === "noon") return [11, 12, 13, 14, 15, 16];
  if (key === "afternoon") return [12, 13, 14, 15, 16, 17, 18];
  if (key === "evening") return [17, 18, 19, 20, 21, 22];
  if (key === "night") return [0, 1, 2, 3, 4, 5, 20, 21, 22, 23];
  return Array.from({length: 17}, (_, i) => i + 6);
}

// Use local calendar dates from the provider, never the phone's timezone.
// Null hours invalidate the respective series instead of masquerading as zeros.
function groundHistoryV2(hourly, dateKey) {
  const byDay = new Map();
  for (let i = 4; i > 0; i--) byDay.set(offsetWeatherDateV2(dateKey, -i), []);
  for (const [index, stamp] of (hourly.time || []).entries()) byDay.get(stamp.slice(0, 10))?.push(index);
  const totals = (keys) => {
    const days = [];
    for (const indexes of byDay.values()) {
      // A gap (including a skipped local hour at a clock change) is
      // insufficient evidence for a dry surface. Repeated fall hours are OK.
      if (new Set(indexes.map((i) => hourly.time[i].slice(11, 13))).size !== 24) return null;
      let sum = 0;
      for (const i of indexes) for (const key of keys) {
        const value = numericReading(hourly[key], i);
        if (value == null || value < 0) return null;
        sum += value;
      }
      days.push(sum);
    }
    return days;
  };
  const total = (values) => values == null ? null : Number(values.reduce((a, b) => a + b, 0).toFixed(2));
  const rain = totals(["rain", "showers"]);
  return {days: 4, rainMm: total(rain), wetDays: rain?.filter((v) => v >= 1).length ?? null,
    snowfallCm: total(totals(["snowfall"]))};
}

function buildSnapshot(json, timeWindowKey = "day", {dateKey, timeWindow, surfaceHistory = false} = {}) {
  const hourly = json?.hourly || {};
  const nominalHours = windowHours(timeWindowKey);
  const range = clockRangeKeyV2(timeWindow);
  const [start, end] = range ? range.split(":").map(Number) : [];
  const overnight = range && end < start;
  const nextDate = range && (overnight || end > 1380) ? offsetWeatherDateV2(dateKey, 1) : null;
  const dated = dateKey && Array.isArray(hourly.time);
  const hourEntries = dated ? hourly.time.flatMap((stamp, i) => {
    const day = stamp.slice(0, 10);
    const hour = Number(stamp.slice(11, 13));
    if (range) {
      // Include the hourly samples bracketing the exact local interval.
      const offset = (day === nextDate ? 24 : 0) + hour;
      const inRange = (day === dateKey || day === nextDate) && offset >= Math.floor(start / 60) &&
        offset <= Math.ceil(end / 60) + (overnight ? 24 : 0);
      return inRange ? [{i, hour, stamp}] : [];
    }
    return day === dateKey && nominalHours.includes(hour) ? [{i, hour, stamp}] : [];
  }) : (range ? Array.from({length: Math.min(24, Math.ceil(end / 60) + 1) - Math.floor(start / 60)},
    (_, i) => i + Math.floor(start / 60)) : nominalHours)
    .filter((hour) => [hourly.temperature_2m, hourly.weather_code, hourly.wind_speed_10m].some((values) => hour < (values?.length || 0)))
    .map((hour) => ({i: hour, hour}));
  const pick = (field) => hourEntries.map(({i}) => numericReading(hourly[field], i)).filter((value) => value != null);
  const temperature = pick("temperature_2m");
  const apparent = pick("apparent_temperature");
  const precipitation = pick("precipitation_probability");
  const codes = pick("weather_code");
  const wind = pick("wind_speed_10m");
  const rain = pick("rain").concat(pick("showers"));
  const snow = pick("snowfall");
  const maxWind = max(wind);
  const willSnow = codes.some((code) => SNOW_CODES.has(code)) || snow.some((value) => value > 0);
  const willRain = codes.some((code) => RAIN_CODES.has(code)) || rain.some((value) => value > 0) ||
    (!willSnow && precipitation.some((value) => value >= 40));
  const historyStart = dated ? offsetWeatherDateV2(dateKey, -2) : null;
  const weatherHistory = dated ? hourly.time.flatMap((stamp, i) => {
    const day = stamp.slice(0, 10);
    return day >= historyStart && day < dateKey ? [i] : [];
  }) : [];
  const sumHistory = (field) => {
    const values = weatherHistory.map((i) => numericReading(hourly[field], i)).filter((value) => value != null);
    const days = new Set(weatherHistory.map((i) => hourly.time[i].slice(0, 10)));
    return days.size === 2 && values.length === weatherHistory.length && values.length >= 47 ?
      Number(values.reduce((sum, v) => sum + v, 0).toFixed(2)) : null;
  };
  const lastRain = sumHistory("rain");
  const lastShowers = sumHistory("showers");
  const recentRainMm = lastRain == null || lastShowers == null ? null : Number((lastRain + lastShowers).toFixed(2));
  const localSnowDepthM = max(pick("snow_depth"));
  return {
    timeWindowKey,
    localHours: hourEntries.map(({hour}) => hour),
    exactLocalTime: range ? timeWindow.label : null,
    temperatureC: temperature,
    weatherCode: codes,
    precipitationProbability: precipitation,
    windKph: wind,
    representativeTempC: average(temperature),
    minTempC: min(temperature),
    maxTempC: max(temperature),
    minApparentTempC: min(apparent),
    maxApparentTempC: max(apparent),
    willRain,
    isRainy: willRain,
    willSnow,
    isWindy: maxWind != null ? maxWind >= 30 : false,
    maxWindKph: maxWind,
    maxWindGustKph: max(pick("wind_gusts_10m")),
    precipitationProbabilityMax: max(precipitation),
    recentRainMm,
    ...(surfaceHistory && dated ? {groundHistory: groundHistoryV2(hourly, dateKey)} : {}),
    recentSnowfallCm: sumHistory("snowfall"),
    localSnowDepthM,
    timezone: String(json?.timezone || ""),
  };
}

function normalizeLocationQueryTextV2(value) {
  return String(value || "").trim().replace(/[.!?]+$/g, "").replace(/\s+/g, " ");
}

function foldLocationAliasKeyV2(value) {
  return normalizeLocationQueryTextV2(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function canonicalLocationQueryV2(value) {
  const normalized = normalizeLocationQueryTextV2(value);
  if (!normalized) return "";
  return LOCATION_ALIASES_V2.get(foldLocationAliasKeyV2(normalized)) || normalized;
}

function locationQueryCandidatesV2(query) {
  const raw = normalizeLocationQueryTextV2(query);
  if (!raw) return [];
  const stripped = raw.replace(/^(?:(?:ja\s+)?(?:idem|ideme|pojdem|pojdeme|chystam\s+sa|chystáme\s+sa|chystame\s+sa)\s+)?(?:do|na|v|vo|k|ku|to|in|at)\s+/iu, "").trim();
  const canonical = canonicalLocationQueryV2(stripped || raw);
  // Search the best semantic candidate first. Raw conversational text stays as
  // a fallback for POIs/phrases where the preposition is genuinely useful.
  return [...new Set([canonical, stripped, raw].filter(Boolean))];
}

function openMeteoGranularityV2(result) {
  const featureCode = String(result?.feature_code || result?.featureCode || "").trim().toUpperCase();
  if (featureCode === "CONT") return "continent";
  if (["MTS", "HLLS"].includes(featureCode)) return "range";
  if (["MT", "PK", "PKS", "HLL", "PASS"].includes(featureCode)) return "poi";
  if (/^PCL/.test(featureCode)) return "country";
  if (/^ADM1/.test(featureCode)) return "region";
  if (/^ADM[2-5]/.test(featureCode)) return "locality";
  return "locality";
}

function nominatimGranularityV2(result) {
  const type = String(result?.addresstype || result?.type || "").trim().toLowerCase();
  if (type === "continent") return "continent";
  if (["mountain_range", "massif"].includes(type)) return "range";
  if (type === "country") return "country";
  if (["state", "region", "province"].includes(type)) return "region";
  if (["city", "town", "village", "municipality", "borough", "suburb", "quarter", "neighbourhood"].includes(type)) return "locality";
  if (["house", "building", "amenity", "attraction", "tourism", "hut", "hotel", "station", "peak", "trailhead"].includes(type)) return "poi";
  const category = String(result?.class || "").trim().toLowerCase();
  if (["tourism", "amenity", "building", "leisure", "natural"].includes(category)) return "poi";
  return "locality";
}

function locationIsTooBroadForWeatherV2(location) {
  return ["country", "continent", "range", "ambiguous"]
    .includes(String(location?.granularity || "").trim().toLowerCase());
}

function openMeteoLocationFromJsonV2(json) {
  const result = Array.isArray(json?.results) ? json.results[0] : null;
  const lat = Number(result?.latitude);
  const lng = Number(result?.longitude);
  if (!result || !validCoordinatesV2(result.latitude, result.longitude)) return null;
  const labelParts = [result.name, result.admin1, result.country]
    .map((value) => String(value || "").trim())
    .filter(Boolean);
  return {
    providerId: `openmeteo:${String(result.id || `${lat},${lng}`)}`,
    label: labelParts.join(", "),
    lat,
    lng,
    source: "open-meteo-geocoding",
    ...(result.timezone ? {timezone: String(result.timezone).slice(0, 80)} : {}),
    granularity: openMeteoGranularityV2(result),
    countryCode: String(result.country_code || "").trim().toUpperCase() || null,
  };
}

function nominatimLocationFromJsonV2(json, query) {
  const result = Array.isArray(json) ? json[0] : null;
  const lat = Number(result?.lat);
  const lng = Number(result?.lon);
  if (!result || !validCoordinatesV2(result.lat, result.lon)) return null;
  const osmType = String(result.osm_type || "place").trim().toLowerCase() || "place";
  const osmId = String(result.osm_id || `${lat},${lng}`).trim();
  const label = String(result.display_name || result.name || query || "").trim().slice(0, 500);
  if (!label) return null;
  return {
    providerId: `nominatim:${osmType}:${osmId}`,
    label,
    lat,
    lng,
    source: "openstreetmap-nominatim",
    granularity: nominatimGranularityV2(result),
    countryCode: String(result?.address?.country_code || "").trim().toUpperCase() || null,
  };
}

// Bound both headers and response-body reads. The race also protects the turn
// when a transport does not honor AbortSignal (for example via a proxy).
async function withinProviderTimeV2(run, ms, code) {
  const controller = new AbortController();
  let deadline;
  try {
    return await Promise.race([
      Promise.resolve().then(() => run(controller.signal)),
      new Promise((_, reject) => {
        deadline = setTimeout(() => {
          reject(Object.assign(new Error(code), {code}));
          controller.abort();
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
}

async function resolveOpenMeteoLocationCandidateV2(fetchImpl, query, signal) {
  const url = "https://geocoding-api.open-meteo.com/v1/search?" + new URLSearchParams({
    name: query,
    count: "5",
    language: "sk",
    format: "json",
  }).toString();
  const response = await fetchImpl(url, {headers: {Accept: "application/json"}, signal});
  if (!response.ok) throw new Error(`open_meteo_geocoding_http_${response.status}`);
  return openMeteoLocationFromJsonV2(await response.json());
}

async function resolveNominatimLocationCandidateV2(fetchImpl, query, signal) {
  const url = "https://nominatim.openstreetmap.org/search?" + new URLSearchParams({
    q: query,
    format: "jsonv2",
    addressdetails: "1",
    limit: "5",
    "accept-language": "sk,en",
  }).toString();
  const response = await fetchImpl(url, {signal, headers: {
    Accept: "application/json",
    "Accept-Language": "sk,en;q=0.8",
    "User-Agent": "OOTD-AI-Stylist-V2/1.0",
  }});
  if (!response.ok) return null;
  return nominatimLocationFromJsonV2(await response.json(), query);
}

function createOpenMeteoLocationResolverV2({
  fetchImpl = fetch, providerTimeoutMs = 3_000, lookupBudgetMs = 7_000,
} = {}) {
  return Object.freeze({
    async resolve(query) {
      const deadlineAt = performance.now() + lookupBudgetMs;
      const candidates = locationQueryCandidatesV2(query);
      for (const candidate of candidates) {
        for (const lookup of [resolveOpenMeteoLocationCandidateV2, resolveNominatimLocationCandidateV2]) {
          const remaining = deadlineAt - performance.now();
          if (remaining <= 0) return null;
          try {
            const place = await withinProviderTimeV2((signal) => lookup(fetchImpl, candidate, signal),
                Math.min(remaining, providerTimeoutMs), "stylist_geocode_timeout");
            if (place) return place;
          } catch (_) {
            // A transient error on one provider must not prevent the alternate
            // provider from returning genuine location evidence.
          }
        }
      }
      return null;
    },
  });
}

function validCoordinatesV2(lat, lng) {
  const valid = (value, limit) => (typeof value === "number" ||
    (typeof value === "string" && value.trim().length > 0)) && Math.abs(Number(value)) <= limit;
  return valid(lat, 90) && valid(lng, 180);
}

function createOpenMeteoWeatherToolV2({fetchImpl = fetch, clock = () => Date.now(), forecastTimeoutMs = 5_000} = {}) {
  return Object.freeze({
    async getForecast({location, date, timeWindow, surfaceHistory = false}) {
      const dateKey = String(date?.dateKey || "").trim();
      if (!dateKey || !location || !validCoordinatesV2(location.lat, location.lng)) {
        throw new TypeError("open_meteo_weather_target_invalid");
      }
      const range = clockRangeKeyV2(timeWindow);
      const [start, end] = range ? range.split(":").map(Number) : [];
      const startDate = offsetWeatherDateV2(dateKey, surfaceHistory ? -4 : -2);
      const endDate = offsetWeatherDateV2(dateKey, range && (end < start || end > 1380) ? 1 : 0);
      if (!startDate || !endDate) throw new TypeError("open_meteo_weather_date_invalid");
      const url = "https://api.open-meteo.com/v1/forecast?" + new URLSearchParams({
        latitude: String(location.lat),
        longitude: String(location.lng),
        hourly: "temperature_2m,apparent_temperature,precipitation_probability,weather_code,wind_speed_10m,wind_gusts_10m,rain,showers,snowfall,snow_depth",
        timezone: "auto",
        start_date: startDate,
        end_date: endDate,
      }).toString();
      const json = await withinProviderTimeV2(async (signal) => {
        const response = await fetchImpl(url, {headers: {Accept: "application/json"}, signal});
        if (!response.ok) throw new Error(`open_meteo_weather_http_${response.status}`);
        return response.json();
      }, forecastTimeoutMs, "stylist_forecast_timeout");
      const timeWindowKey = String(timeWindow?.key || "day");
      const snapshot = buildSnapshot(json, timeWindowKey, {dateKey, timeWindow, surfaceHistory});
      if (!snapshot.temperatureC.length) throw new Error("weather_window_unavailable");
      return {
        locationProviderId: location.providerId,
        dateKey,
        timeWindowKey,
        fetchedAt: new Date(clock()).toISOString(),
        source: "open-meteo",
        clockRangeKey: range,
        snapshot,
      };
    },
  });
}

module.exports = {
  withinProviderTimeV2,
  validCoordinatesV2,
  buildSnapshot,
  matchesWeatherWindowV2,
  canonicalLocationQueryV2,
  createOpenMeteoLocationResolverV2,
  createOpenMeteoWeatherToolV2,
  foldLocationAliasKeyV2,
  locationIsTooBroadForWeatherV2,
  localCountryLocationHintV2,
  locationQueryCandidatesV2,
  normalizeCountryNameV2,
  nominatimGranularityV2,
  nominatimLocationFromJsonV2,
  normalizeLocationQueryTextV2,
  openMeteoGranularityV2,
  openMeteoLocationFromJsonV2,
  resolveNominatimLocationCandidateV2,
  resolveOpenMeteoLocationCandidateV2,
  windowHours,
};
