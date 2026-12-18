"use strict";

// Share only identical classification data. Individual garment evidence
// (including color, warmth, formality, safety and product name) stays inline.
const CLASSIFICATION_FIELDS = ["category", "subCategory", "mainGroup", "canonicalType",
  "canonicalFamily", "bodySlots", "layerPosition"];
const CLASSIFICATIONS = "candidateClassifications";
const REF = "classificationRef";
const COMPACT_CLASSIFICATION_GUIDANCE_V2 =
  "Some candidate items use classificationRef. Copy the named fields from contract.candidateClassifications[that reference] into that item before judging. These are exact item facts, not guesses or generic defaults. Unreferenced items are already complete. Read the item's own fields for all other evidence.";

function packFullJudgePayloadV2(contract, selection) {
  const full = {contract, selection};
  const items = contract?.candidateItems;
  if (!Array.isArray(items) || items.length < 8 || Object.hasOwn(contract, CLASSIFICATIONS) ||
      items.some((item) => !item || typeof item !== "object" || Array.isArray(item) || Object.hasOwn(item, REF))) {
    return {payload: full, guidance: ""};
  }
  const selectedIds = new Set(selection?.selectedItemIds || []);
  // Preserve direct visibility for the current/selected outfit. Keep exact key
  // presence and array ordering; similar classifications never share a row.
  const explicitIds = new Set([...selectedIds, ...(contract.currentOutfit?.itemIds || [])]);
  const counts = new Map();
  const classifications = items.map((item) => {
    if (explicitIds.has(item.id)) return null;
    const fields = Object.fromEntries(CLASSIFICATION_FIELDS.filter((key) => Object.hasOwn(item, key))
      .map((key) => [key, item[key]]));
    const key = JSON.stringify(fields);
    counts.set(key, (counts.get(key) || 0) + 1);
    return key;
  });
  const dictionary = {};
  const referenceByKey = new Map();
  const packedItems = items.map((item, index) => {
    const key = classifications[index];
    if (!key || key.length < 72 || counts.get(key) < 3) return item;
    if (!referenceByKey.has(key)) {
      const ref = `c${referenceByKey.size + 1}`;
      referenceByKey.set(key, ref);
      dictionary[ref] = JSON.parse(key);
    }
    const compact = Object.fromEntries(Object.entries(item).filter(([field]) => !CLASSIFICATION_FIELDS.includes(field)));
    return {...compact, [REF]: referenceByKey.get(key)};
  });
  if (!referenceByKey.size) return {payload: full, guidance: ""};
  const payload = {contract: {...contract, [CLASSIFICATIONS]: dictionary, candidateItems: packedItems}, selection};
  const guidance = COMPACT_CLASSIFICATION_GUIDANCE_V2;
  if (Buffer.byteLength(JSON.stringify(full)) - Buffer.byteLength(JSON.stringify(payload)) -
      Buffer.byteLength(guidance) < 1024) return {payload: full, guidance: ""};
  return {payload, guidance};
}

function unpackFullJudgePayloadV2(payload) {
  const dict = payload.contract?.[CLASSIFICATIONS];
  if (!dict) return payload;
  const {[CLASSIFICATIONS]: ignored, ...contract} = payload.contract;
  return {...payload, contract: {...contract, candidateItems: contract.candidateItems.map((item) => {
    if (!Object.hasOwn(item, REF)) return item;
    const {[REF]: ref, ...remaining} = item;
    return {...dict[ref], ...remaining};
  })}};
}

module.exports = {packFullJudgePayloadV2, unpackFullJudgePayloadV2};
