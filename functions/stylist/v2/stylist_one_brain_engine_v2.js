"use strict";

const {wardrobeInventoryIntentV2,wardrobeInventoryDecisionV2}=require("./stylist_wardrobe_inventory_v2");
const {personalStyleConsultationV2,styleConsultationReplyV2,styleConsultationDecisionV2}=require("./stylist_style_consultation_v2");
const {seasonalOutfitAdviceV2}=require("./stylist_seasonal_advice_v2");
const {standaloneForecastDecisionV2}=require("./stylist_standalone_forecast_v2");
const {naturalizePracticalLanguageV2} = require("./stylist_practical_language_v2");
const {clickedSwapIdV2, clickedSwapCategoryV2, planClickedSwapV2} = require("./stylist_clicked_swap_v2");

const {
  MAX_HISTORY,
  bounded,
  clone,
  emptyTerrain,
  validateStylistSessionStateV2,
} = require("./stylist_session_state_v2");
const {validateTurnRequestV2} = require("./stylist_turn_contract_v2");
const {verifiedCoreCoverageV2,coreGapLabelsV2,copyCoreCoverageV2}=require("./stylist_core_coverage_v2");
const {isStylistModelDeadlineV2} = require("./stylist_model_deadline_v2");
const {
  AmbiguousAffirmationError,
  StaleSessionRevisionError,
  runPreflightV2,
} = require("./stylist_preflight_v2");
const {
  RepairableStructuralTurnError,
  SafetyCriticalTurnError,
  isHikingTechnicalFootwearV2,
  requiresHikingTechnicalFootwearV2,
  validateAuthoritativeTurnV2,
} = require("./stylist_turn_validator_v2");
const {
  StylistSessionRepositoryV2Error,
} = require("./stylist_session_repository_v2");
const {
  beginNewScenarioV2,
  restoreScenarioSnapshotV2,
  upsertScenarioSnapshotV2,
} = require("./stylist_scenario_memory_v2");
const {locationIsTooBroadForWeatherV2, localCountryLocationHintV2, matchesWeatherWindowV2, validCoordinatesV2} = require("./open_meteo_ports_v2");
const {applyDestinationDateV2, explicitPeriodV2, explicitTerrainHazardsV2,
  outdoorPlaceV2} = require("./stylist_outdoor_context_v2");
const {prepareOutingV2, outingQuestionV2, venueFactsV2, outingPlaceV2, directOutingTimeV2, completePavedFestivalPlanV2, explicitIndoorTravelOptOutV2, recommendationMentionsCityV2, explicitEventVenueQuestionPlanV2, simpleEventMissingDetailsPlanV2} = require("./stylist_outing_context_v2");
const {categoryMatches} = require("./firestore_wardrobe_tool_v2");
const {routineHomeOutfitV2,itemMatchesEditScopeV2} = require("./stylist_selection_context_v2");
const {safePrefixV2, streamTextV2, validStreamFinalV2} = require("./stylist_semantic_stream_v2");
const {weatherFactPrefixV2}=require("./stylist_weather_fact_stream_v2");
const {groundCasualWorkSneakerV2} = require("./stylist_indoor_compromise_v2");
const {styleGapV2,requiredColorGapV2}=require("./stylist_style_gap_v2");
const {specificStyleGapOfferV2,KIND: PARTNER_PREVIEW, partnerNeedV2, automaticPartnerOutfitV2, outfitPartnerOfferV2, dressCodePartnerOfferV2, partnerPreviewTurnV2, directPartnerIntakeV2} =
  require("./stylist_partner_preview_v2");
const {occasionKindV2, occasionQuestionV2, occasionAnswerV2, mandatoryEventColorV2, itemMatchesEventColorV2, strictFormalDressV2} =
  require("./stylist_occasion_intent_v2");
const {explicitTeamCityContextV2,teamCityContextHintV2,verifiedTeamCityV2,unconfirmedTeamCitySpellingV2}=require("./stylist_event_locality_v2");
const {collapseDuplicateTemperatureRangesSkV2} = require("./stylist_temperature_text_v2");
const {exposedGroundV2} = require("./stylist_ground_evidence_v2");
const {resolvePinnedItemV2, planPinnedEditV2, orderedPinnedIdsV2, narrowPinnedEditV2, itemLabel, formatPinnedPartialReplyV2} =
  require("./stylist_pinned_edit_v2");
const {explicitlyRequiredDressShoesV2, verifiedCasualOnlyFootwearV2,copyFootwearEvidenceV2} = require("./stylist_work_footwear_gap_v2");
const {buildHikingWardrobeCompromiseV2, outdoorRecommendationV2, spectatorStylingLineV2, clubWardrobeContextV2} = require("./stylist_outfit_compromise_v2");
const {geographicRangeMentionV2, geographicRangeContainsV2, broadGeographicRangeHintV2, embeddedCountryLocationScopeV2, isActivityOnlyLocationQueryV2, locationRegionScopeV2, scopedLocationQueryV2, semanticLocationQueryCandidatesV2} = require("./guarded_location_resolver_v2");
const {ONE_BRAIN_MAX_MODEL_CALLS, isDirectPersonalOutfitRequestV2} = require("./openai_one_brain_model_port_v2");
const {
  parseDeterministicDateV2,
  detectDeterministicEditScopeV2,
  storedOutfitPieceExplanationV2,
} = require("./stylist_deterministic_shell_v2");

const TOOL_REQUEST_SCOPES = new Set([
  "current_outfit",
  "current_outfit_plus_category",
  "category",
  "full_relevant",
]);
const SKIP_DIRECTIVE_RE = /\b(neviem|netusim|je mi to jedno|preskoc|preskocme|neries|nechaj tak|nechajme to|kasli na to|zrus to|zabudni na to|bez pocasia|daj mi proste|proste mi daj|vyber proste)\b/;
const EXPLICIT_BEST_EFFORT_RE = /\b(je mi to jedno|preskoc|preskocme|neries|nechaj tak|nechajme to|kasli na to|zrus to|zabudni na to|bez pocasia|daj mi proste|proste mi daj|vyber proste)\b/;
const PENDING_REPLY_DISPOSITIONS = new Set(["none", "answer", "skip", "meta", "unrelated"]);
const SELECTION_ACTIONS = new Set(["generate_outfit", "edit_outfit"]);
const REMOTE_LOCATION_FIELDS = ["eventLocation", "destination"];
const KNOWN_WEATHER_WINDOWS = new Set(["morning", "noon", "afternoon", "evening", "night"]);
const SCHEDULED_EVENT_ACTIVITY_V2 = /^(?:theatr(?:e|er)|divadlo|koncert|concert|festival|circus|cirkus|wedding|svadba|pohovor|interview|gala|ples|oslava|ceremony)(?: |$)/;
const BROAD_CONTINENT_NAMES_V2 = [
  ["america", "Amerika", /^(?:(?:severn\w*|juzn\w*|stredn\w*) )?amerik[aeuy]$|^(?:(?:north|south|central) )?americas?$/],
  ["europe", "Európa", /^(?:europ[aeuy]|europe)$/],
  ["asia", "Ázia", /^(?:azi[aeiu]|asia)$/],
  ["africa", "Afrika", /^(?:afrik[aeuy]|africa)$/],
  ["oceania", "Oceánia", /^(?:oceani[aeiu])$/],
];

function normalizeConversationTextV2(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("sk-SK")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function wantsFullOutfitDisplayV2(value) {
  const spoken = normalizeConversationTextV2(value);
  return !/\b(?:neukaz|nezobraz|neposielaj|nechcem vidiet)\w*\b/u.test(spoken) &&
    /\b(?:ukaz\w*|zobraz\w*|posli\w*|chcem vidiet|daj\w*)\b/u.test(spoken) &&
    /\b(?:(?:cely|kompletny|uplny) (?:aktualny )?outfit|(?:celu|kompletnu|uplnu) (?:aktualnu )?kombinaciu|vsetky (?:kusky|veci) (?:z|v) outfitu)\b/u.test(spoken);
}
function onlyRequestsCurrentFullOutfitV2(value) {
  const spoken = normalizeConversationTextV2(value);
  return wantsFullOutfitDisplayV2(value) &&
    /^(?:(?:a|tak|prosim|teraz|este|vedel by si|mohol by si|mozes|chcem|poprosim)\s+)*(?:ukaz\w*|zobraz\w*|posli\w*|vidiet|daj\w*)\s+(?:(?:mi|prosim|teraz|este|znova|znovu|radsej|uz)\s+)*(?:(?:cely|kompletny|uplny) (?:aktualny )?outfit|(?:celu|kompletnu|uplnu) (?:aktualnu )?kombinaciu|vsetky (?:kusky|veci) (?:z|v) outfitu)(?:\s+(?:prosim|teraz|znova|znovu|este raz))*$/u.test(spoken);
}
function userRequestsBestEffortV2(value) {
  return SKIP_DIRECTIVE_RE.test(normalizeConversationTextV2(value));
}

function userExplicitlyRequestsBestEffortV2(value) {
  return EXPLICIT_BEST_EFFORT_RE.test(normalizeConversationTextV2(value));
}

function explainPendingWeatherQuestionV2(value, pending, state) {
  const field = pending?.field;
  const weatherField = state?.context?.groundingRequirements?.weatherLocationField;
  const isPlace = ["eventLocation", "destination", "currentLocationObservation"].includes(field);
  const isTime = ["date", "timeWindow"].includes(field);
  if (!isPlace && (!isTime || !state?.context?.groundingRequirements?.weatherRequired)) return null;

  const normalized = normalizeConversationTextV2(value);
  // An actual instruction to proceed wins. A question about whether it
  // matters is not the same as the declaration "je mi to jedno".
  if (userRequestsBestEffortV2(value)) return null;
  const optionalLead = "(?:(?:a|ale) )?(?:(?:ci|ved) )?";
  const asksWhetherNeeded = new RegExp(
    `^${optionalLead}(?:to |ti to )?(?:nie je (?:to )?jedno|je (?:to )?jedno|na tom nezalezi|naozaj na tom zalezi|na tom zalezi|je (?:to )?dolezite)(?: (?:ci|vsak|ale|nie))?$`,
  ).test(normalized) || /^(?:(?:a|ale) )?(?:naco|na co|preco|aky je dovod)(?: (?:ti|to|sa|na|pytas|potrebujes|vediet|chces|mesto|cas|miesto|datum|hodinu|je|dolezite))+$/.test(normalized);
  if (!asksWhetherNeeded && !/^(?:a )?(?:preco|naco|na co)$/.test(normalized)) return null;

  const isEvent = field === "eventLocation" || weatherField === "eventLocation";
  const assistantText = isEvent
    ? "Kvôli ceste na podujatie a späť. Mesto a čas mi pomôžu zistiť, či bude vonku chladno alebo mokro, a podľa toho vybrať bundu a obuv. Ak chceš, môžem pokračovať aj bez počasia."
    : isTime
      ? "Pýtam sa kvôli počasiu v čase, keď budeš outfit nosiť. Podľa toho viem odporučiť vhodné vrstvy a obuv. Ak chceš, môžem pokračovať aj bez počasia."
      : "Pýtam sa kvôli počasiu tam, kde budeš outfit nosiť. Podľa teploty a dažďa viem odporučiť vhodné vrstvy a obuv. Ak chceš, môžem pokračovať aj bez počasia.";
  return {action: "chat", assistantText, display: {kind: "none", itemIds: []}};
}

function pendingLocationQueryV2(value) {
  return String(value || "")
    .trim()
    .replace(/\s*[:;]-?[dDpP)]+\s*$/u, "")
    .trim()
    .slice(0, 160);
}

function userClockWindowV2(value) {
  const text = String(value || "");
  const match = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/u) ||
    text.match(/\b(?:o|okolo|cca)\s+([01]?\d|2[0-3])\.([0-5]\d)\b/iu) ||
    // Common Slovak shorthand ("v sobotu o 14.", "okolo 17, v meste").
    // Require a time cue and a safe end boundary; never turn a price, age,
    // duration or date into a clock just because it contains a number.
    text.match(/\b(?:o|okolo|cca)\s+([01]?\d|2[0-3])(?=\s*(?:[.!?,;](?!\d)|$|(?:hodine|hod\.|ráno|večer|poobede|popoludní|idem|ideme|p[ôo]jdem|p[ôo]jdeme|za[čc][íi]na|m[áa]m|budem|budeme|bude|sa|pr[íi]dem|pr[íi]deme|doraz[íi]m|na|v|vo|do)\b))/iu);
  if (!match) return null;
  let hour = Number(match[1]);
  const suffix = text.slice(match.index+match[0].length);
  if(!match[2] && hour >= 1 && hour <= 11 && /^\s*(?:večer|poobede|popoludní)\b/iu.test(suffix))hour+=12;
  const key = hour < 6 || hour >= 23 ? "night" : hour < 12 ? "morning" :
    hour < 17 ? "afternoon" : "evening";
  const following = text.slice(match.index + match[0].length)
    .match(/^\s*(?:do\b|a\b|[-\u2013\u2014])\s*([01]?\d|2[0-3]):([0-5]\d)\b/iu);
  const startMinute = hour * 60 + Number(match[2] || 0);
  const endMinute = following ? Number(following[1]) * 60 + Number(following[2]) : startMinute;
  const t = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  const label = following ? t(startMinute) + " až " + t(endMinute) : t(startMinute);
  return {key, label, startMinute, endMinute, source: "deterministic_user_time"};
}


function weatherSensitiveTerrainActivityV2(value) {
  const text = normalizeConversationTextV2(value);
  if (/\b(?:huby|hubarsk\w*|hubarcen\w*|zbieranie hub|forag\w*|mushroom\w*)\b/.test(text)) return "foraging";
  if (/\b(?:sank\w*|sledge\w*|sledding|toboggan\w*)\b/.test(text)) return "sledding";
  if (/\b(?:ryback\w*|na ryby|fishing|na bezky|outdoor terrain|cross country skiing|trail run\w*|lesn\w* prechadzk\w*|forest walk)\b/.test(text)) return "outdoor_terrain";
  return null;
}

function shortTimeAnswerV2(value) {
  const raw = String(value || "").trim();
  const clockWindow = userClockWindowV2(raw);
  if (clockWindow && (/^(?:(?:o|okolo|cca|asi o)\s+)\d{1,2}[.!?]*$/iu.test(raw) || /^(?:(?:o|okolo|cca|od|asi o)\s+)?\d{1,2}[:.]\d{2}(?:\s*(?:do|a|[-\u2013\u2014])\s*\d{1,2}:\d{2})?[.!?]*$/iu.test(raw))) {
    return clockWindow;
  }
  const normalized = normalizeConversationTextV2(raw);
  const periods = {rano: "morning", dopoludnia: "morning", napoludnie: "noon", "na obed": "noon",
    poobede: "afternoon", popoludni: "afternoon", vecer: "evening", "v noci": "night"};
  const key = periods[normalized];
  return key ? {key, label: raw.replace(/[.!?]+$/, ""), source: "user_time_period"} : null;
}

function shortDateAnswerV2(value) {
  const text = normalizeConversationTextV2(value);
  return /^(?:(?:az|tak|teda) )?(?:dnes|zajtra|pozajtra|(?:v |vo )?(?:pondelok|utorok|stredu|stvrtok|piatok|sobotu|nedelu))$/.test(text) ||
    /^\s*\d{1,2}\.\s*\d{1,2}\.(?:\s*\d{4})?\s*$/u.test(String(value || ""));
}

function departureClockV2(value) {
  if (!userClockWindowV2(value)) return false;
  const text = normalizeConversationTextV2(value);
  return /\b(?:odchod|odchadzam\w*|odideme|vyrazam\w*)\b/.test(text) ||
    /^(?:(?:ideme|pojdeme|idem|pojdem) )?z [\p{L}\s]+ (?:okolo |o |cca )?\d/iu.test(text);
}

function explicitTripDestinationCorrectionV2(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/^(?:tak\s+)?(?:nakoniec|vlastne|rad[sš]ej|zmena\s+pl[aá]nu)[,:]?\s+(?:(?:idem|ideme|p[oô]jdem|p[oô]jdeme)\s+(?:sem|do|na|v|vo|k|ku)|(?:cie[ľl]|miesto)\s+je)\s+([^,!?\d]{3,100})[.!?]?$/iu);
  const place = match?.[1]?.trim().replace(/\.$/u, "");
  const words = normalizeConversationTextV2(place);
  if (!words || words.split(" ").length > 5 ||
      /\b(?:dnes|zajtra|v sobotu|v nedelu|v pondelok|v utorok|v stredu|vo stvrtok|v piatok|na koncert|na turu|na vylet|do divadla|na svadbu|na pohovor|vecer|rano)\b/.test(words)) return null;
  return place;
}

function broadConversationLocationV2(value) {
  const place = normalizeConversationTextV2(value).replace(/^(?:v |vo |do )/, "");
  const continent = BROAD_CONTINENT_NAMES_V2.find(([, , pattern]) => pattern.test(place));
  return continent ? {
    providerId: `local-continent:${continent[0]}`,
    label: continent[1],
    source: "user_broad_location",
    granularity: "continent",
  } : localCountryLocationHintV2(value);
}

// Extract only complete, explicit broad place answers. This authorizes a
// clarification, not a forecast location. "America at 16:00" cannot become
// a more specific city just because the model can propose one.
function broadPlaceFromUserTextV2(value) {
  const raw = String(value || "").trim();
  const normalized = normalizeConversationTextV2(raw)
    .replace(/^(?:vies co |inak |pardon |tak nakoniec |nakoniec )?/, "")
    .replace(/^(?:myslel som |myslela som )?/, "")
    .replace(/^(?:bude to |je to |kona sa to |kona sa |idem |ideme |pojdem |pojdeme )/, "")
    .replace(/^(?:v |vo |do |na |sem )/, "")
    .replace(/\s+(?:(?:o|okolo|cca|priblizne)\s+)?(?:[01]?\d|2[0-3])\s+[0-5]\d(?:\s+hod\w*)?$/, "");
  if (normalized.length < 3 && !/^[A-Z]{2}$/.test(raw)) return null;
  return broadGeographicRangeHintV2(normalized) || broadConversationLocationV2(normalized);
}

// A pending ambiguous city is an anchor, not permission to guess a country.
// Accept an explicit country qualifier for that exact city (plus an optional
// unambiguous clock), and still require a matching country-scoped lookup.
function pendingCountryClockAnswerV2(value, pendingPlace) {
  if (pendingPlace?.granularity !== "ambiguous") return null;
  const raw = String(value || "").trim();
  const namedClock = normalizeConversationTextV2(raw).match(
      /(?:^|\s)o ([1-9]|1[01]) rano$/u);
  const clock = userClockWindowV2(raw) || (namedClock ? userClockWindowV2(namedClock[1] + ":00") : null);
  const placeText = raw.replace(/[.!?]+$/u, "").replace(
      /[,\s]+(?:o\s+)?(?:[01]?\d|2[0-3])[:.][0-5]\d(?:\s*(?:do|[-\u2013\u2014])\s*(?:[01]?\d|2[0-3]):[0-5]\d)?$/iu, "")
    .replace(/[,\s]+o\s+(?:[1-9]|1[01])\s+r[a\u00e1]no$/iu, "")
    .replace(/^(?:[a\u00e1]no[, ]+)?(?:(?:je|bude) to\s+)?(?:v\s+|vo\s+)?/iu, "").trim();
  if (clock && /^[\s,]*(?:o\s+)?(?:[01]?\d|2[0-3])(?::[0-5]\d|\s+r[a\u00e1]no)[.!?]*$/iu.test(raw)) {
    return {clock, countryCode: null};
  }
  if (/\b(?:nie|mozno|alebo|asi|najprv|potom|odchod)\b/u.test(normalizeConversationTextV2(placeText))) return null;
  const scoped = embeddedCountryLocationScopeV2(placeText);
  const same = semanticLocationQueryCandidatesV2(scoped.query).some((candidate) =>
    normalizeConversationTextV2(candidate) === normalizeConversationTextV2(pendingPlace.label));
  const countryCode = scoped.countryCode ? (same ? scoped.countryCode : null) :
    localCountryLocationHintV2(placeText)?.countryCode;
  return countryCode ? {countryCode, clock} : null;
}

