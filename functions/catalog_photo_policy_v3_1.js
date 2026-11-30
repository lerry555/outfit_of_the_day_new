"use strict";

// Carbon V3.1: confidence in an incidental detail must never be mistaken for
// confidence in the product's dominant identity.  This module is versioned so
// no V2.9/V3.0 historical decision is reinterpreted.
const {normalise: normaliseV30} = require("./catalog_photo_policy_v3_0");

const ROOT_KEYS = ["schemaVersion", "differences", "catalog", "unresolvedQuestions", "identityAnchors"];
const ANCHOR_KEYS = ["confidence", "brandPreserved", "categoryPreserved", "silhouettePreserved", "dominantGraphicPreserved", "rationale"];
const REPAIRABLE = new Set(["BRAND", "LOGO", "TEXT", "COLOUR", "PATTERN", "POCKET", "ZIP", "BUTTON", "CUT", "SOLE", "LACES", "PANEL"]);
const PRESENTATION = new Set(["SURFACE_CONDITION", "LACES", "SEAM", "ZIP", "BUTTON", "POCKET", "SOLE", "PANEL"]);

function fail(code) { throw new Error(code); }
function plain(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function exactKeys(value, keys, code) { if (!plain(value) || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) fail(code); }

function normalise(record) {
  exactKeys(record, ROOT_KEYS, "V31_ROOT_INVALID");
  if (record.schemaVersion !== "catalog-identity-observation-v3.1") fail("V31_ROOT_INVALID");
  exactKeys(record.identityAnchors, ANCHOR_KEYS, "V31_IDENTITY_ANCHORS_INVALID");
  const anchors = record.identityAnchors;
  if (!Number.isFinite(anchors.confidence) || anchors.confidence < 0 || anchors.confidence > 1 ||
    [anchors.brandPreserved, anchors.categoryPreserved, anchors.silhouettePreserved, anchors.dominantGraphicPreserved].some(value => typeof value !== "boolean") ||
    typeof anchors.rationale !== "string" || !anchors.rationale.trim()) fail("V31_IDENTITY_ANCHORS_INVALID");
  // Reuse strict validation of every V3.0 difference/catalog field; only the
  // schema version and extra root evidence differ.
  const {identityAnchors: _identityAnchors, ...v30Record} = record;
  const v30 = normaliseV30({...v30Record, schemaVersion: "catalog-identity-observation-v3.0"});
  return {...v30, identityAnchors: {...anchors}};
}

function critical(detail) {
  if (detail.contradiction || detail.candidateRepresentsDifferentKnownIdentity || detail.identityCritical === "HARD") return true;
  return detail.mobileVisibility === "PREVIEW_VISIBLE" && ["MEDIUM", "HIGH"].includes(detail.visualSalience) &&
    ["READABLE", "PARTIAL"].includes(detail.readability) &&
    ["BRAND", "LOGO", "TEXT", "COLOUR", "PATTERN", "CUT", "OTHER"].includes(detail.featureType);
}

function eligibleMicro(detail) {
  return detail.evidenceStrength === "CONFIRMED" && detail.identityCritical === "CONDITIONAL" &&
    detail.brandAnchorPreserved === true && detail.candidateRepresentsDifferentKnownIdentity === false &&
    detail.visualSalience === "LOW" && detail.mobileVisibility === "DETAIL_ONLY" &&
    ["TEXT", "LABEL"].includes(detail.featureType) &&
    ["TEXT_DISTORTION", "ALTERED", "MOVED"].includes(detail.differenceType) &&
    ["PARTIAL", "NOT_READABLE"].includes(detail.readability) &&
    ["NONE", "MINOR"].includes(detail.practicalImpact);
}

function allowedPresentation(detail) {
  return detail.evidenceStrength === "CONFIRMED" && detail.identityCritical === "NONE" &&
    detail.candidateRepresentsDifferentKnownIdentity === false &&
    (PRESENTATION.has(detail.featureType) || (detail.featureType === "LABEL" && detail.differenceType === "UNCHANGED")) &&
    ["NONE", "MINOR"].includes(detail.practicalImpact);
}

function assess(detail, confidenceLimit) {
  // A confirmed critical change is strict; an unconfirmed potential critical
  // change remains REVIEW, never a microdetail exception.
  if (critical(detail)) return detail.evidenceStrength === "CONFIRMED" && detail.confidence >= confidenceLimit ? "IDENTITY_BREAKING" : "UNKNOWN";
  if (detail.candidateRepresentsDifferentKnownIdentity) return detail.evidenceStrength === "CONFIRMED" && detail.confidence >= confidenceLimit ? "IDENTITY_BREAKING" : "UNKNOWN";
  if (eligibleMicro(detail) || allowedPresentation(detail)) return "MINOR";
  if (detail.evidenceStrength !== "CONFIRMED" || detail.confidence < confidenceLimit) return "UNKNOWN";
  if (["NONE", "MINOR"].includes(detail.practicalImpact)) return "MINOR";
  return "MATERIAL";
}

function evaluate(record, requirement = {}, {anchorConfidenceLimit = 0.8, differenceConfidenceLimit = 0.8, cumulativeMicroLimit = 3} = {}) {
  if (![anchorConfidenceLimit, differenceConfidenceLimit].every(value => Number.isFinite(value) && value > 0 && value <= 1) || !Number.isInteger(cumulativeMicroLimit) || cumulativeMicroLimit < 1) fail("V31_POLICY_CONFIG_INVALID");
  const observation = normalise(record);
  const anchors = observation.identityAnchors;
  const anchorsConfirmed = anchors.confidence >= anchorConfidenceLimit && anchors.brandPreserved && anchors.categoryPreserved && anchors.silhouettePreserved && anchors.dominantGraphicPreserved;
  const assessed = observation.differences.map(detail => ({...detail, effectiveSeverity: assess(detail, differenceConfidenceLimit)}));
  const hardFailure = assessed.some(detail => detail.effectiveSeverity === "IDENTITY_BREAKING" || detail.effectiveSeverity === "MATERIAL");
  const microCount = assessed.filter(detail => eligibleMicro(detail)).length;
  const reviewEvidence = !anchorsConfirmed || assessed.some(detail => detail.effectiveSeverity === "UNKNOWN") || microCount > cumulativeMicroLimit || observation.unresolvedQuestions.length > 0;
  const {catalog} = observation;
  const requiredGhost = requirement.requireGhostMannequin === true;
  const expectedPresentation = String(requirement.requestedPresentationType || "").toUpperCase() || null;
  const ghost = !requiredGhost ? "NOT_REQUIRED" : catalog.presentationTypeObserved === "GHOST_MANNEQUIN" && catalog.ghostMannequin === "PASS" ? "PASS" : catalog.presentationTypeObserved === "UNCERTAIN" || ["REVIEW", "NOT_REQUIRED"].includes(catalog.ghostMannequin) ? "REVIEW" : "FAIL";
  const presentation = !expectedPresentation ? "NOT_REQUIRED" : catalog.presentationTypeObserved === expectedPresentation ? "PASS" : catalog.presentationTypeObserved === "UNCERTAIN" ? "REVIEW" : "FAIL";
  const qualityFailure = [catalog.background, catalog.shapeNaturalness, catalog.garmentVisibility, catalog.composition].includes("FAIL") || catalog.artifactSeverity === "MATERIAL" || ghost === "FAIL" || presentation === "FAIL";
  const qualityReview = [catalog.background, catalog.shapeNaturalness, catalog.garmentVisibility, catalog.composition].includes("REVIEW") || catalog.artifactSeverity === "UNKNOWN" || ghost === "REVIEW" || presentation === "REVIEW";
  const practicalRecognizabilityVerdict = hardFailure ? "REJECT" : reviewEvidence ? "REVIEW" : "ACCEPT";
  const catalogQualityVerdict = qualityFailure ? "FAIL" : qualityReview || reviewEvidence ? "REVIEW" : "PASS";
  const overallVerdict = hardFailure || qualityFailure ? "FAIL" : reviewEvidence || qualityReview ? "REVIEW" : "PASS";
  const repairableIdentityFailure = hardFailure && assessed.some(detail => detail.effectiveSeverity === "IDENTITY_BREAKING" && REPAIRABLE.has(detail.featureType));
  return {
    strictIdentityVerdict: assessed.some(detail => detail.differenceType !== "UNCHANGED" && detail.evidenceStrength === "CONFIRMED") ? "MISMATCH" : "MATCH",
    practicalRecognizabilityVerdict, catalogQualityVerdict, overallVerdict,
    minorDifferenceCount: assessed.filter(detail => detail.effectiveSeverity === "MINOR").length,
    differenceCount: assessed.length,
    mobileToleratedConstructionDifferenceCount: assessed.filter(detail => detail.effectiveSeverity === "MINOR" && detail.mobileVisibility === "DETAIL_ONLY").length,
    unsubstantiatedArtifactReviewIgnored: false, publishEligible: false, repairableIdentityFailure,
    v31: {anchorConfidenceLimit, differenceConfidenceLimit, anchorsConfirmed, identityAnchors: anchors, artifactSeverity: catalog.artifactSeverity, assessedDifferences: assessed.map(detail => ({id: detail.id, effectiveSeverity: detail.effectiveSeverity, identityCritical: detail.identityCritical, visualSalience: detail.visualSalience, mobileVisibility: detail.mobileVisibility, readability: detail.readability, confidence: detail.confidence, decisionRationale: detail.decisionRationale}))},
  };
}

function select(candidate) {
  if (!candidate?.evaluation) fail("CANDIDATE_EVALUATION_INVALID");
  return {selectionState: "SELECTED_BEST_AVAILABLE", selectedCandidateId: candidate.candidateId, selectedEvaluation: candidate.evaluation, recommendedNextAction: "KEEP_BEST_AVAILABLE_LIMIT_REACHED", automaticGenerationEnabled: false};
}

module.exports = {normalise, evaluate, select, assess, eligibleMicro, allowedPresentation};
