"use strict";

const {wardrobeIdV2} = require("./firestore_wardrobe_tool_v2");

function clickedSwapIdV2(action) {
  if (typeof action !== "string" || !action.startsWith("swap_item:")) return null;
  return wardrobeIdV2(action.slice("swap_item:".length));
}
function clickedSwapCategoryV2(item) {
  const slots = item?.bodySlots || [];
  if (slots.includes("feet")) return "footwear";
  if (slots.includes("lower_body")) return "lower_body";
  if (slots.includes("full_body")) return "full_body";
  if (slots.includes("upper_body")) return ["mid", "outer", "shell"].includes(item.layerPosition) ? "layer" : "upper_body";
  return item?.accessoryGroup ? "accessory" : item?.canonicalType || null;
}
function sameClickedRoleV2(target, item) {
  const a = clickedSwapCategoryV2(target);
  if (!a || a !== clickedSwapCategoryV2(item)) return false;
  const slots = (target.bodySlots || []).slice().sort().join("|");
  if (slots !== (item.bodySlots || []).slice().sort().join("|")) return false;
  if (a === "footwear") return true; // occasion and weather are still judged
  if (a === "accessory") return target.accessoryGroup === item.accessoryGroup &&
    target.canonicalType === item.canonicalType;
  if (a === "layer" && target.layerPosition !== item.layerPosition) return false;
  const types = new Set(["hoodie", "zip_hoodie"]);
  if (a === "layer" && types.has(target.canonicalType)) return types.has(item.canonicalType);
  return Boolean(target.canonicalType && item.canonicalType === target.canonicalType);
}
function planClickedSwapV2({id, currentIds, wardrobeItems}) {
  const byId = new Map(wardrobeItems.map(item => [item.id, item]));
  const target = byId.get(id);
  if (!target || !currentIds.includes(id) || currentIds.some(itemId => !byId.has(itemId))) return null;
  const alternatives = wardrobeItems.filter(item => !currentIds.includes(item.id) && sameClickedRoleV2(target, item));
  return {
    items: [...currentIds.map(itemId => byId.get(itemId)), ...alternatives],
    replacementItemIds: alternatives.map(item => item.id),
    editScope: {replaceItemIds: [id], retainItemIds: currentIds.filter(itemId => itemId !== id),
      allowedSlots: [...new Set(target.bodySlots || [])],
      allowedCategories: [...new Set(alternatives.map(item => item.category).filter(Boolean))],
      allowRemovalOnly: false},
  };
}
module.exports = {clickedSwapIdV2, clickedSwapCategoryV2, planClickedSwapV2};
