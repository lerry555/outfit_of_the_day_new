"use strict";

const {
  isActivityOnlyLocationQueryV2, locationRegionScopeV2,
  normalizeLocationIntentTextV2: normalized, scopedLocationQueryV2,
} = require("./guarded_location_resolver_v2");
const {localCountryLocationHintV2} = require("./open_meteo_ports_v2");
const {parseDeterministicDateV2} = require("./stylist_deterministic_shell_v2");

const PERIODS = new Map([
  ["rano", "morning"], ["dopoludnia", "morning"], ["napoludnie", "noon"], ["na obed", "noon"],
  ["poobede", "afternoon"], ["popoludni", "afternoon"], ["vecer", "evening"], ["v noci", "night"],
]);

function explicitPeriodV2(value) {
  const matches = String(value || "").match(/\b(?:r[aá]no|dopoludnia|napoludnie|na obed|poobede|popoludn[ií]|ve[cč]er|v noci)(?=\s|[,.!?]|$)/giu);
  if (matches?.length !== 1) return null;
  const label = matches[0].toLowerCase();
  return {key: PERIODS.get(normalized(label)), label, source: "user_time_period"};
}

const CORRECTION = /^(?:(?:nie|pardon|prepáč|prepac|oprava|zmena plánu|zmena planu|tak nakoniec|nakoniec|vlastne|radšej|radsej|myslel(?:a)? som)[,:\s]+)+/iu;
const PLACE_PREFIX = /^(?:(?:to\s+)?(?:bude(?:\s+to)?|je to|idem[e]?|p[oô]jdem[e]?|cie[ľl] je|miesto je)\s+)?(?:(?:v lese|do lesa|na kopci|na svahu|na s[aá]nky)\s+)?(?:pri|neďaleko|nedaleko|v okol[ií]|okolo|do|vo?|na)\s+(?:(?:mesta|obce|meste|obci)\s+)?/iu;

// Restrict the fallback to a bounded place phrase. Never feed an arbitrary
// pending reply to a search provider. Keep the user's explicit qualifiers even
// if planning omitted them or selected an unrelated namesake.
function outdoorPlaceV2(value, {pendingPlace, previous, newRequest, proposedQuery} = {}) {
  const raw = String(value || "").replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
  const correction = CORRECTION.test(raw);
  const nearby = /(?:^|\s)(?:pri|neďaleko|nedaleko|v okol[ií]|okolo)\s+/iu.test(raw);
  if (!pendingPlace && !correction && !nearby && !newRequest) return null;
  let phrase = raw.replace(CORRECTION, "").replace(/^(?:dnes|zajtra|pozajtra)\s+/iu, "");
  if (newRequest) {
    // Limit extraction within a substantive request to an actual place marker.
    const marker = phrase.match(/(?:^|\s)(?:pri|v okol[ií]|ne[dď]aleko|v|vo|do)\s+(?!les[ae]\b)([^!?]+)$/iu);
    if (!marker) return null;
    phrase = marker[0].trim();
  }
  phrase = phrase.replace(PLACE_PREFIX, "")
    .replace(/\s+(?:s dc[eé]rou|na huby|na s[aá]nky|a (?:chcem|potrebujem)|[čc]o si|dnes|zajtra|pozajtra|r[aá]no|ve[cč]er|poobede|popoludn[ií]|(?:(?:o|od|okolo)\s+)?\d{1,2}:).*/iu, "")
    .replace(/[,.\s]+$/, "").trim();
  if (!phrase || phrase.length > 135 || !/^[\p{L}\p{M}][\p{L}\p{M}\s,.'’\-]*$/u.test(phrase) ||
      isActivityOnlyLocationQueryV2(phrase) ||
      /\b(?:bude|idem|ideme|zajtra|pozajtra|dnes|vecer|rano|poobede|neviem|chcem|potrebujem|obleci?e?t|outfit|huby|sanky|lese|lesa|mozem|preco|ako|myslis|mam|prosim|dakujem|rozumiem)\b/.test(normalized(phrase))) return null;

  let {query, countryCode, region} = locationRegionScopeV2(phrase);
  if (!query || query.split(" ").length > 6) return null;
  if (previous?.granularity === "ambiguous") {
    const knownRegion = previous.regions?.find((name) => normalized(name) === normalized(query));
    if (knownRegion) {
      query = previous.label;
      region = knownRegion;
    }
  }
  // Accept a nominative suggested by the planner only for a matching
  // inflected name. Never let it append an unconfirmed state, country or city.
  const proposal = locationRegionScopeV2(proposedQuery).query;
  const spoken = normalized(query);
  if (proposal && spoken.length >= 5 && spoken.endsWith("e") &&
      normalized(proposal) === spoken.slice(0, -1) + "a") query = proposal;
  if (localCountryLocationHintV2(query) && !region && !countryCode) return null;
  const scope = countryCode || (!newRequest && previous?.countryCode) || null;
  return {query: scopedLocationQueryV2(region ? query + ", " + region : query, scope),
    countryCode, nearby, correction};
}

// Anchor relative words to the instant they were uttered, not to the next
// message or the phone's calendar. Resolve once when the destination is known.
function applyDestinationDateV2(context, zone) {
  const date = context.date;
  if (!zone || !Number.isFinite(date?.spokenAt) || date.resolvedZone || !date.label ||
      date.source !== "deterministic_user_text") return false;
  let today;
  try {
    today = new Intl.DateTimeFormat("sv-SE", {timeZone: zone, year: "numeric",
      month: "2-digit", day: "2-digit"}).format(new Date(date.spokenAt));
  } catch (_) {
    return false;
  }
  const parsed = parseDeterministicDateV2(date.label, today);
  if (!parsed) return false;
  const changed = date.dateKey !== parsed.dateKey;
  context.date = {...date, dateKey: parsed.dateKey, resolvedZone: zone};
  if (changed) context.weather = null;
  return changed;
}

module.exports = {applyDestinationDateV2, explicitPeriodV2, outdoorPlaceV2};
