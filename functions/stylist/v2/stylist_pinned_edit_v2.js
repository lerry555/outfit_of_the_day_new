"use strict";

const {changesRestV2, EDIT_TERMS, itemMatchesEditKindV2, normalizeShellTextV2} =
  require("./stylist_deterministic_shell_v2");
const {categoryMatches} = require("./firestore_wardrobe_tool_v2");
const {projectWardrobeItemForStylistV2} = require("./wardrobe_integrity_projection_v2");

const colors = {ciern: "black", biel: "white", modr: "blue", siv: "grey", sed: "gray",
  zelen: "green", cerven: "red", hned: "brown", bezov: "beige", zlt: "yellow", ruzov: "pink"};
const accessories = [
  [/\bciapk\w*\b/, /\b(cap|beanie|hat|ciapk\w*)\b/],
  [/\bsal(?:u|y)?\b/, /\b(scarf|sal)\b/],
  [/\bopas(?:ok|ku)\b/, /\b(belt|opasok)\b/],
  [/\b(kabelk\w*|task\w*)\b/, /\b(bag|handbag|kabelk\w*|task\w*)\b/],
];

function itemLabel(item) {
  return String(item.name || item.canonicalType || "kúsok").replace(/[?\r\n]/g, " ").trim().slice(0, 80);
}

function describe(item) {
  return normalizeShellTextV2([itemLabel(item), item.canonicalType, item.accessoryGroup,
    ...(Array.isArray(item.colors) ? item.colors : [])].filter(Boolean).join(" "));
}

function resolvePinnedItemV2(message, state, items) {
  const pending = state.conversationMemory.pendingQuestion;
  const answering = pending?.field === "pinnedItem" && Array.isArray(pending.candidateIds);
  if (!changesRestV2(message) && !answering) return null;
  const ids = state.currentOutfit.itemIds;
  const active = ids.map((id) => items?.find((item) => item.id === id)).filter(Boolean);
  if (!ids.length || active.length !== ids.length) {
    return {notice: "Nevidím všetky kúsky pôvodného outfitu v šatníku, preto ho zatiaľ nemením."};
  }
  const text = normalizeShellTextV2(message).replace(/\./g, "").trim();
  let matches = answering ? active.filter((item) => pending.candidateIds.includes(item.id)) : active;
  const terms = EDIT_TERMS.filter((term) => term.re.test(text));
  const accessory = accessories.find(([phrase]) => phrase.test(text));
  if (terms.length) {
    matches = matches.filter((item) => terms.some((term) =>
      (categoryMatches(item, term.category) || term.kind && !item.layerPosition) &&
      itemMatchesEditKindV2(item, term.kind)));
  } else if (accessory) {
    matches = matches.filter((item) => accessory[1].test(describe(item)));
  }
  const color = Object.entries(colors).find(([root]) =>
    text.split(" ").some((word) => word.startsWith(root) && /^(?:a|e|y|u|ej|ych|om|i)?$/.test(word.slice(root.length))));
  if (color) {
    const [root, english] = color;
    const colored = matches.filter((item) => describe(item).split(" ").some((word) =>
      word.startsWith(root) || word === english));
    if (colored.length) matches = colored;
    else if (!answering) return {notice: "Taký kúsok v tomto outfite nevidím. Ostatné zatiaľ nemením."};
  }
  const number = answering && text.match(/^(?:tu |ten |to |tie )?(prv\w*|druh\w*|tret\w*|\d{1,2})$/)?.[1];
  if (number) {
    const n = /^prv/.test(number) ? 1 : /^druh/.test(number) ? 2 : /^tret/.test(number) ? 3 : Number(number);
    if (matches[n - 1]) matches = [matches[n - 1]];
  }
  if (matches.length > 1) {
    const specific = matches.filter((item) => normalizeShellTextV2(itemLabel(item)).split(" ")
      .some((word) => word.length >= 4 && text.split(" ").includes(word)));
    if (specific.length) matches = specific;
  }
  if (matches.length === 1) return {id: matches[0].id};
  if (!matches.length) return {notice: "Tento kúsok v aktuálnom outfite nevidím. Outfit zatiaľ nemením."};
  const options = matches.map((item, index) => (index + 1) + ". " + itemLabel(item));
  const question = "Ktorý kúsok chceš ponechať – " + options.join(", ") + "?";
  return {clarification: {field: "pinnedItem", actionId: "clarify_pinned_item", resumeAction: "edit_outfit",
    candidateIds: matches.map((item) => item.id), question}};
}

function role(item) {
  const slots = item.bodySlots || [];
  if (item.accessoryGroup) return "accessory:" + item.accessoryGroup;
  for (const slot of ["feet", "full_body", "lower_body"]) if (slots.includes(slot)) return slot;
  if (slots.includes("upper_body")) {
    const layer = item.layerPosition === "shell" ? "outer" : item.layerPosition || item.canonicalType;
    return "upper_body:" + layer;
  }
  return "type:" + (item.canonicalType || item.id);
}

