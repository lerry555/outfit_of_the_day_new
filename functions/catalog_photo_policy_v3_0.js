"use strict";

// Deterministic Carbon V3.0 policy. It is intentionally separate from V2.9
// so legacy snapshots cannot be reinterpreted under a later tolerance model.
const TYPES = new Set(["BRAND", "LOGO", "TEXT", "COLOUR", "PATTERN", "POCKET", "SEAM", "ZIP", "BUTTON", "DISTRESSING", "CUT", "LABEL", "SOLE", "LACES", "PANEL", "SURFACE_CONDITION", "OTHER"]);
const DIFFERENCE_TYPES = new Set(["MISSING", "ADDED", "ALTERED", "MOVED", "TEXT_DISTORTION", "COLOUR_CHANGED", "SHAPE_CHANGED", "PERSPECTIVE_ONLY", "LIGHTING_ONLY", "UNCHANGED", "OTHER"]);
const IMPACT = new Set(["NONE", "MINOR", "MATERIAL", "IDENTITY_BREAKING", "UNKNOWN"]);
const EVIDENCE = new Set(["CONFIRMED", "PROBABLE", "UNCERTAIN", "NOT_ASSESSABLE"]);
const SALIENCE = new Set(["LOW", "MEDIUM", "HIGH", "DEFINING"]);
const VISIBILITY = new Set(["CLEAR", "PARTIAL", "NOT_ASSESSABLE"]);
const CRITICAL = new Set(["HARD", "CONDITIONAL", "NONE"]);
const VISUAL = new Set(["LOW", "MEDIUM", "HIGH"]);
const MOBILE = new Set(["PREVIEW_VISIBLE", "DETAIL_ONLY", "NOT_ASSESSABLE"]);
const READABILITY = new Set(["READABLE", "PARTIAL", "NOT_READABLE", "NOT_APPLICABLE"]);
const ARTIFACT = new Set(["NONE", "MINOR", "MATERIAL", "UNKNOWN"]);
const PRESENTATION = new Set(["GHOST_MANNEQUIN", "PRODUCT_STUDIO", "FLAT_LAY", "HANGER", "MODEL", "PRODUCT_CUTOUT", "OTHER", "UNCERTAIN"]);
const GHOST = new Set(["PASS", "FAIL", "NOT_REQUIRED", "REVIEW"]);
const STATES = new Set(["PASS", "FAIL", "REVIEW"]);
const ROOT_KEYS = ["schemaVersion", "differences", "catalog", "unresolvedQuestions"];
const DIFFERENCE_KEYS = ["id", "featureType", "originalAppearance", "candidateAppearance", "differenceType", "visibility", "evidenceStrength", "identitySalience", "practicalImpact", "impactReason", "uncertaintyReason", "identityCritical", "visualSalience", "mobileVisibility", "readability", "confidence", "brandAnchorPreserved", "candidateRepresentsDifferentKnownIdentity", "decisionRationale"];
const CATALOG_KEYS = ["presentationTypeObserved", "background", "shapeNaturalness", "garmentVisibility", "composition", "artifacts", "ghostMannequin", "artifactSeverity", "artifactRationale"];
const REPAIRABLE = new Set(["BRAND", "LOGO", "TEXT", "COLOUR", "PATTERN", "POCKET", "ZIP", "BUTTON", "CUT", "SOLE", "LACES", "PANEL"]);

