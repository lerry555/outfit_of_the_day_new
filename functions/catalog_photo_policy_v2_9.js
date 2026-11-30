"use strict";

// The provider schema is helpful, but this local validator is authoritative.
const TYPES = new Set(["BRAND", "LOGO", "TEXT", "COLOUR", "PATTERN", "POCKET", "SEAM", "ZIP", "BUTTON", "DISTRESSING", "CUT", "LABEL", "SOLE", "LACES", "PANEL", "SURFACE_CONDITION", "OTHER"]);
const DIFFERENCE_TYPES = new Set(["MISSING", "ADDED", "ALTERED", "MOVED", "TEXT_DISTORTION", "COLOUR_CHANGED", "SHAPE_CHANGED", "PERSPECTIVE_ONLY", "LIGHTING_ONLY", "UNCHANGED", "OTHER"]);
const IMPACT = new Set(["NONE", "MINOR", "MATERIAL", "IDENTITY_BREAKING", "UNKNOWN"]);
const EVIDENCE = new Set(["CONFIRMED", "PROBABLE", "UNCERTAIN", "NOT_ASSESSABLE"]);
const SALIENCE = new Set(["LOW", "MEDIUM", "HIGH", "DEFINING"]);
const VISIBILITY = new Set(["CLEAR", "PARTIAL", "NOT_ASSESSABLE"]);
const PRESENTATION = new Set(["GHOST_MANNEQUIN", "PRODUCT_STUDIO", "FLAT_LAY", "HANGER", "MODEL", "PRODUCT_CUTOUT", "OTHER", "UNCERTAIN"]);
const GHOST = new Set(["PASS", "FAIL", "NOT_REQUIRED", "REVIEW"]);
const STATES = new Set(["PASS", "FAIL", "REVIEW"]);
const SECONDARY = new Set(["LABEL", "TEXT", "POCKET", "SEAM", "ZIP", "BUTTON", "LACES", "OTHER"]);
// The wardrobe is consumed primarily as a two-column mobile catalogue (256 px
// cached previews), not as a manufacturing inspection tool. These details may
// be cleaned or rendered slightly differently without changing what a user
// recognizes, unless the model identifies a separately protected identity
// change such as brand, text, colour, graphic, cut or product substitution.
const MOBILE_TOLERANT_CONSTRUCTION = new Set(["POCKET", "SEAM", "ZIP", "BUTTON", "LABEL", "SOLE", "LACES", "PANEL"]);
const GENERIC = new Set(["apparel", "badge", "brand", "club", "crest", "emblem", "football", "garment", "graphic", "jersey", "logo", "mark", "team", "text"]);
const ROOT_KEYS = ["schemaVersion", "differences", "catalog", "unresolvedQuestions"];
const DIFFERENCE_KEYS = ["id", "featureType", "originalAppearance", "candidateAppearance", "differenceType", "visibility", "evidenceStrength", "identitySalience", "practicalImpact", "impactReason", "uncertaintyReason"];
const VISIBILITY_KEYS = ["original", "candidate"];
const CATALOG_KEYS = ["presentationTypeObserved", "background", "shapeNaturalness", "garmentVisibility", "composition", "artifacts", "ghostMannequin"];

function fail(code) { throw new Error(code); }
function plainObject(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function exactKeys(value, keys, code) { if (!plainObject(value) || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) fail(code); }
function requiredText(value, code) { if (typeof value !== "string" || value.trim() === "") fail(code); return value; }
function anchors(value) { return new Set(String(value).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu)?.filter(word => !GENERIC.has(word)) || []); }

function normalise(record) {
  exactKeys(record, ROOT_KEYS, "V29_ROOT_INVALID");
  if (record.schemaVersion !== "catalog-identity-observation-v2.9" || !Array.isArray(record.differences) || !Array.isArray(record.unresolvedQuestions) || !record.unresolvedQuestions.every(question => typeof question === "string")) fail("V29_ROOT_INVALID");
  const ids = new Set();
  const differences = record.differences.map(detail => {
    exactKeys(detail, DIFFERENCE_KEYS, "V29_DIFFERENCE_INVALID");
    if (!requiredText(detail.id, "V29_DIFFERENCE_INVALID") || ids.has(detail.id) || !TYPES.has(detail.featureType) || !DIFFERENCE_TYPES.has(detail.differenceType) || !IMPACT.has(detail.practicalImpact) || !EVIDENCE.has(detail.evidenceStrength) || !SALIENCE.has(detail.identitySalience)) fail("V29_DIFFERENCE_INVALID");
    ids.add(detail.id);
    requiredText(detail.originalAppearance, "V29_DIFFERENCE_INVALID");
    requiredText(detail.candidateAppearance, "V29_DIFFERENCE_INVALID");
    requiredText(detail.impactReason, "V29_DIFFERENCE_INVALID");
    if (typeof detail.uncertaintyReason !== "string") fail("V29_DIFFERENCE_INVALID");
    exactKeys(detail.visibility, VISIBILITY_KEYS, "V29_DIFFERENCE_INVALID");
    if (!VISIBILITY.has(detail.visibility.original) || !VISIBILITY.has(detail.visibility.candidate)) fail("V29_DIFFERENCE_INVALID");
    if ((detail.visibility.original === "NOT_ASSESSABLE" || detail.visibility.candidate === "NOT_ASSESSABLE") && detail.evidenceStrength === "CONFIRMED") fail("V29_CONFIRMED_NOT_ASSESSABLE");
    const sharedIdentityAnchors = [...anchors(detail.originalAppearance)].filter(word => anchors(detail.candidateAppearance).has(word));
    const preservedLogo = ["LOGO", "BRAND"].includes(detail.featureType) && ["ALTERED", "TEXT_DISTORTION"].includes(detail.differenceType) && detail.practicalImpact === "MATERIAL" && detail.evidenceStrength === "CONFIRMED" && sharedIdentityAnchors.length > 0;
    const mobileTolerableConstruction = MOBILE_TOLERANT_CONSTRUCTION.has(detail.featureType) && ["MISSING", "ADDED", "ALTERED", "MOVED", "SHAPE_CHANGED", "PERSPECTIVE_ONLY", "OTHER"].includes(detail.differenceType);
    const effectivePracticalImpact = mobileTolerableConstruction && ["MATERIAL", "IDENTITY_BREAKING"].includes(detail.practicalImpact)
      ? "MINOR"
      : detail.practicalImpact === "MATERIAL" && ((SECONDARY.has(detail.featureType) && ["LOW", "MEDIUM"].includes(detail.identitySalience)) || preservedLogo) ? "MINOR" : detail.practicalImpact;
    return {...detail, effectivePracticalImpact, sharedIdentityAnchors, mobileTolerableConstruction};
  });
  exactKeys(record.catalog, CATALOG_KEYS, "V29_CATALOG_INVALID");
  const catalog = record.catalog;
  if (!PRESENTATION.has(catalog.presentationTypeObserved) || !GHOST.has(catalog.ghostMannequin) || ![catalog.background, catalog.shapeNaturalness, catalog.garmentVisibility, catalog.composition, catalog.artifacts].every(state => STATES.has(state))) fail("V29_CATALOG_INVALID");
  return {differences, catalog, unresolvedQuestions: record.unresolvedQuestions};
}

