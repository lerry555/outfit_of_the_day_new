"use strict";

// A wardrobe type is a voluntary, weak context for ambiguous presentation. It
// is deliberately not an item-level gender classifier and it never displaces
// source pixels or item analysis.
const WARDROBE_TYPE_CONTEXT_VERSION = "wardrobe-type-context-v1";
const ALLOWED_WARDROBE_TYPES = new Set(["male", "female", "unspecified"]);

function normaliseWardrobeType(value) {
  const type = String(value || "").trim().toLowerCase();
  return ALLOWED_WARDROBE_TYPES.has(type) ? type : "unspecified";
}

function wardrobeTypeSnapshot(value, provenance = "user_style_preferences") {
  return Object.freeze({
    version: WARDROBE_TYPE_CONTEXT_VERSION,
    wardrobeType: normaliseWardrobeType(value),
    provenance: provenance === "user_style_preferences" ? provenance : "unknown",
  });
}

function normaliseWardrobeTypeSnapshot(value) {
  if (!value || value.version !== WARDROBE_TYPE_CONTEXT_VERSION) return null;
  return wardrobeTypeSnapshot(value.wardrobeType, value.provenance);
}

function analyzerWardrobeTypeContext(value) {
  const type = normaliseWardrobeType(value);
  if (type === "male") return "Wardrobe context: this photograph comes from a predominantly male wardrobe. Use this only as weak context for genuinely ambiguous properties. Determine type, colour, material, fit and all other item properties primarily from visible evidence; do not use this context as proof or increase confidence because of it.";
  if (type === "female") return "Wardrobe context: this photograph comes from a predominantly female wardrobe. Use this only as weak context for genuinely ambiguous properties. Determine type, colour, material, fit and all other item properties primarily from visible evidence; do not use this context as proof or increase confidence because of it.";
  return "Wardrobe context: unspecified. Do not make male or female wardrobe assumptions.";
}

function generationWardrobeTypeContext(rawSnapshot) {
  const snapshot = normaliseWardrobeTypeSnapshot(rawSnapshot);
  if (!snapshot || snapshot.wardrobeType === "unspecified") return " Do not make male or female wardrobe assumptions.";
  if (snapshot.wardrobeType === "male") return " This item comes from a predominantly male wardrobe. Use this only as weak context when the cut is genuinely ambiguous; source pixels and verified item constraints remain authoritative. Do not create female anatomical bust shaping, an artificially cinched waist, or other body contours unless clearly visible in the source. Preserve the actual outer silhouette and create fabric volume without changing construction.";
  return " This item comes from a predominantly female wardrobe. Use this only as weak context when the cut is genuinely ambiguous; source pixels and verified item constraints remain authoritative. Do not create anatomical shaping, a fitted waist, or silhouette changes that are not visible in the source. Female garments may be straight, relaxed or oversized; preserve the actual outer silhouette and create fabric volume without changing construction.";
}

module.exports = {WARDROBE_TYPE_CONTEXT_VERSION, ALLOWED_WARDROBE_TYPES, normaliseWardrobeType, wardrobeTypeSnapshot, normaliseWardrobeTypeSnapshot, analyzerWardrobeTypeContext, generationWardrobeTypeContext};
