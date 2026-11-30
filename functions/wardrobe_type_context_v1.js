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
// Queue records are durable authorization inputs, unlike free-form profile
// input. A missing field must not silently normalise to `unspecified` or
// `unknown`: callers that persist or dispatch a queue record use this strict
// predicate before normalising it for prompt text.
function isValidWardrobeTypeSnapshot(value) {
  return !!value && value.version===WARDROBE_TYPE_CONTEXT_VERSION &&
    typeof value.wardrobeType==="string" && ALLOWED_WARDROBE_TYPES.has(value.wardrobeType) &&
    (value.provenance==="user_style_preferences" || value.provenance==="unknown");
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
  if (snapshot.wardrobeType === "male") return " This item comes from a predominantly male wardrobe. Use this only as weak context when the cut is genuinely ambiguous; source pixels and verified item constraints remain authoritative. Do not create female anatomical bust shaping, an artificially cinched waist, hip flare, narrowed shoulders, altered armholes, or other body contours unless clearly visible in the source. Preserve the source-supported shoulder and torso width, armhole shape, waist line, hip line, and straight/relaxed versus slim-fit cut; create fabric volume without changing construction.";
  return " This item comes from a predominantly female wardrobe. Use this only as weak context when the cut is genuinely ambiguous; source pixels and verified item constraints remain authoritative. Do not impose masculine or feminine anatomical shaping, a fitted waist, shoulder width, armhole shape, hip line, or silhouette change that is not visible in the source. Female garments may be straight, relaxed, fitted, or oversized; preserve the source-supported outer silhouette and create fabric volume without changing construction.";
}

// Validation receives the immutable queue snapshot, never a fresh profile
// lookup. This keeps generation, repair and Carbon aligned after profile edits.
function validationWardrobeTypeContext(rawSnapshot) {
  const snapshot = normaliseWardrobeTypeSnapshot(rawSnapshot);
  const common = " Compare the source-supported outer silhouette: shoulder and torso width, waist taper, bust and hip contours, armhole shape for sleeveless garments, and whether the cut is straight, relaxed, slim-fit, or otherwise visibly constructed. Do not treat professional steaming, fabric drape, or ghost-mannequin presentation as evidence for anatomy that is absent from the source.";
  if (!snapshot || snapshot.wardrobeType === "unspecified") return `${common} Wardrobe context is unspecified: make no male or female assumption, but record a confirmed unsupported body contour as CUT / UNSUPPORTED_BODY_CONTOUR.`;
  if (snapshot.wardrobeType === "male") return `${common} This is a predominantly male wardrobe context and is weak context only, never evidence by itself. If the candidate adds female-coded bust shaping, an artificially cinched waist, hip flare, narrowed shoulders, or altered armholes not supported by the original, record CUT / UNSUPPORTED_BODY_CONTOUR. Do not flag source-supported shaping merely because of this context.`;
  return `${common} This is a predominantly female wardrobe context and is weak context only, never evidence by itself. If the candidate adds masculine or feminine anatomical shaping, waist taper, shoulder width, hip contour, or altered armholes not supported by the original, record CUT / UNSUPPORTED_BODY_CONTOUR. Do not flag source-supported fitted, straight, relaxed, or oversized construction merely because of this context.`;
}

module.exports = {WARDROBE_TYPE_CONTEXT_VERSION, ALLOWED_WARDROBE_TYPES, normaliseWardrobeType, wardrobeTypeSnapshot, normaliseWardrobeTypeSnapshot, isValidWardrobeTypeSnapshot, analyzerWardrobeTypeContext, generationWardrobeTypeContext, validationWardrobeTypeContext};