function preserveUserPlaceQualifierV2(userInput, proposedQuery) {
  const spoken = pendingLocationQueryV2(userInput)
    .replace(/^(?:(?:pardon|sorry|prepáč)[, ]+)?(?:myslel(?:a)?\s+som\s+)?/iu, "")
    .replace(/^(?:(?:bude to|je to|kona sa to)\s+)?(?:v|vo|na|do)\s+/iu, "")
    .replace(/[.,!?]+$/u, "").trim();
  if (!/^[\p{L}\p{M}][\p{L}\p{M}.'’\-\s]{2,100}$/u.test(spoken)) return proposedQuery;
  const namedRange = broadGeographicRangeHintV2(spoken);
  if (namedRange) return namedRange.label;
  const actual = normalizeConversationTextV2(spoken);
  const proposed = normalizeConversationTextV2(proposedQuery);
  if (proposed.startsWith(actual + " ")) return spoken;
  // Slovak locative often appends e ("vo Washingtone"). Do not convert an
  // added model qualifier such as DC into something the user confirmed.
  if (actual.length >= 5 && actual.endsWith("e") &&
      proposed.startsWith(actual.slice(0, -1) + " ")) return spoken.slice(0, -1);
  return proposedQuery;
}

function specificRemoteLocationV2(location, field) {
  return location && !locationIsTooBroadForWeatherV2(location) &&
    !(field === "eventLocation" && location.granularity === "region") &&
    validCoordinatesV2(location.lat, location.lng);
}

// A final clarification deliberately has no selection summary. Preserve the
// full user request only for an explicit new outfit awaiting the event venue.
// The text is evidence, never permission to select or to waive a check.
function firstEventBriefV2(outing, request, originalMessage, state, envelope) {
  if (outing.kind !== "event" || !outing.venueUnknown || outing.followup || outing.correction ||
      state.revision !== 0 || state.currentOutfit.itemIds.length || request.explicitUiActionId ||
      request.referencedWardrobeItemIds?.length || request.referenceItems?.length ||
      !(envelope.kind === "tool_request" && envelope.selectionAction === "generate_outfit" ||
        envelope.result?.action === "clarify" && envelope.result.clarification?.resumeAction === "generate_outfit") ||
      !isDirectPersonalOutfitRequestV2({request, session: state})) return null;
  const summary = originalMessage || request.latestUserInput;
  if (summary.length > 800) return null; // Never truncate a requirement.
  // Quote a standalone trailing exclusion without translating it or treating
  // other phrases as mandatory. The complete wording always travels with it.
  const exclusion = /(?:obliec[tť]|(?:da[tť]|vzia[tť]) na seba)\s+(bez\s+[\p{L}\p{M}-]+)[.!?]?$/iu.exec(summary);
  return {summary, constraints: exclusion ? [exclusion[1]] : [], source: "user_request"};
}

function exactVenueAnswerV2(input) {
  const raw = input.trim();
  const answer = normalizeConversationTextV2(raw);
  return /^[\p{L}\p{M} ]+[.!]?$/u.test(raw) &&
    /^(?:(?:je|bude)(?: to)? )?(?:v hale|v sale|vnutri|dnu|vonku|v restauracii|v restike|v kaviarni|v kine|v divadle|v muzeu|v galerii|v klube|v hoteli|v kancelarii|v telocvicni|v kostole|v kulturnom dome|(?:vonku )?na (?:trave|asfalte|dlazbe|betone|terase|zahradke))$/u.test(answer) &&
    Boolean(venueFactsV2(raw));
}

// Reuse a recent complete event plan for a single outstanding fact. The
// existing outing path still restores the brief, obtains the forecast and
// runs the entire selection and independent review. Never parse a new plan.
function lastEventFactV2(state, request, exactCity, now) {
  const {context, conversationMemory: memory} = state;
  const pending = memory.pendingQuestion;
  const age = now - context.date?.spokenAt;
  if (pending?.actionId !== "outing_event" || pending.resumeAction !== "generate_outfit" ||
      memory.pendingAction || !memory.outfitBrief?.summary || !context.activity?.id ||
      state.currentOutfit.itemIds.length || request.referenceItems?.length || request.explicitUiActionId ||
      !context.date?.dateKey || context.date.source !== "deterministic_user_text" ||
      !Number.isFinite(age) || age < 0 || age > 30 * 60_000 ||
      !KNOWN_WEATHER_WINDOWS.has(context.timeWindow?.key) ||
      !["deterministic_user_time", "user_time_period"].includes(context.timeWindow.source) ||
      context.terrain?.condition || context.terrain?.difficulty) return null;
  const place = exactCity || context.eventLocation;
  if (place?.granularity !== "locality" || !place.timezone || !place.countryCode ||
      !specificRemoteLocationV2(place, "eventLocation")) return null;
  if (pending.field === "eventLocation" && !context.eventLocation && exactCity && context.environment === "outdoor" &&
      !isActivityOnlyLocationQueryV2(request.latestUserInput) && !localCountryLocationHintV2(request.latestUserInput)) {
    return "city";
  }
  if (pending.field !== "environment" || context.environment || context.terrain?.surface) return null;
  return exactVenueAnswerV2(request.latestUserInput) ? "venue" : null;
}

function remoteOutfitClarificationV2(state, field, resumeAction) {
  const context = state.context;
  const location = context[field];
  const knownUnknown = state.conversationMemory.answeredClarificationFields;
  let question, missingField;
  if (!specificRemoteLocationV2(location, field)) {
    missingField = field;
    if (location?.granularity === "continent") {
      question = "V ktorej krajine a meste to bude?";
    } else if (location?.granularity === "ambiguous") {
      question = location.countryCode ?
        `V ktorej oblasti je ${location.label}? Tak vyberiem správne miesto pre predpoveď.` :
        `V ktorej krajine je ${location.label}? Na predpoveď mi stačí mesto a krajina.`;
    } else if (location?.granularity === "range") {
      question = context.activity?.id === "hiking" ?
        `Jasné, ${location.label}. Ktorý vrchol alebo trasu máš na mysli? Tak pozriem počasie na správnom mieste.` :
        `Rozumiem, ${location.label}. Kde presne v tej oblasti sa to koná? Stačí obec alebo stredisko.`;
    } else if (location?.granularity === "country") {
      question = field === "eventLocation" ?
        `${location.label}, rozumiem. V ktorom meste sa to koná?` :
        context.activity?.id === "hiking" ?
          `${location.label}, rozumiem. V ktorej časti krajiny bude túra? Stačí obec alebo názov trasy.` :
          `${location.label}, rozumiem. Kam v tej krajine máš namierené?`;
    } else if (weatherSensitiveTerrainActivityV2(context.activity?.id)) {
      question = location ? "Toto miesto sa mi nepodarilo overiť. Vieš doplniť obec a krajinu?" :
        context.activity.id === "sledding" ? "Kam sa pôjdete sánkovať? Stačí najbližšia obec." :
          "Kam máš namierené? Kvôli počasiu mi stačí najbližšia obec.";
    } else if (field === "eventLocation") {
      question = !location && !KNOWN_WEATHER_WINDOWS.has(context.timeWindow?.key) ?
        "V ktorom meste sa to koná a o koľkej približne?" : "V ktorom meste sa to koná?";
    } else {
      question = "Kam presne ideš? Stačí konkrétne miesto, vrchol alebo trasa.";
    }
  } else if (!context.date?.dateKey && knownUnknown.date?.status !== "unknown") {
    missingField = "date";
    const match = /\b(?:sports match|football match|hockey match|zapas\w*)\b/u.test(
      normalizeConversationTextV2([context.activity?.id, context.activity?.label].join(" ")));
    question = field === "eventLocation" && match ? (KNOWN_WEATHER_WINDOWS.has(context.timeWindow?.key) ?
      "V ktorý deň je zápas?" : "Kedy je zápas? Stačí deň a približný čas začiatku.") :
      field === "eventLocation" ? "V ktorý deň sa to koná?" :
      weatherSensitiveTerrainActivityV2(context.activity?.id) ?
        "Pozriem počasie pre okolie " + location.label.split(",")[0] + ". V ktorý deň tam ideš?" :
        "V ktorý deň tam ideš?";
  } else if (weatherSensitiveTerrainActivityV2(context.activity?.id) &&
        !["deterministic_user_time", "user_time_period", "user_time_unknown"].includes(context.timeWindow?.source) &&
        knownUnknown.timeWindow?.status !== "unknown") {
    missingField = "timeWindow";
    question = "Kedy tam približne budeš? Stačí aj ráno, poobede alebo večer.";
  } else if ((field === "eventLocation" || context.timeWindow?.source === "departure_only" ||
       (context.activity?.id === "hiking" && location.granularity === "poi")) &&
       !KNOWN_WEATHER_WINDOWS.has(context.timeWindow?.key) &&
       context.timeWindow?.source !== "hike_full_day_after_followup" &&
       knownUnknown.timeWindow?.status !== "unknown") {
    missingField = "timeWindow";
    question = field === "eventLocation" ? "O koľkej približne sa to začína?" :
      location.granularity === "poi" ?
        `Takže ${location.label.split(",")[0]}. Kedy približne začneš túru? Ak ešte nevieš, pozriem predpoveď na celý deň.` :
        "O koľkej približne začneš túru? Stačí ráno, dopoludnia alebo poobede.";
  }
  if (!missingField) return null;
  return {
    action: "clarify",
    assistantText: question,
    clarification: {
      field: missingField, question, actionId: `clarify_${missingField}`, resumeAction,
    },
    display: {kind: "none", itemIds: []},
  };
}

function explicitStylingDestinationCandidateV2(value) {
  const raw = String(value || "").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const normalized = normalizeConversationTextV2(raw);
  const stylingSignal = /\b(?:outfit|oblecen\w*|obliec\w*|na seba|tura|turistik\w*|hiking|trek\w*|vylet\w*|dovolen\w*|koncert\w*|festival\w*|svadb\w*|pohovor\w*|ples\w*|lyz\w*)\b/.test(normalized);
  if (!stylingSignal) return null;
  const outfitRequestSignal = /\b(?:outfit|oblecen\w*|obliec\w*|na seba|vyber mi|navrhni mi|zostav mi)\b/.test(normalized);

  const travel = raw.match(/\b(?:idem|ideme|pojdem|pojdeme|chystam\s+sa|chystám\s+sa|chystame\s+sa|chystáme\s+sa|cestujem|cestujeme|letim|letím|letime|letíme|vyrazam|vyrážam|vyrazame|vyrážame)\s+(?:do|na|v|vo)\s+(.+?)(?=\s+(?:na|za)\s+(?:turu|túru|turistiku|vylet|výlet|vikend|víkend|dovolenku|koncert|festival|svadbu|pohovor|ples|lyzovacku|lyžovačku)\b|\s+(?:a\s+)?(?:ja\s+)?(?:neviem|netusim|netuším|chcem|potrebujem|co|čo)\b|[,!?]|$)/iu);
  const query = String(travel?.[1] || "").trim().replace(/[.]+$/g, "")
    .replace(/\s+(?:o|okolo|cca)\s+(?:[01]?\d|2[0-3])(?::[0-5]\d)?(?:\s*hod\w*)?$/iu, "");
  if (!query || query.length > 160 || isActivityOnlyLocationQueryV2(query) || venueFactsV2(travel[0])) return null;
  const eventLike = /\b(?:koncert\w*|festival\w*|svadb\w*|pohovor\w*|ples\w*|ceremoni\w*|oslava\w*|divadl\w*|kino|kina|kine|cirkus\w*)\b/.test(normalized);
  return {
    query,
    targetField: eventLike ? "eventLocation" : "destination",
    resumeAction: outfitRequestSignal ? "generate_outfit" : null,
  };
}

function pendingReplyDispositionV2(envelope, pendingQuestion) {
  const raw = envelope?.pendingReplyDisposition;
  if (!pendingQuestion) {
    if (raw == null || raw === "none") return "none";
    throw new RepairableStructuralTurnError("pending reply disposition exists without a pending question");
  }
  // Legacy injected test doubles from before this contract are interpreted
  // as answer. Production structured output always supplies the field.
  if (raw == null) return "answer";
  if (!PENDING_REPLY_DISPOSITIONS.has(raw) || raw === "none") {
    throw new RepairableStructuralTurnError("pending reply disposition is missing or invalid");
  }
  return raw;
}

function resolveSelectionHandoffV2(envelope, pendingResumeAction = null) {
  const pending = SELECTION_ACTIONS.has(pendingResumeAction) ? pendingResumeAction : null;
  const handoff = SELECTION_ACTIONS.has(envelope?.selectionHandoffIntent) ?
    envelope.selectionHandoffIntent : null;
  const action = SELECTION_ACTIONS.has(envelope?.selectionAction) ? envelope.selectionAction : null;
  const mutatingSignals = [...new Set([pending, handoff, action].filter(Boolean))];
  if (mutatingSignals.length > 1) {
    throw new RepairableStructuralTurnError("selection handoff contains conflicting mutating actions");
  }
  if (!pending && envelope?.selectionHandoffIntent === "non_mutating" && action) {
    throw new RepairableStructuralTurnError("non-mutating handoff cannot request outfit selection");
  }
  // The deterministic pending continuation has first authority. The typed
  // handoff then repairs a missing selectionAction. The legacy action signal
  // remains only for older injected ports and tests.
  return pending || handoff || action || null;
}

function clearPendingQuestionV2(state) {
  const next = clone(state);
  next.conversationMemory.pendingQuestion = null;
  return next;
}

function cloneTrustedWardrobeV2(items) {
  const all=clone(Array.isArray(items)?items:[]);
  return copyCoreCoverageV2(items,copyFootwearEvidenceV2(items,all));
}
function selectKnownWardrobeV2(items, request, currentIds) {
  if (!request || request.scope === "full_relevant") return cloneTrustedWardrobeV2(items);
  const all = clone(Array.isArray(items) ? items : []);
  if (request.scope === "current_outfit") {
    return all.filter((item) => currentIds.includes(item.id));
  }
  if (request.scope === "category") {
    return all.filter((item) => categoryMatches(item, request.category));
  }
  if (request.scope === "current_outfit_plus_category") {
    return all.filter((item) => currentIds.includes(item.id) || categoryMatches(item, request.category));
  }
  return all;
}

function requirePort(value, label) {
  if (!value) throw new TypeError(`${label} is required`);
  return value;
}

function latestTurnReplayV2(state, turnId) {
  const matches = (state.replay?.turns || []).filter((entry) => entry.turnId === turnId);
  return matches.length ? matches[matches.length - 1] : null;
}

async function ensureCanonicalSessionV2({durableRepository, uid, request, bootstrapInput}) {
  const ensured = bootstrapInput ?
    await durableRepository.ensureFromLegacy({uid, chatId: request.chatId, bootstrapInput}) :
    await durableRepository.ensure({uid, chatId: request.chatId});
  return validateStylistSessionStateV2(ensured.state);
}

function applyDayDefaultV2(state) {
  const next = clone(state);
  if (next.context.date && !next.context.timeWindow) {
    next.context.timeWindow = {key: "day", label: "cez deň", source: "one_brain_default"};
  }
  return next;
}

function fullDayAfterHikeFollowupV2() {
  return {key: "day", label: "cez deň", source: "hike_full_day_after_followup"};
}

function disableWeatherGroundingV2(state) {
  const next = clone(state);
  next.context.weather = null;
  next.context.groundingRequirements = {
    ...(next.context.groundingRequirements || {}),
    weatherRequired: false,
    weatherLocationField: null,
    terrainRequiredFields: [],
  };
  return next;
}

function applySkipToPendingQuestionV2(state) {
  const next = clone(state);
  const pending = next.conversationMemory?.pendingQuestion;
  if (!pending?.field) return next;
  const field = String(pending.field);
  next.conversationMemory.answeredClarificationFields[field] = {
    status: "unknown",
    source: "user",
  };
  next.conversationMemory.pendingQuestion = null;
  if (["currentLocationObservation", "destination", "eventLocation", "date", "timeWindow"].includes(field)) {
    return disableWeatherGroundingV2(next);
  }
  if (field.startsWith("terrain.")) {
    next.context.groundingRequirements = {
      ...(next.context.groundingRequirements || {}),
      terrainRequiredFields: [],
    };
  }
  return next;
}

function cannotClarifyFieldsV2(state) {
  return Object.entries(state?.conversationMemory?.answeredClarificationFields || {})
    .filter(([, value]) => value?.status === "unknown")
    .map(([field]) => field)
    .slice(0, 100);
}

function applyBrainStatePatchV2(state, statePatch = {}) {
  let next = clone(state);
  if (statePatch.scenarioMode === "restore" && statePatch.scenarioReferenceId) {
    next = restoreScenarioSnapshotV2(next, statePatch.scenarioReferenceId);
  } else if (statePatch.scenarioMode === "new") {
    next = beginNewScenarioV2(next);
  }

  const context = statePatch.context || {};
  for (const key of ["activity", "date", "timeWindow", "terrain", "environment"]) {
    if (!Object.prototype.hasOwnProperty.call(context, key)) continue;
    if (key === "date" && next.context.date?.source === "deterministic_user_text") continue;
    next.context[key] = clone(context[key]);
  }
  if (Object.prototype.hasOwnProperty.call(context, "groundingRequirements")) {
    const incoming = clone(context.groundingRequirements || {});
    next.context.groundingRequirements = {
      weatherRequired: incoming.weatherRequired === true,
      weatherLocationField: incoming.weatherRequired === true ? incoming.weatherLocationField || null : null,
      // The Brain may reason about explicit terrain facts, but it cannot create
      // a questionnaire by promoting unknown terrain metadata to mandatory fields.
      terrainRequiredFields: [],
    };
  }
  if (Object.prototype.hasOwnProperty.call(statePatch, "pendingAction")) {
    next.conversationMemory.pendingAction = clone(statePatch.pendingAction);
  }
  if (statePatch.shopping) next.shopping = {...next.shopping, ...clone(statePatch.shopping)};
  return applyDayDefaultV2(next);
}

function restoreTrustedBroadLocationV2(state, forcedBroadClarification) {
  const field = forcedBroadClarification?.field;
  const location = forcedBroadClarification?.location;
  if (!["destination", "eventLocation"].includes(field) ||
      !location || !locationIsTooBroadForWeatherV2(location)) {
    return state;
  }
  const next = clone(state);
  next.context[field] = clone(location);
  next.context.weather = null;
  next.conversationMemory.answeredClarificationFields[field] = clone(location);
  next.context.groundingRequirements = {
    ...(next.context.groundingRequirements || {}),
    weatherRequired: true,
    weatherLocationField: field,
    terrainRequiredFields: [],
  };
  return next;
}

function restoreTrustedExplicitLocationV2(state, trustedExplicitLocation) {
  const field = trustedExplicitLocation?.field;
  const location = trustedExplicitLocation?.location;
  const specific = ["destination", "eventLocation"].includes(field) && location &&
    !locationIsTooBroadForWeatherV2(location) &&
    validCoordinatesV2(location.lat, location.lng);
  if (!specific) return state;

  const next = clone(state);
  next.context[field] = clone(location);
  next.conversationMemory.answeredClarificationFields[field] = clone(location);

  const candidateWeather = next.context.weather || trustedExplicitLocation?.weather || null;
  const weatherMatches = candidateWeather &&
    candidateWeather.locationProviderId === location.providerId &&
    (!next.context.date || candidateWeather.dateKey === next.context.date.dateKey) &&
    (!next.context.timeWindow || matchesWeatherWindowV2(candidateWeather, next.context.timeWindow));
  next.context.weather = weatherMatches ? clone(candidateWeather) : null;

  if (next.context.date && next.context.timeWindow) {
    next.context.groundingRequirements = {
      ...(next.context.groundingRequirements || {}),
      weatherRequired: true,
      weatherLocationField: field,
      terrainRequiredFields: [],
    };
  }
  return next;
}

function semanticLocationFallbackV2(query, targetField) {
  const label = String(query || "").trim().replace(/\s+/g, " ").slice(0, 240);
  if (!label) return null;
  const safe = normalizeConversationTextV2(label).replace(/\s+/g, "-").slice(0, 120) || "unknown";
  return {
    providerId: `semantic:${targetField}:${safe}`,
    label,
    source: "user_semantic_location",
    granularity: "region",
  };
}

function unchangedOutfitV2(state) {
  return {
    itemIds: [...state.currentOutfit.itemIds],
    selectionReasonsByItemId: {...state.currentOutfit.selectionReasonsByItemId},
  };
}

function normalizeDecisionV2(decision, state, resultingRevision, turnId) {
  const raw = clone(decision);
  delete raw.qualityReviewUnavailable; // Internal, never put it on the response wire.
  delete raw.preserveActiveOutfit;
  delete raw.suppressAutomaticShopping;
  if (typeof raw.assistantText === "string") raw.assistantText = collapseDuplicateTemperatureRangesSkV2(raw.assistantText);
  raw.turnId = turnId;
  raw.resultingSessionRevision = resultingRevision;
  raw.resultingOutfit = raw.resultingOutfit || unchangedOutfitV2(state);
  raw.quickReplies = raw.quickReplies || [];
  raw.quickReplyPrompt = raw.quickReplyPrompt || null;
  raw.clarification = raw.clarification || null;
  raw.editScope = raw.editScope || null;
  raw.shoppingResult = raw.shoppingResult || null;
  return raw;
}

function applyAcceptedResultV2(state, result, {preservePendingQuestion = false} = {}) {
  const next = clone(state);
  next.revision = result.resultingSessionRevision;
  if (["generate_outfit", "edit_outfit"].includes(result.action)) {
    const old = state.currentOutfit;
    const incoming = result.resultingOutfit;
    const removed = old.itemIds.filter((itemId) => !incoming.itemIds.includes(itemId));
    next.currentOutfit.selectionReasonHistory = [
      ...old.selectionReasonHistory,
      ...removed.map((itemId) => ({
        itemId,
        reason: old.selectionReasonsByItemId[itemId],
        outfitRevision: old.revision,
      })),
    ].slice(-MAX_HISTORY);
    next.currentOutfit.itemIds = [...incoming.itemIds];
    next.currentOutfit.selectionReasonsByItemId = {...incoming.selectionReasonsByItemId};
    next.currentOutfit.revision = old.revision + 1;
    next.currentOutfit.intentSummary = incoming.intentSummary || null;
    next.currentOutfit.requestedConstraints = bounded(incoming.requestedConstraints, 16);
    delete next.conversationMemory.outfitBrief;
    delete next.conversationMemory.occasionStyleV2;
    next.currentOutfit.compromises = bounded(incoming.compromises || old.compromises);
    next.currentOutfit.missingWardrobeNeeds = bounded(incoming.missingWardrobeNeeds || old.missingWardrobeNeeds);
  }
  if (result.action === "clarify") {
    next.conversationMemory.pendingQuestion = {
      type: "question",
      actionId: result.clarification.actionId,
      field: result.clarification.field,
      question: result.clarification.question,
      ...(result.clarification.field === "pinnedItem" && Array.isArray(result.clarification.candidateIds) ?
        {candidateIds: result.clarification.candidateIds.filter((id) => next.currentOutfit.itemIds.includes(id)).slice(0, 12)} : {}),
      acceptsYesNo: Boolean(result.clarification.acceptsYesNo),
      resumeAction: ["generate_outfit", "edit_outfit"].includes(result.clarification.resumeAction) ?
        result.clarification.resumeAction : null,
    };
  } else if (!preservePendingQuestion) {
    next.conversationMemory.pendingQuestion = null;
  }
  if (result.action === "shop") next.conversationMemory.pendingAction = null;
  next.replay.turns = [
    ...next.replay.turns,
    {turnId: result.turnId, result: clone(result)},
  ].slice(-MAX_HISTORY);
  const withScenarioSnapshot = ["generate_outfit", "edit_outfit"].includes(result.action) ?
    upsertScenarioSnapshotV2(next, {turnId: result.turnId}) : next;
  return validateStylistSessionStateV2(withScenarioSnapshot);
}

function validateToolDecisionEnvelopeV2(envelope, {allowClarification, pendingQuestion = null}) {
  const disposition = pendingReplyDispositionV2(envelope, pendingQuestion);
  const pendingField = pendingQuestion?.field || null;
  const locationRequests = Array.isArray(envelope?.requests) ?
    envelope.requests.filter((entry) => entry?.tool === "location") : [];
  if (disposition === "meta" &&
      (envelope?.kind !== "final" || envelope.result?.action !== "chat" ||
       ![undefined, null, "current"].includes(envelope.statePatch?.scenarioMode))) {
    throw new RepairableStructuralTurnError("meta reply must answer conversationally and preserve the pending question");
  }
  if (["skip", "meta"].includes(disposition) &&
      locationRequests.some((entry) => entry.targetField === pendingField)) {
    throw new RepairableStructuralTurnError("skipped or meta pending reply cannot be consumed as the pending location");
  }
  if (disposition === "unrelated" &&
      locationRequests.some((entry) => entry.targetField === pendingField) &&
      envelope.statePatch?.scenarioMode !== "new") {
    throw new RepairableStructuralTurnError("unrelated reply cannot populate the old pending location");
  }
  if (disposition === "answer" && ["destination", "eventLocation"].includes(pendingField) &&
      locationRequests.some((entry) => entry.targetField !== pendingField)) {
    throw new RepairableStructuralTurnError("pending location answer targeted a different location field");
  }
  if (envelope?.kind === "final") {
    if (resolveSelectionHandoffV2(envelope, null)) {
      throw new RepairableStructuralTurnError("final tool decision cannot request outfit selection");
    }
    if (!["chat", "clarify", "stop"].includes(envelope.result?.action)) {
      throw new RepairableStructuralTurnError("one-brain tool stage may finalize only chat, clarify, or stop");
    }
    if (!allowClarification && envelope.result?.action === "clarify") {
    throw new RepairableStructuralTurnError("one-brain clarification budget already consumed");
  }
  if (pendingQuestion && envelope.result?.action === "clarify" && disposition !== "unrelated") {
    throw new RepairableStructuralTurnError("answered pending question cannot start another questionnaire round");
  }
  if (pendingQuestion && envelope.result?.action === "clarify" && disposition === "unrelated" &&
      envelope.statePatch?.scenarioMode !== "new") {
    throw new RepairableStructuralTurnError("new clarification after topic change requires a new scenario");
  }
    return;
  }
  if (envelope?.kind !== "tool_request" || !Array.isArray(envelope.requests) || envelope.requests.length === 0) {
    throw new RepairableStructuralTurnError("one-brain tool stage requires final or tool_request");
  }
  const wardrobe = envelope.requests.filter((entry) => entry?.tool === "wardrobe");
  const location = envelope.requests.filter((entry) => entry?.tool === "location");
  if (wardrobe.length > 1 || location.length > 1 || wardrobe.length + location.length !== envelope.requests.length) {
    throw new RepairableStructuralTurnError("one-brain allows at most one wardrobe and one location request");
  }
  if (wardrobe.some((entry) => !TOOL_REQUEST_SCOPES.has(entry.scope) ||
      entry.scope === "current_outfit_plus_category" && !entry.category)) {
    throw new RepairableStructuralTurnError("invalid one-brain wardrobe request");
  }
  if (location.some((entry) => !entry.query || !["destination", "eventLocation"].includes(entry.targetField))) {
    throw new RepairableStructuralTurnError("invalid one-brain location request");
  }
  resolveSelectionHandoffV2(envelope, pendingQuestion?.resumeAction || null);
}

function validateAnswerEnvelopeV2(envelope, {requiredAction = null} = {}) {
  if (envelope?.kind !== "final" || !envelope.result) {
    throw new RepairableStructuralTurnError("one-brain answer stage must return one final result");
  }
  if (envelope.result.action === "clarify") {
    throw new RepairableStructuralTurnError("one-brain answer stage cannot start another questionnaire round");
  }
  if (requiredAction && envelope.result.action !== requiredAction) {
    throw new RepairableStructuralTurnError(`one-brain answer must complete pending continuation with ${requiredAction}`);
  }
}

function brainInputV2(request, state, stage, toolResults, runtimeConstraints) {
  const memory = state.conversationMemory;
  return {
    stage,
    request: {
      chatId: request.chatId,
      turnId: request.turnId,
      latestUserInput: request.latestUserInput,
      ...(stage === "tools" && memory.pendingQuestion?.actionId === "outing_event" &&
        memory.outfitBrief?.source === "user_request" ? {previousEventRequest: memory.outfitBrief.summary} : {}),
      explicitUiActionId: request.explicitUiActionId,
      clientCapabilities: request.clientCapabilities,
    },
    session: clone(state),
    toolResults: clone(toolResults),
    referenceItems: request.referenceItems || [],
    runtimeConstraints: clone(runtimeConstraints),
  };
}

async function callBrainV2(stylistBrain, input) {
  if (typeof stylistBrain.brainTurn === "function") return stylistBrain.brainTurn(input);
  // Compatibility only for injected legacy test doubles. Production One-Brain
  // uses brainTurn and never enters the old coordinator/grounding path.
  if (typeof stylistBrain.turn === "function") {
    return stylistBrain.turn({...input, phase: input.stage === "answer" ? "final" : "plan"});
  }
  throw new TypeError("stylistBrain.brainTurn is required");
}

function shoppingContextV2(state, pending) {
  return {
    actionId: pending.actionId,
    activity: clone(state.context.activity),
    destination: clone(state.context.destination),
    eventLocation: clone(state.context.eventLocation),
    weather: clone(state.context.weather),
    terrain: clone(state.context.terrain),
    missingNeed: clone(state.shopping.missingNeed || state.currentOutfit.missingWardrobeNeeds[0] || null),
    hardConstraints: clone(state.shopping.hardConstraints),
    softPreferences: clone(state.shopping.softPreferences),
    size: clone(state.shopping.size),
    budget: clone(state.shopping.budget),
    brandPreferences: clone(state.shopping.brandPreferences),
    rejectedCandidateIds: clone(state.shopping.rejectedCandidateIds),
    openedReason: state.shopping.openedReason,
    currentOutfit: unchangedOutfitV2(state),
  };
}

function broadLocationClarificationDecisionV2(locationRequest, toolResults, resumeAction = null) {
  const resolved = (toolResults?.resolvedLocations || [])
    .find((entry) => entry?.targetField === locationRequest?.targetField)?.location;
  const rawLabel = String(resolved?.label || locationRequest?.query || "").trim();
  const label = rawLabel ? `„${rawLabel}“` : "Toto miesto";
  const targetField = locationRequest?.targetField === "eventLocation" ? "eventLocation" : "destination";
  const question = targetField === "eventLocation" ?
    `Jasné 😊 ${label} je ešte dosť široké. Kde približne sa tá udalosť koná?` :
    `Jasné 😊 ${label} je na takýto plán ešte dosť široké. Kam približne tam ideš? Stačí oblasť alebo pohorie.`;
  return {
    action: "clarify",
    assistantText: question,
    clarification: {
      field: targetField,
      question,
      actionId: `clarify_${targetField}_narrow`,
      acceptsYesNo: false,
      resumeAction: ["generate_outfit", "edit_outfit"].includes(resumeAction) ? resumeAction : null,
    },
    display: {kind: "none", itemIds: []},
  };
}

// A nearby exact locality named by the user is a ranking hint, never a
// substitution for the destination or a country explicitly supplied by them.
function nearbyNamedEventCueV2({locationRequest, observation, userInput, pendingLocationParent, allowLocalDestination = false}) {
  if (!(locationRequest?.targetField === "eventLocation" || allowLocalDestination && locationRequest?.targetField === "destination") || pendingLocationParent ||
      locationRequest.correction || observation?.source !== "device_gps" ||
      !validCoordinatesV2(observation.lat, observation.lng)) return null;
  const raw = String(userInput || "").trim();
  const normalized = normalizeConversationTextV2(raw);
  if (/\b(?:cestujem|cestujeme|letim|letime|prilet|odlet|v zahranici|pardon|prepac|oprava|nakoniec|nie v|nie vo|nie pri|alebo|mozno|neviem ci)\b/u.test(normalized)) return null;
  const scope = locationRegionScopeV2(locationRequest.query);
  if (scope.countryCode || scope.region || !scope.query) return null;
  // Use the last bounded explicitly named place, including when a later
  // sentence adds an unrelated dress code. Do not rank a planner-only guess.
  const spoken = outingPlaceV2(raw, false, scope.query);
  if (!spoken || spoken.countryCode || spoken.correction || locationRegionScopeV2(spoken.query).region) return null;
  const normalizeCandidates = name => semanticLocationQueryCandidatesV2(name).map(normalizeConversationTextV2);
  const candidates = normalizeCandidates(scope.query);
  return normalizeCandidates(spoken.query).some(name => candidates.includes(name)) ? observation : null;
}

async function executeRequestedToolsV2({envelope, state, wardrobeTool, locationResolver, weatherTool,
  knownWardrobeItems = null, trustedExplicitLocation = null, pendingLocationParent = null,
  requiredRemoteField = null, resumeAction = null, skipWeather = false, outing = null,
  previousHikeDestinationWhileAskingTime = null, userTerrain = {}, userInput = null, contextualLocationCue = null, logger = null}) {
  let workingState = applyBrainStatePatchV2(state, envelope.statePatch);
  workingState = restoreTrustedExplicitLocationV2(workingState, trustedExplicitLocation);
  const preloadedWardrobe = Array.isArray(knownWardrobeItems) ? cloneTrustedWardrobeV2(knownWardrobeItems) : null;
  const toolResults = {
    wardrobeItems: preloadedWardrobe || [],
    resolvedLocations: [],
    locationStatus: "not_requested",
    weather: null,
    weatherStatus: "not_requested",
    authorizedEditScope: null,
  };
  let wardrobeItems = preloadedWardrobe || [];

  const locationStarted = Date.now();
  const locationRequest = envelope.requests.find((entry) => entry.tool === "location");
  if (locationRequest) {
    let resolved = null;
    try {
      const localOutdoor = locationRequest.targetField === "destination" &&
        ["foraging", "sledding", "outdoor_terrain"].includes(workingState.context.activity?.id);
      const eventCue = nearbyNamedEventCueV2({locationRequest,
        observation: workingState.context.currentLocationObservation, userInput, pendingLocationParent,
        allowLocalDestination: outing?.kind === "local"});
      const nearbyObservation = localOutdoor ? workingState.context.currentLocationObservation : eventCue;
      resolved = broadConversationLocationV2(locationRequest.query) ||
        await locationResolver.resolve(locationRequest.query, {nearbyObservation, parentRange: pendingLocationParent?.location?.granularity === "range" ? pendingLocationParent.location : null});
      if (!pendingLocationParent && resolved?.granularity === "ambiguous" && contextualLocationCue &&
          typeof locationResolver.resolveContextualLocality === "function") {
        const contextual = await Promise.resolve().then(() => locationResolver.resolveContextualLocality(
          locationRequest.query, resolved, contextualLocationCue, userInput)).catch(() => null);
        if (contextual?.granularity === "locality") resolved = contextual;
      }
    } catch (_) {
      resolved = null;
    }
    if (pendingLocationParent?.field === locationRequest.targetField &&
        (!resolved || (pendingLocationParent.location.granularity === "range" && !pendingLocationParent.explicitCountryCode &&
          !geographicRangeContainsV2(pendingLocationParent.location,resolved)) || (
          pendingLocationParent.location.countryCode && resolved.countryCode && resolved.countryCode !== pendingLocationParent.location.countryCode &&
          resolved.countryCode !== pendingLocationParent.explicitCountryCode
        ))) {
      // The reply did not resolve within the country already named by the
      // user. Do not treat it as a semantic location and silently resume
      // outfit selection without the required destination/weather.
      const {field, location} = pendingLocationParent;
      workingState.context[field] = clone(location);
      workingState.conversationMemory.answeredClarificationFields[field] = clone(location);
      toolResults.locationStatus = "pending_country_unresolved";
      return {workingState, toolResults, wardrobeItems};
    }
    if (resolved) {
      if (workingState.context[locationRequest.targetField]?.providerId !== resolved.providerId) {
        workingState.context.weather = null;
        if (locationRequest.correction) workingState.context.terrain = {...emptyTerrain(), ...userTerrain};
      }
      if (locationRequest.nearby) resolved = {...resolved, nearby: true};
      workingState.context[locationRequest.targetField] = clone(resolved);
      workingState.conversationMemory.answeredClarificationFields[locationRequest.targetField] = clone(resolved);
      toolResults.resolvedLocations.push({
        targetField: locationRequest.targetField,
        location: clone(resolved),
      });
      toolResults.locationStatus = locationIsTooBroadForWeatherV2(resolved) ? "broad" : "resolved";
    } else {
      const semantic = semanticLocationFallbackV2(locationRegionScopeV2(locationRequest.query).query, locationRequest.targetField);
      if (semantic) {
        workingState.context[locationRequest.targetField] = semantic;
        workingState.conversationMemory.answeredClarificationFields[locationRequest.targetField] = clone(semantic);
      }
      toolResults.locationStatus = "unavailable";
    }
  }

  if (outing && !skipWeather && (!workingState.context[outing.field] ||
      specificRemoteLocationV2(workingState.context[outing.field], outing.field))) {
    const clarification = outingQuestionV2(workingState.context, outing);
    if (clarification) {
      workingState.context.weather = null;
      return {workingState, toolResults, wardrobeItems, clarification};
    }
  }
  if (requiredRemoteField && !skipWeather) {
    applyDestinationDateV2(workingState.context, workingState.context[requiredRemoteField]?.timezone);
    const updatedDestination = workingState.context.destination;
    if (requiredRemoteField === "destination" && previousHikeDestinationWhileAskingTime &&
        workingState.context.activity?.id === "hiking" &&
        toolResults.resolvedLocations.some((entry) => entry.targetField === "destination") &&
        specificRemoteLocationV2(updatedDestination, "destination") &&
        updatedDestination.providerId !== previousHikeDestinationWhileAskingTime &&
        !KNOWN_WEATHER_WINDOWS.has(workingState.context.timeWindow?.key)) {
      // The corrected destination is useful on its own. Use a day forecast
      // instead of blocking the same outfit request on the same optional time.
      workingState.context.timeWindow = fullDayAfterHikeFollowupV2();
    }
    const clarification = remoteOutfitClarificationV2(workingState, requiredRemoteField, resumeAction);
    if (clarification) {
      workingState.context.weather = null;
      workingState.context.groundingRequirements = {
        weatherRequired: true, weatherLocationField: requiredRemoteField, terrainRequiredFields: [],
      };
      return {workingState, toolResults, wardrobeItems, clarification};
    }
  }

  const loadWardrobe = async () => {
    const wardrobeRequest = envelope.requests.find((entry) => entry.tool === "wardrobe");
    if (wardrobeRequest) {
      const currentIds=workingState.currentOutfit.itemIds;
      const edit=wardrobeRequest.editScope;
      const needsReplacement=edit && edit.allowRemovalOnly !== true &&
        edit.replaceItemIds?.some(id=>currentIds.includes(id) && !edit.retainItemIds?.includes(id));
      let scope=wardrobeRequest.scope, category=wardrobeRequest.category || null;
      let forceFresh=false;
      if(needsReplacement && ["current_outfit","category"].includes(scope)) {
        // A replacement may not be satisfied by the old outfit alone. Use the
        // authorized body role for retrieval, never widen the mutation scope.
        const slots=[...new Set(edit.allowedSlots || [])];
        const knownTargets=(preloadedWardrobe || []).filter(item=>edit.replaceItemIds.includes(item.id));
        const layerKnown=knownTargets.length && knownTargets.every(item=>["mid","outer","shell"].includes(item.layerPosition));
        const baseKnown=knownTargets.length && knownTargets.every(item=>item.layerPosition==="base");
        category=slots.length===1 ? ({feet:"footwear",lower_body:"lower_body",full_body:"full_body",upper_body:layerKnown?"layer":baseKnown?"upper_body":null})[slots[0]] || null : null;
        scope=category?"current_outfit_plus_category":"full_relevant";
        forceFresh=true;
      }
      wardrobeItems = preloadedWardrobe && !forceFresh ?
        selectKnownWardrobeV2(preloadedWardrobe, {...wardrobeRequest,scope,category}, currentIds) :
        await wardrobeTool.retrieve({scope,itemIds:currentIds,category});
      if(needsReplacement && scope!=="full_relevant" &&
          !wardrobeItems.some(item=>!currentIds.includes(item.id) && itemMatchesEditScopeV2(item,edit,currentIds))) {
        // A category might be too narrow, but the verified edit contract still
        // filters every candidate. One additional read is cheaper than two invalid AI calls.
        wardrobeItems=await wardrobeTool.retrieve({scope:"full_relevant",itemIds:currentIds});
        forceFresh=true;
      }
      if(needsReplacement && forceFresh) {
        const targets=edit.replaceItemIds.filter(id=>currentIds.includes(id) && !edit.retainItemIds?.includes(id));
        const source=targets.length===1 ? wardrobeItems.find(item=>item.id===targets[0]) || preloadedWardrobe?.find(item=>item.id===targets[0]) : null;
        const sourceSlots=[...new Set(source?.bodySlots || [])];
        // A broader read is not permission to move a single garment to a
        // different body role, even if the planner accidentally named one.
        if(sourceSlots.length===1) wardrobeItems=wardrobeItems.filter(item=>currentIds.includes(item.id) || item.bodySlots?.includes(sourceSlots[0]));
      }
      toolResults.wardrobeItems = clone(wardrobeItems);
      toolResults.authorizedEditScope = clone(wardrobeRequest.editScope || null);
    }
  };

  const loadWeather = async () => {
    if (skipWeather) {
      workingState = disableWeatherGroundingV2(workingState);
      return;
    }
    workingState = applyDayDefaultV2(workingState);
    const preferred = requiredRemoteField || workingState.context.groundingRequirements?.weatherLocationField;
    const specificWeatherField = [...new Set([preferred, ...REMOTE_LOCATION_FIELDS])]
      .find((field) => REMOTE_LOCATION_FIELDS.includes(field) &&
        specificRemoteLocationV2(workingState.context[field], field)) || null;
    if (workingState.context.date && workingState.context.timeWindow && specificWeatherField) {
      workingState.context.groundingRequirements = {
        ...(workingState.context.groundingRequirements || {}),
        weatherRequired: true,
        weatherLocationField: specificWeatherField,
        terrainRequiredFields: [],
      };
    }
    const grounding = workingState.context.groundingRequirements || {};
    if (grounding.weatherRequired) {
      const location = grounding.weatherLocationField ? workingState.context[grounding.weatherLocationField] : null;
      const usableLocation = specificRemoteLocationV2(location, grounding.weatherLocationField);
      if (usableLocation && workingState.context.date && workingState.context.timeWindow) {
        const cached = workingState.context.weather;
        const surfaceHistory = exposedGroundV2(workingState.context);
        if (cached && cached.locationProviderId === location.providerId &&
            (!surfaceHistory || cached.source !== "open-meteo" || cached.snapshot?.groundHistory) &&
            cached.dateKey === workingState.context.date.dateKey &&
            matchesWeatherWindowV2(cached, workingState.context.timeWindow)) {
          toolResults.weather = clone(cached);
          toolResults.weatherStatus = "cached";
        } else try {
          const fetchForecast = () => weatherTool.getForecast({
            location,
            ...(surfaceHistory ? {surfaceHistory: true} : {}),
            date: workingState.context.date,
            timeWindow: workingState.context.timeWindow,
          });
          let forecast = await fetchForecast();
          // Some geocoders do not supply a time zone. Re-query only when
          // the provider's local calendar actually changes the requested day.
          if (applyDestinationDateV2(workingState.context, forecast?.snapshot?.timezone)) {
            forecast = await fetchForecast();
          }
          workingState.context.weather = clone(forecast);
          toolResults.weather = clone(forecast);
          toolResults.weatherStatus = "resolved";
        } catch (_) {
          workingState = disableWeatherGroundingV2(workingState);
          toolResults.weatherStatus = "unavailable";
        }
      } else {
        workingState = disableWeatherGroundingV2(workingState);
        toolResults.weatherStatus = location && locationIsTooBroadForWeatherV2(location) ? "broad_location" : "unavailable";
      }
    }
  };

  // Both reads depend on location, but neither depends on the other.
  const geocodeMs = locationRequest ? Date.now() - locationStarted : 0;
  let wardrobeMs = 0, weatherMs = 0;
  const timed = async (run, set) => {
    const started = Date.now();
    try { return await run(); } finally { set(Date.now() - started); }
  };
  await Promise.all([timed(loadWardrobe, (ms) => { wardrobeMs = ms; }),
    timed(loadWeather, (ms) => { weatherMs = ms; })]);
  logger?.info?.("STYLIST_V2_TOOLS_LATENCY", {
    geocodeMs, wardrobeMs, weatherMs,
    locationStatus: toolResults.locationStatus, weatherStatus: toolResults.weatherStatus,
  });

  return {workingState, toolResults, wardrobeItems};
}

async function commitResultV2({durableRepository, uid, request, originalState, workingState, decision,
  wardrobeItems, authorizedEditScope, preservePendingQuestion = false, preserveOutfitContext = false, pinnedEdit = null, earlyWeatherPrefix = null}) {
  // Failed proposals cannot rebind the active outfit to a different event or
  // forecast. Preserve the live observation and any cancellation of a preview.
  if ((decision.qualityReviewUnavailable === true || decision.preserveActiveOutfit === true) && ["chat", "show_items"].includes(decision.action) &&
      originalState.currentOutfit.itemIds.length) {
    workingState = {...workingState, currentOutfit: originalState.currentOutfit, scenarioMemory: originalState.scenarioMemory,
      context: {...originalState.context, currentLocationObservation: workingState.context.currentLocationObservation},
      conversationMemory: {...workingState.conversationMemory,
        answeredClarificationFields: originalState.conversationMemory.answeredClarificationFields}};
  }
  // Keep the explicitly named broad region even if the planner only asks
  // a clarification instead of performing a location tool request.
  if(decision.action==="clarify" && REMOTE_LOCATION_FIELDS.includes(decision.clarification?.field)){
    const range=geographicRangeMentionV2(request.latestUserInput);
    const field=decision.clarification.field;
    const existing=workingState.context[field];
    const sameSemantic = existing?.source === "user_semantic_location" && broadGeographicRangeHintV2(existing.label)?.providerId === range?.providerId;
    if(range && (!existing || sameSemantic || existing.providerId === range.providerId)){
      workingState.context[field]=existing?.providerId === range.providerId ? existing : range;
      workingState.context.weather=null;
    }
  }
  const validate = (candidate) => validateAuthoritativeTurnV2({
    rawResult: normalizeDecisionV2(candidate, workingState, originalState.revision + 1, request.turnId),
    previousState: originalState,
    proposedState: workingState,
    wardrobeItems,
    authorizedEditScope,
    preserveOutfitContext,
    pinnedEdit,
  });
  let validatedResult;
  try {
    validatedResult = validate(decision);
  } catch (error) {
    const field = error?.details?.field;
    const clarification = decision.clarification;
    const invalidQuestion = decision.action === "clarify" && clarification?.resumeAction === "generate_outfit" &&
      ["destination", "eventLocation", "date", "timeWindow"].includes(clarification.field) &&
      (String(clarification.question || "").match(/\?/g) || []).length !== 1;
    if (error instanceof RepairableStructuralTurnError && invalidQuestion) {
      // A malformed *question* is not a failed outfit selection. Keep the
      // underlying facts and ask the next grounded question once rather than
      // returning a technical failure or permitting a multi-question survey.
      const target = REMOTE_LOCATION_FIELDS.includes(clarification.field) ? clarification.field :
        workingState.context.groundingRequirements?.weatherLocationField ||
        (workingState.context.eventLocation ? "eventLocation" : "destination");
      const fallback = remoteOutfitClarificationV2(workingState, target, "generate_outfit");
      if (!fallback) throw error;
      validatedResult = validate(fallback);
    } else {
    if (!(error instanceof SafetyCriticalTurnError) ||
        !(workingState.context.activity?.id === "hiking" || requiresHikingTechnicalFootwearV2(workingState)) ||
        !["footwear", "weather"].includes(field)) throw error;
    validatedResult = validate(decision.action === "edit_outfit" ? {
      action: "chat", display: {kind: "none", itemIds: []},
      assistantText: "Na tento terén neviem potvrdiť vhodnú náhradu. Pôvodný outfit nemením a na trasu si najprv over podmienky aj obuv.",
    } : buildHikingWardrobeCompromiseV2(workingState, field, wardrobeItems));
    }
  }
  if (!decision.qualityReviewUnavailable && !decision.suppressAutomaticShopping && request.clientCapabilities.shoppingEnabled === true &&
      !validatedResult.quickReplies.length &&
      !workingState.conversationMemory.pendingAction) {
    const styleGap=styleGapV2(validatedResult,workingState,wardrobeItems,request);
    const need = styleGap?.need || partnerNeedV2(validatedResult, workingState, wardrobeItems, request);
    if (need) {
      const outfit=automaticPartnerOutfitV2(validatedResult.resultingOutfit,workingState,request);
      const offer=styleGap ? specificStyleGapOfferV2(styleGap,workingState.context,validatedResult.display.itemIds,wardrobeItems,outfit) :
        outfitPartnerOfferV2(need, workingState.context, validatedResult.display.itemIds,wardrobeItems,outfit);
      validatedResult = validate({...validatedResult, quickReplies: offer.quickReplies, quickReplyPrompt: offer.prompt});
      workingState.conversationMemory.pendingAction = offer.pending;
    }
  }
  // Normalize presentation before persistence. Avoid rewriting an already
  // streamed prefix or changing clarification / shopping consent wording.
  if (["generate_outfit", "edit_outfit"].includes(validatedResult.action)) {
    const originalText = validatedResult.assistantText;
    const naturalText = naturalizePracticalLanguageV2(originalText, workingState.context);
    if (naturalText !== originalText && (!earlyWeatherPrefix || validStreamFinalV2(earlyWeatherPrefix, naturalText))) {
      validatedResult = validate({...validatedResult, assistantText: naturalText});
    }
  }
  if (earlyWeatherPrefix && !validStreamFinalV2(earlyWeatherPrefix,validatedResult.assistantText)) {
    validatedResult=validate({...validatedResult,assistantText:streamTextV2(earlyWeatherPrefix,validatedResult.assistantText)});
  }
  const nextState = applyAcceptedResultV2(workingState, validatedResult, {preservePendingQuestion});
  try {
    const outcome = await durableRepository.commitTurn({
      uid,
      chatId: request.chatId,
      turnId: request.turnId,
      expectedRevision: request.expectedSessionRevision,
      nextState,
      result: validatedResult,
    });
    return clone(outcome?.replayed ? outcome.result : validatedResult);
  } catch (error) {
    if (error instanceof StylistSessionRepositoryV2Error && error.code === "SESSION_CONFLICT") {
      const latest = await durableRepository.get({uid, chatId: request.chatId});
      throw new StaleSessionRevisionError(
        request.expectedSessionRevision,
        latest?.state?.revision ?? request.expectedSessionRevision,
      );
    }
    throw error;
  }
}

async function selectionDecisionV2({selectionPipeline, languageGenerator, action, intentSummary,
  requestedConstraints, request, workingState, toolResults, wardrobeItems, userStylePreferences, singleReplacementOnly = false,
  stageSemanticPrefix = null, stageWeatherFact = null, weatherClock = Date.now}) {
  const occasion = action === "generate_outfit" ? workingState.conversationMemory.occasionStyleV2 : null;
  const eventIntent = occasion ? [occasion.input, intentSummary].filter(Boolean).join(" ").slice(0, 1400) : intentSummary;
  const club = clubWardrobeContextV2({action, intentSummary: eventIntent, context: workingState.context, wardrobeItems});
  const requiredColor = action === "generate_outfit" ? mandatoryEventColorV2(eventIntent) : null;
  let candidates = club.wardrobeItems;
  const strictDress = action === "generate_outfit" && strictFormalDressV2(eventIntent, candidates);
  if (strictDress && !strictDress.required) {
    const white = strictDress.label === "white tie";
    const requirements = white ?
      "Priprav si frak s frakovými nohavicami, bielu formálnu košeľu, bielu vestu, bieleho motýlika a čierne lakované topánky." :
      "Potrebuješ smoking so smokingovými nohavicami, bielu smokingovú košeľu, čierneho motýlika a čierne spoločenské topánky.";
    const offer = request.clientCapabilities.shoppingEnabled === true ? dressCodePartnerOfferV2(strictDress.label) : null;
    if (offer) workingState.conversationMemory.pendingAction = offer.pending;
    const assistantText = `Pri ${strictDress.label} bežný oblek nestačí. V šatníku neviem potvrdiť ${strictDress.piece}, takže ti z neho neviem zostaviť outfit, ktorý spĺňa dress code.\n\n${requirements} Ak je to na jeden večer, zváž aj požičanie namiesto kúpy.`;
    return {action: "chat", assistantText, ...(offer ? {quickReplies: offer.quickReplies, quickReplyPrompt: offer.prompt} : {}),
      display: {kind: "none", itemIds: []}};
  }
  if (requiredColor) {
    const appliesColor = (item) => !requiredColor.slot || item.bodySlots?.includes(requiredColor.slot) ||
      item.bodySlots?.includes("full_body") && requiredColor.slot !== "feet";
    candidates = candidates.filter((item) => !appliesColor(item) || itemMatchesEventColorV2(item, requiredColor));
    const slots = new Set(candidates.flatMap((item) => item.bodySlots || []));
    const full = slots.has("full_body");
    const hasCoverage = (slot) => slots.has(slot) || (full && slot !== "feet");
    const expected = requiredColor.slot ? [requiredColor.slot] : ["upper_body", "lower_body", "feet"];
    if (!expected.every(hasCoverage)) {
      const shown = candidates.filter(appliesColor).slice(0, 5);
      const missing = expected.filter((slot) => !hasCoverage(slot))
        .map((slot) => ({upper_body: "vrchný diel", lower_body: "spodný diel", feet: "obuv"})[slot]);
      const missingText = missing.length > 1 ? missing.slice(0, -1).join(", ") + " ani " + missing.at(-1) : missing[0];
      const message = `Na pozvánke je predpísaná farba: ${requiredColor.label}. V tejto farbe som nenašiel ${missingText}, takže celý outfit podľa zadania nezostavím.`;
      const missingSlot=expected.find(slot=>!hasCoverage(slot));
      const declined=/\b(?:bez nakupu|len zo satnika|iba zo satnika|nechcem (?:nic )?(?:kupovat|nakupovat)|nehladaj|nepozeraj)\b/u.test(normalizeConversationTextV2(eventIntent));
      const gap=request.clientCapabilities.shoppingEnabled===true&&!declined?requiredColorGapV2(wardrobeItems,requiredColor,missingSlot):null;
      const ids=shown.map(({id})=>id);
      const offer=gap?specificStyleGapOfferV2(gap,workingState.context,ids,wardrobeItems):null;
      if(offer)workingState.conversationMemory.pendingAction=offer.pending;
      return {action: shown.length ? "show_items" : "chat", assistantText: message +
          (shown.length ? " Ukazujem len kúsky, ktoré požiadavku spĺňajú." : ""),
        ...(offer?{quickReplies:offer.quickReplies,quickReplyPrompt:offer.prompt}:{}),
        display: {kind: shown.length ? "items" : "none", itemIds: ids}};
    }
  }
  const preferences = [
    ...(requestedConstraints || []),
    club.preference,
    requiredColor ? `Povinná farba podľa pozvánky: ${requiredColor.label}` : null,
    strictDress?.required ? `Predpísaný dress code ${strictDress.label}: vyber konkrétny kúsok ${strictDress.required.id}.` : null,
    occasion?.kind === "formality" ? "Pracovná príležitosť, nie rande. Formálnosť prispôsob tomu, čo napísal používateľ." : null,
    occasion?.kind === "theme" ? "Tému použi ako jeden primeraný prvok, nie ako kostým, ak ho používateľ nechce." : null,
  ].filter(Boolean);
  const requiresDressShoes = action === "generate_outfit" &&
    explicitlyRequiredDressShoesV2(occasion?.input || request.latestUserInput);
  const dressShoesUnavailable = (assistantText) => ({
    action: "chat", assistantText, display: {kind: "none", itemIds: []},
  });
  if (requiresDressShoes && verifiedCasualOnlyFootwearV2(wardrobeItems, candidates)) {
    return dressShoesUnavailable("Spoločenské topánky sú podľa dress code povinné. V šatníku som našiel len obuv, ktorá túto podmienku nespĺňa. Ak si vieš spoločenské topánky požičať, môžem ti k nim zladiť zvyšok zo šatníka.");
  }
  // This factual weather sentence is independent of the outfit. It can be
  // published before selection only after the actual forecast is verified,
  // and after strict/technical constraints have been ruled out.
  let weatherPrefix=null;
  if (typeof stageWeatherFact === "function" && action === "generate_outfit" && !strictDress && !requiredColor && !requiresDressShoes &&
      !requiresHikingTechnicalFootwearV2(workingState) && !weatherSensitiveTerrainActivityV2(workingState.context.activity?.id) &&
      !/\b(?:black tie|white tie|business formal|povinn\w*|predpisan\w*|formalny|formalna)\b/u.test(normalizeConversationTextV2([request.latestUserInput,workingState.conversationMemory.outfitBrief?.summary,occasion?.input].filter(Boolean).join(" ")))) {
    weatherPrefix=await stageWeatherFact(workingState,toolResults);
  }
  let resolved;
  try {
    resolved = await selectionPipeline.resolve({
      action,
      intentSummary: eventIntent,
      requestedConstraints: preferences,
      request,
      session: workingState,
      toolResults,
      wardrobeItems: candidates,
      // Preserve only proof of physical absence from the authenticated full read;
      // a club/color filter by itself can never manufacture a stock gap.
      coreProofWardrobeItems: wardrobeItems,
      userStylePreferences,
      singleReplacementOnly,
    });
  } catch (error) {
    // When the selector cannot produce footwear, report what failed rather
    // than claiming the item is absent from a possibly incomplete inventory.
    if (!requiresDressShoes || error?.code !== "selector_validation_failed" ||
        error.validationErrors?.length !== 1 ||
        error.validationErrors[0] !== "selection_core_coverage_missing:feet") throw error;
    return dressShoesUnavailable("Do outfitu sa mi nepodarilo vybrať spoločenské topánky, ktoré vyžaduje dress code. Tenisky by som za ne nevydával. Ak máš vhodný pár, napíš mi ktorý a zladím k nemu zvyšok.");
  }
  if (resolved.selection.noReplacementAvailable === true) return {action:"chat",preserveActiveOutfit:true,assistantText:"V dostupn\u00fdch k\u00faskoch som nena\u0161iel n\u00e1hradu, ktor\u00e1 sp\u013a\u0148a tvoju po\u017eiadavku. Ostatn\u00e9 nech\u00e1vam tak.",display:{kind:"none",itemIds:[]}};
  const selection = groundCasualWorkSneakerV2({action, context: workingState.context,
    intent: eventIntent, selection: resolved.selection, wardrobeItems});
  if (resolved.context?.selection?.verifiedCoreGaps?.length) {
    const labels=coreGapLabelsV2(resolved.context.selection.verifiedCoreGaps);
    const reviewed=!strictDress&&!requiresDressShoes&&!selection.qualityReviewUnresolved&&!selection.qualityReviewUnavailable&&!selection.localCompromise&&selection.selectedItemIds.length>0;
    const risky=workingState.context.groundingRequirements?.weatherRequired||["outdoor","mixed"].includes(workingState.context.environment)||weatherSensitiveTerrainActivityV2(workingState.context.activity?.id)||Object.values(workingState.context.terrain||{}).some(Boolean);
    const ids=reviewed?[...selection.selectedItemIds]:[];
    const names=ids.map(id=>itemLabel(wardrobeItems.find(item=>item.id===id))).filter(Boolean);
    const listing=labels.length>1?labels.slice(0,-1).join(", ")+" a "+labels.at(-1):labels[0];
    const needed=labels.length>1?"ch\u00fdbaj\u00fa":"ch\u00fdba";
    const dressGap=resolved.context.selection.verifiedWardrobeGap;
    const dressNote=strictDress ? " Bez kompletn\u00e9ho outfitu nesp\u013a\u0148ame "+strictDress.label+"." :
      requiresDressShoes ? " Povinn\u00fa obuv nenahr\u00e1dzam teniskami." : dressGap?.presentation==="noncompliant_alternative"?" Tieto dostupn\u00e9 k\u00fasky z\u00e1rove\u0148 nesp\u013a\u0148aj\u00fa business formal.":"";
    const intro="V tvojom \u0161atn\u00edku "+needed+" "+listing+", preto zatia\u013e neviem zostavi\u0165 kompletn\u00fd outfit.";
    const partial=reviewed?" Ukazujem ti iba overen\u00e9 dostupn\u00e9 k\u00fasky: "+names.join(", ")+".":"";
    return {action:reviewed?"show_items":"chat",preserveActiveOutfit:true,suppressAutomaticShopping:true,assistantText:intro+partial+dressNote+
      (risky ? " Toto nie je odpor\u00fa\u010danie na odchod; pred aktivitou si dopl\u0148 ch\u00fdbaj\u00face vybavenie." : "") +
      " Ke\u010f prid\u00e1\u0161 ch\u00fdbaj\u00face k\u00fasky, m\u00f4\u017eem ti doladi\u0165 cel\u00fa kombin\u00e1ciu.",
      display:{kind:reviewed?"items":"none",itemIds:ids}};
  }
  if (resolved.context?.selection?.verifiedWardrobeGap?.presentation === "noncompliant_alternative") {
    // This is a mandatory dress code, not a preference. Even a passed quality
    // review confirms only a wearable PARTIAL alternative, never compliance.
    const reviewed = !selection.qualityReviewUnresolved && !selection.qualityReviewUnavailable && !selection.localCompromise;
    const ids = reviewed ? [...selection.selectedItemIds] : [];
    const selected = wardrobeItems.filter(item => ids.includes(item.id));
    const top = selected.find(item => item.canonicalType === "dress_shirt");
    const lower = selected.find(item => item.bodySlots?.includes("lower_body"));
    const shoe = selected.find(item => item.bodySlots?.includes("feet"));
    const lacksFootwear = resolved.context.selection.verifiedWardrobeGap.role === "feet";
    const lacksTailoring = Boolean(resolved.context.selection.verifiedTailoringGap);
    const missing = !lacksFootwear ? "vhodn\u00e9 sako" : lacksTailoring ? "spolo\u010densk\u00e1 obuv a vhodn\u00e9 sako" : "spolo\u010densk\u00e1 obuv";
    const garmentNames = ids.map(id => itemLabel(wardrobeItems.find(item => item.id === id))).filter(Boolean);
    const listNames = garmentNames.length > 1 ? garmentNames.slice(0,-1).join(", ") + " a " + garmentNames.at(-1) : garmentNames.join("");
    const introduction = "Ak chce\u0161 dodr\u017ea\u0165 business formal, volil by som form\u00e1lne zladen\u00e9 oble\u010denie a spolo\u010densk\u00fa obuv. V tvojom \u0161atn\u00edku ch\u00fdba " + missing + ".";
    const alternative = reviewed ? " Z tvojho \u0161atn\u00edka ti ukazujem najbli\u017e\u0161iu overen\u00fa kombin\u00e1ciu: " + listNames + "." +
      (top && lower ? " Ko\u0161e\u013ea s nohavicami p\u00f4sob\u00ed upravene, no" : " No") +
      (!lacksFootwear ? " bez vhodn\u00e9ho saka nem\u00e1 kombin\u00e1cia predp\u00edsan\u00fa form\u00e1lnos\u0165." :
        shoe?.canonicalType === "sneakers" ? " tenisky s\u00fa na t\u00fato form\u00e1lnu pr\u00edle\u017eitos\u0165 pr\u00edli\u0161 le\u017e\u00e9rne." : " vybran\u00e1 obuv predp\u00edsan\u00fa form\u00e1lnos\u0165 nesp\u013a\u0148a.") +
      " Toto nie je outfit, ktor\u00fd sp\u013a\u0148a dress code." :
      " Z dostupn\u00fdch k\u00faskov ti preto neviem odporu\u010di\u0165 kombin\u00e1ciu, ktor\u00e1 tento dress code sp\u013a\u0148a.";
    const shoppingDeclined = /\b(?:nechcem (?:nic )?(?:kupovat|nakupovat|objednavat)|nehladaj (?:v )?obchod\w*|nepozeraj (?:v )?obchod\w*|len zo satnika|iba zo satnika|bez nakupu)\b/u.test(normalizeConversationTextV2(request.latestUserInput));
    const offer = request.clientCapabilities.shoppingEnabled === true && !shoppingDeclined ? outfitPartnerOfferV2(lacksFootwear ? "shoes" : "outerwear", workingState.context,
      ids, wardrobeItems, {missingWardrobeNeeds:[lacksFootwear ? "Spolo\u010densk\u00e9 poltop\u00e1nky" : "Spolo\u010densk\u00e9 sako"],compromises:[],verifiedExplicitBusinessFormal:true}) : null;
    if (offer) workingState.conversationMemory.pendingAction = offer.pending;
    return {action: reviewed ? "show_items" : "chat", preserveActiveOutfit:true,suppressAutomaticShopping:true, assistantText:introduction + alternative +
      " Ak je dress code povinn\u00fd, ch\u00fdbaj\u00face k\u00fasky by som si pred akciou zaobstaral alebo po\u017ei\u010dal.",
      ...(offer ? {quickReplies:offer.quickReplies,quickReplyPrompt:offer.prompt} : {}),
      display:{kind: reviewed ? "items" : "none",itemIds:ids}};
  }
  if (selection.localCompromise && selection.localKind === "home") {
    return {action: "show_items",
      assistantText: "Na oddych doma skús tieto pohodlné kúsky zo svojho šatníka. Je to jednoduchý záložný návrh, keďže podrobnejší výber teraz nie je k dispozícii.",
      display: {kind: "items", itemIds: [...selection.selectedItemIds]}};
  }
  if (selection.localCompromise) {
    const hasBlazer = selection.selectedItemIds.some((id) =>
      wardrobeItems.some((item) => item.id === id && item.canonicalType === "blazer"));
    const hasChinos = selection.selectedItemIds.some((id) =>
      wardrobeItems.some((item) => item.id === id && item.canonicalType === "chinos"));
    const offer = request.clientCapabilities.shoppingEnabled === true ?
      outfitPartnerOfferV2("shoes", workingState.context, selection.selectedItemIds, wardrobeItems) : null;
    if (offer) workingState.conversationMemory.pendingAction = offer.pending;
    return {action: "show_items",
      assistantText: "Na formálnu príležitosť by som volil spoločenské topánky. Zo šatníka ti zatiaľ viem ukázať tento záložný outfit. Jednoduché uzavreté tenisky k nohaviciam ladia lepšie než ťažká zimná obuv, ale ber ich len ako kompromis. Celý výber som nestihol overiť." +
        (hasBlazer ? "" : " Ak sa čaká plne formálne oblečenie, chýba aj sako.") +
        (hasChinos ? " Chinos sú upravené, ale nenahradia oblekové nohavice." : ""),
      ...(offer ? {quickReplies: offer.quickReplies, quickReplyPrompt: offer.prompt} : {}),
      display: {kind: "items", itemIds: [...selection.selectedItemIds]}};
  }
  if (strictDress?.required && !selection.selectedItemIds.includes(strictDress.required.id)) {
    return {action: "chat", assistantText: `V šatníku vidím ${strictDress.piece}, ale v navrhnutej kombinácii nie je. Nechcem ju vydávať za outfit, ktorý spĺňa ${strictDress.label}.`,
      display: {kind: "none", itemIds: []}};
  }
  const pinned = toolResults.pinnedEdit;
  const narrowed = pinned && narrowPinnedEditV2(toolResults, selection.selectedItemIds);
  if (pinned && (selection.qualityReviewUnresolved || !narrowed)) {
    return {action: "chat", assistantText: "Nepodarilo sa mi overiť novú kombináciu. Pôvodný outfit zatiaľ nemením.",
      display: {kind: "none", itemIds: []}};
  }
  if (selection.qualityReviewUnresolved) {
    // A structural pass is not approval. Never activate an unreviewed
    // suggestion, present a proposal already rejected by the judge, or send
    // the user shopping based on one. Ordinary new requests may still show
    // the owned, non-mutating draft cards with an explicit caveat.
    const context = workingState.context || {};
    const hardConstraint = Boolean(strictDress || requiredColor || requiresDressShoes ||
      requestedConstraints?.length);
    const risky = context.groundingRequirements?.weatherRequired ||
      ["outdoor", "mixed"].includes(context.environment) ||
      weatherSensitiveTerrainActivityV2(context.activity?.id) ||
      requiresHikingTechnicalFootwearV2(workingState) ||
      Object.values(context.terrain || {}).some(Boolean);
    const preview = action === "generate_outfit" && selection.qualityReviewUnavailable === true &&
      !selection.qualityReviewRejected && !hardConstraint && !risky;
    const previous = workingState.currentOutfit.itemIds.length ? " P\u00f4vodn\u00fd outfit nemen\u00edm." : "";
    const assistantText = preview ?
      "Tento n\u00e1vrh sa mi nepodarilo overi\u0165. Ukazujem len k\u00fasky zo \u0161atn\u00edka na zv\u00e1\u017eenie." + previous :
      risky ? "Vhodnos\u0165 outfitu pre tieto podmienky sa mi nepodarilo overi\u0165." + previous + " Pred odchodom si over podmienky aj v\u00fdbavu." :
        "Nov\u00fa kombin\u00e1ciu sa mi nepodarilo spo\u013eahlivo overi\u0165." + previous;
    return {action: preview ? "show_items" : "chat", assistantText, qualityReviewUnavailable: true,
      display: {kind: preview ? "items" : "none", itemIds: preview ? [...selection.selectedItemIds] : []}};
  }
  const previousIds = workingState.currentOutfit.itemIds;
  let orderedIds = [...selection.selectedItemIds];
  if (pinned) {
    orderedIds = orderedPinnedIdsV2(narrowed.pinnedEdit, previousIds, orderedIds);
  } else if (action === "edit_outfit" && previousIds.length === orderedIds.length) {
    const removed = previousIds.filter((id) => !orderedIds.includes(id));
    const added = orderedIds.filter((id) => !previousIds.includes(id));
    if (removed.length === 1 && added.length === 1) {
      orderedIds = previousIds.map((id) => id === removed[0] ? added[0] : id);
    }
  }
  const reasons = Object.fromEntries(selection.selectionReasons.map((entry) => [entry.itemId, entry.reason]));
  // Do not replace fresh, independently reviewed reasons in a new outfit.
  if (action === "edit_outfit") for (const id of selection.selectedItemIds) {
    if (workingState.currentOutfit.itemIds.includes(id) &&
        Object.hasOwn(workingState.currentOutfit.selectionReasonsByItemId, id)) {
      reasons[id] = workingState.currentOutfit.selectionReasonsByItemId[id];
    }
  }
  const byId = new Map(wardrobeItems.map((item) => [item.id, item]));
  const kept = pinned ? [...toolResults.unchangedNames, ...narrowed.retained.map((id) => itemLabel(byId.get(id)))] : [];
  const changed = kept.length ? orderedIds.filter((id) => !previousIds.includes(id)).map((id) => itemLabel(byId.get(id))) : [];
  const editing = action === "edit_outfit";
  const summary = editing ? workingState.currentOutfit.intentSummary :
    intentSummary !== request.latestUserInput && typeof intentSummary === "string" ? intentSummary.trim().slice(0, 800) : null;
  const decision = {
    action,
    resultingOutfit: {
      itemIds: orderedIds,
      selectionReasonsByItemId: reasons,
      intentSummary: summary || null,
      requestedConstraints: editing ? workingState.currentOutfit.requestedConstraints || [] :
        bounded(resolved.context?.selection?.requestedConstraints, 16),
      compromises: [...selection.compromises],
      // A server-verified actual wardrobe gap remains a structured need even
      // if an accepted model response only described it in prose. This is
      // downstream of independent review and cannot certify missing stock.
      missingWardrobeNeeds: !editing && !selection.casualWorkSneakerFit &&
        resolved.context?.selection?.verifiedWardrobeGap?.evidence === "complete_wardrobe_casual_only" ?
        bounded(["Spolo\u010densk\u00e9 poltop\u00e1nky", ...selection.missingWardrobeNeeds], 8) :
        [...selection.missingWardrobeNeeds],
    },
    display: editing && previousIds.filter(id => !orderedIds.includes(id)).length === 1 &&
      orderedIds.filter(id => !previousIds.includes(id)).length === 1 &&
      !wantsFullOutfitDisplayV2(request.latestUserInput) ?
      {kind: "items", itemIds: orderedIds.filter(id => !previousIds.includes(id))} :
      {kind: "outfit", itemIds: [...orderedIds]},
    ...(action === "edit_outfit" ? {editScope: clone(narrowed?.authorizedEditScope || toolResults.authorizedEditScope)} : {}),
  };

  let committedPrefix = weatherPrefix;
  // Only fully reviewed, ordinary new combinations are staged. No prior edit,
  // caveat, shopping need, high-risk terrain, or strict dress code is streamed.
  if (!weatherPrefix && typeof stageSemanticPrefix === "function" && !editing && !selection.localCompromise &&
      !selection.qualityReviewUnavailable && !selection.qualityReviewUnresolved && !strictDress && !requiredColor &&
      !requiresDressShoes && !decision.resultingOutfit.compromises.length && !decision.resultingOutfit.missingWardrobeNeeds.length &&
      !weatherSensitiveTerrainActivityV2(workingState.context.activity?.id) && !requiresHikingTechnicalFootwearV2(workingState) &&
      !Object.values(workingState.context.terrain || {}).some(Boolean)) {
    const labels = {black:"\u010dierna",white:"biela",grey:"siv\u00e1",gray:"siv\u00e1",blue:"modr\u00e1",navy:"tmavomodr\u00e1",
      green:"zelen\u00e1",red:"\u010derven\u00e1",burgundy:"bordov\u00e1",brown:"hned\u00e1",beige:"b\u00e9\u017eov\u00e1",pink:"ru\u017eov\u00e1",
      purple:"fialov\u00e1",yellow:"\u017elt\u00e1",orange:"oran\u017eov\u00e1"};
    const primaryColors = orderedIds.map(id => {
      const item = byId.get(id);
      const family = item?.colorProfile?.primary?.family || (item?.colors?.length === 1 ? item.colors[0] : "");
      return typeof family === "string" && Object.hasOwn(labels, family) ? labels[family] : null;
    });
    const palette = [...new Set(primaryColors.filter(Boolean))];
    const verifiedWeatherPrefix=weatherFactPrefixV2({state:workingState,toolResults,now:weatherClock(),allowCached:true});
    const prefix = verifiedWeatherPrefix || (
      primaryColors.every(Boolean) && palette.length > 0 && palette.length <= 4 ?
      palette.length === 1 ? `Farebn\u00fd z\u00e1klad tejto kombin\u00e1cie tvor\u00ed ${palette[0]}.` :
      `Farebn\u00fd z\u00e1klad tejto kombin\u00e1cie tvoria ${palette.slice(0,-1).join(", ")} a ${palette.at(-1)}.` : "");
    if (safePrefixV2(prefix)) {
      committedPrefix = await stageSemanticPrefix({...decision, assistantText: prefix}, workingState, wardrobeItems) ? prefix : null;
    }
  }
  // Partial results say exactly what changed; never describe kept garments as new.
  const retainedIds = pinned ? [...toolResults.authorizedEditScope.retainItemIds.filter(id => id !== pinned.pinnedId), ...narrowed.retained] : [];
  const rendered = kept.length ? formatPinnedPartialReplyV2({
    pinnedName: itemLabel(byId.get(pinned.pinnedId)), changedNames: changed,
    missingNames: toolResults.unchangedNames,
    unverifiedNames: narrowed.retained.map(id => itemLabel(byId.get(id))),
    retainedReason: retainedIds.length === 1 && !requiresHikingTechnicalFootwearV2(workingState) && !weatherSensitiveTerrainActivityV2(workingState.context.activity?.id) ? reasons[retainedIds[0]] : null,
  }) : await languageGenerator.render(resolved.context, selection, {committedPrefix});
  let assistantText = outdoorRecommendationV2({rendered: kept.length ? "" : rendered, action, state: workingState, wardrobeItems,
    selectedIds: orderedIds});
  if (kept.length) {
    // The deterministic list is already authorized and independently reviewed.
    // Preserve it while retaining separately grounded footwear/terrain caveats;
    // the prose filter intentionally drops sentences containing footwear words.
    const guidance = assistantText.replace(/^Mením obuv\.\s*/u, "");
    const generic = ["Vybral som kúsky podľa tvojho plánu.", "Vymenil som len vybrané kúsky. Zvyšok zostáva."].includes(guidance);
    assistantText = [rendered, generic ? "" : guidance].filter(Boolean).join(" ");
  }
  const spectatorLine = spectatorStylingLineV2({action, context: workingState.context,
    intentSummary: eventIntent, wardrobeItems, selectedIds: orderedIds});
  if (spectatorLine) assistantText = [spectatorLine, assistantText].filter(Boolean).join(" ");
  if (action === "generate_outfit" && toolResults.outing && workingState.context.weather && workingState.context.groundingRequirements?.weatherRequired) {
    const place = workingState.context[workingState.context.groundingRequirements.weatherLocationField];
    const city = place?.label?.split(",")[0]?.trim();
    if (city && !recommendationMentionsCityV2([committedPrefix, assistantText].filter(Boolean).join(" "), city)) {
      assistantText = "Rátam s počasím v okolí mesta " + city + ". " + assistantText;
    }
  }
  return {...decision, assistantText: committedPrefix && !weatherPrefix ? streamTextV2(committedPrefix, assistantText) : assistantText};
}

const {responseText: partnerWebResponseTextV2, outcome: partnerWebOutcomeV2} = require("./stylist_partner_web_v2");

function createStylistOneBrainEngineV2({sessionRepository, wardrobeTool, locationResolver,
  weatherTool, shoppingTool, partnerWebSearch = null, stylistBrain, selectionPipeline = null, languageGenerator = null,
  clarificationLanguage = null, explicitEventQuestionFastPathEnabled = false, reserveSemanticPrefix = null, reserveWeatherFact = null,
  userStylePreferences = null, clock = () => Date.now(), logger = console}) {
  const durableRepository = requirePort(sessionRepository, "sessionRepository");
  for (const method of ["ensure", "ensureFromLegacy", "get", "commitTurn"]) {
    requirePort(durableRepository[method], `sessionRepository.${method}`);
  }
  requirePort(wardrobeTool, "wardrobeTool");
  requirePort(locationResolver, "locationResolver");
  requirePort(weatherTool, "weatherTool");
  requirePort(shoppingTool, "shoppingTool");
  requirePort(stylistBrain, "stylistBrain");
  if ((selectionPipeline == null) !== (languageGenerator == null)) {
    throw new TypeError("selection pipeline and language generator must be configured together");
  }

  return Object.freeze({
    async resolveTurn({uid, request: untrustedRequest, originalMessage = null, bootstrapInput = null, knownCanonicalState = null,
    knownWardrobeItems = null, knownWardrobeScope = "full_relevant"}) {
      let request = validateTurnRequestV2(untrustedRequest);
      const originalState = knownCanonicalState ? validateStylistSessionStateV2(knownCanonicalState) :
        await ensureCanonicalSessionV2({durableRepository, uid, request, bootstrapInput});

      const replay = latestTurnReplayV2(originalState, request.turnId);
      if (replay?.result) return clone(replay.result);
      if (request.expectedSessionRevision !== originalState.revision) {
        throw new StaleSessionRevisionError(request.expectedSessionRevision, originalState.revision);
      }

      let workingState = clone(originalState);
      const stageSemanticPrefix = typeof reserveSemanticPrefix === "function" ? async (candidate, proposalState, proposalItems) => {
            const validated = validateAuthoritativeTurnV2({rawResult: normalizeDecisionV2(candidate, proposalState, originalState.revision + 1, request.turnId),
              previousState: originalState, proposedState: proposalState, wardrobeItems: proposalItems, authorizedEditScope: null});
            if (validated.assistantText !== candidate.assistantText) return false;
            return reserveSemanticPrefix({uid, chatId: request.chatId, turnId: request.turnId, expectedRevision: originalState.revision, result: validated});
          } : null;
      // A click is an explicit single-item edit, not an ambiguous text name.
      // Resolve the target against the authenticated current outfit, not the
      // client-provided list or any historical message. No shopping consent,
      // planner, or unrelated reference may intercept this action.
      if (typeof request.explicitUiActionId === "string" && request.explicitUiActionId.startsWith("swap_item:")) {
        const id = clickedSwapIdV2(request.explicitUiActionId);
        const ids = workingState.currentOutfit.itemIds;
        const unchanged = (assistantText) => commitResultV2({
          durableRepository, uid, request, originalState, workingState,
          decision: {action: "chat", assistantText, display: {kind: "none", itemIds: []},
            preserveActiveOutfit: true, suppressAutomaticShopping: true},
          wardrobeItems: [], authorizedEditScope: null, preserveOutfitContext: true, preservePendingQuestion: true,
        });
        if (!id || !ids.includes(id)) return unchanged("Tento kúsok už nie je v aktuálnom outfite. Vyber kúsok z posledného outfitu.");
        const current = Array.isArray(knownWardrobeItems) ? knownWardrobeItems.filter(item => ids.includes(item.id)) :
          await wardrobeTool.retrieve({scope: "current_outfit", itemIds: ids});
        const target = current.find(item => item.id === id);
        const category = clickedSwapCategoryV2(target);
        if (!category || !target || current.length !== ids.length) return unchanged("Tento kúsok už neviem nájsť v aktuálnom outfite. Outfit nemením.");
        const wardrobe = await wardrobeTool.retrieve({scope: "current_outfit_plus_category", itemIds: ids, category});
        const owned = [...new Map([...current, ...wardrobe].map(item => [item.id, item])).values()];
        const plan = planClickedSwapV2({id, currentIds: ids, wardrobeItems: owned});
        if (!plan || !plan.replacementItemIds.length) return unchanged("V šatníku som nenašiel vhodnú náhradu za tento kúsok. Outfit nechávam tak.");
        if (!selectionPipeline) return unchanged("Teraz sa mi výmenu nepodarilo pripraviť. Outfit nechávam tak.");
        const editorState = clearPendingQuestionV2(workingState);
        editorState.conversationMemory.pendingAction = null;
        delete editorState.conversationMemory.occasionStyleV2;
        const authorizedEditScope = plan.editScope;
        const decision = await selectionDecisionV2({
          selectionPipeline, languageGenerator, action: "edit_outfit", intentSummary: request.latestUserInput,
          requestedConstraints: [], request, workingState: editorState, toolResults: {authorizedEditScope},
          wardrobeItems: plan.items, userStylePreferences, singleReplacementOnly: true,
        });
        return commitResultV2({durableRepository, uid, request, originalState, workingState: editorState,
          decision, wardrobeItems: plan.items, authorizedEditScope, preserveOutfitContext: true});
      }
      // A literal forecast question is independent of outfit planning and must
      // not open a wardrobe questionnaire or change the prior outfit.
      const forecastPending=workingState.conversationMemory.forecastPendingV2;
      delete workingState.conversationMemory.forecastPendingV2;
      if (!request.explicitUiActionId && !(request.referencedWardrobeItemIds || []).length) {
        const forecastDecision = await standaloneForecastDecisionV2({latestUserInput: request.latestUserInput,
          todayDateKey: request.clientCapabilities?.todayDateKey || new Date(clock()).toISOString().slice(0,10),
          currentLocationObservation: request.freshClientObservations.currentLocationObservation,
          now: clock(), weatherTool, locationResolver,
          pending:forecastPending?.offeredAtRevision===originalState.revision?forecastPending:null});
        if (forecastDecision) {
          const {forecastPendingV2:nextForecastPending,...decision}=forecastDecision;
          if(nextForecastPending)workingState.conversationMemory.forecastPendingV2={...nextForecastPending,offeredAtRevision:originalState.revision+1};
          return commitResultV2({durableRepository,uid,request,originalState,workingState,
            decision: {...decision,preserveActiveOutfit:true,suppressAutomaticShopping:true},
            wardrobeItems:[],authorizedEditScope:null,preservePendingQuestion:true,preserveOutfitContext:true});
        }
      }
      // Personal style feasibility is a read of owned garments. A later
      // affirmative answer creates a fresh, complete sample outfit, not just
      // the handful of style examples that happened to be shown.
      const styleOffer = workingState.conversationMemory.styleConsultationV2;
      const styleAnswer = !request.explicitUiActionId && !(request.referencedWardrobeItemIds || []).length &&
        styleConsultationReplyV2(request.latestUserInput,styleOffer,originalState.revision);
      delete workingState.conversationMemory.styleConsultationV2;
      if (styleAnswer === "no") return commitResultV2({durableRepository,uid,request,originalState,workingState,
        decision: {action:"chat",assistantText:"Jasné, zostaneme pri týchto tipách.",display:{kind:"none",itemIds:[]},preserveActiveOutfit:true,suppressAutomaticShopping:true},
        wardrobeItems:[],authorizedEditScope:null,preserveOutfitContext:true});
      if (styleAnswer === "yes" && selectionPipeline) {
        workingState = beginNewScenarioV2(workingState);
        delete workingState.conversationMemory.occasionStyleV2;
        delete workingState.conversationMemory.outfitBrief;
        delete workingState.conversationMemory.referenceWardrobeIds;
        workingState.conversationMemory.outfitBrief={summary:styleOffer.query,source:"user_request",constraints:[]};
        const wardrobeItems = Array.isArray(knownWardrobeItems) && knownWardrobeScope === "full_relevant" ?
          knownWardrobeItems : await wardrobeTool.retrieve({scope:"full_relevant",itemIds:[],category:null});
        const decision = await selectionDecisionV2({selectionPipeline,languageGenerator,action:"generate_outfit",
          intentSummary:styleOffer.query + " - ukážkový kompletný outfit z vlastného šatníka",requestedConstraints:["Vyber kompletný outfit vrátane obuvi. Najlepší dostupný kúsok, ktorý nie je ideálny pre štýl, označ a vysvetli ako kompromis."],
          request,workingState,toolResults:{},wardrobeItems,userStylePreferences,stageSemanticPrefix});
        return commitResultV2({durableRepository,uid,request,originalState,workingState,decision,wardrobeItems,authorizedEditScope:null});
      }
      const styleQuery = selectionPipeline && !request.explicitUiActionId && !(request.referencedWardrobeItemIds || []).length &&
        personalStyleConsultationV2(request.latestUserInput);
      if (styleQuery) {
        const wardrobeItems = Array.isArray(knownWardrobeItems) && knownWardrobeScope === "full_relevant" ?
          knownWardrobeItems : await wardrobeTool.retrieve({scope:"full_relevant",itemIds:[],category:null});
        const envelope = await callBrainV2(stylistBrain,brainInputV2(request,workingState,"answer",{wardrobeItems},
          {allowClarification:false,requiredAnswerAction:"non_mutating",styleConsultation:true}));
        const decision=styleConsultationDecisionV2(envelope?.result,wardrobeItems);
        workingState.conversationMemory.styleConsultationV2={query:styleQuery,offeredAtRevision:originalState.revision+1};
        workingState.conversationMemory.pendingAction=null;
        return commitResultV2({durableRepository,uid,request,originalState,workingState,decision,wardrobeItems,
          authorizedEditScope:null,preserveOutfitContext:true});
      }
      // A request to see the already selected outfit is read-only. Reuse
      // the canonical full outfit and its reasons, never ask the model to
      // regenerate or make a shopping offer.
      if (!(request.referencedWardrobeItemIds || []).length && onlyRequestsCurrentFullOutfitV2(request.latestUserInput)) {
        const ids = workingState.currentOutfit.itemIds;
        const wardrobeItems = ids.length ? (Array.isArray(knownWardrobeItems) ?
          knownWardrobeItems.filter(item => ids.includes(item.id)) :
          await wardrobeTool.retrieve({scope: "current_outfit", itemIds: ids})) : [];
        const complete = ids.length && ids.every(id => wardrobeItems.some(item => item.id === id));
        return commitResultV2({durableRepository, uid, request, originalState, workingState,
          decision: {action: complete ? "show_items" : "chat",
            assistantText: complete ? "Tu je celý aktuálny outfit." : "Aktuálny outfit ešte nemám kompletný. Môžem ti ho zostaviť.",
            display: {kind: complete ? "outfit" : "none", itemIds: complete ? [...ids] : []},
            preserveActiveOutfit: true, suppressAutomaticShopping: true},
          wardrobeItems, authorizedEditScope: null, preserveOutfitContext: true, preservePendingQuestion: true});
      }
      // A question about owned pieces is a read, not a resumption of trip planning.
      const inventoryIntent = !request.explicitUiActionId && !(request.referencedWardrobeItemIds || []).length &&
        wardrobeInventoryIntentV2(request.latestUserInput);
      if (inventoryIntent) {
        const wardrobeItems = Array.isArray(knownWardrobeItems) && knownWardrobeScope === "full_relevant" ?
          knownWardrobeItems : await wardrobeTool.retrieve({scope:"full_relevant",itemIds:[]});
        return commitResultV2({durableRepository,uid,request,originalState,workingState,
          decision:wardrobeInventoryDecisionV2(inventoryIntent,wardrobeItems),wardrobeItems,
          authorizedEditScope:null,preserveOutfitContext:true,preservePendingQuestion:true});
      }
      const attached = request.referencedWardrobeItemIds || [];
      const referenceIds = attached.length ? attached : (workingState.conversationMemory.referenceWardrobeIds || []);
      if (referenceIds.length) {
        const owned = await wardrobeTool.retrieve({scope: "current_outfit", itemIds: referenceIds});
        const byId = new Map(owned.map((item) => [item.id, item]));
        const referenceItems = referenceIds.map((id) => byId.get(id)).filter(Boolean);
        workingState.conversationMemory.referenceWardrobeIds = referenceItems.map(({id}) => id);
        request = {...request, referenceItems};
        if (attached.length && referenceItems.length !== attached.length) {
          return commitResultV2({durableRepository, uid, request, originalState, workingState,
            decision: {action: "chat", assistantText: "Niektorý priložený kúsok už neviem otvoriť. Skús ho vybrať zo šatníka znova.",
              display: {kind: "none", itemIds: []}},
            wardrobeItems: [], authorizedEditScope: null, preserveOutfitContext: true, preservePendingQuestion: true});
        }
      }
      const season = selectionPipeline && seasonalOutfitAdviceV2({request,originalMessage,
        pending:workingState.conversationMemory.pendingQuestion,outfitBrief:workingState.conversationMemory.outfitBrief,
        parsedDate:parseDeterministicDateV2(request.latestUserInput,request.clientCapabilities?.todayDateKey || new Date(clock()).toISOString().slice(0,10)),
        providedClock:userClockWindowV2(request.latestUserInput)});
      if (season) {
        workingState = beginNewScenarioV2(workingState);
        delete workingState.conversationMemory.occasionStyleV2;
        delete workingState.conversationMemory.outfitBrief;
        const held = (request.referenceItems || []).map(({id})=>id);
        if (held.length) request = {...request,referencedWardrobeItemIds:held};
        const wardrobeItems = Array.isArray(knownWardrobeItems) && knownWardrobeScope === "full_relevant" ?
          knownWardrobeItems : await wardrobeTool.retrieve({scope:"full_relevant",itemIds:[],category:null});
        const decision = await selectionDecisionV2({selectionPipeline,languageGenerator,action:"generate_outfit",
          intentSummary:season.summary,requestedConstraints:[season.constraint],request,workingState,
          toolResults:{},wardrobeItems,userStylePreferences,stageSemanticPrefix});
        return commitResultV2({durableRepository,uid,request,originalState,workingState,decision,wardrobeItems,authorizedEditScope:null});
      }
      // This separate test adapter is only injected by the trusted production
      // owner gate. A typed, consented query is the sole execution authority;
      // neither model output nor a client-supplied shopping session can call it.
      async function finishPartnerIntake(response) {
        const ordinary = {action:"chat", assistantText:response.reply, display:{kind:"none",itemIds:[]},
          quickReplies:response.quickReplies||[],quickReplyPrompt:response.quickReplyPrompt||null};
        if(!response.query || !partnerWebSearch || workingState.shopping.hardConstraints.length) return ordinary;
        const ids=[...new Set(response.query.referenceItemIds||[])].slice(0,6);
        let owned=[];
        if(ids.length) {
          try {
            owned=(await wardrobeTool.retrieve({scope:"current_outfit",itemIds:ids}))
              .filter(i=>ids.includes(i.id));
          }catch(_){}
        }
        let webResult;
        try {
          webResult=await partnerWebSearch.search({query:response.query,chatId:request.chatId,turnId:request.turnId,outfitItems:owned});
        }catch(_){webResult=partnerWebOutcomeV2("unavailable");}
        return {action:"shop",assistantText:partnerWebResponseTextV2(webResult),display:{kind:"shopping",itemIds:[]},
          shoppingResult:{candidateIds:[],appliedHardConstraints:[],partnerWebResults:webResult},
          suppressAutomaticShopping:true};
      }
      const preview = workingState.conversationMemory.pendingAction;
      if (preview?.kind === PARTNER_PREVIEW && !attached.length) {
        let response = request.clientCapabilities.shoppingEnabled === true ?
          partnerPreviewTurnV2(preview, request.latestUserInput, request.explicitUiActionId) : null;
        if (preview.referenceSource === "outfit" && response?.query?.referenceItemIds?.length) {
          const ids = response.query.referenceItemIds;
          let owned = [];
          try {
            owned = await wardrobeTool.retrieve({scope: "current_outfit", itemIds: ids});
          } catch (_) {
            // A preview should still work without an unverified wardrobe anchor.
          }
          const stillOwned = new Set(owned.map(({id}) => id));
          if (ids.some((id) => !stillOwned.has(id))) {
            response = partnerPreviewTurnV2({...preview, referenceItemIds: ids.filter((id) => stillOwned.has(id))},
              request.latestUserInput, request.explicitUiActionId);
          }
        }
        workingState.conversationMemory.pendingAction = response?.pending || null;
        if (response) {
          return commitResultV2({
            durableRepository, uid, request, originalState, workingState,
            decision: await finishPartnerIntake(response),
            wardrobeItems: [], authorizedEditScope: null, preserveOutfitContext: true,
          });
        }
      }
      if (preview?.kind === PARTNER_PREVIEW && attached.length) workingState.conversationMemory.pendingAction = null;
      if (request.clientCapabilities.shoppingEnabled === true) {
        const directRefs=request.referenceItems||[];
        const refersToOutfit=!directRefs.length && /\b(?:k|ku|do)\s+(?:tomuto|tomu|poslednemu|aktualnemu|tento|tomuto mojmu)\s+outfitu\b/u.test(normalizeConversationTextV2(request.latestUserInput));
        const outfitRefs=refersToOutfit?(workingState.currentOutfit.itemIds||[]).slice(0,6).map(id=>({id})):[];
        const intake = directPartnerIntakeV2(request.latestUserInput, directRefs.length?directRefs:outfitRefs, outfitRefs.length?"outfit":"attached");
        if (intake) {
          workingState.conversationMemory.pendingAction = intake.pending || null;
          return commitResultV2({durableRepository, uid, request, originalState, workingState,
            decision: await finishPartnerIntake(intake),
            wardrobeItems: [], authorizedEditScope: null, preserveOutfitContext: true, preservePendingQuestion: true});
        }
      }
      const observation = request.freshClientObservations.currentLocationObservation;
      if (workingState.context.currentLocationObservation?.source === "device_gps") {
        workingState.context.currentLocationObservation = null;
      }
      if (observation?.observedAt) {
        const observed = Date.parse(observation.observedAt);
        const now = clock();
        if (Number.isFinite(observed) && observed <= now && now - observed <= 30 * 60 * 1000) {
          workingState.context.currentLocationObservation = clone(observation);
        }
      }
      // Occasion details are scoped to this request, not the user's general identity or style.
      const memory = workingState.conversationMemory;
      const activeOccasion = memory.pendingQuestion?.field === "occasionPreference" ? memory.occasionStyleV2 : null;
      let completedOccasion = null;
      let verifiedTeamEventLocation=null;
      let unconfirmedTeamEventLocation=null;
      if (activeOccasion) {
        const answer = occasionAnswerV2(activeOccasion.kind, request.latestUserInput, activeOccasion.input);
        if (["hold", "explain"].includes(answer.kind)) {
          return commitResultV2({durableRepository, uid, request, originalState, workingState,
            decision: {action: "chat", assistantText: answer.reply || "Rozumiem. Môžeme sa k tomu vrátiť.",
              display: {kind: "none", itemIds: []}},
            wardrobeItems: [], authorizedEditScope: null, preservePendingQuestion: true});
        }
        memory.pendingQuestion = null;
        delete memory.occasionStyleV2;
        if (answer.kind !== "new") {
          const combined = [activeOccasion.input, answer.detail].filter(Boolean).join(" ").slice(0, 1000);
          if (answer.kind === "nonanswer" && (activeOccasion.followups || 0) < 1) {
            const followup = activeOccasion.kind === "dress" ?
              "Na pozvánke je aj predpísaný štýl alebo farba?" :
              "Chceš uviesť tím, alebo mám vybrať neutrálne kúsky?";
            memory.occasionStyleV2 = {...activeOccasion, input: combined, followups: 1};
            const question = [answer.lead, followup].filter(Boolean).join(" ");
            return commitResultV2({durableRepository, uid, request, originalState, workingState,
              decision: {action: "clarify", assistantText: question, display: {kind: "none", itemIds: []},
                clarification: {field: "occasionPreference", question, actionId: "occasion_" + activeOccasion.kind,
                  resumeAction: "generate_outfit"}},
              wardrobeItems: [], authorizedEditScope: null});
          }
          const detail = answer.kind === "nonanswer" && activeOccasion.kind === "team" ?
            combined + " Chcem neutrálny outfit bez klubových znakov." : combined;
          completedOccasion = {...activeOccasion, input: detail};
          if(activeOccasion.kind === "team" && answer.kind === "answer") {
            const teamInput={priorInput:activeOccasion.input,latestInput:request.latestUserInput,acceptedDetail:answer.detail};
            const hint=teamCityContextHintV2(teamInput);
            if(hint) {
              try {verifiedTeamEventLocation=verifiedTeamCityV2(await locationResolver.resolve(hint.query),hint);}
              catch (_) {}
            } else {
              // For any other club/venue, let the existing guarded two-provider
              // contextual resolver verify a literal place plus explicitly named team.
              const explicit=explicitTeamCityContextV2(teamInput);
              if(explicit && typeof locationResolver.resolveContextualLocality === "function") {
                try {
                  const place=await locationResolver.resolve(explicit.query);
                  if(place?.granularity === "ambiguous") {
                    const verified=await locationResolver.resolveContextualLocality(explicit.query,place,explicit.cue,detail);
                    if(verified?.granularity === "locality")verifiedTeamEventLocation=verified;
                  } else if(place?.granularity === "locality" && normalizeConversationTextV2(place.label.split(",")[0])===explicit.cityName) {
                    verifiedTeamEventLocation=place;
                  }
                } catch (_) {}
              }
            }
            if(!verifiedTeamEventLocation && !hint) {
              const near=unconfirmedTeamCitySpellingV2(teamInput);
              if(near) {
                try {
                  const candidate=await locationResolver.resolve(near.city);
                  // An actual provider ambiguity is a trustworthy anchor for
                  // the question, not consent to choose one of the namesakes.
                  if(candidate?.granularity==='ambiguous' && normalizeConversationTextV2(candidate.label)===normalizeConversationTextV2(near.city)) {
                    unconfirmedTeamEventLocation={near,candidate};
                  }
                } catch (_) {}
              }
            }
            if(verifiedTeamEventLocation) {
              workingState.context.eventLocation=clone(verifiedTeamEventLocation);
              memory.answeredClarificationFields.eventLocation=clone(verifiedTeamEventLocation);
            }
          }
          request = {...request, latestUserInput: detail};
          memory.occasionStyleV2 = completedOccasion;
        }
      } else if (!memory.pendingQuestion) {
        delete memory.occasionStyleV2;
      }
      const occasionKind = !memory.pendingQuestion && occasionKindV2(request.latestUserInput);
      if (occasionKind && !completedOccasion && selectionPipeline && !attached.length) {
        const question = occasionQuestionV2(occasionKind, request.latestUserInput);
        memory.occasionStyleV2 = {kind: occasionKind, input: request.latestUserInput.slice(0, 1000)};
        if (question) {
          return commitResultV2({durableRepository, uid, request, originalState, workingState,
            decision: {action: "clarify", assistantText: question, display: {kind: "none", itemIds: []},
              clarification: {field: "occasionPreference", question, actionId: "occasion_" + occasionKind,
                resumeAction: "generate_outfit"}},
            wardrobeItems: [], authorizedEditScope: null});
        }
        completedOccasion = memory.occasionStyleV2;
      }

      const parsedDate = parseDeterministicDateV2(
        request.latestUserInput,
        request.clientCapabilities?.todayDateKey || new Date(clock()).toISOString().slice(0, 10),
      );
      if (parsedDate) {
        parsedDate.spokenAt = clock();
        workingState.context.date = parsedDate;
        if (workingState.context.weather?.dateKey !== parsedDate.dateKey) workingState.context.weather = null;
      }
      workingState = applyDayDefaultV2(workingState);

      // Keep style-only advice fast. A real, dated or located visit must
      // retain the normal event grounding path, even if the hall is indoors.
      const occasionHasTransitDetails = completedOccasion && !explicitIndoorTravelOptOutV2(completedOccasion.input) &&
        (parsedDate || userClockWindowV2(completedOccasion.input) ||
          /\b(?:v|vo|do|pri)\s+\p{Lu}[\p{L}.-]+/u.test(completedOccasion.input));
      if (selectionPipeline && completedOccasion && ["dress", "formality", "theme"].includes(completedOccasion.kind) &&
          !occasionHasTransitDetails &&
          !/\b(?:vonku|outdoor|na trave|na luke|pod holym nebom|pod sirym nebom|v zahrade|v exterieri)\b/u.test(normalizeConversationTextV2(completedOccasion.input))) {
        workingState.context.environment = venueFactsV2(completedOccasion.input)?.environment || null;
        const activities = {dress: "wedding", formality: "work_event", theme: "themed_event"};
        workingState.context.activity = {id: activities[completedOccasion.kind], label:
          {dress: "svadba", formality: "pracovná príležitosť", theme: "tematické podujatie"}[completedOccasion.kind], source: "user"};
        workingState = disableWeatherGroundingV2(workingState);
        const wardrobeItems = Array.isArray(knownWardrobeItems) && knownWardrobeScope === "full_relevant" ?
          knownWardrobeItems : await wardrobeTool.retrieve({scope: "full_relevant", itemIds: [], category: null});
        const decision = await selectionDecisionV2({selectionPipeline, languageGenerator, action: "generate_outfit",
          intentSummary: completedOccasion.input, requestedConstraints: [], request, workingState,
          toolResults: {}, wardrobeItems, userStylePreferences, stageSemanticPrefix});
        return commitResultV2({durableRepository, uid, request, originalState, workingState, decision,
          wardrobeItems, authorizedEditScope: null});
      }

      const pendingQuestion = workingState.conversationMemory.pendingQuestion;
      if (selectionPipeline && !pendingQuestion && originalState.revision === 0 &&
          !workingState.currentOutfit.itemIds.length && routineHomeOutfitV2(request.latestUserInput)) {
        workingState.context.environment = "indoor";
        workingState.context.activity = {id: "home", label: "doma", source: "user"};
        workingState = disableWeatherGroundingV2(workingState);
        const wardrobeItems = Array.isArray(knownWardrobeItems) && knownWardrobeScope === "full_relevant" ?
          knownWardrobeItems : await wardrobeTool.retrieve({scope: "full_relevant", itemIds: [], category: null});
        const decision = await selectionDecisionV2({
          selectionPipeline, languageGenerator, action: "generate_outfit",
          intentSummary: request.latestUserInput, requestedConstraints: [],
          request, workingState, toolResults: {}, wardrobeItems, userStylePreferences, stageSemanticPrefix,
        });
        logger?.info?.("STYLIST_V2_ROUTINE_HOME_ONE_PASS", {});
        return commitResultV2({durableRepository, uid, request, originalState, workingState, decision,
          wardrobeItems, authorizedEditScope: null});
      }
      async function phraseGroundedQuestion(decision, placeField, callsRemaining = 1) {
        const missingField = decision?.clarification?.field;
        if (!clarificationLanguage || !missingField || callsRemaining < 1 ||
            decision.clarification.acceptsYesNo) return decision;
        const place = workingState.context[placeField];
        if (!place?.label) return decision;
        const reply = await clarificationLanguage({
          latestMessage: request.latestUserInput.slice(0, 360),
          previousQuestion: pendingQuestion?.question || null,
          activity: workingState.context.activity?.label || null,
          date: workingState.context.date?.dateKey || null,
          time: KNOWN_WEATHER_WINDOWS.has(workingState.context.timeWindow?.key) ?
            workingState.context.timeWindow.label || workingState.context.timeWindow.key : null,
          place: place.label,
          placeType: place.granularity || null,
          missingField,
          fallback: decision.clarification.question,
        });
        return reply ? {...decision, assistantText: reply,
          clarification: {...decision.clarification, question: reply}} : decision;
      }
      let providedClock = userClockWindowV2(request.latestUserInput);
      const textActivity = weatherSensitiveTerrainActivityV2(request.latestUserInput);
      const tripActivity = textActivity || weatherSensitiveTerrainActivityV2(workingState.context.activity?.id);
      const requestedNewOutdoorOutfit = Boolean(textActivity &&
        /\b(?:outfit|obliec\w*|oblecen\w*|co si mam dat|co na seba)\b/.test(
          normalizeConversationTextV2(request.latestUserInput)) && !pendingQuestion);
      const userPlace = tripActivity && outdoorPlaceV2(request.latestUserInput, {
        pendingPlace: pendingQuestion?.field === "destination", previous: workingState.context.destination,
        newRequest: requestedNewOutdoorOutfit,
      });
      const isDepartureClock = departureClockV2(request.latestUserInput);
      const clarificationExplanation = explainPendingWeatherQuestionV2(
        request.latestUserInput, pendingQuestion, workingState,
      );
      if (clarificationExplanation) {
        return commitResultV2({
          durableRepository, uid, request, originalState, workingState,
          decision: clarificationExplanation, wardrobeItems: [], authorizedEditScope: null,
          preservePendingQuestion: true,
        });
      }

      const pendingWeatherField = pendingQuestion?.field;
      const pendingPlace = workingState.context[pendingWeatherField];
      const countryAndClock = pendingCountryClockAnswerV2(request.latestUserInput, pendingPlace);
      if (countryAndClock?.clock) providedClock ||= countryAndClock.clock;
      const timeOnly = /^(?:(?:az|tak) )?(?:(?:dnes|zajtra|pozajtra) )?(?:(?:od|o|okolo|cca) )?\d{1,2}(?: \d{2})?(?: do \d{1,2}(?: \d{2})?)?$/
        .test(normalizeConversationTextV2(request.latestUserInput));
      if (REMOTE_LOCATION_FIELDS.includes(pendingWeatherField) && pendingPlace?.granularity === "ambiguous" &&
          pendingQuestion.resumeAction === "generate_outfit" && providedClock && !isDepartureClock &&
          (timeOnly || countryAndClock && !countryAndClock.countryCode)) {
        workingState.context.timeWindow = providedClock;
        workingState.context.weather = null;
        const concise = pendingPlace.countryCode ?
          "Čas mám. Ktorý región máš na mysli pri meste " + pendingPlace.label + "?" :
          "Čas mám. V ktorej krajine je " + pendingPlace.label + "?";
        return commitResultV2({
          durableRepository, uid, request, originalState, workingState,
          decision: {action: "clarify", assistantText: concise, clarification: {...pendingQuestion, question: concise},
            display: {kind: "none", itemIds: []}},
          wardrobeItems: [], authorizedEditScope: null,
        });
      }
      // When a verified geocoder finds more than one exact match to a bare city
      // answer, one narrow question suffices. Keep richer replies on the Brain path.
      const bareTown = String(request.latestUserInput || "").trim().replace(/\.$/u, "");
      const namedNearbyTown = !workingState.context.currentLocationObservation && tripActivity &&
        pendingWeatherField === "destination" && userPlace && !userPlace.correction && !userPlace.countryCode &&
        /^(?:[Pp]ri|[Vv]|[Vv]o|[Vv] okol[i\u00ed]|[Nn]e[d\u010f]aleko)\s+\p{Lu}[\p{L}\p{M}-]{2,40}$/u.test(bareTown) ?
        semanticLocationQueryCandidatesV2(userPlace.query)[0] : null;
      const verifiedTownQuery = namedNearbyTown || bareTown;
      let resolvedLocationFollowup = null;
      let exactEventCity = null;
      if (REMOTE_LOCATION_FIELDS.includes(pendingWeatherField) && !pendingPlace &&
          pendingQuestion?.resumeAction === "generate_outfit" && (pendingQuestion.actionId?.startsWith("outing_") || namedNearbyTown) &&
          /^\p{Lu}[\p{L}\p{M}-]{2,40}$/u.test(verifiedTownQuery) &&
          !/^(?:ano|jasne|hej|teraz|neskor|zajtra|dnes|vecer|rano|inde|vonku|vnutri|rozumiem)$/u
            .test(normalizeConversationTextV2(bareTown))) {
        const match = await Promise.resolve().then(() => locationResolver.resolve(verifiedTownQuery)).catch(() => null);
        const exactTown = normalizeConversationTextV2(match?.label?.split(",")[0]) ===
          normalizeConversationTextV2(verifiedTownQuery);
        if (pendingWeatherField === "eventLocation" && exactTown && !namedNearbyTown) exactEventCity = match;
        if (match?.granularity === "ambiguous" && exactTown) {
          workingState.context[pendingWeatherField] = clone(match);
          workingState.context.weather = null;
          const decision = remoteOutfitClarificationV2(workingState, pendingWeatherField, "generate_outfit");
          const question = decision.assistantText.split("?")[0] + "?";
          return commitResultV2({
            durableRepository, uid, request, originalState, workingState,
            decision: {...decision, assistantText: question, clarification: {...decision.clarification, question}},
            wardrobeItems: [], authorizedEditScope: null,
          });
        }
        // Reuse a verified ordinary locality instead of calling the planner
        // and geocoder again. A fuzzy hit or an unverified place does not count.
        if (namedNearbyTown && exactTown && match?.granularity === "locality" &&
            specificRemoteLocationV2(match, pendingWeatherField)) {
          resolvedLocationFollowup = {field: pendingWeatherField, location: match};
          workingState = restoreTrustedExplicitLocationV2(workingState, resolvedLocationFollowup);
          workingState.context.groundingRequirements = {
            weatherRequired: true, weatherLocationField: pendingWeatherField, terrainRequiredFields: [],
          };
          workingState = clearPendingQuestionV2(workingState);
          const nextQuestion = remoteOutfitClarificationV2(workingState, pendingWeatherField, "generate_outfit");
          if (nextQuestion) {
            return commitResultV2({
              durableRepository, uid, request, originalState, workingState,
              decision: nextQuestion, wardrobeItems: [], authorizedEditScope: null,
            });
          }
        }
      }
      const isResolvingTrip = [...REMOTE_LOCATION_FIELDS, "date", "timeWindow"].includes(pendingWeatherField);
      const explicitBroadPlace = isResolvingTrip && !userRequestsBestEffortV2(request.latestUserInput) &&
        (countryAndClock?.countryCode ? {granularity: "country", countryCode: countryAndClock.countryCode} :
          broadPlaceFromUserTextV2(request.latestUserInput));
      if (explicitBroadPlace && !resolvedLocationFollowup) {
        const requestedField = workingState.context.groundingRequirements?.weatherLocationField;
        const field = REMOTE_LOCATION_FIELDS.includes(pendingWeatherField) ? pendingWeatherField :
          REMOTE_LOCATION_FIELDS.includes(requestedField) ? requestedField :
          workingState.context.eventLocation || SCHEDULED_EVENT_ACTIVITY_V2.test(
            normalizeConversationTextV2(workingState.context.activity?.id),
          ) ? "eventLocation" : "destination";
        const previousPlace = workingState.context[field];
        if (previousPlace?.granularity === "ambiguous" &&
            REMOTE_LOCATION_FIELDS.includes(pendingWeatherField) &&
            pendingQuestion.resumeAction === "generate_outfit" &&
            explicitBroadPlace.granularity === "country" && explicitBroadPlace.countryCode) {
          let resolvedPlace = null;
          try {
            resolvedPlace = await locationResolver.resolve(
              scopedLocationQueryV2(previousPlace.label, explicitBroadPlace.countryCode),
            );
          } catch (_) {
            // Keep the named city even if the scoped lookup is unavailable.
          }
          const sameCity = normalizeConversationTextV2(resolvedPlace?.label?.split(",")[0]) ===
            normalizeConversationTextV2(previousPlace.label);
          if (sameCity && resolvedPlace?.countryCode === explicitBroadPlace.countryCode &&
              specificRemoteLocationV2(resolvedPlace, field)) {
            resolvedLocationFollowup = {field, location: resolvedPlace};
            workingState = restoreTrustedExplicitLocationV2(workingState, resolvedLocationFollowup);
            workingState.context.groundingRequirements = {
              weatherRequired: true, weatherLocationField: field, terrainRequiredFields: [],
            };
            if (providedClock && !isDepartureClock) workingState.context.timeWindow = providedClock;
            workingState = clearPendingQuestionV2(workingState);
            const nextQuestion = remoteOutfitClarificationV2(workingState, field, "generate_outfit");
            if (nextQuestion) {
              return commitResultV2({
                durableRepository, uid, request, originalState, workingState,
                decision: await phraseGroundedQuestion(nextQuestion, field),
                wardrobeItems: [], authorizedEditScope: null,
              });
            }
          } else {
            const location = sameCity && resolvedPlace?.granularity === "ambiguous" ? resolvedPlace : {
              ...previousPlace, countryCode: explicitBroadPlace.countryCode,
            };
            workingState.context[field] = location;
            workingState.context.weather = null;
            workingState.conversationMemory.answeredClarificationFields[field] = location;
            const nextQuestion = remoteOutfitClarificationV2(workingState, field, "generate_outfit");
            return commitResultV2({
              durableRepository, uid, request, originalState, workingState, decision: nextQuestion,
              wardrobeItems: [], authorizedEditScope: null,
            });
          }
        }
        if (!resolvedLocationFollowup) {
          const country = workingState.context[field]?.countryCode || null;
          const scopedPlace = explicitBroadPlace.granularity === "range" && country ?
            broadGeographicRangeHintV2(explicitBroadPlace.label, country) : explicitBroadPlace;
          if (!scopedPlace) {
            const label = workingState.context[field].label;
            const question = `${explicitBroadPlace.label} a ${label} mi nesedia dokopy. Ktorý cieľ platí?`;
            return commitResultV2({
              durableRepository, uid, request, originalState, workingState,
              decision: {
                action: "clarify", assistantText: question,
                clarification: {field, question,
                  actionId: `clarify_${field}`, resumeAction: pendingQuestion.resumeAction || "generate_outfit"},
                display: {kind: "none", itemIds: []},
              },
              wardrobeItems: [], authorizedEditScope: null,
            });
          }
          workingState.context[field] = scopedPlace;
          workingState.context.weather = null;
          workingState.conversationMemory.answeredClarificationFields[field] = scopedPlace;
          workingState.context.groundingRequirements = {
            weatherRequired: true, weatherLocationField: field, terrainRequiredFields: [],
          };
          if (providedClock && !isDepartureClock) workingState.context.timeWindow = providedClock;
          return commitResultV2({
            durableRepository, uid, request, originalState, workingState,
            decision: await phraseGroundedQuestion(remoteOutfitClarificationV2(workingState, field,
              pendingQuestion.resumeAction || "generate_outfit"), field),
            wardrobeItems: [], authorizedEditScope: null,
          });
        }
      }

      const hikeDepartureUsesFullDay = pendingWeatherField === "timeWindow" &&
          pendingQuestion.resumeAction === "generate_outfit" && isDepartureClock &&
          (String(request.latestUserInput).match(/\b\d{1,2}[:.]\d{2}\b/g) || []).length === 1 &&
          workingState.context.activity?.id === "hiking" && Boolean(workingState.context.date?.dateKey) &&
          specificRemoteLocationV2(workingState.context.destination, "destination");
      const hikeCorrectionQuery = pendingWeatherField === "timeWindow" &&
        pendingQuestion.resumeAction === "generate_outfit" && workingState.context.activity?.id === "hiking" &&
        workingState.context.date?.dateKey &&
        specificRemoteLocationV2(workingState.context.destination, "destination") ?
        explicitTripDestinationCorrectionV2(request.latestUserInput) : null;
      let confirmedHikeCorrection = null;
      if (hikeCorrectionQuery && !userRequestsBestEffortV2(request.latestUserInput)) {
        try {
          const place = await locationResolver.resolve(hikeCorrectionQuery);
          if (specificRemoteLocationV2(place, "destination")) {
            confirmedHikeCorrection = {field: "destination", location: place};
            if (place.providerId !== workingState.context.destination.providerId) {
              workingState.context.terrain = emptyTerrain();
            }
            workingState = restoreTrustedExplicitLocationV2(workingState, confirmedHikeCorrection);
            if (!KNOWN_WEATHER_WINDOWS.has(workingState.context.timeWindow?.key) && !providedClock &&
                !explicitPeriodV2(request.latestUserInput)) {
              // A replacement destination does not answer the still-pending
              // time question. Do not silently assume a full day. Ask once
              // with the corrected location; an unknown answer can use day.
              workingState.context.weather = null;
              const decision = remoteOutfitClarificationV2(workingState, "destination", "generate_outfit");
              if (decision?.clarification?.field === "timeWindow") {
                const question = `Dobre, ${place.label.split(",")[0]}. Približne o koľkej začnete túru?`;
                decision.assistantText = question;
                decision.clarification.question = question;
              }
              if (decision) return commitResultV2({durableRepository, uid, request, originalState, workingState,
                decision, wardrobeItems: [], authorizedEditScope: null});
            }
          }
        } catch (_) {
          // Unresolved correction still goes through ordinary conversational planning.
        }
      }

      const hadPendingQuestion = Boolean(pendingQuestion);
      const pendingSkipDirective = hadPendingQuestion && userRequestsBestEffortV2(request.latestUserInput);
      const bestEffortDirective = pendingSkipDirective ||
        (!hadPendingQuestion && userExplicitlyRequestsBestEffortV2(request.latestUserInput));
      if (pendingSkipDirective) {
      workingState = applySkipToPendingQuestionV2(workingState);
      if (pendingQuestion.field === "timeWindow" && !userExplicitlyRequestsBestEffortV2(request.latestUserInput)) {
        workingState.context.timeWindow = {key: "day", label: "cez deň", source: "user_time_unknown"};
      }
    }
    const pendingQuestionAtBrain = clone(workingState.conversationMemory.pendingQuestion);

    let preflight;
      try {
        preflight = runPreflightV2(originalState, request);
      } catch (error) {
        if (!(error instanceof AmbiguousAffirmationError)) throw error;
        preflight = {kind: "continue"};
      }

      if (preflight.kind === "pending" && preflight.pendingKind === "action") {
        let decision;
        if (preflight.answer === "no") {
          workingState.conversationMemory.pendingAction = null;
          decision = {action: "chat", assistantText: "Jasné, zostaneme pri tom, čo už máme.", display: {kind: "none", itemIds: []}};
        } else if (preflight.pending.kind === "shopping") {
          const context = shoppingContextV2(workingState, preflight.pending);
          const shoppingResult = await shoppingTool.search(context);
          decision = {
            action: "shop",
            assistantText: shoppingResult.reply || "Pozrel som možnosti podľa tvojich uložených požiadaviek.",
            display: {kind: "shopping", itemIds: shoppingResult.candidateIds || []},
            shoppingResult,
          };
        }
        if (decision) {
          return commitResultV2({
            durableRepository, uid, request, originalState, workingState, decision,
            wardrobeItems: [], authorizedEditScope: null,
          });
        }
      }

      const pin = !bestEffortDirective && (!pendingQuestionAtBrain || pendingQuestionAtBrain.field === "pinnedItem") ?
        resolvePinnedItemV2(request.latestUserInput, workingState, knownWardrobeItems) : null;
      if (pin) {
        workingState = clearPendingQuestionV2(originalState);
        const finish = (decision, plan = {}) => commitResultV2({
          durableRepository, uid, request, originalState, workingState, decision,
          wardrobeItems: plan.wardrobeItems || [], authorizedEditScope: plan.authorizedEditScope || null,
          pinnedEdit: plan.pinnedEdit, preserveOutfitContext: true,
        });
        const unchanged = (assistantText) => finish({action: "chat", assistantText, display: {kind: "none", itemIds: []}});
        if (pin.clarification) return finish({action: "clarify", assistantText: pin.clarification.question,
          clarification: pin.clarification, display: {kind: "none", itemIds: []}});
        if (pin.notice) return unchanged(pin.notice);
        const ids = workingState.currentOutfit.itemIds;
        const currentById = new Map(knownWardrobeItems.map((item) => [item.id, item]));
        const categories = new Set();
        for (const id of ids.filter((id) => id !== pin.id)) {
          const item = currentById.get(id);
          const slots = item?.bodySlots || [];
          const category = slots.includes("feet") ? "footwear" :
            slots.includes("full_body") ? "full_body" : slots.includes("lower_body") ? "lower_body" :
              slots.includes("upper_body") ? (["mid", "outer", "shell"].includes(item.layerPosition) ? "layer" : "upper_body") :
                item?.canonicalType;
          if (category) categories.add(category);
        }
        // A capped global read can miss an otherwise eligible replacement.
        const all = (await Promise.all([...categories].map((category) =>
          wardrobeTool.retrieve({scope: "current_outfit_plus_category", itemIds: ids, category})))).flat();
        const uniqueItems = [...new Map([...all, ...knownWardrobeItems].map((item) => [item.id, item])).values()];
        const technical = requiresHikingTechnicalFootwearV2(workingState);
        const plan = planPinnedEditV2(pin.id, ids, uniqueItems, (item) =>
          !workingState.conversationMemory.rejectedWardrobeItemIds.includes(item.id) &&
          (!technical || !item.bodySlots?.includes("feet") || isHikingTechnicalFootwearV2(item)));
        const unavailable = "K tomuto kúsku nemám v šatníku vhodnú náhradu za ostatné časti. Outfit nechávam tak.";
        const unverified = "Novú kombináciu sa mi nepodarilo overiť. Pôvodný outfit zatiaľ nemením.";
        if (!plan.authorizedEditScope.replaceItemIds.length) return unchanged(unavailable);
        if (!selectionPipeline) return unchanged(unverified);
        try {
          const decision = await selectionDecisionV2({
            selectionPipeline, languageGenerator, action: "edit_outfit", intentSummary: request.latestUserInput,
            requestedConstraints: [], request, workingState, toolResults: plan, wardrobeItems: plan.wardrobeItems, userStylePreferences,
          });
          if (decision.action !== "edit_outfit") return finish(decision);
          const allowed = narrowPinnedEditV2(plan, decision.resultingOutfit.itemIds);
          return allowed ? finish(decision, {...plan, ...allowed}) : unchanged(unverified);
        } catch (error) {
          // A provider deadline is not a completed edit. Preserve the original
          // pin clarification and let the bridge record the terminal job.
          if (isStylistModelDeadlineV2(error) &&
              ["stylist_v2_selector", "stylist_v2_quality_judge"].includes(error.feature)) throw error;
          if (error?.code === "pin_declined") return unchanged(
            "Nové kombinácie mi k pôvodnému zámeru nesedia. Zatiaľ nechávam pôvodný outfit.");
          if (error?.code === "simple_agent_provider_failed" && error.providerStatus === 429) {
            logger?.warn?.("STYLIST_V2_PIN_PROVIDER_LIMIT", {status: 429});
            return unchanged("Stylista teraz nevie dokončiť výmenu. Tvoj outfit zostal nezmenený.");
          }
          logger?.warn?.("STYLIST_V2_PIN_UNVERIFIED", {validation: error?.code === "selector_validation_failed"});
          return unchanged(unverified);
        }
      }

      const storedReason = !pendingQuestionAtBrain && !bestEffortDirective ?
        storedOutfitPieceExplanationV2(request.latestUserInput, workingState, knownWardrobeItems) : null;
      if (storedReason) {
        return commitResultV2({
          durableRepository, uid, request, originalState, workingState,
          decision: {action: "chat", assistantText: storedReason, display: {kind: "none", itemIds: []}},
          wardrobeItems: [], authorizedEditScope: null,
        });
      }

      const deterministicEdit = !pendingQuestionAtBrain && !bestEffortDirective && !parsedDate &&
        knownWardrobeScope !== "current_outfit" ?
        detectDeterministicEditScopeV2(request.latestUserInput, workingState, knownWardrobeItems) : null;
      if (deterministicEdit) {
        if (!deterministicEdit.replacementItemIds.length) {
          return commitResultV2({
            durableRepository, uid, request, originalState, workingState,
            decision: {
              action: "chat",
              assistantText: deterministicEdit.missingTarget ?
                "V tomto outfite taký kúsok teraz nie je, takže nemám čo vymeniť. Ostatné kúsky nechávam tak." :
                "V šatníku nevidím vhodnú náhradu za tento kúsok. Outfit nechávam tak.",
              display: {kind: "none", itemIds: []},
            },
            wardrobeItems: [], authorizedEditScope: null,
          });
        }
        const exactItemIds = new Set([...workingState.currentOutfit.itemIds, ...deterministicEdit.replacementItemIds]);
        const editItems = knownWardrobeItems.filter((item) => exactItemIds.has(item.id));
        if (selectionPipeline) {
          workingState = clone(originalState);
          const authorizedEditScope = deterministicEdit.editScope;
          const decision = await selectionDecisionV2({
            selectionPipeline, languageGenerator, action: "edit_outfit", intentSummary: request.latestUserInput,
            requestedConstraints: [], request, workingState, toolResults: {authorizedEditScope},
            wardrobeItems: editItems, userStylePreferences, singleReplacementOnly: true,
          });
          return commitResultV2({
            durableRepository, uid, request, originalState, workingState, decision,
            wardrobeItems: editItems, authorizedEditScope, preserveOutfitContext: true,
          });
        }
        const editEnvelope = {
          kind: "tool_request",
          statePatch: {},
          requests: [{
            tool: "wardrobe",
            scope: "current_outfit_plus_category",
            category: deterministicEdit.category,
            editScope: deterministicEdit.editScope,
          }],
        };
        const executed = await executeRequestedToolsV2({
        logger,
          envelope: editEnvelope,
          state: workingState,
          wardrobeTool,
          locationResolver,
          weatherTool,
          knownWardrobeItems: editItems,
        });
        workingState = executed.workingState;
        const answerConstraints = {
          maxModelCalls: ONE_BRAIN_MAX_MODEL_CALLS,
          modelCallsRemaining: 1,
          allowClarification: false,
          cannotClarifyFields: cannotClarifyFieldsV2(workingState),
          pendingReplyRequired: false,
          pendingReplyField: null,
          pendingResumeAction: null,
          forcedClarificationField: null,
          noAutomaticGroundingQuestions: true,
          answerStageMayClarify: false,
          requiredAnswerAction: "edit_outfit",
          deterministicEdit: true,
        };
        const answerEnvelope = await callBrainV2(stylistBrain,
          brainInputV2(request, workingState, "answer", executed.toolResults, answerConstraints));
        validateAnswerEnvelopeV2(answerEnvelope, {requiredAction: "edit_outfit"});
        workingState = applyBrainStatePatchV2(workingState, answerEnvelope.statePatch);
        return commitResultV2({
          durableRepository,
          uid,
          request,
          originalState,
          workingState,
          decision: answerEnvelope.result,
          wardrobeItems: executed.wardrobeItems,
          authorizedEditScope: executed.toolResults.authorizedEditScope,
        });
      }

      // Resolve an explicitly named travel destination before the model. The
      // geocoder still decides country/region/locality semantically, but a broad
      // country clarification must not throw away the rest of the user's scenario.
      // We therefore let the Brain parse explicit activity/date/environment into
      // statePatch, then deterministically commit the one useful location question.
      let forcedBroadClarification = null;
      let trustedExplicitLocation = resolvedLocationFollowup || confirmedHikeCorrection || (verifiedTeamEventLocation ? {field:"eventLocation",location:verifiedTeamEventLocation}:null);
      if (!trustedExplicitLocation && !pendingQuestionAtBrain && !bestEffortDirective && unconfirmedTeamEventLocation) {
        const {near,candidate}=unconfirmedTeamEventLocation;
        const country=new Intl.DisplayNames(['sk'],{type:'region'}).of(near.countryCode);
        const question=`Myslíš mesto ${near.city} (${country}), alebo iné mesto?`;
        forcedBroadClarification={field:'eventLocation',query:near.city,location:candidate,spellingConfirmation:true,
          decision:{action:'clarify',assistantText:question,display:{kind:'none',itemIds:[]},clarification:{field:'eventLocation',question,actionId:'clarify_eventLocation_narrow',acceptsYesNo:false,resumeAction:'generate_outfit'}}};
      }
      if (!trustedExplicitLocation && !forcedBroadClarification && !pendingQuestionAtBrain && !bestEffortDirective) {
        const explicitDestination = !requestedNewOutdoorOutfit && explicitStylingDestinationCandidateV2(request.latestUserInput);
        if (explicitDestination) {
          // Country-level destinations must be deterministic even when the
          // external geocoder is unavailable or cannot understand an inflected
          // Slovak form such as "Švajčiarska". Resolve a local ISO/ICU country
          // hint first; use the network resolver only for more specific places.
          let resolvedExplicitDestination = broadConversationLocationV2(explicitDestination.query);
          if (!resolvedExplicitDestination) {
            try {
              resolvedExplicitDestination = await locationResolver.resolve(explicitDestination.query);
            } catch (_) {
              resolvedExplicitDestination = null;
            }
          }
          if (resolvedExplicitDestination) {
            const field = explicitDestination.targetField;
            workingState.context[field] = clone(resolvedExplicitDestination);
            workingState.conversationMemory.answeredClarificationFields[field] = clone(resolvedExplicitDestination);
            if (!locationIsTooBroadForWeatherV2(resolvedExplicitDestination) &&
                Number.isFinite(Number(resolvedExplicitDestination.lat)) &&
                Number.isFinite(Number(resolvedExplicitDestination.lng))) {
              trustedExplicitLocation = {field, location: clone(resolvedExplicitDestination)};
            }
            if (locationIsTooBroadForWeatherV2(resolvedExplicitDestination)) {
              forcedBroadClarification = {
                field,
                query: explicitDestination.query,
                location: clone(resolvedExplicitDestination),
                decision: broadLocationClarificationDecisionV2(
                  {tool: "location", query: explicitDestination.query, targetField: field},
                  {resolvedLocations: [{targetField: field, location: resolvedExplicitDestination}]},
                  explicitDestination.resumeAction,
                ),
              };
            }
          }
        }
      }

      const runtimeConstraints = {
        maxModelCalls: ONE_BRAIN_MAX_MODEL_CALLS,
        modelCallsRemaining: ONE_BRAIN_MAX_MODEL_CALLS,
        allowClarification: !bestEffortDirective,
      cannotClarifyFields: cannotClarifyFieldsV2(workingState),
      pendingReplyRequired: Boolean(pendingQuestionAtBrain),
      pendingReplyField: pendingQuestionAtBrain?.field || null,
      pendingResumeAction: pendingQuestionAtBrain?.resumeAction || null,
      forcedClarificationField: forcedBroadClarification?.field || null,
      noAutomaticGroundingQuestions: true,
      answerStageMayClarify: false,
      };
      const emptyToolResults = {
      wardrobeItems: Array.isArray(knownWardrobeItems) ? clone(knownWardrobeItems) : [],
        resolvedLocations: [],
        locationStatus: "not_requested",
        weather: clone(workingState.context.weather),
        weatherStatus: workingState.context.weather ? "cached" : "not_requested",
        authorizedEditScope: null,
      };

      const pendingTimeAnswer = pendingQuestionAtBrain?.field === "timeWindow" && !isDepartureClock ?
        shortTimeAnswerV2(request.latestUserInput) : null;
      const pendingDateAnswer = pendingQuestionAtBrain?.field === "date" &&
        shortDateAnswerV2(request.latestUserInput) && workingState.context.date?.source === "deterministic_user_text";
      const exactPendingAnswer = pendingQuestionAtBrain?.resumeAction === "generate_outfit" &&
        (pendingTimeAnswer || pendingDateAnswer) && !bestEffortDirective;
      const eventFact = selectionPipeline && pendingQuestionAtBrain && !bestEffortDirective && !tripActivity &&
        !parsedDate && !providedClock && !forcedBroadClarification &&
        lastEventFactV2(originalState, request, exactEventCity, clock());
      let toolEnvelope;
      const directEventInput = {request, originalMessage, parsedDate, providedClock,
        trustedLocation: trustedExplicitLocation, pristine: originalState.revision === 0 && !originalState.currentOutfit.itemIds.length};
      const mayPreflightEvent = !forcedBroadClarification && !bestEffortDirective && selectionPipeline && !pendingQuestionAtBrain;
      let completePavedFestival = mayPreflightEvent && completePavedFestivalPlanV2(directEventInput);
      let firstVenueQuestion = mayPreflightEvent && explicitEventQuestionFastPathEnabled &&
        isDirectPersonalOutfitRequestV2({request, session: originalState}) && explicitEventVenueQuestionPlanV2(directEventInput);
      const missingDetailsQuestion = mayPreflightEvent && explicitEventQuestionFastPathEnabled &&
        simpleEventMissingDetailsPlanV2(directEventInput);
      let directEventPlan = completePavedFestival || firstVenueQuestion || missingDetailsQuestion;
      if (directEventPlan && !missingDetailsQuestion) {
        const place = directEventPlan.requests.find((item) => item.tool === "location");
        const startedAt = Date.now();
        const locality = trustedExplicitLocation?.location || (place ?
          await Promise.resolve().then(() => locationResolver.resolve(place.query)).catch(() => null) : null);
        const wanted = place ? locationRegionScopeV2(place.query).query : locality?.label?.split(",")[0];
        const acceptedNames = semanticLocationQueryCandidatesV2(wanted).map(normalizeConversationTextV2);
        // Do not turn a named city into a university or other similarly named POI.
        if (locality?.granularity !== "locality" || !specificRemoteLocationV2(locality, "eventLocation") ||
            !acceptedNames.includes(normalizeConversationTextV2(locality.label?.split(",")[0]))) {
          directEventPlan = null;
        } else {
          trustedExplicitLocation = {field: "eventLocation", location: locality};
          directEventPlan.requests = directEventPlan.requests.filter((item) => item.tool !== "location");
          logger?.info?.("STYLIST_V2_FAST_PATH_GEOCODE", {durationMs: Date.now() - startedAt});
        }
      }
      if (directEventPlan) {
        toolEnvelope = directEventPlan;
        logger?.info?.("STYLIST_V2_PLAN_FAST_PATH", {mode: missingDetailsQuestion ? "first_event_missing_details" : firstVenueQuestion ? "first_event_venue_question" : "complete_paved_festival"});
      } else if (userPlace?.correction && !bestEffortDirective &&
          (pendingQuestionAtBrain?.resumeAction === "generate_outfit" || workingState.currentOutfit.itemIds.length)) {
        toolEnvelope = {
          kind: "tool_request", pendingReplyDisposition: pendingQuestionAtBrain ? "answer" : "none",
          selectionAction: "generate_outfit",
          requests: [{tool: "location", targetField: "destination", ...userPlace},
            {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}],
        };
      } else if (eventFact || exactPendingAnswer || directOutingTimeV2(request.latestUserInput, pendingQuestionAtBrain, providedClock) ||
          pendingQuestionAtBrain?.field === "environment" && pendingQuestionAtBrain.actionId?.startsWith("outing_") &&
          pendingQuestionAtBrain.resumeAction === "generate_outfit" && exactVenueAnswerV2(request.latestUserInput)) {
        if (eventFact === "city") trustedExplicitLocation = {field: "eventLocation", location: exactEventCity};
        if (eventFact) logger?.info?.("STYLIST_V2_PLAN_FAST_PATH", {mode: "event_" + eventFact});
        if (pendingTimeAnswer) workingState.context.timeWindow = pendingTimeAnswer;
        toolEnvelope = {
          kind: "tool_request",
          pendingReplyDisposition: "answer",
          selectionAction: "generate_outfit",
          requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}],
        };
      } else if (resolvedLocationFollowup) {
        // This is a verified location-only refinement, not a new occasion.
        // Do not feed just "Na Slovensku" to the selector and language model.
        const previousBrief = workingState.conversationMemory.outfitBrief;
        toolEnvelope = {
          kind: "tool_request",
          pendingReplyDisposition: "none",
          selectionAction: "generate_outfit",
          selectionIntentSummary: previousBrief?.summary || null,
          selectionConstraints: previousBrief?.constraints || [],
          requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}],
        };
      } else if (hikeDepartureUsesFullDay || confirmedHikeCorrection) {
        // A confirmed change of place modifies this trip, not its date or
        // purpose. A departure clock is not the start. In either case we
        // can continue the existing request with a day forecast.
        toolEnvelope = {
          kind: "tool_request",
          pendingReplyDisposition: "answer",
          requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}],
        };
      } else {
        toolEnvelope = await callBrainV2(stylistBrain,
          brainInputV2(request, workingState, "tools", emptyToolResults, runtimeConstraints));
        runtimeConstraints.modelCallsRemaining -= 1;
      }
      try {
        validateToolDecisionEnvelopeV2(toolEnvelope, {...runtimeConstraints, pendingQuestion: pendingQuestionAtBrain});
      } catch (error) {
        if (!(error instanceof RepairableStructuralTurnError) ||
            Number(error.maxFutureCorrectionAttempts || 0) < 1) throw error;
        const repairConstraints = {
          ...runtimeConstraints,
          structuralRepair: {
            attempt: 1,
            code: error.code,
            message: String(error.message || "repairable structural contract error").slice(0, 300),
          },
        };
        toolEnvelope = await callBrainV2(stylistBrain,
          brainInputV2(request, workingState, "tools", emptyToolResults, repairConstraints));
        runtimeConstraints.modelCallsRemaining -= 1;
        validateToolDecisionEnvelopeV2(toolEnvelope, {...repairConstraints, pendingQuestion: pendingQuestionAtBrain});
      }
    logger?.info?.("STYLIST_V2_BRAIN_ACTION", {
      kind: toolEnvelope.kind,
      action: toolEnvelope.result?.action || null,
      selectionAction: toolEnvelope.selectionAction || null,
      modelCallsUsed: ONE_BRAIN_MAX_MODEL_CALLS - runtimeConstraints.modelCallsRemaining,
    });
    const pendingDisposition = pendingReplyDispositionV2(toolEnvelope, pendingQuestionAtBrain);

    // A country preflight must preserve explicit scenario facts parsed from the
    // original message before runtime stops for the one useful location question.
    if (!forcedBroadClarification?.spellingConfirmation && forcedBroadClarification?.location?.granularity === "ambiguous" &&
        toolEnvelope.contextualLocationCue && typeof locationResolver.resolveContextualLocality === "function") {
      const verified = await Promise.resolve().then(() => locationResolver.resolveContextualLocality(
        forcedBroadClarification.query, forcedBroadClarification.location,
        toolEnvelope.contextualLocationCue, request.latestUserInput)).catch(() => null);
      if (verified?.granularity === "locality" &&
          forcedBroadClarification.decision?.clarification?.resumeAction === "generate_outfit" &&
          (toolEnvelope.kind === "tool_request" && toolEnvelope.selectionAction === "generate_outfit" ||
            toolEnvelope.result?.action === "clarify" && toolEnvelope.result.clarification?.field === forcedBroadClarification.field)) {
        trustedExplicitLocation = {field: forcedBroadClarification.field, location: verified};
        if (toolEnvelope.kind === "final") {
          toolEnvelope = {...toolEnvelope, kind: "tool_request", selectionAction: "generate_outfit",
            selectionHandoffIntent: "generate_outfit", requests: [
              {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
        }
        forcedBroadClarification = null;
      }
    }
    if (forcedBroadClarification) {
      workingState = applyBrainStatePatchV2(workingState, toolEnvelope.statePatch);
      workingState = restoreTrustedBroadLocationV2(workingState, forcedBroadClarification);
      if(forcedBroadClarification.spellingConfirmation) {
        if(parsedDate)workingState.context.date=parsedDate;
        if(providedClock&&!isDepartureClock)workingState.context.timeWindow=providedClock;
      }
      return commitResultV2({
        durableRepository, uid, request, originalState, workingState,
        decision: forcedBroadClarification.spellingConfirmation ? forcedBroadClarification.decision : await phraseGroundedQuestion(forcedBroadClarification.decision,
          forcedBroadClarification.field, runtimeConstraints.modelCallsRemaining),
        wardrobeItems: [], authorizedEditScope: null,
      });
    }

    // If the Brain correctly classifies a pending destination reply as an answer
    // but tries to finish with a bare acknowledgement (for example "Rozumiem."),
    // runtime completes the missing location + wardrobe tool step instead of
    // accepting the dead-end chat response. Classification remains semantic;
    // runtime only guarantees continuation after an acknowledged location answer.
    let effectiveToolEnvelope = toolEnvelope;
    if (pendingQuestionAtBrain && pendingDisposition === "answer" &&
        REMOTE_LOCATION_FIELDS.includes(pendingQuestionAtBrain.field)) {
      const requests = Array.isArray(toolEnvelope.requests) ? clone(toolEnvelope.requests) : [];
      const plannedLocation = requests.find((entry) => entry?.tool === "location" &&
        entry.targetField === pendingQuestionAtBrain.field);
      if (tripActivity && pendingQuestionAtBrain.field === "destination") {
        const place = outdoorPlaceV2(request.latestUserInput, {
          pendingPlace: true, previous: workingState.context.destination, proposedQuery: plannedLocation?.query,
        });
        if (place) {
          const entry = {tool: "location", targetField: "destination", ...place};
          if (plannedLocation) Object.assign(plannedLocation, entry);
          else requests.push(entry);
        } else if (plannedLocation) {
          requests.splice(requests.indexOf(plannedLocation), 1);
        }
      } else if (plannedLocation) {
        plannedLocation.query = preserveUserPlaceQualifierV2(request.latestUserInput, plannedLocation.query);
      } else {
        requests.push({
          tool: "location",
          query: pendingLocationQueryV2(request.latestUserInput),
          targetField: pendingQuestionAtBrain.field,
        });
      }
      if (!requests.some((entry) => entry?.tool === "wardrobe") && (!requests.length || !Array.isArray(knownWardrobeItems))) {
        requests.push({tool: "wardrobe", scope: "full_relevant", category: null, editScope: null});
      }
      effectiveToolEnvelope = {...toolEnvelope, kind: "tool_request", requests,
        pendingReplyDisposition: pendingDisposition};
      validateToolDecisionEnvelopeV2(effectiveToolEnvelope,
        {...runtimeConstraints, pendingQuestion: pendingQuestionAtBrain});
    }

    // A valid time/date answer must continue the original request, even if
    // planning just acknowledged it. Do not treat the departure as start time.
    if (effectiveToolEnvelope.kind === "final" && effectiveToolEnvelope.result.action === "chat" &&
        pendingDisposition === "answer" && pendingQuestionAtBrain?.resumeAction === "generate_outfit" &&
        (pendingQuestionAtBrain.field === "timeWindow" && (providedClock ||
          KNOWN_WEATHER_WINDOWS.has(effectiveToolEnvelope.statePatch?.context?.timeWindow?.key)) ||
         pendingQuestionAtBrain.field === "date" && (workingState.context.date?.dateKey ||
          effectiveToolEnvelope.statePatch?.context?.date?.dateKey))) {
      effectiveToolEnvelope = {...effectiveToolEnvelope, kind: "tool_request",
        requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
    }

    let preservePendingQuestion = false;
    if (pendingQuestionAtBrain) {
      if (pendingDisposition === "skip") {
        workingState = applySkipToPendingQuestionV2(workingState);
      } else if (["answer", "unrelated"].includes(pendingDisposition)) {
        workingState = clearPendingQuestionV2(workingState);
      } else if (pendingDisposition === "meta") {
        preservePendingQuestion = true;
      }
    }
    const previousWindow = workingState.context.timeWindow;
    workingState = applyBrainStatePatchV2(workingState, effectiveToolEnvelope.statePatch);
    workingState = restoreTrustedExplicitLocationV2(workingState, trustedExplicitLocation);
    if (pendingDisposition === "answer" || !pendingQuestionAtBrain) {
      if (parsedDate) workingState.context.date = parsedDate;
      const period = tripActivity && explicitPeriodV2(request.latestUserInput);
      if (isDepartureClock) {
        workingState.context.timeWindow = KNOWN_WEATHER_WINDOWS.has(previousWindow?.key) ?
          previousWindow : hikeDepartureUsesFullDay ? fullDayAfterHikeFollowupV2() :
            {key: "day", source: "departure_only"};
      } else if (providedClock) {
        workingState.context.timeWindow = providedClock;
      } else if (period) {
        workingState.context.timeWindow = period;
      } else if (["deterministic_user_time", "user_time_period"].includes(previousWindow?.source) &&
          !["new", "restore"].includes(effectiveToolEnvelope.statePatch?.scenarioMode)) {
        workingState.context.timeWindow = previousWindow;
      }
    }

    const outing = !bestEffortDirective && !textActivity && !confirmedHikeCorrection &&
      prepareOutingV2({request, state: workingState, original: originalState,
        envelope: toolEnvelope, pending: pendingQuestionAtBrain, disposition: pendingDisposition,
        parsedDate, providedClock, trustedLocation: trustedExplicitLocation, now: clock()});
    if (outing) {
      const actualVisitText = originalMessage || request.latestUserInput;
      const visitBrief = outing.scheduledVisit && !outing.followup && !outing.correction &&
        !request.referencedWardrobeItemIds?.length && !request.referenceItems?.length &&
        !request.explicitUiActionId && actualVisitText.length <= 800 ?
        {summary: actualVisitText, constraints: [], source: "user_request"} : null;
      let brief = (outing.followup ? workingState.conversationMemory.outfitBrief : visitBrief ||
        !effectiveToolEnvelope.selectionIntentSummary &&
          firstEventBriefV2(outing, request, originalMessage, originalState, toolEnvelope)) || {};
      // A richer reply can revise the initial request. Use the planner's
      // updated brief instead of pinning an exclusion the user just withdrew.
      if (outing.followup && brief.source === "user_request" && !exactVenueAnswerV2(request.latestUserInput)) {
        if (effectiveToolEnvelope.selectionIntentSummary) brief = {};
        else {
          // A second missing summary must not silently enforce an earlier
          // literal exclusion that the newer user message may have withdrawn.
          // Pass both exact statements in chronological order to selection and
          // review, without inventing a structured replacement constraint.
          const combined = `Pôvodné zadanie: ${brief.summary}
Neskoršie doplnenie (pri rozpore má prednosť): ${originalMessage || request.latestUserInput}`;
          brief = combined.length <= 800 ?
            {summary: combined, constraints: [], source: "user_request"} : {};
        }
      }
      const summary = outing.sportsEvent && !outing.followup ? request.latestUserInput :
        brief.summary || effectiveToolEnvelope.selectionIntentSummary;
      const constraints = bounded([...(brief.constraints || []), ...(effectiveToolEnvelope.selectionConstraints || [])], 16);
      workingState.conversationMemory.outfitBrief = {summary: summary || null, constraints,
        ...(brief.source === "user_request" ? {source: brief.source} : {})};
      effectiveToolEnvelope = {kind: "tool_request", selectionAction: "generate_outfit",
        selectionIntentSummary: summary, selectionConstraints: constraints,
        requests: [...(outing.place ? [{tool: "location", targetField: outing.field, query: outing.place.query}] : []),
          {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
    }
    const outdoorActivity = !outing && (tripActivity ||
      weatherSensitiveTerrainActivityV2(workingState.context.activity?.id) ||
      weatherSensitiveTerrainActivityV2(workingState.context.activity?.label));
    const userTerrain = outdoorActivity || workingState.context.activity?.id === "hiking" ?
      explicitTerrainHazardsV2(request.latestUserInput) : {};
    if (Object.keys(userTerrain).length) {
      workingState.context.terrain = {...emptyTerrain(), ...workingState.context.terrain, ...userTerrain};
    }
    if (!bestEffortDirective && outdoorActivity && (requestedNewOutdoorOutfit ||
        pendingDisposition === "answer" && pendingQuestionAtBrain?.resumeAction === "generate_outfit")) {
      workingState.context.activity = {id: outdoorActivity,
        label: workingState.context.activity?.label || outdoorActivity, source: "user"};
      workingState.context.environment = "outdoor";
      const field = "destination";
      workingState.context.groundingRequirements = {weatherRequired: true, weatherLocationField: field, terrainRequiredFields: []};
      if (requestedNewOutdoorOutfit) {
        // A forest or a sledding hill alone is not a destination. Require a
        // user-supplied place even when planning guessed a city from GPS.
        effectiveToolEnvelope = {kind: "tool_request", selectionAction: "generate_outfit",
          selectionIntentSummary: effectiveToolEnvelope.selectionIntentSummary,
          selectionConstraints: effectiveToolEnvelope.selectionConstraints,
          requests: [...(userPlace ? [{tool: "location", targetField: field, ...userPlace}] : []),
            {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
      }
      if (!effectiveToolEnvelope.requests?.some((entry) => entry.tool === "location")) {
        const outdoorQuestion = remoteOutfitClarificationV2(workingState, field, "generate_outfit");
        if (outdoorQuestion) {
          workingState.context.weather = null;
          return commitResultV2({durableRepository, uid, request, originalState, workingState,
            decision: outdoorQuestion, wardrobeItems: [], authorizedEditScope: null});
        }
      }
    }

    if (effectiveToolEnvelope.kind === "final") {
      return commitResultV2({
        durableRepository, uid, request, originalState, workingState,
        decision: effectiveToolEnvelope.result,
        wardrobeItems: Array.isArray(knownWardrobeItems) ? clone(knownWardrobeItems) : [],
        authorizedEditScope: null,
        preservePendingQuestion,
      });
    }

      const parentField = pendingQuestionAtBrain?.field;
      const parentLocation = originalState.context[parentField];
      const pendingLocationParent =
        pendingDisposition === "answer" && ["eventLocation", "destination"].includes(parentField) &&
        locationIsTooBroadForWeatherV2(parentLocation) && (parentLocation?.granularity === "range" || /^[A-Z]{2}$/.test(parentLocation?.countryCode || ""))
          ? {
            field: parentField,
            location: parentLocation,
            explicitCountryCode: userPlace?.countryCode || localCountryLocationHintV2(request.latestUserInput)?.countryCode || null,
          }
          : null;
      const plannedLocationField = effectiveToolEnvelope.requests.find((item) => item?.tool === "location")?.targetField;
      const groundedField = plannedLocationField || workingState.context.groundingRequirements?.weatherLocationField ||
        (pendingDisposition === "answer" && (REMOTE_LOCATION_FIELDS.includes(parentField) ? parentField :
          REMOTE_LOCATION_FIELDS.find((field) => workingState.context[field]))) ||
        (workingState.context.eventLocation || SCHEDULED_EVENT_ACTIVITY_V2.test(
          normalizeConversationTextV2(workingState.context.activity?.id),
        ) ? "eventLocation" : null);
      const continuation = pendingDisposition === "answer" ? runtimeConstraints.pendingResumeAction : null;
      const plannedSelection = resolveSelectionHandoffV2(effectiveToolEnvelope, continuation);
      const skipWeather = outing?.skipWeather ||
        (workingState.context.environment === "indoor" && explicitIndoorTravelOptOutV2(request.latestUserInput)) || (pendingSkipDirective && pendingQuestion.field !== "timeWindow") ||
        /\bbez pocasia\b/.test(normalizeConversationTextV2(request.latestUserInput));
      const requiredRemoteField = !bestEffortDirective && pendingDisposition !== "skip" &&
        plannedSelection === "generate_outfit" && REMOTE_LOCATION_FIELDS.includes(groundedField) ? groundedField : null;
      const executed = await executeRequestedToolsV2({
        logger,
        envelope: {...effectiveToolEnvelope, statePatch: {}},
        state: workingState,
        userTerrain,
        userInput: request.latestUserInput,
        contextualLocationCue: toolEnvelope.contextualLocationCue,
        wardrobeTool,
        locationResolver,
        weatherTool,
        knownWardrobeItems: knownWardrobeScope === "full_relevant" ||
          !effectiveToolEnvelope.requests.some((entry) => entry.tool === "wardrobe" && entry.scope !== "current_outfit") ?
          knownWardrobeItems : null,
        trustedExplicitLocation,
        pendingLocationParent,
        requiredRemoteField,
        resumeAction: plannedSelection,
        skipWeather,
        outing,
        previousHikeDestinationWhileAskingTime: parentField === "timeWindow" &&
          pendingDisposition === "answer" &&
          !["new", "restore"].includes(effectiveToolEnvelope.statePatch?.scenarioMode) ?
          originalState.context.destination?.providerId : null,
      });
      workingState = executed.workingState;
      if (outing) executed.toolResults.outing = true;
      if (executed.clarification) {
        return commitResultV2({
          durableRepository, uid, request, originalState, workingState,
          decision: outdoorActivity || outing ? executed.clarification : await phraseGroundedQuestion(executed.clarification, requiredRemoteField,
            runtimeConstraints.modelCallsRemaining),
          wardrobeItems: [], authorizedEditScope: null,
        });
      }
      if (executed.toolResults.locationStatus === "pending_country_unresolved") {
        const {field, location} = pendingLocationParent;
        const countryLabel = location.countryCode ? new Intl.DisplayNames(['sk'], {type: 'region'}).of(location.countryCode) : null;
        const question = location.granularity === "range" ?
          `Toto miesto sa mi nepodarilo spoľahlivo nájsť v oblasti ${location.label}. Vieš doplniť najbližšiu obec alebo krajinu?` :
          `Toto miesto sa mi nepodarilo overiť v krajine ${countryLabel}. Skús upresniť názov alebo povedz, ak meníš cieľ.`;
        return commitResultV2({
          durableRepository, uid, request, originalState, workingState,
          decision: {
            action: "clarify",
            assistantText: question,
            clarification: {field, question, actionId: pendingQuestionAtBrain.actionId, resumeAction: pendingQuestionAtBrain.resumeAction},
            display: {kind: "none", itemIds: []},
          },
          wardrobeItems: executed.wardrobeItems,
          authorizedEditScope: null,
        });
      }
      if (trustedExplicitLocation && workingState.context.weather) {
        trustedExplicitLocation = {
          ...trustedExplicitLocation,
          weather: clone(workingState.context.weather),
        };
      }
      const broadLocationRequest = effectiveToolEnvelope.requests.find((entry) => entry?.tool === "location");
      if (!pendingQuestionAtBrain &&
          runtimeConstraints.allowClarification &&
          broadLocationRequest &&
          executed.toolResults.locationStatus === "broad") {
        const decision = await phraseGroundedQuestion(
          broadLocationClarificationDecisionV2(broadLocationRequest, executed.toolResults),
          broadLocationRequest.targetField, runtimeConstraints.modelCallsRemaining,
        );
        return commitResultV2({
          durableRepository, uid, request, originalState, workingState, decision,
          wardrobeItems: executed.wardrobeItems,
          authorizedEditScope: executed.toolResults.authorizedEditScope,
        });
      }
      const terrain = workingState.context.terrain || {};
      const explicitSafetyTerrain = ["wet", "muddy", "snow", "ice"].includes(terrain.condition) ||
        ["steep", "technical"].includes(terrain.difficulty) || terrain.surface === "rock";
      const requiredAnswerAction = continuation === "generate_outfit" &&
        !explicitSafetyTerrain && Array.isArray(executed.toolResults.wardrobeItems) &&
        executed.toolResults.wardrobeItems.length > 0 ? "generate_outfit" :
        continuation === "edit_outfit" &&
        executed.toolResults.authorizedEditScope && Array.isArray(executed.toolResults.wardrobeItems) &&
        executed.toolResults.wardrobeItems.length > 0 ? "edit_outfit" : null;
      const selectionResumeAction = selectionPipeline &&
        continuation === "generate_outfit" &&
        Array.isArray(executed.toolResults.wardrobeItems) &&
        executed.toolResults.wardrobeItems.length > 0 ? "generate_outfit" : selectionPipeline &&
        continuation === "edit_outfit" &&
        executed.toolResults.authorizedEditScope && Array.isArray(executed.toolResults.wardrobeItems) &&
        executed.toolResults.wardrobeItems.length > 0 ? "edit_outfit" : null;
      const emptyCoreProof=selectionPipeline&&Array.isArray(executed.wardrobeItems)?verifiedCoreCoverageV2(executed.wardrobeItems):null;
      const requestedSelectionAction = resolveSelectionHandoffV2(
        effectiveToolEnvelope,
        selectionResumeAction || requiredAnswerAction,
      ) || (emptyCoreProof&&!emptyCoreProof.present.length&&(continuation==="generate_outfit"||effectiveToolEnvelope.selectionAction==="generate_outfit")?"generate_outfit":null);
      const answerConstraints = {
        ...runtimeConstraints,
        modelCallsRemaining: 1,
        allowClarification: false,
        cannotClarifyFields: cannotClarifyFieldsV2(workingState),
        requiredAnswerAction: selectionPipeline && !requestedSelectionAction ?
          "non_mutating" : requiredAnswerAction,
      };
      if (requestedSelectionAction === "generate_outfit" && requiresHikingTechnicalFootwearV2(workingState) &&
          !executed.wardrobeItems.some(isHikingTechnicalFootwearV2)) {
        const verifiedMissing=verifiedCoreCoverageV2(executed.wardrobeItems)?.missing;
        if (verifiedMissing?.length) {
          const labels=coreGapLabelsV2(verifiedMissing);
          return commitResultV2({durableRepository,uid,request,originalState,workingState,
            decision:{action:"chat",preserveActiveOutfit:true,suppressAutomaticShopping:true,assistantText:"V tvojom \u0161atn\u00edku ch\u00fdbaj\u00fa z\u00e1kladn\u00e9 k\u00fasky: "+labels.join(", ")+". Bez vhodn\u00e9ho vybavenia na t\u00fato aktivitu necho\u010f; kompletn\u00fd bezpe\u010dn\u00fd outfit ti zatia\u013e neviem odporu\u010di\u0165.",display:{kind:"none",itemIds:[]}},
            wardrobeItems:executed.wardrobeItems,authorizedEditScope:null});
        }
        return commitResultV2({
          durableRepository, uid, request, originalState, workingState,
          decision: buildHikingWardrobeCompromiseV2(workingState, "footwear", executed.wardrobeItems),
          wardrobeItems: executed.wardrobeItems, authorizedEditScope: null,
        });
      }
      if (selectionPipeline && requestedSelectionAction) {
        let earlyWeatherPrefix = null;
        const stageWeatherFact = typeof reserveWeatherFact === "function" ? async (proposalState, toolResults) => {
          const prefix = weatherFactPrefixV2({state:proposalState,toolResults,now:clock(),allowCached:true});
          if (prefix && await reserveWeatherFact({uid,chatId:request.chatId,turnId:request.turnId,
            expectedRevision:originalState.revision,prefix})) earlyWeatherPrefix=prefix;
          return earlyWeatherPrefix;
        } : null;
        const decision = await selectionDecisionV2({
          selectionPipeline,
          languageGenerator,
          action: requestedSelectionAction,
          intentSummary: (pendingDisposition === "answer" && requestedSelectionAction === "generate_outfit" &&
            /\b(?:sports match|football match|hockey match|zapas\w*)\b/u.test(normalizeConversationTextV2(
              [workingState.context.activity?.id, workingState.context.activity?.label].join(" "))) ?
            workingState.conversationMemory.outfitBrief?.summary : null) ||
            effectiveToolEnvelope.selectionIntentSummary || request.latestUserInput,
          requestedConstraints: effectiveToolEnvelope.selectionConstraints || [],
          request,
          workingState,
          toolResults: executed.toolResults,
          wardrobeItems: executed.wardrobeItems,
          userStylePreferences,
          stageSemanticPrefix,stageWeatherFact,weatherClock:clock,
        });
        return commitResultV2({
          durableRepository,
          uid,
          request,
          originalState,
          workingState,
          decision,
          wardrobeItems: executed.wardrobeItems,
          authorizedEditScope: executed.toolResults.authorizedEditScope,
          earlyWeatherPrefix,
        });
      }
      const answerEnvelope = await callBrainV2(stylistBrain,
        brainInputV2(request, workingState, "answer", executed.toolResults, answerConstraints));
      validateAnswerEnvelopeV2(answerEnvelope, {requiredAction: requiredAnswerAction});
      if (selectionPipeline && ["generate_outfit", "edit_outfit"].includes(answerEnvelope.result?.action)) {
        throw new RepairableStructuralTurnError(
          "one-brain answer cannot rank outfit IDs when the selection pipeline is configured",
        );
      }
      workingState = applyBrainStatePatchV2(workingState, answerEnvelope.statePatch);
      workingState = restoreTrustedExplicitLocationV2(workingState, trustedExplicitLocation);

      return commitResultV2({
        durableRepository,
        uid,
        request,
        originalState,
        workingState,
        decision: answerEnvelope.result,
        wardrobeItems: executed.wardrobeItems,
        authorizedEditScope: executed.toolResults.authorizedEditScope,
      });
    },
  });
}

module.exports = {
  ONE_BRAIN_MAX_MODEL_CALLS,
  applyAcceptedResultV2,
  applyBrainStatePatchV2,
  applySkipToPendingQuestionV2,
  cannotClarifyFieldsV2,
  createStylistOneBrainEngineV2,
  disableWeatherGroundingV2,
  executeRequestedToolsV2,
  nearbyNamedEventCueV2,
  explicitStylingDestinationCandidateV2,
  pendingLocationQueryV2,
  pendingReplyDispositionV2,
  resolveSelectionHandoffV2,
  selectionDecisionV2,
  restoreTrustedBroadLocationV2,
  restoreTrustedExplicitLocationV2,
  selectKnownWardrobeV2,
  semanticLocationFallbackV2,
  userRequestsBestEffortV2,
  userClockWindowV2,
  validateAnswerEnvelopeV2,
  validateToolDecisionEnvelopeV2,
};
