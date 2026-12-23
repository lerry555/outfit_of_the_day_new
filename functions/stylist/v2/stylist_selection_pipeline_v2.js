"use strict";

const {isStylistModelDeadlineV2, STYLIST_MODEL_DEADLINE_CODE_V2} = require("./stylist_model_deadline_v2");
const {indoorFormalCompromiseV2, replaceWinterFootwearV2} = require("./stylist_indoor_compromise_v2");
const {homeCompromiseV2} = require("./stylist_home_compromise_v2");
const {TAILORING_LIMIT} = require("./stylist_work_footwear_gap_v2");
const {coreGapLabelsV2}=require("./stylist_core_coverage_v2");

const {observeRetryV2} = require("./stylist_retry_observation_v2");
const {narrowPinnedEditV2} = require("./stylist_pinned_edit_v2");

const {isDeepStrictEqual} = require("node:util");

const {buildSelectionContextV2, itemMatchesEditScopeV2} = require("./stylist_selection_context_v2");

function clean(value, max = 300) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function list(value, max = 20) {
  return [...new Set((Array.isArray(value) ? value : [])
    .map((entry) => clean(String(entry), 180)).filter(Boolean))].slice(0, max);
}

function normalizeSelectionV2(raw, selectionContext) {
  const ids = list(raw?.selectedItemIds, 12);
  const reasons = new Map();
  for (const entry of Array.isArray(raw?.selectionReasons) ? raw.selectionReasons : []) {
    const itemId = clean(entry?.itemId, 180);
    const reason = clean(entry?.reason, 300);
    if (itemId && reason && ids.includes(itemId) && !reasons.has(itemId)) reasons.set(itemId, reason);
  }
  const previousReasons = selectionContext.selection?.currentOutfit?.selectionReasonsByItemId || {};
  const previousIds = selectionContext.selection?.action === "edit_outfit" ?
    selectionContext.selection.currentOutfit?.itemIds || [] : [];
  for (const id of ids) {
    if (!previousIds.includes(id)) continue;
    if (Object.hasOwn(previousReasons, id) && previousReasons[id] != null) {
      reasons.set(id, clean(previousReasons[id], 300));
    } else {
      reasons.delete(id);
    }
  }
  return {
    selectedItemIds: ids,
    selectionReasons: ids.filter((id) => reasons.has(id))
      .map((itemId) => ({itemId, reason: reasons.get(itemId)})),
    compromises: list(raw?.compromises, 8),
    missingWardrobeNeeds: list(raw?.missingWardrobeNeeds, 8),
  };
}

