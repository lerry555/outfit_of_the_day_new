"use strict";

// Carbon V3.0 adds ordinal, model-supplied visual evidence. The local policy
// validates and interprets it; this schema never grants publication itself.
const stringEnum = values => ({type: "string", enum: values});
const state = stringEnum(["PASS", "FAIL", "REVIEW"]);
const visibility = {
  type: "object", additionalProperties: false,
  properties: {original: stringEnum(["CLEAR", "PARTIAL", "NOT_ASSESSABLE"]), candidate: stringEnum(["CLEAR", "PARTIAL", "NOT_ASSESSABLE"])},
  required: ["original", "candidate"],
};
const difference = {
  type: "object", additionalProperties: false,
  properties: {
    id: {type: "string"},
    featureType: stringEnum(["BRAND", "LOGO", "TEXT", "COLOUR", "PATTERN", "POCKET", "SEAM", "ZIP", "BUTTON", "DISTRESSING", "CUT", "LABEL", "SOLE", "LACES", "PANEL", "SURFACE_CONDITION", "OTHER"]),
    originalAppearance: {type: "string"}, candidateAppearance: {type: "string"},
    differenceType: stringEnum(["MISSING", "ADDED", "ALTERED", "MOVED", "TEXT_DISTORTION", "COLOUR_CHANGED", "SHAPE_CHANGED", "PERSPECTIVE_ONLY", "LIGHTING_ONLY", "UNCHANGED", "OTHER"]),
    visibility, evidenceStrength: stringEnum(["CONFIRMED", "PROBABLE", "UNCERTAIN", "NOT_ASSESSABLE"]),
    identitySalience: stringEnum(["LOW", "MEDIUM", "HIGH", "DEFINING"]), practicalImpact: stringEnum(["NONE", "MINOR", "MATERIAL", "IDENTITY_BREAKING", "UNKNOWN"]),
    impactReason: {type: "string"}, uncertaintyReason: {type: "string"},
    identityCritical: stringEnum(["HARD", "CONDITIONAL", "NONE"]),
    visualSalience: stringEnum(["LOW", "MEDIUM", "HIGH"]),
    mobileVisibility: stringEnum(["PREVIEW_VISIBLE", "DETAIL_ONLY", "NOT_ASSESSABLE"]),
    readability: stringEnum(["READABLE", "PARTIAL", "NOT_READABLE", "NOT_APPLICABLE"]),
    confidence: {type: "number", minimum: 0, maximum: 1},
    brandAnchorPreserved: {type: "boolean"}, candidateRepresentsDifferentKnownIdentity: {type: "boolean"}, decisionRationale: {type: "string"},
  },
  required: ["id", "featureType", "originalAppearance", "candidateAppearance", "differenceType", "visibility", "evidenceStrength", "identitySalience", "practicalImpact", "impactReason", "uncertaintyReason", "identityCritical", "visualSalience", "mobileVisibility", "readability", "confidence", "brandAnchorPreserved", "candidateRepresentsDifferentKnownIdentity", "decisionRationale"],
};
const catalog = {
  type: "object", additionalProperties: false,
  properties: {
    presentationTypeObserved: stringEnum(["GHOST_MANNEQUIN", "PRODUCT_STUDIO", "FLAT_LAY", "HANGER", "MODEL", "PRODUCT_CUTOUT", "OTHER", "UNCERTAIN"]),
    background: state, shapeNaturalness: state, garmentVisibility: state, composition: state, artifacts: state,
    ghostMannequin: stringEnum(["PASS", "FAIL", "NOT_REQUIRED", "REVIEW"]),
    artifactSeverity: stringEnum(["NONE", "MINOR", "MATERIAL", "UNKNOWN"]), artifactRationale: {type: "string"},
  },
  required: ["presentationTypeObserved", "background", "shapeNaturalness", "garmentVisibility", "composition", "artifacts", "ghostMannequin", "artifactSeverity", "artifactRationale"],
};
const GEMINI_V30_OBSERVATION_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {schemaVersion: {type: "string", enum: ["catalog-identity-observation-v3.0"]}, differences: {type: "array", items: difference}, catalog, unresolvedQuestions: {type: "array", items: {type: "string"}}},
  required: ["schemaVersion", "differences", "catalog", "unresolvedQuestions"],
};

module.exports = {GEMINI_V30_OBSERVATION_SCHEMA};
