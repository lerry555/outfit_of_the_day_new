"use strict";

const {normalizeLocationIntentTextV2: normalize, semanticLocationQueryCandidatesV2} = require("./guarded_location_resolver_v2");
const {explicitPeriodV2, outdoorPlaceV2} = require("./stylist_outdoor_context_v2");
const {localCountryLocationHintV2} = require("./open_meteo_ports_v2");
const {emptyTerrain} = require("./stylist_session_state_v2");

// Only used to avoid redundant location wording, not to validate geocoding.
// Compare complete words and common Slovak case endings; a city may already
// appear in the model's natural inflected form (Bratislava / Bratislave).
function recommendationMentionsCityV2(reply, city) {
  const target = normalize(city).split(" ").filter(Boolean);
  const words = normalize(reply).split(" ").filter(Boolean);
  if (!target.length) return false;
  const aliases = word => semanticLocationQueryCandidatesV2(word).map(normalize);
  const wordMatches = (part, word) => {
    if (part === word || aliases(word).includes(part)) return true;
    if (part.length < 4) return false;
    const stem = /[aeoy]$/.test(part) ? part.slice(0, -1) : part;
    return stem.length >= 4 && word.startsWith(stem) &&
      /^(?:a|e|i|u|y|om|ovi|ou|och|ach|ov|ej|skej|skou)$/.test(word.slice(stem.length));
  };
  return words.some((_, index) => target.every((part, offset) =>
    words[index + offset] && wordMatches(part, words[index + offset])));
}

// An indoor destination is not the same as staying indoors for the whole trip.
function explicitIndoorTravelOptOutV2(input) {
  const text = normalize(input);
  return /\b(?:cestu neries|neries cestu|presun neries|neries presun|bez pocasia|uz som (?:vnutri|v hale|v sale|na mieste|v kancelarii)|iba do interieru bez cesty|len vnutri bez cesty|nepojdem von|zostavam doma)\b/u.test(text);
}

// The planner identifies the activity. Only explicit evidence establishes a
// surface. A change of venue supersedes the old surface and its hazards.
function venueFactsV2(input) {
  let facts = null;
  for (const clause of String(input).split(/[,.;!?]|\b(?:ale|avšak|namiesto)\b/iu)) {
    const s = normalize(clause);
    if (/\b(?:nie|nebude|mozno|alebo|neviem ci)\b/.test(s)) continue;
    // A named ordinary indoor venue is useful context, not a reason to
    // repeat the literal indoor/outdoor question. Explicit terrace or outdoor
    // wording takes precedence over the venue's usual setting.
    const explicitOutdoor = /\b(?:na terase|na zahradke|na letnej terase|vonku|outdoor|open air|pod holym nebom|pod sirym nebom|v exterieri)\b/.test(s);
    if (!explicitOutdoor && /\b(?:vnutri|dnu|indoor|interier\w*|vnutorn\w* priestor\w*|v hale|do haly|v sale|do saly|pod strechou|v restauracii|v restike|v kaviarni|v kine|v divadle|v muzeu|v galerii|v klube|v hoteli|v kancelarii|v telocvicni|v kostole|v kulturnom dome)\b/.test(s)) {
      facts = {environment: "indoor", surface: null};
      continue;
    }
    const surface = /\b(?:dlazb\w*|vydlazd\w*|asfalt\w*|beton\w*|spevnen\w* (?:ploch|povrch|cest)\w*)\b/.test(s) ? "paved" :
      /\b(?:trail\w*|poln\w* cest\w*|nespevn\w* (?:chodnik|povrch|cest)\w*)\b/.test(s) ? "trail" :
      /\b(?:na trave|po trave|travnat\w*|na luke|na poli|v parku|do parku|pri ihrisku|na ihrisku|pri ciare|v kempe)\b/.test(s) ? "grass" :
      /\b(?:v lese|do lesa|lesn\w* chodnik\w*)\b/.test(s) ? "forest_floor" : null;
    if (surface || /\b(?:na terase|na zahradke|na letnej terase|vonku|outdoor|open air|pod holym nebom|pod sirym nebom|v exterieri)\b/.test(s)) {
      facts = {environment: "outdoor", surface: surface || facts?.surface || null};
    }
  }
  return facts;
}

