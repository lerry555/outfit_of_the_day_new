"use strict";

const {parseDateKeyV2, parseDeterministicDateV2} = require("./stylist_deterministic_shell_v2");
const {locationIsTooBroadForWeatherV2} = require("./open_meteo_ports_v2");

const forecastCue = /\b(?:pocasie|predpoved|teplot\w*|prsat|snezit|zrazk\w*)\b/;
const outfitCue = /\b(?:outfit\w*|oblec\w*|zobut|obut|nosit|vrstv\w*|bund\w*|prsiplast\w*)\b|\bna seba\b|\bco (?:si )?(?:mam dat|mame dat|si dat)\b/;
const weatherQuestion = /\?|^(?:(?:a|ahoj|prosim) )?(?:(?:ake|aka|aky|ako|kolko|kedy|bude|ma|maju|hlasia|pozri|povedz|zisti|ukaz)\b|(?:pocasie|predpoved|teplota)\b)/;
const metaQuestion = /^(?:(?:a|ale) )?(?:preco|naco|na co|odkial|co znamena|co je)\b/;
const dayCue = /\b(?:dnes|zajtra|pozajtra|pondel\w*|utor\w*|stred\w*|stvrt\w*|piat\w*|sobot\w*|nedel\w*)\b|\b\d{1,2}\.\s*\d{1,2}\./;
const locationStop = /\s+((?:na\s+)?(?:dnes|zajtra|pozajtra|r[aá]no|dopoludnia|napoludnie|na obed|poobede|popoludn[ií]|ve[cč]er|v noci|cez de[nň])\b|(?:o|okolo|cca)\s+\d|(?:v|vo|na)\s+(?:pondelok|utorok|stredu|[sš]tvrtok|piatok|sobotu|nede[lľ]u)\b)/iu;

function fold(value) {
  return String(value || "").normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase().replace(/\s+/g, " ").trim();
}