function validateSelectionV2(selection, selectionContext) {
  const errors = [];
  const ids = selection.selectedItemIds;
  const candidateById = new Map((selectionContext.candidateItems || []).map((item) => [item.id, item]));
  if (!ids.length) errors.push("selection_empty");
  for (const id of ids) if (!candidateById.has(id)) errors.push(`selection_unknown_item:${id}`);
  const reasonIds = selection.selectionReasons.map((entry) => entry.itemId);
  const unchangedIds = selectionContext.selection?.action === "edit_outfit" ?
    selectionContext.selection.currentOutfit?.itemIds || [] : [];
  for (const id of ids) if (!reasonIds.includes(id) && !unchangedIds.includes(id)) errors.push(`selection_reason_missing:${id}`);
  for (const id of reasonIds) if (!ids.includes(id)) errors.push(`selection_reason_detached:${id}`);

  if (selectionContext.selection?.action === "generate_outfit") {
    const candidates = [...candidateById.values()];
    const selectedItems = ids.map((id) => candidateById.get(id)).filter(Boolean);
    const slots = (item) => new Set(Array.isArray(item?.bodySlots) ? item.bodySlots : []);
    const candidateCanCover = (slot) => candidates.some((item) => {
      const itemSlots = slots(item);
      return itemSlots.has(slot) ||
        (["upper_body", "lower_body"].includes(slot) && itemSlots.has("full_body"));
    });
    const selectionCovers = (slot) => selectedItems.some((item) => {
      const itemSlots = slots(item);
      return itemSlots.has(slot) ||
        (["upper_body", "lower_body"].includes(slot) && itemSlots.has("full_body"));
    });
    for (const slot of ["upper_body", "lower_body", "feet"]) {
      if (candidateCanCover(slot) && !selectionCovers(slot)) {
        errors.push(`selection_core_coverage_missing:${slot}`);
      }
    }
  }

  if (selectionContext.selection?.action === "edit_outfit") {
    const pinned = selectionContext.selection.pinnedEdit;
    const narrowed = pinned && narrowPinnedEditV2(selectionContext.selection, ids);
    const scope = narrowed?.authorizedEditScope || selectionContext.selection.authorizedEditScope;
    if (pinned && !narrowed) errors.push("edit_pinned_role_mismatch");
    const currentIds = list(selectionContext.selection.currentOutfit?.itemIds, 12);
    if (!scope) errors.push("edit_scope_missing");
    const replaceIds = list(scope?.replaceItemIds, 12);
    const retainIds = list(scope?.retainItemIds, 12);
    const protectedIds = [...new Set([...retainIds, ...currentIds.filter((id) => !replaceIds.includes(id))])];
    for (const id of protectedIds) if (!ids.includes(id)) errors.push(`edit_retained_item_missing:${id}`);
    const addedIds = ids.filter((id) => !currentIds.includes(id));
    const requiredRemove = replaceIds.filter((id) => !retainIds.includes(id));
    if (requiredRemove.some((id) => ids.includes(id))) errors.push("edit_requested_item_not_replaced");
    if (scope?.allowRemovalOnly && addedIds.length) errors.push("edit_removal_only_added_item");
    if (!scope?.allowRemovalOnly && addedIds.length !== requiredRemove.length) {
      errors.push("edit_replacement_count_mismatch");
    }
    for (const id of addedIds) {
      if (!itemMatchesEditScopeV2(candidateById.get(id), scope, currentIds)) {
        errors.push(`edit_added_item_outside_scope:${id}`);
      }
    }
  }
  return {valid: errors.length === 0, errors: [...new Set(errors)]};
}

const ORDINARY_ACTIVITIES_V2 = new Set(["theatre", "theater", "everyday", "casual", "cafe",
  "cinema", "office", "shopping", "city_walk", "dinner"]);
const PLAIN_SWAP_RE = /^(?:(?:mozes|mohol by si|vedel by si)(?: mi)?(?: k tomu)? dat|daj(?: mi)?(?: k tomu)?|skus(?: mi)?(?: k tomu)?|vymen(?: mi)?) (?:ine|iny|inu) (?:topanky|topanku|obuv|tenisky|cizmy|mikinu|sveter|bundu|kabat|tricko|koselu|bluzku|rifle|nohavice|gate|teplaky|kratasy|suknu|saty)(?: prosim)?$/;

