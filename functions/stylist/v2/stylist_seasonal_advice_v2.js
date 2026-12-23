"use strict";

const {normalizeLocationIntentTextV2: normalize} = require("./guarded_location_resolver_v2");
const {explicitPeriodV2} = require("./stylist_outdoor_context_v2");

const SEASONS = [
  ["spring", "jar", /\b(?:(?:na|cez) jar|jarn(?:y|u|e|om|ym) (?:outfit|look|oblecenie|kombinaciu)|for (?:the )?spring|spring (?:outfit|look))\b/u],
  ["summer", "leto", /\b(?:na leto|v lete|cez leto|letn(?:y|u|e|om|ym) (?:outfit|look|oblecenie|kombinaciu)|for (?:the )?summer|summer (?:outfit|look))\b/u],
  ["autumn", "jeseň", /\b(?:(?:na|v|cez) jesen(?:i)?|jesenn(?:y|u|e|om|ym) (?:outfit|look|oblecenie|kombinaciu)|for (?:the )?(?:autumn|fall)|(?:autumn|fall) (?:outfit|look))\b/u],
  ["winter", "zima", /\b(?:na zimu|v zime|cez zimu|zimn(?:y|u|e|om|ym) (?:outfit|look|oblecenie|kombinaciu)|for (?:the )?winter|winter (?:outfit|look))\b/u],
];
const OUTFIT_REQUEST = /\b(?:outfit\w*|look\w*|co si (?:mam )?(?:dat|obliect)|co na seba|skombinuj|oblecenie|kombinaciu)\b/u;
const NON_CASUAL_PLAN = /\b(?:divadl\w*|theatre|opera|svadb\w*|wedding|ples\w*|pohovor\w*|interview|koncert\w*|concert|festival\w*|oslav\w*|birthday|zapas\w*|stadion\w*|match|tura|turu|turistik\w*|hiking|trek\w*|vylet\w*|trip|dovolen\w*|cestuj\w*|lietad\w*|letisk\w*|camping|kemp\w*|hory|horach|hora\w*|les|lese|lesa|lesn\w*|hub\w*|mushroom\w*|sank\w*|sled\w*|lyz\w*|ski\w*|rybar\w*|na ryby|fishing)\b/u;
const SPECIFIC_WEATHER_PLAN = /\b(?:dnes|zajtra|pozajtra|teraz|hned|o chvilu|pondel\w*|utor\w*|stredu|stredy|stvrtok|stvrtku|piatok|piatku|sobot\w*|nedel\w*|vtedy|konkretn\w* (?:den|hodin\w*)|predpoved\w*|pocasie|pocasia|pocasiu|forecast|weather|will it rain|today|tomorrow|tonight)\b/u;
const NEGATED_SEASON = /\b(?:nie|namiesto|okrem|bez) (?:na |v |cez )?(?:leto|lete|zim\w*|jar\w*|jesen\w*)\b/u;

function explicitOutfitSeasonV2(input) {
  const text = normalize(input);
  if (NEGATED_SEASON.test(text)) return null;
  const matches = SEASONS.filter(([, , pattern]) => pattern.test(text));
  if (matches.length !== 1) return null;
  const [[season, label]] = matches;
  return {season, label};
}

// A season is a styling preference, never a forecast date. Use no weather only
// for general outfit advice, not a particular occasion/outing scheduled for a
// day or hour. A legacy open local clarification is eligible to exit the loop.
function seasonalOutfitAdviceV2({request, originalMessage, pending, outfitBrief, parsedDate, providedClock}) {
  const input = String(originalMessage || request?.latestUserInput || "").trim();
  const normalized = normalize(input);
  const isPendingLocal = pending?.actionId === "outing_local" &&
    ["date", "timeWindow", "currentLocationObservation", "destination"].includes(pending.field);
  if (!input || request?.explicitUiActionId || pending && !isPendingLocal) return null;
  const previous = isPendingLocal ? String(outfitBrief?.summary || "").trim() : "";
  const activeSeason = explicitOutfitSeasonV2(input) ||
    (isPendingLocal && !SEASONS.some(([, , pattern]) => pattern.test(normalized)) ? explicitOutfitSeasonV2(previous) : null);
  if (!activeSeason || !isPendingLocal && !OUTFIT_REQUEST.test(normalized) ||
      parsedDate?.dateKey || providedClock || explicitPeriodV2(input)) return null;
  // An unparsed but visibly date-/time-specific request is also not a loose
  // season. Check the original brief on a legacy local continuation.
  const whole = [previous, input].filter(Boolean).join(" ");
  const allText = normalize(whole);
  if (NON_CASUAL_PLAN.test(allText) || SPECIFIC_WEATHER_PLAN.test(allText) ||
      /\b\d{1,2}\s*[.:/]\s*\d{1,2}\b/u.test(whole) ||
      /\b\d{1,2}\s+(?:januar\w*|februar\w*|marec|marca|april\w*|maj\w*|jun\w*|jul\w*|august\w*|september|septembra|oktober|oktobra|november|novembra|december|decembra)\b/u.test(allText) ||
      /\b(?:o|od|okolo|around|at)\s+\d{1,2}\s*(?:h\b|hod\w*|am\b|pm\b)/u.test(allText)) return null;
  const summary = previous && previous !== input ? `Pôvodné zadanie: ${previous}\nDoplnenie: ${input}` : input;
  return {
    ...activeSeason,
    summary: summary.length <= 800 ? summary : summary.slice(0, 800),
    constraint: `Sezóna: ${activeSeason.label}. Ide o všeobecnú sezónnu kombináciu, nie o konkrétnu predpoveď.`,
  };
}

module.exports = {explicitOutfitSeasonV2, seasonalOutfitAdviceV2};
