"use strict";

const {canonicalDefinition} = require("../../wardrobe_ontology_v2");

// Only server-read full arrays and their cache clones inherit this evidence.
// Filtering, serialization or a client-supplied flag cannot create it.
const verifiedFootwear = new WeakMap();
const verifiedNoTailoredLayer = new WeakSet();
const verifiedTailoringInventory = new WeakMap();
// Optional confidence can veto a classification, never establish it.
const minimumSuppliedConfidence = 0.8;
const dressMinimum = canonicalDefinition("dress_shoes")?.formalityRange?.min;
const normalize = (value) => String(value || "").normalize("NFD").replace(/\p{M}/gu, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const NON_TAILORED_TOPS = new Set(["t_shirt", "v_neck_t_shirt", "tank_top", "dress_shirt"]);
const CASUAL_UPPER_LAYERS = new Set(["sweatshirt", "hoodie", "zip_hoodie", "winter_jacket", "track_jacket", "bomber_jacket"]);
const FORMAL_LAYER_HINT = /\b(?:sak[oaue]\w*|blazer\w*|oblek\w*|suit\w*|sport coat|smoking\w*|tuxedo\w*|frak\w*|tailcoat\w*|tailored)\b/u;
const TAILORING_LIMIT = "V šatníku chýba spoločenské sako, takže kombinácia nie je plne formálna.";

function completeInventoryHasNoTailoredLayerV2(rows) {
  let dressShirt = false;
  for (const raw of rows) {
    const type = canonicalDefinition(raw.canonicalType);
    if (!type || !Array.isArray(raw.bodySlots) || !raw.bodySlots.length) return false;
    const torso = (slots) => slots.some((slot) => slot === "upper_body" || slot === "full_body");
    if (torso(raw.bodySlots) !== torso(type.defaultBodySlots)) return false;
    if (!torso(raw.bodySlots)) continue;
    if (raw.bodySlots.length !== 1 || raw.bodySlots[0] !== "upper_body") return false;
    if (FORMAL_LAYER_HINT.test(normalize([raw.name, raw.type, raw.typePretty, raw.subCategory,
      raw.subCategoryKey, raw.visual_description, raw.visualDescription, raw.description].join(" ")))) return false;
    if (["canonicalType", "formality"].some((key) => {
      const value = raw.fieldConfidence?.[key];
      return value !== undefined && (!Number.isFinite(value) || value < minimumSuppliedConfidence || value > 1);
    })) return false;
    if (NON_TAILORED_TOPS.has(type.canonicalType)) {
      if (type.canonicalType === "dress_shirt" && Number.isInteger(raw.formality) && raw.formality >= 5) dressShirt = true;
      continue;
    }
    if (!CASUAL_UPPER_LAYERS.has(type.canonicalType) || !Number.isInteger(raw.formality) ||
        raw.formality < type.formalityRange.min || raw.formality > 3 ||
        !Array.isArray(raw.styles) || !Array.isArray(raw.occasionFit) ||
        /\b(?:formal\w*|business|elegant\w*|spolocensk\w*)\b/u.test(normalize([raw.styles, raw.occasionFit].join(" ")))) return false;
  }
  return dressShirt;
}

function recordFootwearEvidenceV2(items, rows) {
  // Evaluate the original fields before projection normalizes slots, coerces
  // formality to a number, or limits the number of occasion tags.
  if (!Number.isInteger(dressMinimum) || items.length !== rows.length) return;
  // Tailored-layer absence is independent of whether formal footwear exists.
  // Record only from the same complete, original authoritative read.
  if (completeInventoryHasNoTailoredLayerV2(rows)) {
    verifiedTailoringInventory.set(items,new Map(items.map(({id,canonicalType,formality})=>[id,{canonicalType,formality}])));
  }
  let hasSneakers = false;
  for (const raw of rows) {
    const type = canonicalDefinition(raw.canonicalType);
    if (!type || !Array.isArray(raw.bodySlots) || !raw.bodySlots.length) return;
    const feet = type.defaultBodySlots.includes("feet");
    const categories = normalize([raw.category, raw.categoryKey, raw.mainGroup, raw.mainGroupKey].join(" "));
    if (raw.bodySlots.includes("feet") !== feet) return;
    if (!feet) {
      if (raw.canonicalFamily === "footwear" || /\b(?:footwear|obuv|shoes|topanky|tenisky)\b/u.test(categories)) return;
      continue;
    }
    const range = type.formalityRange;
    // A documented winter boot may still be clearly casual even though
    // its generic range touches the lower edge of formal footwear.
    const ratedCasualWinterBoot = type.canonicalType === "winter_boots" &&
      Number.isInteger(raw.formality) && raw.formality < dressMinimum;
    if (raw.bodySlots.length !== 1 || raw.canonicalFamily !== "footwear" ||
        /\b(?:tops?|bottoms?|outerwear|apparel|accessories|clothing)\b/u.test(categories) ||
        !Number.isInteger(range?.max) || (range.max >= dressMinimum && !ratedCasualWinterBoot) ||
        !Number.isInteger(raw.formality) || raw.formality < range.min || raw.formality > range.max) return;
    for (const key of ["canonicalType", "formality"]) {
      const confidence = raw.fieldConfidence?.[key];
      if (confidence !== undefined && (!Number.isFinite(confidence) || confidence < minimumSuppliedConfidence || confidence > 1)) return;
    }
    const tags = [raw.occasionFit, raw.styles];
    if (tags.some((list) => !Array.isArray(list) || list.some((v) => typeof v !== "string"))) return;
    const hints = normalize([...tags.flat(), categories, raw.name, raw.type, raw.typePretty,
      raw.subCategory, raw.subCategoryKey, raw.visual_description, raw.visualDescription, raw.description].join(" "));
    if (/\b(?:formal\w*|business|office|black tie|white tie|dressy|dress shoes?|oxford\w*|derb\w*|loafers?|pumps?|heels?|spolocensk\w*|elegant\w*|poltopank\w*|mokasin\w*|lodick\w*)\b/u.test(hints)) return;
    if (type.canonicalType === "sneakers") hasSneakers = true;
  }
  // Do not suggest a routine fallback from a wardrobe of technical or
  // special-purpose footwear alone. The judge must still evaluate each pair.
  if (hasSneakers) {
    verifiedFootwear.set(items, new Map(items.map(({id, canonicalType, formality}) => [id, {canonicalType, formality}])));
    if (completeInventoryHasNoTailoredLayerV2(rows)) verifiedNoTailoredLayer.add(items);
  }
}

function copyFootwearEvidenceV2(items, clone) {
  if (verifiedFootwear.has(items)) verifiedFootwear.set(clone, verifiedFootwear.get(items));
  if (verifiedNoTailoredLayer.has(items)) verifiedNoTailoredLayer.add(clone);
  if (verifiedTailoringInventory.has(items)) verifiedTailoringInventory.set(clone,verifiedTailoringInventory.get(items));
  return clone;
}

// A strict requirement is not the same as a preference or a general request
// for a formal outfit. Do not infer it from the model's summary alone.
function explicitlyRequiredDressShoesV2(input) {
  return (String(input || "").match(/[^.!?;\n]+[.!?]?/gu) || [])
    .filter((clause) => !clause.endsWith("?")).map(normalize).some((clause) =>
    !/\b(?:nie|nechcem|nemus\w*|nevyzad\w*|nepotreb\w*|neviem|mozno|asi|ak|alebo|not|optional|or|prefer\w*)\b/u.test(clause) &&
    /\b(?:spolocensk\w* (?:poltopank\w*|topank\w*|obuv\w*)|(?:formal|dress) shoes)\b/u.test(clause) &&
    /\b(?:dress ?code (?:vyzad\w*|predpis\w*)|(?:vyzad\w*|predpis\w*|povinn\w*|mus\w*|trvaju na|requir\w*|mandatory))\b/u.test(clause));
}

function inventoryMatchesProofV2(index, wardrobeItems, candidates) {
  if (!index) return false;
  if (index.size !== wardrobeItems.length || index.size !== candidates.length ||
      new Set(candidates.map((item) => item.id)).size !== index.size ||
      candidates.some(({id, canonicalType, formality}) => {
        const source = index.get(id);
        return !source || source.canonicalType !== canonicalType || source.formality !== formality;
      })) return false;
  return true;
}
function verifiedCasualOnlyFootwearV2(wardrobeItems,candidates) {
  return inventoryMatchesProofV2(verifiedFootwear.get(wardrobeItems),wardrobeItems,candidates);
}
function verifiedTailoringAbsenceV2(wardrobeItems,candidates) {
  return inventoryMatchesProofV2(verifiedTailoringInventory.get(wardrobeItems),wardrobeItems,candidates);
}

function verifiedWorkFootwearGapV2({action, context, request, requestedConstraints, wardrobeItems, candidates}) {
  const index = verifiedFootwear.get(wardrobeItems);
  if (!index || action !== "generate_outfit" || context?.activity?.id !== "work_event" ||
      context.activity.source !== "user" || request?.referencedWardrobeItemIds?.length || request?.referenceItems?.length ||
      (context.environment && context.environment !== "indoor") || context.weather ||
      context.groundingRequirements?.weatherRequired || Object.values(context.terrain || {}).some(Boolean)) return null;
  // Only explicit formality in the actual request, never inferred from a job,
  // place, model summary or the routine "formálnosť" instruction.
  const utterance = normalize(request?.latestUserInput);
  if (!/\b(?:formaln(?:y|a|e|u|om|ej|ym|emu)|business formal)\b/u.test(utterance) ||
      /\b(?:nie|nechcem|nemus\w*|nevyzad\w*|neformal\w*|neviem|casual|alebo|bez|nesmie\w*)\b/u.test(utterance) ||
      /\b(?:dress ?code|black tie|white tie|striktn\w*|prisn\w*|povin\w*|mus\w*|nutn\w*|trva\w*|pozad\w*|iba|vylucne|predpis\w*|vyzad\w*|zakaz\w*|pozvank\w*|bezpec\w*|ochrann\w*|obuv\w*|(?:pol)?topank\w*|tenisk\w*|required|mandatory)\b/u
        .test(normalize([utterance, ...(requestedConstraints || [])].join(" ")))) return null;
  if (!verifiedCasualOnlyFootwearV2(wardrobeItems, candidates)) return null;
  return {role: "feet", target: "business_formal", evidence: "complete_wardrobe_casual_only"};
}

// A distinct, stricter presentation path: an explicit business-formal dress
// code cannot be met with casual shoes. Verified inventory proof allows a
// reviewed partial alternative only, never certification of compliance.
function verifiedBusinessFormalGapV2({action, context, request, requestedConstraints, wardrobeItems, candidates}) {
  const user = normalize(request?.latestUserInput);
  const combined = normalize([user, ...(requestedConstraints || [])].join(" "));
  const styleRequest = user.replace(/\b(?:nechcem (?:nic )?(?:kupovat|nakupovat|objednavat)|nehladaj (?:v )?obchod\w*|nepozeraj (?:v )?obchod\w*|len zo satnika|iba zo satnika|bez nakupu)\b/gu, "");
  if (action !== "generate_outfit" || !/\bbusiness formal\b/u.test(user) ||
      !/\b(?:obliec\w*|outfit|oblecen\w*|navrhni|vyber|co si mam)\b/u.test(user) ||
      /\b(?:black tie|white tie|business casual|smart casual|alebo|optional|nechcem|nemusi\w*|nevyzad\w*|neviem|nie je|nie business formal|business formal nie|bez business formal|bez pravidiel|neformaln\w*|len inspiraci\w*|iba inspiraci\w*|volitel\w*|not|is it|co znamena|what is)\b/u.test(styleRequest) ||
      /\b(?:black tie|white tie|business casual|smart casual|bez tenisk\w*|nechcem tenisk\w*|no sneakers|iba poltopank\w*|only dress shoes|predpis\w* obuv\w*)\b/u.test(combined) ||
      /\b(?:tenis\w*|poltopank\w*|topank\w*|obuv\w*|sneakers?|shoes|boots)\b/u.test(user) ||
      explicitlyRequiredDressShoesV2(request?.latestUserInput) ||
      request?.referencedWardrobeItemIds?.length || request?.referenceItems?.length ||
      ["outdoor","mixed"].includes(context?.environment) || context?.weather || context?.groundingRequirements?.weatherRequired ||
      Object.values(context?.terrain || {}).some(Boolean)) return null;
  const noTravel = /\b(?:cestu neries|neries cestu|presun neries|neries presun|uz som (?:vnutri|v hale|na mieste|v kancelarii)|iba do interieru bez cesty)\b/u.test(user);
  if (context?.environment !== "indoor" && !noTravel) return null;
  if (verifiedCasualOnlyFootwearV2(wardrobeItems,candidates)) return {role:"feet",target:"business_formal",evidence:"complete_wardrobe_casual_only",presentation:"noncompliant_alternative"};
  if (verifiedTailoringAbsenceV2(wardrobeItems,candidates)) return {role:"tailored_outer",target:"business_formal",evidence:"complete_wardrobe_no_tailored_layer",presentation:"noncompliant_alternative"};
  return null;
}

function workTailoringGapV2({wardrobeItems, footwearGap, request, requestedConstraints}) {
  if (footwearGap?.presentation === "noncompliant_alternative") return verifiedTailoringInventory.has(wardrobeItems) ?
    {role:"tailored_outer",evidence:"complete_wardrobe_no_tailored_layer"} : null;
  if (!footwearGap || !verifiedNoTailoredLayer.has(wardrobeItems) ||
      /\b(?:sak[oaue]\w*|oblek\w*|smoking\w*|blazer\w*|suit\w*|frak\w*)\b/u.test(
        normalize([request?.latestUserInput, ...(requestedConstraints || [])].join(" ")))) return null;
  return {role: "tailored_outer", evidence: "complete_wardrobe_no_tailored_layer"};
}

module.exports = {recordFootwearEvidenceV2, copyFootwearEvidenceV2, verifiedWorkFootwearGapV2, verifiedBusinessFormalGapV2,
  explicitlyRequiredDressShoesV2, verifiedCasualOnlyFootwearV2, workTailoringGapV2, TAILORING_LIMIT};