function fail(code) { throw new Error(code); }
function plain(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function exactKeys(value, keys, code) { if (!plain(value) || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) fail(code); }
function text(value, code) { if (typeof value !== "string" || !value.trim()) fail(code); return value; }
function validVisibility(value) { return plain(value) && Object.keys(value).length === 2 && VISIBILITY.has(value.original) && VISIBILITY.has(value.candidate); }

function normalise(record) {
  exactKeys(record, ROOT_KEYS, "V30_ROOT_INVALID");
  if (record.schemaVersion !== "catalog-identity-observation-v3.0" || !Array.isArray(record.differences) || !Array.isArray(record.unresolvedQuestions) || !record.unresolvedQuestions.every(value => typeof value === "string")) fail("V30_ROOT_INVALID");
  const ids = new Set();
  const differences = record.differences.map(detail => {
    exactKeys(detail, DIFFERENCE_KEYS, "V30_DIFFERENCE_INVALID");
    if (!text(detail.id, "V30_DIFFERENCE_INVALID") || ids.has(detail.id) || !TYPES.has(detail.featureType) || !DIFFERENCE_TYPES.has(detail.differenceType) || !IMPACT.has(detail.practicalImpact) || !EVIDENCE.has(detail.evidenceStrength) || !SALIENCE.has(detail.identitySalience) || !CRITICAL.has(detail.identityCritical) || !VISUAL.has(detail.visualSalience) || !MOBILE.has(detail.mobileVisibility) || !READABILITY.has(detail.readability) || !validVisibility(detail.visibility) || !Number.isFinite(detail.confidence) || detail.confidence < 0 || detail.confidence > 1 || typeof detail.brandAnchorPreserved !== "boolean" || typeof detail.candidateRepresentsDifferentKnownIdentity !== "boolean") fail("V30_DIFFERENCE_INVALID");
    ids.add(detail.id);
    for (const key of ["originalAppearance", "candidateAppearance", "impactReason", "decisionRationale"]) text(detail[key], "V30_DIFFERENCE_INVALID");
    if (typeof detail.uncertaintyReason !== "string") fail("V30_DIFFERENCE_INVALID");
    if ((detail.visibility.original === "NOT_ASSESSABLE" || detail.visibility.candidate === "NOT_ASSESSABLE") && detail.evidenceStrength === "CONFIRMED") fail("V30_CONFIRMED_NOT_ASSESSABLE");
    // A stated product substitution is decisive even if another ordinal field
    // was mistakenly labeled NONE; never let a contradictory hint soften it.
    const contradiction = detail.candidateRepresentsDifferentKnownIdentity && detail.identityCritical === "NONE";
    return {...detail, contradiction};
  });
  exactKeys(record.catalog, CATALOG_KEYS, "V30_CATALOG_INVALID");
  const catalog = record.catalog;
  if (!PRESENTATION.has(catalog.presentationTypeObserved) || !GHOST.has(catalog.ghostMannequin) || ![catalog.background, catalog.shapeNaturalness, catalog.garmentVisibility, catalog.composition, catalog.artifacts].every(value => STATES.has(value)) || !ARTIFACT.has(catalog.artifactSeverity) || !text(catalog.artifactRationale, "V30_CATALOG_INVALID")) fail("V30_CATALOG_INVALID");
  if (catalog.artifacts === "FAIL" && catalog.artifactSeverity === "NONE") fail("V30_ARTIFACT_CONTRADICTION");
  return {differences, catalog, unresolvedQuestions: record.unresolvedQuestions};
}

function severity(detail, confidenceLimit) {
  // A model assertion that the product is different is decisive only after
  // the same evidence/confidence gate as every other visual claim.  Otherwise
  // an uncertain hallucinated model name would become a false hard reject
  // instead of the required fail-closed REVIEW.
  if (detail.evidenceStrength !== "CONFIRMED" || detail.confidence < confidenceLimit) return "UNKNOWN";
  if (detail.contradiction || detail.candidateRepresentsDifferentKnownIdentity) return "IDENTITY_BREAKING";
  if (detail.identityCritical === "HARD") return "IDENTITY_BREAKING";
  const readablePreview = detail.mobileVisibility === "PREVIEW_VISIBLE" && ["MEDIUM", "HIGH"].includes(detail.visualSalience) && ["READABLE", "PARTIAL"].includes(detail.readability);
  if (readablePreview && ["BRAND", "LOGO", "TEXT", "COLOUR", "PATTERN", "CUT", "OTHER"].includes(detail.featureType)) return "IDENTITY_BREAKING";
  const microText = detail.featureType === "TEXT" && detail.differenceType === "TEXT_DISTORTION" && detail.identityCritical === "CONDITIONAL" && detail.brandAnchorPreserved && detail.visualSalience === "LOW" && detail.mobileVisibility === "DETAIL_ONLY" && detail.readability === "NOT_READABLE";
  if (microText) return "MINOR";
  const presentation = ["SURFACE_CONDITION", "LACES", "SEAM", "ZIP", "BUTTON", "POCKET", "SOLE", "PANEL", "LABEL"].includes(detail.featureType) && detail.identityCritical === "NONE" && detail.mobileVisibility !== "PREVIEW_VISIBLE";
  if (presentation) return "MINOR";
  if (detail.practicalImpact === "NONE" || detail.practicalImpact === "MINOR") return "MINOR";
  return "MATERIAL";
}

function evaluate(record, requirement = {}, {confidenceLimit = 0.8} = {}) {
  if (!Number.isFinite(confidenceLimit) || confidenceLimit <= 0 || confidenceLimit > 1) fail("V30_CONFIDENCE_LIMIT_INVALID");
  const observation = normalise(record);
  const assessed = observation.differences.map(detail => ({...detail, effectiveSeverity: severity(detail, confidenceLimit)}));
  const {catalog} = observation;
  const hardFailure = assessed.some(detail => detail.effectiveSeverity === "IDENTITY_BREAKING");
  const reviewEvidence = assessed.some(detail => detail.effectiveSeverity === "UNKNOWN") || catalog.artifactSeverity === "UNKNOWN" || observation.unresolvedQuestions.length > 0;
  const requiredGhost = requirement.requireGhostMannequin === true;
  const expectedPresentation = String(requirement.requestedPresentationType || "").toUpperCase() || null;
  const ghost = !requiredGhost ? "NOT_REQUIRED" : catalog.presentationTypeObserved === "GHOST_MANNEQUIN" && catalog.ghostMannequin === "PASS" ? "PASS" : catalog.presentationTypeObserved === "UNCERTAIN" || ["REVIEW", "NOT_REQUIRED"].includes(catalog.ghostMannequin) ? "REVIEW" : "FAIL";
  const presentation = !expectedPresentation ? "NOT_REQUIRED" : catalog.presentationTypeObserved === expectedPresentation ? "PASS" : catalog.presentationTypeObserved === "UNCERTAIN" ? "REVIEW" : "FAIL";
  const qualityFailure = [catalog.background, catalog.shapeNaturalness, catalog.garmentVisibility, catalog.composition].includes("FAIL") || catalog.artifactSeverity === "MATERIAL" || ghost === "FAIL" || presentation === "FAIL";
  const qualityReview = [catalog.background, catalog.shapeNaturalness, catalog.garmentVisibility, catalog.composition].includes("REVIEW") || catalog.artifactSeverity === "UNKNOWN" || ghost === "REVIEW" || presentation === "REVIEW";
  const practicalRecognizabilityVerdict = hardFailure ? "REJECT" : reviewEvidence ? "REVIEW" : "ACCEPT";
  const catalogQualityVerdict = qualityFailure ? "FAIL" : qualityReview || reviewEvidence ? "REVIEW" : "PASS";
  const overallVerdict = hardFailure || qualityFailure ? "FAIL" : reviewEvidence || qualityReview ? "REVIEW" : "PASS";
  const repairableIdentityFailure = assessed.some(detail => detail.effectiveSeverity === "IDENTITY_BREAKING" && REPAIRABLE.has(detail.featureType));
  return {strictIdentityVerdict: assessed.some(detail => detail.differenceType !== "UNCHANGED" && detail.evidenceStrength === "CONFIRMED") ? "MISMATCH" : "MATCH", practicalRecognizabilityVerdict, catalogQualityVerdict, overallVerdict, minorDifferenceCount: assessed.filter(detail => detail.effectiveSeverity === "MINOR").length, differenceCount: assessed.length, mobileToleratedConstructionDifferenceCount: assessed.filter(detail => detail.effectiveSeverity === "MINOR" && detail.mobileVisibility === "DETAIL_ONLY").length, unsubstantiatedArtifactReviewIgnored: false, publishEligible: false, repairableIdentityFailure, v3: {confidenceLimit, artifactSeverity: catalog.artifactSeverity, assessedDifferences: assessed.map(detail => ({id: detail.id, effectiveSeverity: detail.effectiveSeverity, identityCritical: detail.identityCritical, visualSalience: detail.visualSalience, mobileVisibility: detail.mobileVisibility, readability: detail.readability, confidence: detail.confidence, decisionRationale: detail.decisionRationale}))}};
}

function select(candidate) {
  if (!candidate?.evaluation) fail("CANDIDATE_EVALUATION_INVALID");
  return {selectionState: "SELECTED_BEST_AVAILABLE", selectedCandidateId: candidate.candidateId, selectedEvaluation: candidate.evaluation, recommendedNextAction: "KEEP_BEST_AVAILABLE_LIMIT_REACHED", automaticGenerationEnabled: false};
}

module.exports = {normalise, evaluate, select, severity};
