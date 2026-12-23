"use strict";

const {compactContextForModelV2, compactWardrobeForModelV2} =
  require("./openai_stylist_model_port_v2");
const {projectWardrobeForStylistV2} = require("./wardrobe_integrity_projection_v2");
const {rankForGroundV2, avoidInsulatedFootwearInWarmConditionsV2} = require("./stylist_ground_evidence_v2");
const {verifiedWorkFootwearGapV2, verifiedBusinessFormalGapV2, workTailoringGapV2} = require("./stylist_work_footwear_gap_v2");

const {verifiedCoreCoverageV2}=require("./stylist_core_coverage_v2");
const DEFAULT_VISUAL_EVIDENCE_LIMIT = 24;

function clean(value, max = 1200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function list(value, max = 20) {
  return [...new Set((Array.isArray(value) ? value : [])
    .map((entry) => clean(String(entry), 180)).filter(Boolean))].slice(0, max);
}

function imageUrlV2(item) {
  if (item && Object.hasOwn(item, "catalogEvidenceUrl")) return item.catalogEvidenceUrl || null;
  if (item?.storagePath?.startsWith("wardrobe/")) return null;
  for (const field of ["productImageUrl", "cutoutImageUrl", "cleanImageUrl", "imageUrl"]) {
    const value = clean(item?.[field], 3000);
    if (value) return value;
  }
  return null;
}

function structuralBucketV2(item) {
  const slots = list(item?.bodySlots, 8);
  if (slots.includes("feet")) return "feet";
  if (slots.includes("full_body")) return "full_body";
  if (slots.includes("lower_body")) return "lower_body";
  if (slots.includes("upper_body")) return `upper_body:${clean(item?.layerPosition, 40) || "unknown"}`;
  if (slots.length) return slots[0];
  return `family:${clean(item?.canonicalFamily, 60) || "unknown"}`;
}

function itemMatchesEditScopeV2(item, editScope, currentIds) {
  if (!item || typeof item !== "object") return false;
  if (!editScope) return true;
  if (currentIds.includes(item.id)) return true;
  if (editScope.allowRemovalOnly === true) return false;
  const slots = list(editScope.allowedSlots, 8);
  const categories = list(editScope.allowedCategories, 8).map((entry) => entry.toLowerCase());
  const slotMatch = !slots.length || list(item.bodySlots, 8).some((slot) => slots.includes(slot));
  const categoryValues = [item.category, item.subCategory, item.mainGroup,
    item.canonicalType, item.canonicalFamily].map((entry) => clean(entry, 100).toLowerCase()).filter(Boolean);
  const categoryMatch = !categories.length || categories.some((entry) => categoryValues.includes(entry));
  return slotMatch && categoryMatch;
}

function balancedVisualEvidenceV2(items, priorityIds, limit = DEFAULT_VISUAL_EVIDENCE_LIMIT) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const selected = [];
  const seen = new Set();
  const add = (item) => {
    if (!item || seen.has(item.id) || !imageUrlV2(item) || selected.length >= limit) return;
    seen.add(item.id);
    selected.push({id: item.id, imageUrl: imageUrlV2(item)});
  };
  for (const id of list(priorityIds, 20)) add(byId.get(id));

  const buckets = new Map();
  for (const item of items) {
    const key = structuralBucketV2(item);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  let index = 0;
  while (selected.length < limit) {
    let added = false;
    for (const bucket of buckets.values()) {
      if (index < bucket.length) {
        const before = selected.length;
        add(bucket[index]);
        if (selected.length > before) added = true;
      }
      if (selected.length >= limit) break;
    }
    if (!added && [...buckets.values()].every((bucket) => index >= bucket.length - 1)) break;
    index += 1;
  }
  return selected;
}


// A complete, ordinary first message about relaxing at home. No free-text
// tail is allowed: requests with another destination, conditions or dress code
// continue through the conversational planner.
function routineHomeOutfitV2(value) {
  const text = clean(value, 1200).normalize("NFD").replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase().replace(/[^a-z0-9 ]/gu, " ").replace(/\s+/gu, " ").trim();
  const compact = /^(?:(?:daj|navrhni|vyber|vymysli) mi (?:pohodlny |bezny |jednoduchy )?(?:outfit|oblecenie)|co si mam (?:dat|obliect))(?: (?:na film|na filmovy vecer|na oddych|na odpocinok|na relax))?(?: (?:iba |len )?doma| budem (?:iba|len|cely vecer|cely den) doma)$/u.test(text);
  if (compact) return true;
  return /^(?:dnes (?:(?:vecer|popoludni|rano) )?)?budem doma(?: (?:pozerat (?:film|serial|televiziu)|citat(?: knihu)?|oddychovat|relaxovat))? (?:(?:daj|navrhni|vyber|vymysli|vyskladaj|zostav) mi (?:pohodlny |bezny |jednoduchy )?(?:outfit|oblecenie)(?: z (?:mojho )?satnika)?|co si mam (?:dat|obliect))$/u.test(text);
}

function explicitlyHomeOnlyV2(value) {
  const text = clean(value, 1200).normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (/\b(?:zajtra|pozajtra|tomorrow|hiking|tura|turu|turistik\w*|divadl\w*|theatre|theater|svadb\w*|wedding|cesta do|na cestu)\b/u.test(text)) return false;
  const home = /\b(?:doma|do domu|vnutri|dovnutra|indoors|at home|stay home)\b/u.test(text);
  const only = /\b(?:(?:vobec )?nejdem von|nikam nejdem|nejdem nikam|len (?:doma|vnutri|dovnutra)|iba (?:doma|vnutri|dovnutra)|budem (?:cely den|cely vecer) doma|not going (?:out|outside)|indoors only|only indoors)\b/u.test(text);
  return home && (only || routineHomeOutfitV2(value));
}

function isKnownIndoorFootwearV2(item) {
  const name = clean(item?.name, 180).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const type = clean(item?.canonicalType, 100).toLowerCase();
  return /(?:^|_)(?:slippers?|house_shoes|indoor_shoes)(?:_|$)/.test(type) ||
    /\b(?:papuce|papucky|domace papuce|prezuvky|slippers)\b/u.test(name);
}

function shouldLeaveOutdoorShoesOutV2({action, request, session}) {
  if (action !== "generate_outfit" || !explicitlyHomeOnlyV2(request?.latestUserInput) ||
      session?.context?.groundingRequirements?.weatherRequired === true ||
      session?.context?.environment === "outdoor" || session?.context?.environment === "mixed") return false;
  const message = clean(request?.latestUserInput, 1200).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return !/\b(?:topank\w*|obuv|tenisk\w*|cizm\w*|papuc\w*|shoes|slippers|footwear)\b/u.test(message);
}

function buildSelectionContextV2({action, intentSummary, requestedConstraints, request,
  session, toolResults, wardrobeItems, coreProofWardrobeItems = null, userStylePreferences = null, logger = console,
  visualEvidenceLimit, singleReplacementOnly = false} = {}) {
  if (!["generate_outfit", "edit_outfit"].includes(action)) {
    throw new TypeError("selection_context_action_invalid");
  }
  const projection = projectWardrobeForStylistV2(wardrobeItems, {logger});
  const currentIds = list(session?.currentOutfit?.itemIds, 12);
  const editScope = action === "edit_outfit" ? toolResults?.authorizedEditScope || null : null;
  const homeOnly = shouldLeaveOutdoorShoesOutV2({action, request, session});
  const eligibleUnranked = projection.items.filter((item) => item?.id &&
    itemMatchesEditScopeV2(item, editScope, currentIds) &&
    (!homeOnly || !list(item.bodySlots, 8).includes("feet") || isKnownIndoorFootwearV2(item)));
  const eligible = rankForGroundV2(avoidInsulatedFootwearInWarmConditionsV2(eligibleUnranked, {
    action, context: session.context, request, intentSummary, requestedConstraints,
  }), session.context, action);
  const replaceIds = list(editScope?.replaceItemIds, 12);
  const retainedIds = currentIds.filter((id) => !replaceIds.includes(id));
  const replacementIds = eligible.filter((item) => !currentIds.includes(item.id)).map((item) => item.id);
  const hasCompleteRetainedReasons = retainedIds.every((id) =>
    eligible.some((item) => item.id === id) &&
    clean(session?.currentOutfit?.selectionReasonsByItemId?.[id], 300));
  const singleReplacement = singleReplacementOnly && editScope?.allowRemovalOnly === false &&
    replaceIds.length === 1 && currentIds.includes(replaceIds[0]) &&
    !list(editScope.retainItemIds, 12).includes(replaceIds[0]) &&
    hasCompleteRetainedReasons && replacementIds.length > 0 && replacementIds.length <= 100 ?
    {targetId: replaceIds[0], candidateIds: replacementIds} : null;
  const candidateMetadata = compactWardrobeForModelV2(eligible);
  const coreCoverage=action==="generate_outfit"?verifiedCoreCoverageV2(coreProofWardrobeItems || wardrobeItems,{optionalFeet:homeOnly,candidates:candidateMetadata}):null;
  const verifiedCoreGaps=coreCoverage?.missing?.length?coreCoverage.missing:null;
  const gapInput = {action, context: session.context, request, requestedConstraints, wardrobeItems, candidates: candidateMetadata};
  const verifiedWardrobeGap = verifiedBusinessFormalGapV2(gapInput) || verifiedWorkFootwearGapV2(gapInput);
  const verifiedTailoringGap = workTailoringGapV2({wardrobeItems, footwearGap: verifiedWardrobeGap,
    request, requestedConstraints});
  const budget = Number.isSafeInteger(visualEvidenceLimit) ? visualEvidenceLimit : DEFAULT_VISUAL_EVIDENCE_LIMIT;
  const pinned = toolResults?.pinnedEdit;
  const eligibleById = new Map(eligible.map((item) => [item.id, item]));
  const pinnedAlternatives = pinned?.groups?.map(({candidateIds}) =>
    candidateIds.filter((id) => imageUrlV2(eligibleById.get(id)))) || [];
  const firstLook = [0, 1].flatMap((i) => pinnedAlternatives.map((ids) => ids[i]).filter(Boolean));
  const latest = String(request?.latestUserInput || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const useReferences = request?.referencedWardrobeItemIds?.length ||
    /\b(?:tento|tato|tieto|tymto|tomuto|k nim|k nemu|k nej|k tomu|prilozen\w*)\b/u.test(latest);
  const referenceItemIds = useReferences ? list(request.referenceItems?.map(({id}) => id), 6) : [];
  const visualEvidence = balancedVisualEvidenceV2(
    eligible,
    [...currentIds, ...referenceItemIds, ...firstLook, ...list(editScope?.replaceItemIds, 12)],
    pinned ? Math.min(budget, Math.max(12, currentIds.length + pinnedAlternatives.length)) : budget,
  );
  return {
    selection: {
      action,
      ...(verifiedCoreGaps ? {verifiedCoreGaps} : {}),
      ...(verifiedWardrobeGap ? {verifiedWardrobeGap} : {}),
      ...(verifiedTailoringGap ? {verifiedTailoringGap} : {}),
      ...(homeOnly ? {explicitIndoorOnly: true} : {}),
      ...(referenceItemIds.length ? {referenceItemIds} : {}),
      intentSummary: clean(intentSummary, 800) || clean(request?.latestUserInput, 800),
      ...(action === "edit_outfit" && session.currentOutfit.intentSummary ?
        {originalIntentSummary: session.currentOutfit.intentSummary} : {}),
      ...(toolResults?.pinnedEdit ? {pinnedEdit: toolResults.pinnedEdit} : {}),
      requestedConstraints: list([
        ...(action === "edit_outfit" ? list(session?.currentOutfit?.requestedConstraints, 16) : []),
        ...list(requestedConstraints, 16),
      ], 16),
      userStylePreferences: userStylePreferences && typeof userStylePreferences === "object" ?
        userStylePreferences : null,
      context: compactContextForModelV2(session?.context),
      currentOutfit: {
        itemIds: currentIds,
        ...(singleReplacement ? {
          compromises: list(session?.currentOutfit?.compromises, 8),
          missingWardrobeNeeds: list(session?.currentOutfit?.missingWardrobeNeeds, 8),
        } : {}),
        selectionReasonsByItemId: session?.currentOutfit?.selectionReasonsByItemId || {},
      },
      authorizedEditScope: editScope,
      candidateItems: candidateMetadata,
    },
    candidateItems: eligible,
    singleReplacement,
    visualEvidence,
    diagnostics: projection.diagnostics,
  };
}

module.exports = {
  DEFAULT_VISUAL_EVIDENCE_LIMIT,
  explicitlyHomeOnlyV2,
  isKnownIndoorFootwearV2,
  routineHomeOutfitV2,
  balancedVisualEvidenceV2,
  buildSelectionContextV2,
  imageUrlV2,
  itemMatchesEditScopeV2,
  structuralBucketV2,
};
