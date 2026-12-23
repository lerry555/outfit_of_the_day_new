"use strict";

const {pinnedRolesMatchV2} = require("./stylist_pinned_edit_v2");

const {matchesWeatherWindowV2} = require("./open_meteo_ports_v2");

const {isDeepStrictEqual} = require("node:util");
const {validateTurnResultContractV2} = require("./stylist_turn_contract_v2");

const EDIT_SCOPE_KEYS = new Set([
  "replaceItemIds", "retainItemIds", "allowedSlots", "allowedCategories", "allowRemovalOnly",
]);

class SafetyCriticalTurnError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "SafetyCriticalTurnError";
    this.code = "SAFETY_CRITICAL";
    this.disposition = details.canClarify ? "clarify" : "stop";
    this.details = details;
  }
}

class RepairableStructuralTurnError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "RepairableStructuralTurnError";
    this.code = "REPAIRABLE_STRUCTURAL";
    this.maxFutureCorrectionAttempts = 1;
    this.details = details;
  }
}

function sameMembers(left, right) {
  return left.length === right.length && left.every((value) => right.includes(value));
}

function validateWeatherAuthority(state) {
  const {date, timeWindow, weather, groundingRequirements} = state.context;
  if (!groundingRequirements.weatherRequired) return;
  const locationField = groundingRequirements.weatherLocationField;
  const authoritativeLocation = state.context[locationField];
  if (!authoritativeLocation) {
    throw new SafetyCriticalTurnError("generation requires its authoritative event location", {
      canClarify: true,
      field: locationField,
    });
  }
  if (!weather || weather.locationProviderId !== authoritativeLocation.providerId ||
      weather.dateKey !== date?.dateKey || !matchesWeatherWindowV2(weather, timeWindow)) {
    throw new SafetyCriticalTurnError("weather provenance does not match authoritative location/date/time", {
      canClarify: true,
      field: "weather",
    });
  }
}

function requiresHikingTechnicalFootwearV2(state) {
  const {terrain, activity} = state.context;
  return ["hiking", "foraging", "outdoor_terrain", "sledding"].includes(activity?.id) &&
    (["steep", "technical"].includes(terrain.difficulty) ||
    ["wet", "muddy", "snow", "ice"].includes(terrain.condition) || terrain.surface === "rock");
}

function isHikingTechnicalFootwearV2(item) {
  return item.category === "footwear" && item.safety?.hikingTechnical === true;
}

function validateSafetyCriticalFootwear(state, resultingIds, wardrobeItems) {
  if (!requiresHikingTechnicalFootwearV2(state)) return;
  const selected = wardrobeItems.filter((item) => resultingIds.includes(item.id));
  if (!selected.some(isHikingTechnicalFootwearV2)) {
    throw new SafetyCriticalTurnError("unsafe footwear violates the terrain hard constraint", {
      canClarify: false,
      field: "footwear",
    });
  }
}