const NON_PLACE = /^(?:parku|meste|centre|mesta|centra|haly|hale|sale|saly|lese|lesa|kempe|kaviarne|kaviarni|restauracie|restauracii|muzea|muzeu|galerie|galerii|kina|kine|kancelarie|kancelarii|trave|dlazbe|ihrisku|noci|sobotu|nedelu|piatok|stredu|pondelok|utorok|stvrtok|okoli|nas|obchodu|prace|divadla)\b/;
const LOCATION = /(?:^|\s)(?:v|vo|pri|do)\s+([\p{L}.'’-]+(?:\s+(?:nad|pod|na|[A-ZÁ-Ž])[\p{L}.'’-]*){0,4})/gu;
function outingPlaceV2(input, pending, proposedQuery) {
  const raw = String(input).replace(/^(?:V|Vo|Pri|Do) /u, (s) => s.toLowerCase())
    .replace(/(?<!\b(?:St|Sv|Mt|Dr|Mr|Jr|Sr|st|sv|mt))([.!?])\s+(?=\p{Lu})/gu, "$1, ");
  const mentions = [...raw.matchAll(LOCATION)].filter((m) => !NON_PLACE.test(normalize(m[1])));
  const last = mentions.at(-1);
  const city = mentions.findLast((m) => !localCountryLocationHintV2(m[1]));
  const qualifier = last && city && last !== city && localCountryLocationHintV2(last[1]);
  // “do Manchesteru v Anglicku” is a city plus a country, not a country-only correction.
  const adjacent = qualifier && /^\s*$/u.test(raw.slice(city.index + city[0].length, last.index));
  const phrase = adjacent ? city[1] + ", " + last[1] : last?.[1];
  const bare = pending && /^(?:\p{Lu}[\p{L}.'’-]+)(?:\s+\p{Lu}[\p{L}.'’-]+){0,3}[.!]?$/u.test(raw);
  if (!phrase && (!bare || /^(?:ano|hej|jasne|nie|inde|teraz|neskor|dnes|zajtra|vecer|rano|rozumiem|vonku|vnutri|ok)\b/.test(normalize(raw)))) return null;
  return outdoorPlaceV2(phrase || raw, {pendingPlace: true, proposedQuery});
}

function outingTimeV2(input, providedClock, now, offset) {
  const period = providedClock || explicitPeriodV2(input);
  if (period) return period;
  const text = normalize(input);
  if (!/\b(?:teraz|hned|o chvilu|prave teraz)\b/.test(text) || /\b(?:nie teraz|teraz nie)\b/.test(text)) return null;
  const local = new Date(now + (Number(offset) || 0) * 60000);
  const h = local.getUTCHours();
  const startMinute = h * 60 + local.getUTCMinutes();
  return {key: h < 6 || h >= 23 ? "night" : h < 12 ? "morning" : h < 17 ? "afternoon" : "evening",
    label: "teraz", startMinute, endMinute: (startMinute + 60) % 1440, source: "deterministic_user_time"};
}

function directOutingTimeV2(input, pending, suppliedClock) {
  if (!pending?.actionId?.startsWith("outing_")) return false;
  const text = normalize(input).replace(/^(?:az |tak )?(?:dnes |zajtra |pozajtra )?/, "");
  return /^(?:teraz|hned|o chvilu|rano|vecer|poobede|popoludni|dopoludnia|v noci|napoludnie)$/.test(text) ||
    Boolean(suppliedClock && /^(?:(?:od|o|okolo|cca) )?\d{1,2} \d{2}(?: (?:do )?\d{1,2} \d{2})?$/.test(text));
}