function canUseEquivalentSwapV2(context, selection) {
  const single = context.singleReplacement;
  const contract = context.selection;
  if (!single || (contract.requestedConstraints || []).length ||
      (contract.currentOutfit.compromises || []).length || (contract.currentOutfit.missingWardrobeNeeds || []).length ||
      selection.compromises.length || selection.missingWardrobeNeeds.length) return false;
  const message = contract.intentSummary.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (!PLAIN_SWAP_RE.test(message)) return false;
  const {activity, environment, terrain, weather, groundingRequirements} = contract.context;
  if (!ORDINARY_ACTIVITIES_V2.has(activity?.id) || Object.values(terrain || {}).some(Boolean)) return false;
  const byId = new Map(contract.candidateItems.map((item) => [item.id, item]));
  const before = byId.get(single.targetId);
  const nextId = selection.selectedItemIds.find((id) => !contract.currentOutfit.itemIds.includes(id));
  const after = byId.get(nextId);
  if (!before?.canonicalType || !after?.canonicalType ||
      !before.layerPosition || before.layerPosition !== after.layerPosition ||
      before.canonicalType !== after.canonicalType ||
      ![before.warmth, after.warmth, before.formality, after.formality].every((v) =>
        Number.isFinite(v) && v > 0) ||
      before.warmth !== after.warmth || before.formality !== after.formality ||
      typeof before.safety?.hikingTechnical !== "boolean" ||
      typeof after.safety?.hikingTechnical !== "boolean" ||
      !isDeepStrictEqual(before.safety, after.safety) ||
      context.diagnostics.some((entry) => [single.targetId, nextId].includes(entry.itemId))) return false;
  const sameSet = (key) => JSON.stringify([...(before[key] || [])].sort()) ===
    JSON.stringify([...(after[key] || [])].sort());
  if (!before.primaryColor || before.primaryColor !== after.primaryColor ||
      (before.secondaryColor || null) !== (after.secondaryColor || null) ||
      !["bodySlots", "outfitFunctions", "occasionFit", "seasons", "colors", "accentColors"].every(sameSet)) {
    return false;
  }
  const shown = new Set(context.visualEvidence.map((entry) => entry.id));
  if (!shown.has(single.targetId) || !shown.has(nextId)) return false;
  const visual = context.candidateItems.find((item) => item.id === single.targetId);
  const replacementVisual = context.candidateItems.find((item) => item.id === nextId);
  const tags = (item, key) => Array.isArray(item?.[key]) ?
    [...new Set(item[key].map((x) => clean(x, 100).toLowerCase()).filter(Boolean))].sort() : null;
  const styles = tags(visual, "styles");
  const patterns = tags(visual, "patterns");
  const fit = clean(visual?.fit, 60).toLowerCase();
  if (!styles?.length || !isDeepStrictEqual(styles, tags(replacementVisual, "styles")) ||
      !patterns || !isDeepStrictEqual(patterns, tags(replacementVisual, "patterns")) ||
      !fit || fit !== clean(replacementVisual?.fit, 60).toLowerCase()) return false;
  // Missing weather is not benign when the recommendation depends on it. Do
  // not skip review in cold, heat, precipitation, wind, or technical conditions.
  const w = weather?.snapshot;
  if (!w) return environment === "indoor" && !groundingRequirements?.weatherRequired;
  return Number.isFinite(w.minTempC) && w.minTempC >= 8 &&
    Number.isFinite(w.maxTempC) && w.maxTempC <= 28 &&
    Number.isFinite(w.maxWindKph) && w.maxWindKph < 30 &&
    Number.isFinite(w.precipitationProbabilityMax) && w.precipitationProbabilityMax < 40 &&
    w.willRain === false && w.willSnow === false && w.isWindy === false;
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

// A safe, locally assembled compromise is already available in this branch.
// Don't let a model call plus a transport replay consume most of the turn.
async function withCompromiseDeadlineV2(run, timeoutMs) {
  const controller = new AbortController();
  const timeoutError = Object.assign(new Error(STYLIST_MODEL_DEADLINE_CODE_V2), {
    code: STYLIST_MODEL_DEADLINE_CODE_V2, deadlineLimit: "compromise_ready",
  });
  let timer;
  const clock = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(timeoutError); reject(timeoutError); }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), clock]);
  } finally {
    clearTimeout(timer);
  }
}

