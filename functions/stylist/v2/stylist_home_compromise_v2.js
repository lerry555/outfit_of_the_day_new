"use strict";

const {isKnownIndoorFootwearV2, routineHomeOutfitV2} = require("./stylist_selection_context_v2");
const fold = (value) => String(value || "").normalize("NFD").replace(/\p{M}/gu, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const neutral = (item) => /\b(?:biel\w*|white|off white|kremov\w*|ivory|siv\w*|gray|grey|cier\w*|black|navy|tmavomodr\w*|beige|bezov\w*)\b/u
  .test(fold([item.name, ...(item.colors || [])].join(" ")));
const topTypes = new Set(["t_shirt", "v_neck_t_shirt", "long_sleeve_t_shirt", "sweatshirt",
  "crewneck_sweatshirt", "hoodie", "zip_hoodie"]);
const bottomTypes = new Set(["sweatpants", "joggers", "jogger_pants", "track_pants",
  "leggings", "lounge_pants", "sweat_shorts"]);
const select = (items, types, slot) => items.filter((item) =>
  types.has(item.canonicalType) && item.bodySlots?.length === 1 && item.bodySlots[0] === slot &&
  // For known casual garment types, rely on the type if the rating is absent.
  // An explicit high rating, if present, still excludes it from this fallback.
  (item.formality == null || Number.isFinite(item.formality) && item.formality <= 3))
  .sort((a, b) => Number(neutral(b)) - Number(neutral(a)) ||
    Number(Number.isFinite(b.formality)) - Number(Number.isFinite(a.formality)) || a.id.localeCompare(b.id))[0];

function homeCompromiseV2(context, request) {
  const c = context.selection;
  const facts = c?.context;
  if (c?.action !== "generate_outfit" || c.explicitIndoorOnly !== true ||
      facts?.environment !== "indoor" || facts.activity?.id !== "home" || facts.weather ||
      facts.groundingRequirements?.weatherRequired || Object.values(facts.terrain || {}).some(Boolean) ||
      c.requestedConstraints.length || c.referenceItemIds?.length || c.currentOutfit.itemIds.length ||
      request?.referencedWardrobeItemIds?.length || request?.referenceItems?.length ||
      !routineHomeOutfitV2(request?.latestUserInput)) return null;
  const top = select(context.candidateItems, topTypes, "upper_body");
  const bottom = select(context.candidateItems, bottomTypes, "lower_body");
  if (!top || !bottom || !neutral(top) && !neutral(bottom)) return null;
  // Outdoor shoes were already removed by the indoor-only wardrobe projection.
  const slippers = context.candidateItems.find((item) => item.bodySlots?.includes("feet") &&
    isKnownIndoorFootwearV2(item));
  const selectionReasons = [
    {itemId: top.id, reason: "Jednoduchý vrch na oddych doma."},
    {itemId: bottom.id, reason: "Ležérny spodok na nosenie doma."},
    ...(slippers ? [{itemId: slippers.id, reason: "Domáca obuv."}] : []),
  ];
  return {selectedItemIds: selectionReasons.map(({itemId}) => itemId), selectionReasons,
    compromises: [], missingWardrobeNeeds: []};
}

module.exports = {homeCompromiseV2};
