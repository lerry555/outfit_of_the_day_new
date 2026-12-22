"use strict";

const GROUND_GUIDANCE_V2 = "groundHistory describes four preceding local days for exposed terrain or an explicitly outdoor venue with unknown surface. If the surface is unknown, describe any wet or soft ground risk conditionally (for example if the venue is on grass), not as a fact. The previous two days are included, never add the totals. Repeated rain may mean soft ground on unpaved terrain, snow may remain. In an ordinary built-up setting (stadiums, streets, transport, paved venues), history alone is not evidence of mud or of a need for winter/technical boots. Prefer seasonally and stylistically appropriate closed footwear when mild event-time temperatures and actual precipitation permit; use heavier footwear when real cold, snow, ice, a wet unpaved surface, prolonged exposure, or wardrobe limitations justify it. If the surface is unknown, explain the conditional risk without treating it as established. Never infer grip or waterproofing from appearance. Unknown history cannot establish dry ground. Do not infer indoor mud from rain history. For a real indoor destination, a grounded outdoor forecast refers to the journey near the venue, not the temperature inside the hall. Choose removable warm and rain layers for the actual cold, snow, ice, rain or wind outside while keeping the main outfit suited to the indoor occasion. If the forecast is severely cold or snowy and a suitable outer layer is available, omitting it is a material fit error: the independent review must request a correction, not approve an indoor-only outfit. Do not invent how long the user will be outside. A local modeled snow depth or active snow can justify protective footwear even for an indoor destination; do not assume the path is definitely snow covered. If no real outdoor forecast is available, say so or give conditional advice rather than inventing weather. If the user expressly stays inside or skips transit, do not add travel gear.";

// An activity is not proof of a particular surface. Explicit venue and
// surface corrections take priority over a plausible setting for an activity.
function exposedGroundV2(context) {
  const surface = context?.terrain?.surface;
  if (context?.environment === "indoor" || surface === "paved") return false;
  if (["grass", "trail", "forest_floor"].includes(surface)) return true;
  if (!surface && context?.environment === "outdoor" &&
      context?.groundingRequirements?.weatherLocationField === "eventLocation") return true;
  return ["hiking", "foraging", "outdoor_terrain", "sledding"].includes(context?.activity?.id);
}

function groundSignalV2(context) {
  if (!exposedGroundV2(context)) return null;
  const w = context.weather?.snapshot;
  const history = w?.groundHistory;
  if (history?.snowfallCm > 0 || w?.recentSnowfallCm > 0 || w?.localSnowDepthM > 0) return "snow";
  if (history?.wetDays >= 2 || history?.rainMm >= 5 || w?.recentRainMm >= 5) return "wet";
  if (history?.rainMm == null || history?.snowfallCm == null) return "unknown";
  return "no_signal";
}

function footwearPreferenceV2(item, context) {
  if (["winter_boots", "snow_boots"].includes(item.canonicalType)) {
    return context?.weather?.snapshot?.representativeTempC <= 6 ? 1 : -1;
  }
  if (item.safety?.hikingTechnical === true ||
      ["trekking_shoes", "hiking_shoes", "hiking_boots", "trekking_boots"].includes(item.canonicalType)) return 2;
  if (item.canonicalType === "boots") return 1;
  if (["heels", "sandals", "flip_flops", "slides"].includes(item.canonicalType)) return -1;
  return 0;
}

// Break ties only between documented uppers. Keep unknowns in their exact
// positions and keep both shoes at the same safety/compromise level.
function orderWetGrassSneakersV2(footwear) {
  const slots = [], closed = [], mesh = [];
  for (const [index, item] of footwear.entries()) {
    if (item.safety?.hikingTechnical ||
        !["sneakers", "trainers", "running_shoes"].includes(item.canonicalType)) continue;
    const detail = footwearDetailsV2(item);
    if (/\b(?:open[ -](?:toe|heel)|not closed|otvoren\w*|nie su uzavret\w*)\b/u.test(detail)) continue;
    const upper = detail.replace(/\b(?:non[ ‐‑-]?mesh|(?:no|without) mesh|bez (?:sietoviny|sietky|perforacie))\b/gu, "");
    if (/\b(?:mesh|siet(?:ov|k)\w*|perfor(?:a[ct]|ov)\w*)\b/u.test(upper)) {
      mesh.push(item);
    } else if (upper !== detail ||
        /\b(?:uzavret\w*|closed|(?:pln\w*|hladk\w*|celistv\w*|kozen\w*) zvrs\w*|(?:solid|leather) upper)\b/u.test(upper)) {
      closed.push(item);
    } else continue;
    slots.push(index);
  }
  const ordered = closed.concat(mesh);
  slots.forEach((slot, i) => {footwear[slot] = ordered[i];});
}