function createStylistSelectionPipelineV2({selector, judge, logger = console,
  visualEvidenceLimit, compromiseFirstMs = 22_000, compromiseRepairMs = 13_000,
  compromiseReviewMs = 20_000} = {}) {
  if (!selector || typeof selector.select !== "function") throw new TypeError("selector_required");
  if (!judge || typeof judge.judge !== "function") throw new TypeError("quality_judge_required");
  return Object.freeze({
    async resolve(input) {
      const context = buildSelectionContextV2({...input, logger, visualEvidenceLimit});
      const edit=context.selection.authorizedEditScope;
      const currentIds=context.selection.currentOutfit.itemIds;
      if(context.selection.action==="edit_outfit" && edit && edit.allowRemovalOnly!==true &&
          edit.replaceItemIds?.some(id=>currentIds.includes(id) && !edit.retainItemIds?.includes(id)) &&
          !context.candidateItems.some(item=>!currentIds.includes(item.id))) {
        return {selection:deepFreeze({selectedItemIds:[],selectionReasons:[],compromises:[],missingWardrobeNeeds:[],noReplacementAvailable:true}),context};
      }
      const explicitCoreGap=Boolean(context.selection.verifiedCoreGaps?.length);
      const explicitDressGap = context.selection.verifiedWardrobeGap?.presentation === "noncompliant_alternative";
      const partialGap=explicitCoreGap||explicitDressGap;
      const partialUnavailable = (reason) => {
        logger?.info?.("STYLIST_V2_VERIFIED_GAP_ONLY", {reason,coreGap:explicitCoreGap});
        return {selection:deepFreeze({selectedItemIds:[],selectionReasons:[],compromises:[],missingWardrobeNeeds:[],
          qualityReviewUnresolved:true,qualityReviewUnavailable:true}),context};
      };
      if (explicitCoreGap) {
        const candidateSlots=new Set(context.candidateItems.flatMap(item=>item.bodySlots||[]));
        if(candidateSlots.has("full_body")) {candidateSlots.add("upper_body");candidateSlots.add("lower_body");}
        const available=["upper_body","lower_body","feet"].filter(slot=>candidateSlots.has(slot));
        // One isolated body role is not a combination. No paid selector or Judge
        // is needed to tell the user which verified essential roles are absent.
        if(available.length<2)return partialUnavailable("not_enough_core_roles");
      }
      const policy = explicitCoreGap ? null : indoorFormalCompromiseV2(context);
      const local = explicitCoreGap ? null : policy?.fallback || homeCompromiseV2(context, input.request);
      const localKind = policy?.fallback ? "formal_footwear" : "home";
      const fallbackSelection = local && normalizeSelectionV2(local, context);
      const hasFallback = fallbackSelection && validateSelectionV2(fallbackSelection, context).valid;
      const fallback = (reason) => {
        logger?.info?.("STYLIST_V2_INDOOR_COMPROMISE", {reason, localKind});
        return {selection: deepFreeze({...fallbackSelection, localCompromise: true, localKind}), context};
      };
      const transient = (error) => isStylistModelDeadlineV2(error) ||
        error?.code === "simple_agent_provider_failed" || error?.code === "stylist_quality_review_invalid";
      const review = (selection, options = {}) => hasFallback ?
        withCompromiseDeadlineV2((signal) => judge.judge(context, selection, {...options, signal}), compromiseReviewMs) :
        judge.judge(context, selection, options);
      let retryUsed = false;
      const pinned = context.selection.pinnedEdit;
      const choose = async (options) => {
        const raw = hasFallback ?
          await withCompromiseDeadlineV2((signal) => selector.select(context, {...options, signal}),
            options.attempt === 1 ? compromiseFirstMs : compromiseRepairMs) :
          await selector.select(context, options);
        if (pinned && raw?.decision === "reject_all") {
          const contract = context.selection;
          const activity = contract.context.activity?.id;
          const normalize = (text) => clean(text, 800).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
          const purpose = normalize(contract.originalIntentSummary || contract.context.activity?.label);
          const ordinary = ORDINARY_ACTIVITIES_V2.has(activity) || ["outing", "walk", "errands", "daily", "walking", "urban_walk"].includes(activity) ||
            /\b(?:mestsk\w*|prechadzk\w* po meste|city walk)\b/.test(purpose);
          const terrain = contract.context.terrain || {};
          const surfaceSuitable = !terrain.surface || ["paved", "street", "asphalt", "indoor"].includes(terrain.surface);
          const walkingTrouser = new Set(["pants", "trousers", "jeans", "chinos", "chino_pants", "denim_jeans"]);
          const sameRole = (before, after) => before.canonicalType === after.canonicalType ||
            (before.bodySlots.includes("lower_body") && after.bodySlots.includes("lower_body") &&
              walkingTrouser.has(before.canonicalType) && walkingTrouser.has(after.canonicalType));
          const terrainSuitable = surfaceSuitable && (!terrain.difficulty || terrain.difficulty === "easy") &&
            (!terrain.condition || terrain.condition === "dry");
          if ((ordinary || terrain.surface === "paved") && terrainSuitable) {
            const byId = new Map(context.candidateItems.map((item) => [item.id, item]));
            const candidates = pinned.groups.flatMap(({replaceItemIds, candidateIds}) => replaceItemIds.flatMap((id) => {
              const before = byId.get(id);
              if (!before?.bodySlots?.some((slot) => ["upper_body", "lower_body"].includes(slot))) return [];
              return candidateIds.map((candidateId) => ({id, before, after: byId.get(candidateId)}))
                .filter(({before, after}) => after && sameRole(before, after) &&
                  (before.bodySlots.includes("lower_body") || before.layerPosition === after.layerPosition));
            }));
            // The alternate still has to pass the same safety and quality checks.
            const priority = ({before}) => before.bodySlots.includes("lower_body") ? 0 : 1;
            const alternate = candidates.sort((a, b) => priority(a) - priority(b))[options.attempt - 1];
            if (alternate) return {...normalizeSelectionV2({
              selectedItemIds: contract.currentOutfit.itemIds.map((id) => id === alternate.id ? alternate.after.id : id),
              selectionReasons: [{itemId: alternate.after.id, reason: "Nahrádza pôvodný kúsok v rovnakej časti outfitu."}],
            }, context), pinnedFallback: true};
          }
          logger?.info?.("STYLIST_V2_PIN_NO_REVIEWABLE_ALTERNATE", {ordinary, terrainSuitable,
            activityKnown: Boolean(activity), replaceableGroups: pinned.groups.length});
          throw Object.assign(new Error("pin_declined"), {code: "pin_declined"});
        }
        const normalized = normalizeSelectionV2(raw, context);
        if (explicitCoreGap) {
          const labels=coreGapLabelsV2(context.selection.verifiedCoreGaps);
          normalized.compromises=list(["Nie je to kompletný outfit, chýbajú základné kúsky: "+labels.join(", ")+".",...normalized.compromises],8);
          normalized.missingWardrobeNeeds=list([...labels,...normalized.missingWardrobeNeeds],8);
        }
        if (context.selection.verifiedWardrobeGap?.presentation === "noncompliant_alternative" && context.selection.verifiedWardrobeGap.role === "feet") {
          normalized.compromises = list(["Dress code business formal nie je splnený: v šatníku chýba spoločenská obuv.", ...normalized.compromises], 8);
          normalized.missingWardrobeNeeds = list(["Spoločenské poltopánky", ...normalized.missingWardrobeNeeds], 8);
        }
        if (context.selection.verifiedTailoringGap) {
          normalized.compromises = list([TAILORING_LIMIT, ...normalized.compromises], 8);
          normalized.missingWardrobeNeeds = list(["Spoločenské sako", ...normalized.missingWardrobeNeeds], 8);
        }
        return replaceWinterFootwearV2(normalized, context, policy);
      };
      let selection;
      try {
        selection = await choose({attempt: 1});
      } catch (error) {
        if (hasFallback && transient(error)) return fallback("initial_selection_unavailable");
        if (partialGap && transient(error)) return partialUnavailable("initial_selection_unavailable");
        throw error;
      }
      let validation = validateSelectionV2(selection, context);
      let observation;
      if (!validation.valid) {
        logger?.warn?.("STYLIST_V2_SELECTOR_VALIDATION_REJECTED", {attempt: 1, action: context.selection.action,
          codes: [...new Set(validation.errors.map((code) => code.split(":")[0]))]});
        retryUsed = true;
        const feedback = {source: "deterministic_contract", problems: validation.errors};
        observation = observeRetryV2(logger, selection, feedback);
        try {
          selection = await choose({attempt: 2, feedback});
        } catch (error) {
          observation.failed();
          if (hasFallback && transient(error)) return fallback("selection_repair_unavailable");
          if (partialGap && transient(error)) return partialUnavailable("selection_repair_unavailable");
          throw error;
        }
        observation.selected(selection);
        validation = validateSelectionV2(selection, context);
        if (!validation.valid) {
          observation.discarded(false);
          logger?.warn?.("STYLIST_V2_SELECTOR_VALIDATION_REJECTED", {attempt: 2, action: context.selection.action,
            codes: [...new Set(validation.errors.map((code) => code.split(":")[0]))]});
          if (hasFallback) return fallback("no_valid_selection");
          if (partialGap) return partialUnavailable("no_valid_selection");
          const error = new Error("selector_validation_failed");
          error.code = "selector_validation_failed";
          error.validationErrors = validation.errors;
          throw error;
        }
      }

      let judgment = {verdict: "pass", problems: [], retryGuidance: null};
      let qualityReviewUnavailable = false;
      const equivalentSwap = !retryUsed && canUseEquivalentSwapV2(context, selection);
      try {
        if (!equivalentSwap) judgment = await review(selection, retryUsed ? {skipJudgeQa: true} : undefined);
        observation?.reviewed(judgment);
      } catch (error) {
        observation?.failed();
        if (hasFallback && transient(error)) return fallback("review_unavailable");
        if (partialGap && transient(error)) return partialUnavailable("review_unavailable");
        if (isStylistModelDeadlineV2(error)) throw error;
        if (pinned && error?.code === "simple_agent_provider_failed" && error.providerStatus === 429) throw error;
        if (pinned) throw Object.assign(new Error("pin_review_unavailable"), {code: "pin_review_unavailable"});
        qualityReviewUnavailable = true;
        // A structurally valid selector result is only an unreviewed fallback if the
        // independent quality service is unavailable.
        logger?.warn?.("STYLIST_V2_JUDGE_FALLBACK", {code: "judge_unavailable"});
      }
      let repairApproved = false;
      if (judgment?.verdict === "retry" && !retryUsed) {
        retryUsed = true;
        try {
          const feedback = {
            source: "quality_judge",
            problems: list(judgment.problems, 10),
            guidance: clean(judgment.retryGuidance, 600) || null,
            previousProposal: {
              selectedItemIds: selection.selectedItemIds,
              selectionReasons: selection.selectionReasons,
              compromises: selection.compromises,
            },
          };
          observation = observeRetryV2(logger, selection, feedback);
          const retried = await choose({attempt: 2, feedback});
          observation.selected(retried);
          const retriedValidation = validateSelectionV2(retried, context);
          if (retriedValidation.valid && !isDeepStrictEqual(retried, selection)) {
            // A structural pass does not imply the material problem that prompted
            // the retry was fixed. Independently recheck before replacing it.
            let repairedJudgment;
            try {
              repairedJudgment = await review(retried, {forceFull: true});
            } catch (error) {
              qualityReviewUnavailable = true;
              throw error;
            }
            observation.reviewed(repairedJudgment);
            if (repairedJudgment?.verdict === "pass") {
              selection = retried;
              repairApproved = true;
            }
          } else {
            observation.discarded(retriedValidation.valid);
          }
        } catch (error) {
          observation?.failed();
          if (hasFallback && transient(error)) return fallback("review_repair_unavailable");
          if (partialGap && transient(error)) return partialUnavailable("review_repair_unavailable");
          if (isStylistModelDeadlineV2(error)) throw error;
          logger?.warn?.("STYLIST_V2_SELECTOR_RETRY_FALLBACK", {code: "retry_unavailable"});
        }
      }
      if (qualityReviewUnavailable) {
        selection = {...selection, qualityReviewUnresolved: true, qualityReviewUnavailable: true,
          ...(judgment?.verdict === "retry" ? {qualityReviewRejected: true} : {})};
      } else if (judgment?.verdict === "retry" && !repairApproved) {
        selection = {...selection, qualityReviewUnresolved: true};
      }
      logger?.info?.("STYLIST_V2_SELECTION_FROZEN", {
        action: context.selection.action,
        selectedCount: selection.selectedItemIds.length,
        selectorCalls: retryUsed ? 2 : 1,
        retryUsed,
        repairApproved,
        judgeVerdict: equivalentSwap ? "equivalence_checked" : qualityReviewUnavailable ? "unavailable" :
          judgment?.verdict === "retry" ? "retry" : "pass",
        integrityDiagnosticCount: context.diagnostics.length,
      });
      return {selection: deepFreeze(selection), context};
    },
  });
}

module.exports = {
  createStylistSelectionPipelineV2,
  canUseEquivalentSwapV2,
  normalizeSelectionV2,
  validateSelectionV2,
};
