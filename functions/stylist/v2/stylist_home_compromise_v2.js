"use strict";

const {routineHomeOutfitV2} = require("./stylist_selection_context_v2");
const fold = (value) => String(value || "").normalize("NFD").replace(/\p{M}/gu, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const neutral = (item) => /\b(?:biel\w*|white|off white|kremov\w*|ivory|siv\w*|gray|grey|cier\w*|black|navy|tmavomodr\w*|beige|bezov\w*)\b/u
  .test(fold([item.name, ...(item.colors || [])].join(" ")));
const topTypes = new Set(["t_shirt", "long_sleeve_t_shirt", "sweatshirt", "hoodie"]);
const bottomTypes = new Set(["sweatpants", "leggings", "lounge_pants", "jogger_pants"]);
const select = (items, types, slot) => items.filter((item) =>
  types.has(item.canonicalType) && item.bodySlots?.length === 1 && item.bodySlots[0] === slot &&
  Number.isFinite(item.formality) && item.formality <= 3)
  .sort((a, b) => Number(neutral(b)) - Number(neutral(a)) || a.id.localeCompare(b.id))[0];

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
    /^(?:slippers?|house_shoes|indoor_shoes)$/u.test(item.canonicalType));
  const selectionReasons = [
    {itemId: top.id, reason: "Jednoduchý vrch na oddych doma."},
    {itemId: bottom.id, reason: "Ležérny spodok na nosenie doma."},
    ...(slippers ? [{itemId: slippers.id, reason: "Domáca obuv."}] : []),
  ];
  return {selectedItemIds: selectionReasons.map(({itemId}) => itemId), selectionReasons,
    compromises: [], missingWardrobeNeeds: []};
}

module.exports = {homeCompromiseV2};