function validateAuthoritativeTurnV2({rawResult, previousState, proposedState, wardrobeItems = [],
  authorizedEditScope = null, preserveOutfitContext = false, pinnedEdit = null}) {
  let result;
  try {
    result = validateTurnResultContractV2(rawResult, previousState);
  } catch (error) {
    throw new RepairableStructuralTurnError(error.message, {cause: error});
  }

  const resultingIds = result.resultingOutfit?.itemIds || previousState.currentOutfit.itemIds;
  if (result.display.kind === "outfit" &&
      !result.display.itemIds.every((itemId) => resultingIds.includes(itemId))) {
    throw new RepairableStructuralTurnError("display IDs diverge from the authoritative resulting outfit");
  }
  if (result.display.kind === "items") {
    const allowedDisplayIds = result.action === "show_items" ?
      wardrobeItems.map((item) => item.id) : resultingIds;
    if (!result.display.itemIds.every((itemId) => allowedDisplayIds.includes(itemId))) {
      throw new RepairableStructuralTurnError("item cards diverge from the authoritative result scope");
    }
  }
  if (result.display.kind === "outfit" && !sameMembers(result.display.itemIds, resultingIds)) {
    throw new RepairableStructuralTurnError("outfit cards must exactly match authoritative outfit IDs");
  }

  if (["generate_outfit", "edit_outfit"].includes(result.action)) {
    const knownIds = new Set(wardrobeItems.map((item) => item.id));
    if (resultingIds.some((itemId) => !knownIds.has(itemId))) {
      throw new SafetyCriticalTurnError("outfit references an item not supplied to the final model call");
    }
    validateWeatherAuthority(proposedState);
    validateSafetyCriticalFootwear(proposedState, resultingIds, wardrobeItems);
    // A new outfit is reviewed against its new scenario, even when items overlap.
    // Only an edit must preserve the rationale of untouched pieces.
    if (result.action === "edit_outfit") for (const itemId of previousState.currentOutfit.itemIds.filter((id) => resultingIds.includes(id))) {
      const oldReason = previousState.currentOutfit.selectionReasonsByItemId[itemId];
      const newReason = result.resultingOutfit.selectionReasonsByItemId[itemId];
      if (oldReason !== newReason) {
        throw new SafetyCriticalTurnError("retained item selection reason cannot be rewritten");
      }
    }
  }

  if (result.action === "edit_outfit") {
    if (preserveOutfitContext) {
      for (const field of ["activity", "environment", "date", "timeWindow", "destination",
        "eventLocation", "terrain", "weather", "groundingRequirements"]) {
        if (!isDeepStrictEqual(previousState.context[field], proposedState.context[field])) {
          throw new SafetyCriticalTurnError("wardrobe edit changed the original scenario", {field: "scenario"});
        }
      }
      for (const field of ["intentSummary", "requestedConstraints"]) {
        if (previousState.currentOutfit[field] != null &&
            !isDeepStrictEqual(previousState.currentOutfit[field], result.resultingOutfit[field])) {
          throw new SafetyCriticalTurnError("wardrobe edit changed the original intent");
        }
      }
    }
    if (pinnedEdit && !pinnedRolesMatchV2(pinnedEdit, resultingIds)) {
      throw new SafetyCriticalTurnError("edit changed the pinned ID or replacement roles");
    }
    const scope = result.editScope;
    for (const key of Object.keys(scope)) {
      if (!EDIT_SCOPE_KEYS.has(key)) {
        throw new RepairableStructuralTurnError(`edit scope contains unsupported field ${key}`);
      }
    }
    if (!authorizedEditScope || !isDeepStrictEqual(scope, authorizedEditScope)) {
      throw new SafetyCriticalTurnError("final edit scope differs from the pre-retrieval authorized scope");
    }
    const previousIds = previousState.currentOutfit.itemIds;
    const replaceIds = new Set(scope.replaceItemIds);
    const retainedIds = new Set(scope.retainItemIds || []);
    if (replaceIds.size !== scope.replaceItemIds.length ||
        [...replaceIds].some((itemId) => !previousIds.includes(itemId)) ||
        [...retainedIds].some((itemId) => !previousIds.includes(itemId))) {
      throw new RepairableStructuralTurnError("edit scope does not identify exact previous items");
    }
    const preserved = previousIds.filter((itemId) => !replaceIds.has(itemId) || retainedIds.has(itemId));
    if (!preserved.every((itemId) => resultingIds.includes(itemId))) {
      throw new SafetyCriticalTurnError("edit changed an item outside the requested scope");
    }
    const requiredRemovedIds = [...replaceIds].filter((itemId) => !retainedIds.has(itemId));
    if (requiredRemovedIds.some((itemId) => resultingIds.includes(itemId))) {
      throw new SafetyCriticalTurnError("a replaced item was retained without explicit permission");
    }
    const addedIds = resultingIds.filter((itemId) => !previousIds.includes(itemId));
    if (scope.allowRemovalOnly === true) {
      if (addedIds.length > requiredRemovedIds.length) {
        throw new SafetyCriticalTurnError("edit added more items than its requested replacement scope");
      }
    } else if (addedIds.length !== requiredRemovedIds.length) {
      throw new SafetyCriticalTurnError("edit must replace each removed item exactly once");
    }
    const allowedSlots = scope.allowedSlots || [];
    const allowedCategories = scope.allowedCategories || [];
    if (addedIds.length && !allowedSlots.length && !allowedCategories.length) {
      throw new RepairableStructuralTurnError("edit additions require an allowed slot or category");
    }
    for (const itemId of addedIds) {
      const item = wardrobeItems.find((candidate) => candidate.id === itemId);
      const slotAllowed = allowedSlots.length && item?.bodySlots?.some((slot) => allowedSlots.includes(slot));
      const categoryAllowed = allowedCategories.length && allowedCategories.includes(item?.category);
      if (!slotAllowed && !categoryAllowed) {
        throw new SafetyCriticalTurnError("edit added an item outside the requested slot/category");
      }
    }
  }

  if (result.action === "shop") {
    const expected = proposedState.shopping.hardConstraints;
    const applied = result.shoppingResult.appliedHardConstraints || [];
    if (!sameMembers(expected, applied)) {
      throw new SafetyCriticalTurnError("shopping silently relaxed a hard constraint");
    }
  }
  return result;
}

const VALIDATOR_BOUNDARIES_V2 = Object.freeze({
  safetyCritical: "reject mutation and either clarify or stop",
  repairableStructural: "allow at most one constrained correction in a future model runtime",
  cosmetic: "normalize locally without a model call",
  subjectiveQuality: "outside deterministic validation; evaluate with model-quality fixtures",
});

module.exports = {
  RepairableStructuralTurnError,
  SafetyCriticalTurnError,
  VALIDATOR_BOUNDARIES_V2,
  isHikingTechnicalFootwearV2,
  requiresHikingTechnicalFootwearV2,
  validateAuthoritativeTurnV2,
};
