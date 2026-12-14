"use strict";

const {isHikingTechnicalFootwearV2} = require("./stylist_turn_validator_v2");

const MID_TYPES = /(?:hoodie|sweater|cardigan|sweatshirt|fleece|pullover)/;
const OUTER_TYPES = /(?:jacket|parka|anorak|coat|shell|windbreaker)/;
const BOTTOM_SKIP_IN_COLD = /(?:shorts|swim|skirt)/;
const IMPRACTICAL_FOOTWEAR = /(?:heel|pumps|loafer|sandal|flip_flop|slipper|dress_shoe)/;

function clean(value, max = 140) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function garmentType(item) {
  return clean(item.canonicalType).toLowerCase();
}

function supportsSlot(item, slot) {
  return Array.isArray(item.bodySlots) && item.bodySlots.includes(slot);
}

function warmth(item) {
  return Math.max(0, Math.min(5, Number(item.warmth) || 0));
}

function warmthFit(item, cold, mildTarget) {
  return cold ? warmth(item) : -Math.abs(warmth(item) - mildTarget);
}

function best(items, accept, score) {
  const suitable = items.filter(accept);
  return suitable.sort((left, right) => score(right) - score(left) ||
    left.id.localeCompare(right.id))[0] || null;
}

function upperRole(item) {
  if (!supportsSlot(item, "upper_body")) return null;
  const type = garmentType(item);
  if (["outer", "shell"].includes(item.layerPosition) || OUTER_TYPES.test(type)) return "outer";
  if (item.layerPosition === "mid" || MID_TYPES.test(type)) return "mid";
  return "base";
}

function buildHikingWardrobeCompromiseV2(state, field, wardrobeItems) {
  const items = (Array.isArray(wardrobeItems) ? wardrobeItems : [])
    .filter((item) => item?.id && Array.isArray(item.bodySlots));
  const weather = state.context.weather?.snapshot || {};
  const temp = weather.representativeTempC;
  const cold = (Number.isFinite(temp) && temp < 12) || weather.willSnow === true ||
    ["snow", "ice"].includes(state.context.terrain?.condition);
  const wet = weather.willRain === true || ["wet", "muddy"].includes(state.context.terrain?.condition);
  const upper = best(items, (item) => upperRole(item) === "base", (item) => warmthFit(item, cold, 1));
  const mid = cold || !upper ? best(items, (item) => upperRole(item) === "mid",
    (item) => warmthFit(item, cold, 2)) : null;
  const outer = cold || wet || !upper && !mid ? best(items, (item) => upperRole(item) === "outer",
    (item) => warmthFit(item, cold, 1) + (wet &&
      /(?:rain|waterproof|shell)/.test(garmentType(item)) ? 5 : 0)) : null;
  const bottom = best(items, (item) => supportsSlot(item, "lower_body"),
    (item) => warmthFit(item, cold, 1) - (cold && BOTTOM_SKIP_IN_COLD.test(garmentType(item)) ? 10 : 0));
  const whole = !upper || !bottom ? best(items, (item) => supportsSlot(item, "full_body"),
    (item) => warmthFit(item, cold, 1)) : null;
  const footwear = best(items, (item) => supportsSlot(item, "feet"), (item) => {
    const type = garmentType(item);
    const technical = isHikingTechnicalFootwearV2(item) ? 30 : 0;
    const closed = /(?:boots?|trail|trekking|hiking|sneakers)/.test(type) ? 5 : 0;
    const impractical = IMPRACTICAL_FOOTWEAR.test(type) ? 18 : 0;
    return technical + closed + warmthFit(item, cold, 1) - impractical;
  });

  const cards = new Map();
  const add = (item, reason) => { if (item && !cards.has(item.id)) cards.set(item.id, reason); };
  add(whole || upper, whole ? "Dostupný jednodielny základ zostavy." : "Najvhodnejšia dostupná základná vrstva.");
  add(mid, "Dostupná stredná vrstva, ak bude chladno.");
  add(outer, "Najvhodnejšia dostupná vrchná vrstva, nie overená výbava do hôr.");
  if (!whole) add(bottom, "Najvhodnejší dostupný spodný diel.");
  add(footwear, field === "footwear" ?
    "Najbližšia voľba zo šatníka. Na tento terén nemáš overenú priľnavosť." :
    "Dostupná obuv. Bez overených podmienok ju neber ako odporúčanie na túto trasu.");
  const target = clean(state.context.destination?.label).split(",")[0] || "túto trasu";
  const shoeName = clean(footwear?.name);
  if (!cards.size) {
    return {action: "stop", assistantText: "V šatníku zatiaľ nemám kúsky, z ktorých by som vedel poskladať outfit. Nechcem si žiadne vymýšľať.", display: {kind: "none", itemIds: []}};
  }

  let reply;
  if (field === "footwear") {
    const shoes = shoeName ? `Z obuvi je najbližšia voľba: ${shoeName}. ` :
      footwear ? "Priložená obuv je najbližšia dostupná voľba. " : "Obuv v šatníku chýba. ";
    const upgrade = footwear && isHikingTechnicalFootwearV2(footwear) ?
      "Pred túrou si over, či tvoja turistická obuv zvládne podmienky. Ak nie, zvoľ vhodnejšiu." :
      "Dokúp vhodnú turistickú obuv s priľnavou podrážkou podľa terénu.";
    reply = `Z toho, čo máš v šatníku, by som ti poskladal toto. Je to kompromis, nie výbava do náročného terénu. ${shoes}` +
      `Na ${target} ju v náročných podmienkach neodporúčam. ${upgrade}`;
  } else {
    reply = `Ukazujem najbližšiu dostupnú zostavu zo šatníka. Pre ${target} nemám overenú predpoveď, takže ju neber ako odporúčanie na túto trasu. Pred odchodom si over podmienky a podľa nich doplň výbavu.`;
  }
  return {
    action: "show_items",
    assistantText: reply,
    display: {kind: "items", itemIds: [...cards.keys()], selectionReasonsByItemId: Object.fromEntries(cards)},
  };
}

module.exports = {buildHikingWardrobeCompromiseV2};