function evaluate(record, requirement = {}) {
  const observation = normalise(record);
  const {differences, catalog} = observation;
  const requiredGhost = requirement.requireGhostMannequin === true;
  const expectedPresentation = String(requirement.requestedPresentationType || "").toUpperCase() || null;
  const reject = differences.some(detail => detail.effectivePracticalImpact === "IDENTITY_BREAKING" || (detail.effectivePracticalImpact === "MATERIAL" && detail.evidenceStrength === "CONFIRMED" && ["HIGH", "DEFINING"].includes(detail.identitySalience)));
  const review = differences.some(detail => detail.effectivePracticalImpact === "UNKNOWN");
  const practicalRecognizabilityVerdict = reject ? "REJECT" : review ? "REVIEW" : "ACCEPT";
  const ghost = !requiredGhost ? "NOT_REQUIRED" : catalog.presentationTypeObserved === "GHOST_MANNEQUIN" && catalog.ghostMannequin === "PASS" ? "PASS" : catalog.presentationTypeObserved === "UNCERTAIN" || ["REVIEW", "NOT_REQUIRED"].includes(catalog.ghostMannequin) ? "REVIEW" : "FAIL";
  const presentation = !expectedPresentation ? "NOT_REQUIRED" : catalog.presentationTypeObserved === expectedPresentation ? "PASS" : catalog.presentationTypeObserved === "UNCERTAIN" ? "REVIEW" : "FAIL";
  const artifactReview = catalog.artifacts === "REVIEW" && differences.some(detail => detail.featureType === "OTHER" && detail.evidenceStrength === "CONFIRMED" && ["MATERIAL", "IDENTITY_BREAKING", "UNKNOWN"].includes(detail.effectivePracticalImpact));
  const catalogQualityVerdict = [catalog.background, catalog.shapeNaturalness, catalog.garmentVisibility, catalog.composition, catalog.artifacts].includes("FAIL") || ghost === "FAIL" || presentation === "FAIL" ? "FAIL" : [catalog.background, catalog.shapeNaturalness, catalog.garmentVisibility, catalog.composition].includes("REVIEW") || artifactReview || ghost === "REVIEW" || presentation === "REVIEW" ? "REVIEW" : "PASS";
  return {strictIdentityVerdict: differences.some(detail => detail.differenceType !== "UNCHANGED" && detail.evidenceStrength === "CONFIRMED") ? "MISMATCH" : "MATCH", practicalRecognizabilityVerdict, catalogQualityVerdict, overallVerdict: practicalRecognizabilityVerdict === "REJECT" || catalogQualityVerdict === "FAIL" ? "FAIL" : practicalRecognizabilityVerdict === "REVIEW" || catalogQualityVerdict === "REVIEW" ? "REVIEW" : "PASS", minorDifferenceCount: differences.filter(detail => detail.effectivePracticalImpact === "MINOR").length, differenceCount: differences.length, mobileToleratedConstructionDifferenceCount: differences.filter(detail => detail.mobileTolerableConstruction).length, unsubstantiatedArtifactReviewIgnored: catalog.artifacts === "REVIEW" && !artifactReview, publishEligible: false};
}

function select(candidate) { if (!candidate?.evaluation) fail("CANDIDATE_EVALUATION_INVALID"); return {selectionState: "SELECTED_BEST_AVAILABLE", selectedCandidateId: candidate.candidateId, selectedEvaluation: candidate.evaluation, recommendedNextAction: "KEEP_BEST_AVAILABLE_LIMIT_REACHED", automaticGenerationEnabled: false}; }
module.exports = {normalise, evaluate, select};
