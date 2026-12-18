"use strict";

const GROUND_GUIDANCE_V2 = "groundHistory describes four preceding local days for exposed terrain or an explicitly outdoor venue with unknown surface. If the surface is unknown, describe any wet or soft ground risk conditionally (for example if the venue is on grass), not as a fact. The previous two days are included, never add the totals. Repeated rain may mean soft ground, snow may remain. Prefer suitable closed footwear from the wardrobe. Never infer grip or waterproofing from appearance. Unknown history cannot establish dry ground. Do not apply this to indoor or paved settings. Only event-time temperature, rain or wind justify cold or rain layers.";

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

// Reorder footwear only. Keep the other categories, explicit preferences and
// the selector's option to decline a compromise intact. No waterproof claims.
function rankForGroundV2(items, context) {
  if (!["wet", "snow"].includes(groundSignalV2(context))) return items;
  const footwear = items.filter((item) => item.bodySlots?.includes("feet"))
    .sort((a, b) => footwearPreferenceV2(b, context) - footwearPreferenceV2(a, context));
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

// Wet history alone is not proof of mud, nor a reason to buy specialist footwear
// for ordinary outings. Do not waive protection for snow, technical terrain or a clear hazard.
function ordinaryColdRainFootwearV2(context, wardrobeItems) {
  const temperature = context.weather?.snapshot?.representativeTempC;
  return (context.environment === "indoor" || groundSignalV2(context) !== "snow" && !context.weather?.snapshot?.willSnow &&
      !["grass", "trail", "forest_floor"].includes(context.terrain?.surface) &&
      !["muddy", "snow", "ice", "standing_water"].includes(context.terrain?.condition)) &&
    !["hiking", "foraging", "outdoor_terrain", "sledding"].includes(context.activity?.id) &&
    Number.isFinite(temperature) && temperature >= 8 &&
    wardrobeItems.some((item) => item?.bodySlots?.includes("feet") && everydayClosedFootwearV2(item));
}

module.exports = {exposedGroundV2, groundSignalV2, rankForGroundV2, footwearPreferenceV2, GROUND_GUIDANCE_V2, everydayClosedFootwearV2, ordinaryColdRainFootwearV2};