function rankForGroundV2(items, context, action = "generate_outfit") {
  const signal = groundSignalV2(context);
  if (!["wet", "snow"].includes(signal)) return items;
  const footwear = items.filter((item) => item.bodySlots?.includes("feet"))
    .sort((a, b) => footwearPreferenceV2(b, context) - footwearPreferenceV2(a, context));
  if (action === "generate_outfit" && signal === "wet" && context.terrain?.surface === "grass" &&
      (!context.terrain.condition || context.terrain.condition === "wet") && !context.weather?.snapshot?.willSnow) {
    orderWetGrassSneakersV2(footwear);
  }
  let i = 0;
  return items.map((item) => item.bodySlots?.includes("feet") ? footwear[i++] : item);
}

function footwearDetailsV2(item) {
  return [item?.canonicalType, item?.name, item?.stylingVisualEvidence].join(" ")
    .normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function everydayClosedFootwearV2(item) {
  return /(?:boots?|sneaker|trainer|trekking_shoes|hiking_shoes|trail_running|ankle_boot)/u.test(item?.canonicalType || "") &&
    !/(?:mesh|sietk|perfor|sandals?|slides|flip.flop|platform|high.heel)/u.test(footwearDetailsV2(item));
}

// Past rain can affect grip; it does not lower the event-time temperature.
// Only prune winter boots with reliable warmth evidence AND a viable pair.
function avoidInsulatedFootwearInWarmConditionsV2(items, {action, context, request, intentSummary,
  requestedConstraints}) {
  const snapshot = context?.weather?.snapshot;
  const terrain = context?.terrain || {};
  const surface = terrain.surface;
  const history = groundSignalV2(context || {});
  const text = [request?.latestUserInput, intentSummary, ...(requestedConstraints || [])].join(" ")
    .normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (action !== "generate_outfit" || request?.referenceItems?.length || request?.referencedWardrobeItemIds?.length ||
      context?.environment === "indoor" || !snapshot ||
      !Number.isFinite(snapshot.minTempC) || snapshot.minTempC < 18 ||
      !Number.isFinite(snapshot.representativeTempC) || snapshot.representativeTempC < 22 ||
      snapshot.willSnow !== false || history === "snow" || snapshot.localSnowDepthM > 0 ||
      ["snow", "ice", "standing_water"].includes(terrain.condition) ||
      /\b(?:zimn\w*|zateplen\w*|sneh\w*|lad\w*|winter\w*|insulated|snow|ice|povinn\w*|iba|vylucne)\b/u.test(text)) return items;
  const winter = (item) => ["winter_boots", "snow_boots"].includes(item.canonicalType);
  const gripMatters = history === "wet" && ["grass", "trail", "forest_floor"].includes(surface) ||
    terrain.condition === "muddy";
  const technical = ["hiking", "foraging", "outdoor_terrain", "sledding"].includes(context?.activity?.id) ||
    surface === "trail" || surface === "forest_floor" || terrain.condition === "muddy";
  const alternate = items.some((item) => item?.bodySlots?.includes("feet") && !winter(item) &&
    (item.safety?.hikingTechnical === true ||
      !technical && everydayClosedFootwearV2(item) &&
      !/\b(?:open[ -](?:toe|heel)|not closed|otvoren\w*|nie su uzavret\w*)\b/u.test(footwearDetailsV2(item)) &&
      (!gripMatters || /\b(?:uzavret\w*|closed|(?:pln\w*|hladk\w*|celistv\w*) zvrs\w*)\b/u.test(footwearDetailsV2(item)))));
  return alternate ? items.filter((item) => !winter(item)) : items;
}

// Wet history alone is not proof of mud, nor a reason to buy specialist footwear
// for ordinary outings. Do not waive protection for snow, technical terrain or a clear hazard.
function ordinaryColdRainFootwearV2(context, wardrobeItems) {
  const temperature = context.weather?.snapshot?.representativeTempC;
  return groundSignalV2(context) !== "snow" && !context.weather?.snapshot?.willSnow &&
    !(context.weather?.snapshot?.localSnowDepthM > 0) &&
    (context.environment === "indoor" || !["grass", "trail", "forest_floor"].includes(context.terrain?.surface) &&
      !["muddy", "snow", "ice", "standing_water"].includes(context.terrain?.condition)) &&
    !["hiking", "foraging", "outdoor_terrain", "sledding"].includes(context.activity?.id) &&
    Number.isFinite(temperature) && temperature >= 8 &&
    wardrobeItems.some((item) => item?.bodySlots?.includes("feet") && everydayClosedFootwearV2(item));
}

module.exports = {exposedGroundV2, groundSignalV2, rankForGroundV2, footwearPreferenceV2, GROUND_GUIDANCE_V2,
  everydayClosedFootwearV2, ordinaryColdRainFootwearV2, avoidInsulatedFootwearInWarmConditionsV2};