function outingQuestionV2(context, outing) {
  const {field, kind, followup, venueUnknown, sportsEvent} = outing;
  const knownPlace = Boolean(context[field]);
  const day = context.date?.dateKey;
  const clock = context.timeWindow?.key && context.timeWindow.key !== "day";
  const city = field === "currentLocationObservation" && context[field]?.label?.split(",")[0];
  const reason = followup ? "" : " Podľa toho pozriem počasie.";
  let missing, question;
  if (!knownPlace) {
    missing = field;
    question = !clock ? day ? "V ktorom meste a približne o koľkej to bude?" :
      "V ktorom meste a približne kedy to bude?" : "V ktorom meste to bude?";
    question += reason;
  } else if (venueUnknown) {
    missing = "environment";
    question = "Bude to vonku alebo vnútri?";
  } else if (!clock || !day) {
    missing = !clock ? "timeWindow" : "date";
    const intro = !followup && city ? "Jasné, rátam s mestom " + city + ". " : "";
    question = intro + (clock ? "V ktorý deň to bude?" :
      day ? "O koľkej približne?" : kind === "local" ? "Ideš teraz alebo neskôr?" :
        "V ktorý deň a približne o koľkej to bude?") + reason;
  }
  if (sportsEvent && knownPlace && !venueUnknown && missing === "timeWindow") {
    question = day ? "Približne o koľkej je výkop alebo začiatok zápasu?" :
      "Kedy je zápas? Stačí deň a približný čas začiatku.";
  } else if (sportsEvent && knownPlace && missing === "date") {
    question = "V ktorý deň je zápas?";
  }
  if (!question) return null;
  return {action: "clarify", assistantText: question, display: {kind: "none", itemIds: []},
    clarification: {field: missing, question, actionId: "outing_" + kind, resumeAction: "generate_outfit"}};
}