function standaloneForecastRequestV2(value, todayDateKey) {
  const raw = String(value || "").trim();
  const folded = fold(raw);
  if (!forecastCue.test(folded) || !weatherQuestion.test(folded) ||
      outfitCue.test(folded) || metaQuestion.test(folded)) {
    return null;
  }
  const parsed = parseDeterministicDateV2(raw, todayDateKey);
  const date = parsed || (!dayCue.test(folded) && parseDateKeyV2(todayDateKey)
    ? {dateKey: todayDateKey} : null);
  let place = "";
  for (const match of raw.matchAll(/(?:^|\s)(?:v|vo|pre)\s+/giu)) {
    const tail = raw.slice(match.index + match[0].length).replace(/[?!.]+$/, "");
    const candidate = tail.split(locationStop)[0].trim();
    if (/^(?:noci|nede[lľ]u|sobotu|piatok|[sš]tvrtok|stredu|utorok|pondelok|t[oy]mto [mt][iy]est[eoa]|mojom meste|najbli[zž][sš][ií]\b)/iu.test(candidate)) continue;
    if (!/^[\p{L}][\p{L}\p{M}\d ',.-]{0,105}$/u.test(candidate)) continue;
    place = candidate;
    break;
  }

  const clock = folded.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/) ||
    folded.match(/\b(?:o|okolo|cca)\s+([01]?\d|2[0-3])(?=\s*(?:$|[?!.,]|hod\b|rano\b|vecer\b|v\b|vo\b))/);
  const named = [
    ["morning", "ráno", /\b(?:rano|dopoludnia)\b/],
    ["noon", "na obed", /\b(?:napoludnie|na obed)\b/],
    ["afternoon", "popoludní", /\b(?:popoludni|poobede)\b/],
    ["evening", "večer", /\bvecer\b/],
    ["night", "v noci", /\bv noci\b/],
  ].find(([, , pattern]) => pattern.test(folded));
  let timeWindow = named ? {key: named[0], label: named[1]} : {key: "day", label: ""};
  if (clock) {
    let hour = Number(clock[1]);
    if (!clock[2] && hour >= 1 && hour <= 11 &&
        ["afternoon", "evening"].includes(timeWindow.key)) hour += 12;
    const minute = Number(clock[2] || 0);
    const key = hour < 6 || hour >= 23 ? "night" : hour < 12 ? "morning" :
      hour < 17 ? "afternoon" : "evening";
    timeWindow = {key, label: `o ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      startMinute: hour * 60 + minute, endMinute: hour * 60 + minute};
  }
  return {date, timeWindow, place};
}

function freshGps(observation, now) {
  if (!observation || observation.source !== "device_gps" ||
      typeof observation.label !== "string" || !observation.label.trim() ||
      !Number.isFinite(observation.lat) || Math.abs(observation.lat) > 90 ||
      !Number.isFinite(observation.lng) || Math.abs(observation.lng) > 180) return null;
  const observed = Date.parse(observation.observedAt);
  const age = now - observed;
  return Number.isFinite(age) && age >= 0 && age <= 30 * 60 * 1000 ? observation : null;
}

function asChat(assistantText) {
  return {action: "chat", assistantText, display: {kind: "none", itemIds: []}};
}

function forecastPendingMarker(request) {
  return {
    kind: "forecast_place",
    date: {dateKey: request.date.dateKey},
    timeWindow: {...request.timeWindow},
  };
}

function forecastPlaceReply(value, pending) {
  if (pending?.kind !== "forecast_place" ||
      !parseDateKeyV2(pending.date?.dateKey) ||
      !["day", "morning", "noon", "afternoon", "evening", "night"].includes(pending.timeWindow?.key)) {
    return null;
  }
  const place = String(value || "").trim().replace(/^(?:v|vo|pre)\s+/iu, "").replace(/\.$/, "");
  const normalized = fold(place);
  if (!/^[\p{L}][\p{L}\p{M} .,'-]{0,80}$/u.test(place) ||
      normalized.split(" ").length > 5 ||
      dayCue.test(normalized) || outfitCue.test(normalized) ||
      /\b(?:ano|nie|neviem|jedno|dakujem|ahoj|dobre|jasne|okej|ok|rano|vecer|noc|preco|co|ako|kedy|kde|kolko|chcem|idem|mam|potrebujem|zmen|skus|povedz|ukaz|vysvetli|zabudni|nechaj|staci|prosim|sprav|urob)\b/.test(normalized)) {
    return null;
  }
  return {date: pending.date, timeWindow: pending.timeWindow, place};
}

async function standaloneForecastDecisionV2({
  latestUserInput, todayDateKey, currentLocationObservation, now = Date.now(),
  weatherTool, locationResolver, pending = null,
}) {
  const request = standaloneForecastRequestV2(latestUserInput, todayDateKey) ||
    forecastPlaceReply(latestUserInput, pending);
  if (!request) return null;
  if (!request.date) return asChat("Na ktorý dátum chceš predpoveď?");

  let location;
  try {
    location = request.place ? await locationResolver.resolve(request.place) :
      freshGps(currentLocationObservation, now);
  } catch (_) {
    location = null;
  }
  if (!location || !Number.isFinite(location.lat) || !Number.isFinite(location.lng) ||
      (request.place && locationIsTooBroadForWeatherV2(location))) {
    const decision = asChat(request.place
      ? "Na predpoveď potrebujem presnejšie miesto. Napíš prosím mesto aj s termínom."
      : "Pre ktoré mesto? Napíš napríklad „Počasie v Martine zajtra ráno“.");
    return {...decision, forecastPendingV2: forecastPendingMarker(request)};
  }

  const [, month, day] = request.date.dateKey.split("-");
  const time = request.timeWindow.label ? ` ${request.timeWindow.label}` : "";
  const whereWhen = `${location.label}, ${Number(day)}. ${Number(month)}.${time}`;
  try {
    const {snapshot} = await weatherTool.getForecast({
      location, date: request.date, timeWindow: request.timeWindow,
    });
    const {minTempC, maxTempC, precipitationProbabilityMax, maxWindGustKph} = snapshot || {};
    if (!Number.isFinite(minTempC) || !Number.isFinite(maxTempC) || minTempC > maxTempC) {
      throw new Error("forecast_missing_temperature");
    }
    const low = Math.round(minTempC);
    const high = Math.round(maxTempC);
    const temp = low === high ? `${low} °C` : `${low} až ${high} °C`;
    const extras = [];
    if (snapshot.willSnow === true) extras.push("môže snežiť");
    else if (snapshot.willRain === true) extras.push("môže pršať");
    else if (Array.isArray(snapshot.weatherCode) && snapshot.weatherCode.length) {
      const byKind = snapshot.weatherCode.reduce((counts, code) => {
        const label = {0: "jasno", 1: "prevažne jasno", 2: "polooblačno", 3: "oblačno",
          45: "hmla", 48: "hmla"}[code];
        if (label) counts.set(label, (counts.get(label) || 0) + 1);
        return counts;
      }, new Map());
      const main = [...byKind].sort((a, b) => b[1] - a[1])[0];
      if (main) extras.push(main[0]);
    }
    if (Number.isFinite(precipitationProbabilityMax)) {
      extras.push(`pravdepodobnosť zrážok do ${Math.round(precipitationProbabilityMax)} %`);
    }
    if (Number.isFinite(maxWindGustKph) && maxWindGustKph >= 30) {
      extras.push(`nárazy vetra do ${Math.round(maxWindGustKph)} km/h`);
    }
    return asChat(`${whereWhen}: ${temp}${extras.length ? ", " + extras.join(", ") : ""}.`);
  } catch (_) {
    return asChat(`Predpoveď sa mi teraz nepodarilo načítať (${whereWhen}).`);
  }
}

module.exports = {standaloneForecastRequestV2, standaloneForecastDecisionV2};