// Scope belongs to the server. A single pinned ID can coexist with other
// retained IDs when the wardrobe has too few substitutes for a particular role.
function planPinnedEditV2(pinnedId, currentIds, wardrobeItems, eligible) {
  const byId = new Map(wardrobeItems.map((item) => [item.id, projectWardrobeItemForStylistV2(item).item]));
  const groups = new Map();
  const retainItemIds = [pinnedId];
  for (const id of currentIds) {
    if (id === pinnedId) continue;
    const key = role(byId.get(id));
    if (!groups.has(key)) {
      const original = byId.get(id);
      const distance = (item) => (item.canonicalType === original.canonicalType ? 0 : 1) +
        ["warmth", "formality"].reduce((d, field) => d +
          (item[field] > 0 && original[field] > 0 ? Math.abs(item[field] - original[field]) : 0), 0);
      const candidateIds = [...byId.values()].filter((item) =>
        !currentIds.includes(item.id) && role(item) === key && eligible(item))
        .sort((a, b) => distance(a) - distance(b)).slice(0, 12).map((item) => item.id);
      groups.set(key, {replaceItemIds: [], candidateIds});
    }
    const group = groups.get(key);
    if (group.replaceItemIds.length < group.candidateIds.length) group.replaceItemIds.push(id);
    else retainItemIds.push(id);
  }
  const replacements = [...groups.values()].filter((group) => group.replaceItemIds.length);
  const candidates = replacements.flatMap((group) => group.candidateIds.map((id) => byId.get(id)));
  const authorizedEditScope = {
    replaceItemIds: replacements.flatMap((group) => group.replaceItemIds),
    retainItemIds,
    allowedSlots: [...new Set(candidates.flatMap((item) => item.bodySlots || []))],
    // Legacy wardrobe rows may have a canonical type but no category.
    allowedCategories: [...new Set(candidates.map((item) => item.category || item.canonicalType).filter(Boolean))],
    allowRemovalOnly: false,
  };
  return {authorizedEditScope, pinnedEdit: {pinnedId, groups: replacements},
    unchangedNames: retainItemIds.slice(1).map((id) => itemLabel(byId.get(id))),
    wardrobeItems: [...currentIds.map((id) => byId.get(id)), ...candidates]};
}

function pinnedRolesMatchV2(plan, ids) {
  return ids.includes(plan.pinnedId) && plan.groups.every(({candidateIds, replaceItemIds}) =>
    ids.filter((id) => candidateIds.includes(id)).length === replaceItemIds.length);
}

// A role may have catalog candidates but none appropriate for this occasion.
// Narrow the pre-authorized edit only by retaining originals. Every new ID
// must still come from the original group, with a distinct outgoing ID.
function narrowPinnedEditV2(plan, ids) {
  const {authorizedEditScope: scope, pinnedEdit} = plan;
  if (!pinnedEdit || !scope || !ids.includes(pinnedEdit.pinnedId) ||
      !scope.retainItemIds.every((id) => ids.includes(id))) return null;
  const groups = [];
  const retained = [];
  for (const {replaceItemIds, candidateIds} of pinnedEdit.groups) {
    const outgoing = replaceItemIds.filter((id) => !ids.includes(id));
    if (candidateIds.filter((id) => ids.includes(id)).length !== outgoing.length) return null;
    retained.push(...replaceItemIds.filter((id) => ids.includes(id)));
    if (outgoing.length) groups.push({replaceItemIds: outgoing, candidateIds});
  }
  if (!groups.length || new Set(ids).size !== ids.length ||
      ids.length !== scope.replaceItemIds.length + scope.retainItemIds.length) return null;
  return {
    pinnedEdit: {pinnedId: pinnedEdit.pinnedId, groups},
    authorizedEditScope: {...scope, replaceItemIds: groups.flatMap((group) => group.replaceItemIds),
      retainItemIds: [...scope.retainItemIds, ...retained]},
    retained,
  };
}

function orderedPinnedIdsV2(plan, currentIds, ids) {
  const ordered = [...currentIds];
  for (const {candidateIds, replaceItemIds} of plan.groups) {
    const selected = ids.filter((id) => candidateIds.includes(id));
    replaceItemIds.forEach((id, i) => {ordered[currentIds.indexOf(id)] = selected[i];});
  }
  return ordered;
}

// Use only the accepted IDs and stored reviewed reasons. This preserves the
// small/fast partial-edit path without inventing why a rejected item failed.
function formatPinnedPartialReplyV2({pinnedName, changedNames, missingNames = [], unverifiedNames = [], retainedReason = null}) {
  const list = names => names.length < 2 ? names[0] || "" : names.slice(0, -1).join(", ") + " a " + names.at(-1);
  const missing = [...new Set(missingNames.filter(Boolean))];
  const unverified = [...new Set(unverifiedNames.filter(name => name && !missing.includes(name)))];
  const parts = [`Jasné! ${pinnedName} zostáva.`, `Takto by som kombináciu obmenil: ${list(changedNames)}.`];
  if (missing.length) parts.push(`${missing.length === 1 ? "Ešte ponechávam tento kúsok" : "Ešte ponechávam tieto kúsky"}: ${list(missing)}. Na danú príležitosť som nenašiel rovnako vhodnú náhradu.`);
  if (unverified.length) parts.push(`Pri ďalších kúskoch (${list(unverified)}) sa mi nepodarilo overiť vhodnú novú kombináciu, preto ich zatiaľ nemením.`);
  // An unchanged scenario allows use of the original independently reviewed
  // rationale; not a new factual claim about all of the rejected alternatives.
  const reason = typeof retainedReason === "string" ? retainedReason.trim().replace(/\s+/gu, " ") : "";
  if (missing.length + unverified.length === 1 && reason.length >= 12 && reason.length <= 190 && !/[;\u2013\u2014]/u.test(reason) && !/zaruč|bezpečn|nepremokav|nešmyk|neprepušť|100\s*%/iu.test(reason)) {
    parts.push(/[.!?]$/u.test(reason) ? reason : reason + ".");
  }
  return parts.join(" ");
}
module.exports = {formatPinnedPartialReplyV2, resolvePinnedItemV2, planPinnedEditV2, pinnedRolesMatchV2, orderedPinnedIdsV2,
  narrowPinnedEditV2, itemLabel};