// Use the semantic plan for ordinary local outings, with explicit exceptions
// for travel, sensitive terrain and events. GPS is never copied to a destination.
function prepareOutingV2({request, state, original, envelope, pending, disposition, parsedDate,
  providedClock, trustedLocation, now}) {
  const input = request.latestUserInput;
  const text = normalize(input);
  const context = state.context;
  const plan = envelope.statePatch?.context || {};
  const previous = original.context;
  const followup = disposition === "answer" && pending?.actionId?.startsWith("outing_");
  const setting = venueFactsV2(input);
  const correction = !pending && original.currentOutfit.itemIds.length > 0 &&
    /\b(?:zmena planu|oprava|nakoniec|presunuli|vlastne|radsej)\b/.test(text);
  if ((pending && !followup && disposition !== "unrelated") || ["edit_outfit", "shop"].includes(envelope.selectionAction) ||
      envelope.statePatch?.scenarioMode === "restore" || envelope.result?.action === "stop") return null;
  const activity = normalize((correction || followup ? previous : plan).activity?.id);
  const sportsEvent = /\b(?:zapas\w*|stadion\w*|football match|hockey match|sports match|sports event|fanusik\w*|na futbal\w*|na hokej\w*|na basketbal\w*|na rugby)\b/u.test(text + " " + activity) &&
    !/\b(?:hrat|hram|trening\w*)\b/u.test(text);
  const event = sportsEvent || /\b(?:koncert\w*|festival\w*|concert|hudobn\w* podujat\w*|open air|oslav\w* narodenin\w*|narodeninov\w* oslav\w*|rodinn\w* oslav\w*|family celebration|birthday party)\b/.test(text + " " + activity);
  const localHint = /\b(?:u nas|tu v meste|tu doma|miestn\w*|lokaln\w*|tuto)\b/.test(text);
  const travel = /\b(?:cestujem\w*|odchadzam\w*|leti(?:m|me) (?:do|na)|zahranic\w*|vylet\w*|dovolen\w*|mimo mesta|inom meste|inde|trip|travel)\b/.test(text);
  const sensitive = /\b(?:divadl\w*|theat\w*|turu|tura|turistik\w*|hiking|trek\w*|hora\w*|lesa|lese|huby|sank\w*|sledding|foraging|outdoor terrain|svadb\w*|wedding|pohovor\w*|lyz\w*)\b/.test(text + " " + activity);
  const actualLocalVisit = /\b(?:idem\w*|pojdem\w*|skocim|vyraz\w*|dnes|zajtra|pozajtra)\b/u.test(text) &&
    /\b(?:do prace|v praci|do kancelarie|v kancelarii|do skoly|v skole|do kina|v kine|do fitka|vo fitku|office|cinema|work|school|gym)\b/u.test(text + " " + activity);
  const routine = actualLocalVisit || /\b(?:prechadzk\w*|prejst|prebehnut|kav\w*|vybavi\w*|po meste|von|walk|cafe|casual|errands|everyday|daily)\b/.test(text + " " + activity);
  const concrete = /\b(?:idem\w*|pojdem\w*|skocim|vyraz\w*|chystam|letim|cestujem|na seba|oblie\w*|co si dat|vyber mi|outfit|navrhni mi)\b/.test(text);
  // An explicitly scheduled personal visit is an actual journey even when the
  // planner sees a primarily indoor outfit. Do not rely on an occasion list.
  // Pure style advice, explicit transit opt-out, edits, and hypothetical visits
  // continue through their existing routes. A destination still requires the
  // normal guarded geocoder; capitalization does not establish a location.
  const scheduledVisit = envelope.selectionAction === "generate_outfit" &&
    Boolean(parsedDate?.dateKey && (providedClock || explicitPeriodV2(input))) &&
    /\b(?:idem|pojdem|skocim|vyrazim|chystam sa|cestujem|letim|mame ist|ideme|pojdeme)\b/.test(text) &&
    !/\b(?:keby|hypoteticky|mozno|nepojdem|nejdem)\b/.test(text) &&
    !explicitIndoorTravelOptOutV2(input) &&
    (Boolean(trustedLocation) || /\b(?:v|vo|do|pri)\s+\p{Lu}[\p{L}.'-]+/u.test(input) ||
      (context.currentLocationObservation?.source === "device_gps" &&
        recommendationMentionsCityV2(input, context.currentLocationObservation.label?.split(",")[0])) ||
      Boolean(envelope.requests?.some(entry => entry.tool === "location") && outingPlaceV2(input, false, null)));
  if (!followup && !correction && (!concrete || sensitive || travel && !event && trustedLocation || !event && !setting &&
      !routine && !scheduledVisit && plan.groundingRequirements?.weatherLocationField !== "currentLocationObservation")) return null;
  if (correction && (sensitive || !setting && !previous.activity)) return null;
  if (!followup && !correction && envelope.result?.action === "chat" && !routine && !event) return null;
  const proposed = envelope.requests?.find((r) => r.tool === "location")?.query;
  const placeInput = sportsEvent ? input.replace(/(\b(?:v|vo|do)\s+\p{Lu}[\p{L}.-]+)\s+na\s+(?=\p{Lu})/u, "$1, na ") : input;
  const place = trustedLocation ? null : outingPlaceV2(placeInput, followup, proposed);
  const rejected = /^(?:nie|inde|nie inde)\b/.test(text) && !place;
  const kind = followup ? pending.actionId.slice(7) : event && localHint && !travel ? "localEvent" :
    event ? "event" : travel ? "remote" : "local";
  const isEvent = ["event", "localEvent"].includes(kind);
  const target = isEvent ? "eventLocation" : "destination";
  if (followup || correction) {
    for (const key of ["activity", "date", "timeWindow", "terrain", "environment", target]) {
      context[key] = structuredClone(previous[key]);
    }
  } else {
    // An unrelated outing must not inherit the old destination, date or grass.
    context.destination = null;
    context.eventLocation = null;
    context.terrain = {...emptyTerrain(), ...plan.terrain};
    context.environment = plan.environment || null;
    context.date = parsedDate || plan.date || null;
    context.timeWindow = plan.timeWindow || null;
  }
  if (setting) {
    if (context.environment !== setting.environment || context.terrain?.surface !== setting.surface) {
      context.terrain = {...emptyTerrain(), surface: setting.surface};
    }
    context.environment = setting.environment;
  }
  if (!followup && !correction && isEvent && (!plan.activity || ["event", "outing", "casual"].includes(activity))) {
    const namedEvent = sportsEvent ? ["sports_match", "zápas"] : /\bfestival\w*\b/.test(text) ? ["festival", "festival"] :
      /\b(?:koncert\w*|concert)\b/.test(text) ? ["concert", "koncert"] : null;
    context.activity = namedEvent ?
      {id: namedEvent[0], label: namedEvent[1], source: "user"} : {id: "event", source: "user"};
  } else if (!context.activity || !followup && !correction && !plan.activity) {
    context.activity = {id: isEvent ? "event" : "outing", source: "user"};
  }
  if (trustedLocation) context[target] = trustedLocation.location;
  if (place || rejected) context[target] = null;
  // An explicit scheduled destination that could not be parsed cannot become GPS.
  const defaultCity = !scheduledVisit && kind.startsWith("local") && context.currentLocationObservation && !place &&
    !context[target] && !rejected && !travel && !(followup && pending.field === target);
  const field = defaultCity ? "currentLocationObservation" : target;
  const period = outingTimeV2(input, providedClock, now, request.clientCapabilities.timezoneOffsetMinutes);
  if (parsedDate) context.date = parsedDate;
  if (period) context.timeWindow = period;
  else if ((followup || correction) && plan.timeWindow && plan.timeWindow.key !== "day" &&
      !previous.timeWindow?.startMinute && (!previous.timeWindow || previous.timeWindow.key === "day")) {
    context.timeWindow = plan.timeWindow;
  }
  if (!context.date?.dateKey && period && kind === "local") {
    context.date = {dateKey: request.clientCapabilities.todayDateKey || new Date(now).toISOString().slice(0, 10),
      label: "dnes", source: "local_outing_default"};
  }
  const indoor = context.environment === "indoor";
  const priorRequest = followup ? original.conversationMemory.outfitBrief?.summary : null;
  // A real outing to an indoor venue still has an outdoor journey. The
  // forecast is for the destination vicinity, never an indoor temperature.
  const skipWeather = indoor && (explicitIndoorTravelOptOutV2([priorRequest, input].filter(Boolean).join(" ")) ||
    (!isEvent && !scheduledVisit && !context[field] && !place));
  context.groundingRequirements = {weatherRequired: !skipWeather, weatherLocationField: skipWeather ? null : field, terrainRequiredFields: []};
  if (skipWeather || !context[field] || indoor && previous.environment !== "indoor") context.weather = null;
  const venueUnknown = isEvent && !sportsEvent && !context.environment;
  return {field, followup, correction, kind, indoor, skipWeather, venueUnknown, sportsEvent, place, scheduledVisit};
}

// A single missing fact can be requested without invoking a planning model.
// This admits only a small, unambiguous sentence shape. Any extra intent,
// uncertain city, event detail, or existing context goes through the planner.
// A plain first event request with no destination or exact clock only needs a
// clarification, not a model call. Unknown grammar, extra preferences, other
// event categories, photos, and continuing context use normal semantic planning.
function simpleEventMissingDetailsPlanV2({request, originalMessage, providedClock, pristine}) {
  if (!pristine || request.explicitUiActionId || request.referencedWardrobeItemIds?.length || request.referenceItems?.length || providedClock) return null;
  const input = originalMessage || request.latestUserInput;
  const folded = String(input).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
  const match = /^(?:(?:dnes|zajtra|pozajtra)\s+)?(?:idem|pojdem)\s+(?:(?:dnes|zajtra|pozajtra)\s+)?na\s+(koncert|festival|hudobne podujatie|oslavu narodenin|narodeninovu oslavu|rodinnu oslavu)\s*[,.;]\s*(?:co si mam obliect|co si mam dat|co si obliect|co na seba|potrebujem outfit)[.!?]?$/u.exec(folded);
  if (!match || venueFactsV2(input) || outingPlaceV2(input, false, null)) return null;
  const activity = match[1] === "festival" ? "festival" : /oslav/u.test(match[1]) ? "family_celebration" : "concert";
  return {kind: "tool_request", pendingReplyDisposition: "none", selectionAction: "generate_outfit",
    selectionIntentSummary: input, selectionConstraints: [],
    statePatch: {context: {activity: {id: activity, label: activity === "family_celebration" ? "oslava" : activity === "festival" ? "festival" : "koncert", source: "user"}}},
    requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
}
function explicitEventVenueQuestionPlanV2({request, originalMessage, parsedDate, providedClock, pristine}) {
  const input = originalMessage || request.latestUserInput;
  if (!pristine || request.explicitUiActionId || request.referencedWardrobeItemIds?.length || request.referenceItems?.length ||
      !parsedDate?.dateKey || !Number.isInteger(providedClock?.startMinute) || venueFactsV2(input)) return null;
  const folded = String(input).normalize("NFD").replace(/\p{M}/gu, "");
  const match = /^(?:dnes|zajtra|pozajtra)\s+o\s+\d{1,2}:\d{2}\s+(?:idem|pojdem)\s+na\s+(koncert|festival|hudobne podujatie)\s+(?:v|vo)\s+([\p{Lu}][\p{L}'-]*(?:\s+(?:nad|pod|na|[\p{Lu}][\p{L}'-]*)){0,4})\s*[,.;]\s*(?:co si mam obliect|co si mam dat|co si obliect|potrebujem outfit)(?:\s+bez\s+(?:potlace|vzorov|loga))?[.!?]?$/u.exec(folded.replace(/^./u, c => c.toLowerCase()));
  if (!match) return null;
  // Only exclusions already understood by firstEventBriefV2 may bypass planning.
  if (/\bbez\s+/.test(folded) && !/obliect\s+bez\s+(?:potlace|vzorov|loga)[.!?]?$/.test(folded)) return null;
  const place = outingPlaceV2(input, false, null);
  if (!place) return null;
  const activity = match[1] === "festival" ? "festival" : "concert";
  return {kind: "tool_request", pendingReplyDisposition: "none", selectionAction: "generate_outfit",
    // firstEventBriefV2 preserves the exact original wording and exclusion.
    statePatch: {context: {activity: {id: activity, label: activity === "festival" ? "festival" : "koncert", source: "user"}}},
    requests: [{tool: "location", targetField: "eventLocation", ...place},
      {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
}

// For an unambiguous text-only full outfit request, the outing parser already
// knows every fact the planner would extract. Tools still resolve the city and
// obtain real forecast/wardrobe data before the independent outfit passes.
function completePavedFestivalPlanV2({request, parsedDate, providedClock, trustedLocation, pristine}) {
  const input = request.latestUserInput;
  const text = normalize(input);
  const venue = venueFactsV2(input);
  if (!pristine || request.referencedWardrobeItemIds?.length || request.referenceItems?.length ||
      !parsedDate?.dateKey || !Number.isInteger(providedClock?.startMinute) ||
      !/\bfestival\w*\b/u.test(text) || !/\b(?:outfit\w*|oblie\w*|co si dat|co na seba)\b/u.test(text) ||
      venue?.environment !== "outdoor" || venue.surface !== "paved") return null;
  if (/\b(?:bez|iba|len|vymen\w*|zmen\w*|nechcem|povinn\w*|dress code|farb\w*|kostym\w*|musim\w*|klzk\w*|lad\w*|sneh\w*|blat\w*|mokry teren|technick\w*|nepremok\w*|nakup\w*|obchod\w*|predajn\w*|cen\w*|rozpoc\w*|neviem|odchod\w*|prilet\w*|vlak\w*|lietad\w*)\b/u.test(text)) return null;
  const place = trustedLocation ? null : outingPlaceV2(input, false, null);
  if (!trustedLocation && !place) return null;
  return {kind: "tool_request", pendingReplyDisposition: "none", selectionAction: "generate_outfit",
    selectionIntentSummary: input, selectionConstraints: [],
    statePatch: {context: {activity: {id: "festival", label: "festival", source: "user"},
      environment: "outdoor", terrain: {...emptyTerrain(), surface: "paved"}}},
    requests: [...(place ? [{tool: "location", targetField: "eventLocation", ...place}] : []),
      {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
}

module.exports = {prepareOutingV2, outingQuestionV2, venueFactsV2, outingPlaceV2, directOutingTimeV2, completePavedFestivalPlanV2, explicitIndoorTravelOptOutV2, recommendationMentionsCityV2, explicitEventVenueQuestionPlanV2, simpleEventMissingDetailsPlanV2};
