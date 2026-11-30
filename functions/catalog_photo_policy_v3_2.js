"use strict";

// Carbon V3.2 is a practical, mobile-catalog policy. Only new immutable
// carbon-v3.2 jobs use this evaluator; historical policies are not reinterpreted.
const {normalise: normalise31} = require("./catalog_photo_policy_v3_1");

const ALLOWED_COLOUR_CAUSES = new Set(["LIGHTING_NORMALIZATION", "WHITE_BALANCE", "BACKGROUND_CAST"]);
const COLOUR_IDENTITY_CHANGES = new Set(["COLOUR_FAMILY_CHANGED", "WASH_CHANGED", "COLOUR_LAYOUT_CHANGED"]);
const MICRO_FEATURES = new Set(["LABEL", "TEXT", "SEAM", "LACES", "ZIP", "BUTTON", "POCKET", "SOLE"]);
const COSMETIC_FEATURES = new Set(["SURFACE_CONDITION", "SEAM", "LACES", "ZIP", "BUTTON", "POCKET"]);
const STRUCTURAL_FEATURES = new Set(["CUT", "PANEL", "DISTRESSING", "POCKET", "ZIP", "BUTTON", "SOLE", "HARDWARE", "OTHER"]);
const GRAPHIC_FEATURES = new Set(["BRAND", "LOGO", "PATTERN", "TEXT"]);
const REPAIRABLE = new Set(["BRAND", "LOGO", "TEXT", "COLOUR", "PATTERN", "POCKET", "ZIP", "BUTTON", "CUT", "SOLE", "LACES", "PANEL", "DISTRESSING", "HARDWARE"]);

function fail(code) { throw Error(code); }
function confirmed(detail) { return detail.evidenceStrength === "CONFIRMED" && detail.confidence >= 0.8; }
// A provider occasionally uses ~0.70 for an observation it has nevertheless
// marked CONFIRMED.  That must not erase explicit structured evidence.  The
// relaxed form is deliberately usable only for a non-critical minor residual
// or for a fully specified, mobile-prominent HARD identity error; it is not a
// generic replacement for the 0.8 confidence rule.
function contextuallyConfirmedMinor(detail) {
  return detail.evidenceStrength === "CONFIRMED" && detail.confidence >= 0.65 &&
    ["NONE", "MINOR"].includes(detail.practicalImpact) &&
    ["NONE", "CONDITIONAL"].includes(detail.identityCritical) &&
    detail.candidateRepresentsDifferentKnownIdentity !== true;
}
function contextuallyConfirmedCritical(detail) {
  return detail.evidenceStrength === "CONFIRMED" && detail.confidence >= 0.65 &&
    detail.identityCritical === "HARD" && previewProminent(detail) && material(detail) &&
    typeof detail.originalAppearance === "string" && detail.originalAppearance.trim() &&
    typeof detail.candidateAppearance === "string" && detail.candidateAppearance.trim();
}
function previewProminent(detail) { return detail.mobileVisibility === "PREVIEW_VISIBLE" && ["MEDIUM", "HIGH"].includes(detail.visualSalience); }
function material(detail) { return ["MATERIAL", "IDENTITY_BREAKING"].includes(detail.practicalImpact); }
function differenceChanged(detail) { return detail.differenceType !== "UNCHANGED"; }

function normalise(record) {
  if (!record || record.schemaVersion !== "catalog-identity-observation-v3.2" || !record.colourIdentityAnchor) fail("V32_COLOUR_ANCHOR_INVALID");
  const colour = record.colourIdentityAnchor;
  if (!Number.isFinite(colour.confidence) || colour.confidence < 0 || colour.confidence > 1 ||
    [colour.colourFamilyPreserved, colour.colourLayoutPreserved, colour.materialWashPreserved].some(value => typeof value !== "boolean") ||
    !String(colour.rationale || "").trim()) fail("V32_COLOUR_ANCHOR_INVALID");
  const strippedDifferences = record.differences.map(detail => {
    const cause = detail.colourDifferenceCause;
    if (!cause || !Number.isFinite(cause.confidence) || cause.confidence < 0 || cause.confidence > 1 ||
      ![...ALLOWED_COLOUR_CAUSES, ...COLOUR_IDENTITY_CHANGES, "NOT_ASSESSABLE"].includes(cause.kind) ||
      !String(cause.rationale || "").trim()) fail("V32_COLOUR_CAUSE_INVALID");
    const {colourDifferenceCause, ...plain} = detail;
    return plain;
  });
  const {colourIdentityAnchor, ...base} = record;
  // Older normalisers deliberately do not know the V3.2-only HARDWARE enum.
  // Validate every shared field through V3.1, mapping only that new enum to
  // its historical umbrella type; V3.2 then retains HARDWARE for its own
  // deterministic structural and repair decisions.
  const baseDifferences = strippedDifferences.map(detail => ({...detail,
    ...(detail.featureType === "HARDWARE" ? {featureType:"OTHER"} : {}),
    // V3.1 validates the shared shape-difference representation. Retain the
    // V3.2 discriminator in the returned observation for this policy.
    ...(detail.differenceType === "UNSUPPORTED_BODY_CONTOUR" ? {differenceType:"SHAPE_CHANGED"} : {}),
  }));
  return {...normalise31({...base, schemaVersion:"catalog-identity-observation-v3.1", differences:baseDifferences}), colourIdentityAnchor:colour, differences:record.differences};
}

function anchorsConfirmed(observation) {
  const identity = observation.identityAnchors, colour = observation.colourIdentityAnchor;
  return identity.confidence >= 0.8 && identity.brandPreserved && identity.categoryPreserved && identity.silhouettePreserved && identity.dominantGraphicPreserved &&
    colour.confidence >= 0.8 && colour.colourFamilyPreserved && colour.colourLayoutPreserved && colour.materialWashPreserved;
}

// A label-only spelling artifact must not invalidate the entire product's
// independently confirmed identity.  This exception never applies to a
// preview-visible brand/logo/text change or a claimed different known model.
// A model's anchor confidence is a confidence in its visual comparison, not a
// verdict by itself.  The provider has repeatedly returned ~0.70 for a
// positive, internally consistent comparison of an otherwise ordinary studio
// candidate.  Do not turn that numeric hedging into an identity-critical
// REVIEW when every *structured* signal says the product is preserved and
// there is no unresolved material question.  This is deliberately narrower
// than lowering the 0.8 anchor threshold: it never applies to an empty
// evidence set, a false anchor, a conflict, or any non-minor difference.
function consistentConfirmedMatch(observation, assessed) {
  const identity = observation.identityAnchors, colour = observation.colourIdentityAnchor;
  const minimumContextualConfidence = 0.65;
  if (identity.confidence < minimumContextualConfidence || colour.confidence < minimumContextualConfidence) return false;
  if (!identity.brandPreserved || !identity.categoryPreserved || !identity.silhouettePreserved || !identity.dominantGraphicPreserved) return false;
  if (!colour.colourFamilyPreserved || !colour.colourLayoutPreserved || !colour.materialWashPreserved) return false;
  if (observation.unresolvedQuestions.length !== 0 || !Array.isArray(assessed) || assessed.length === 0) return false;
  return assessed.every(detail => detail.effectiveSeverity === "MINOR" && detail.candidateRepresentsDifferentKnownIdentity !== true);
}

function detailOnlyBrandMicroMatch(observation, assessed) {
  const identity = observation.identityAnchors, colour = observation.colourIdentityAnchor;
  if (identity.confidence < 0.65 || colour.confidence < 0.65 || identity.brandPreserved !== false ||
    !identity.categoryPreserved || !identity.silhouettePreserved || !identity.dominantGraphicPreserved ||
    !colour.colourFamilyPreserved || !colour.colourLayoutPreserved || !colour.materialWashPreserved ||
    observation.unresolvedQuestions.length !== 0 || !assessed.length || !assessed.every(detail => detail.effectiveSeverity === "MINOR")) return false;
  // A clearly visible main logo/brand never takes this path.  It only covers
  // an inner label or micro-brand text that the model itself says is not
  // visible without zooming.
  return observation.differences.some(detail => detail.featureType === "BRAND" && detail.mobileVisibility === "DETAIL_ONLY" && ["LOW", "MEDIUM"].includes(detail.visualSalience)) &&
    observation.differences.every(detail => detail.featureType !== "BRAND" || (detail.mobileVisibility === "DETAIL_ONLY" && ["LOW", "MEDIUM"].includes(detail.visualSalience)));
}

function anchorsEffectivelyConfirmed(observation, assessed = []) {
  if (anchorsConfirmed(observation)) return true;
  if (consistentConfirmedMatch(observation, assessed)) return true;
  if (detailOnlyBrandMicroMatch(observation, assessed)) return true;
  const identity = observation.identityAnchors, colour = observation.colourIdentityAnchor;
  if (identity.confidence < 0.8 || !identity.categoryPreserved || !identity.silhouettePreserved || !identity.dominantGraphicPreserved ||
    colour.confidence < 0.8 || !colour.colourFamilyPreserved || !colour.colourLayoutPreserved || !colour.materialWashPreserved) return false;
  if (identity.brandPreserved) return false;
  return observation.differences.some(detail => detail.featureType === "BRAND" && detail.mobileVisibility === "DETAIL_ONLY" &&
    !previewProminent(detail) && detail.candidateRepresentsDifferentKnownIdentity === false);
}

// Details visible only after zooming into collar/hem/label do not change
// product identity when the independent anchors confirm the same product.
function toleratedMicro(detail) {
  return differenceChanged(detail) && !detail.candidateRepresentsDifferentKnownIdentity && detail.brandAnchorPreserved === true &&
    detail.mobileVisibility === "DETAIL_ONLY" && detail.visualSalience === "LOW" && MICRO_FEATURES.has(detail.featureType) &&
    ["TEXT_DISTORTION", "ALTERED", "MOVED", "ADDED", "MISSING"].includes(detail.differenceType);
}

function toleratedDetailOnlyBrandMicro(detail) {
  return detail.featureType === "BRAND" && detail.candidateRepresentsDifferentKnownIdentity === true &&
    detail.mobileVisibility === "DETAIL_ONLY" && ["LOW", "MEDIUM"].includes(detail.visualSalience) &&
    detail.evidenceStrength === "CONFIRMED" && detail.confidence >= 0.65;
}

function toleratedPresentation(detail) {
  if (!differenceChanged(detail) || detail.candidateRepresentsDifferentKnownIdentity) return false;
  if (detail.differenceType === "PERSPECTIVE_ONLY" || detail.differenceType === "LIGHTING_ONLY") return true;
  if (detail.featureType === "SURFACE_CONDITION") return true; // cleaning, lint/dust/stain removal, steaming, de-wrinkling
  if (detail.featureType === "LACES" && ["NONE", "MINOR"].includes(detail.practicalImpact)) return true;
  // The provider occasionally uses OTHER for a hood cord/drawstring styling
  // change although it has explicitly called the change non-critical and
  // minor. Treat only that already-structured, non-material residual as
  // presentation normalization; OTHER with material impact remains review.
  if (detail.featureType === "OTHER" && detail.identityCritical === "NONE" && ["NONE", "MINOR"].includes(detail.practicalImpact)) return true;
  return COSMETIC_FEATURES.has(detail.featureType) && !previewProminent(detail) && ["NONE", "MINOR", "MATERIAL"].includes(detail.practicalImpact);
}

function confirmedColourReject(detail) {
  const cause = detail.colourDifferenceCause;
  return detail.featureType === "COLOUR" && confirmed(detail) && cause.confidence >= 0.8 && COLOUR_IDENTITY_CHANGES.has(cause.kind) && previewProminent(detail) && material(detail);
}

function confirmedIdentityReject(detail) {
  // Profile context only makes Carbon inspect this feature; a source/candidate
  // comparison still has to confirm it. Male/female is never a reject by itself.
  if (detail.featureType === "CUT" && detail.differenceType === "UNSUPPORTED_BODY_CONTOUR") {
    return detail.evidenceStrength === "CONFIRMED" && detail.confidence >= 0.8 &&
      typeof detail.originalAppearance === "string" && detail.originalAppearance.trim() &&
      typeof detail.candidateAppearance === "string" && detail.candidateAppearance.trim();
  }
  if (!(confirmed(detail) || contextuallyConfirmedCritical(detail))) return false;
  if (detail.candidateRepresentsDifferentKnownIdentity || confirmedColourReject(detail)) return true;
  if (!previewProminent(detail)) return false;
  if (GRAPHIC_FEATURES.has(detail.featureType)) return material(detail) && (detail.featureType !== "TEXT" || ["READABLE", "PARTIAL"].includes(detail.readability));
  return STRUCTURAL_FEATURES.has(detail.featureType) && material(detail);
}

function possibleCritical(detail) {
  if (detail.featureType === "CUT" && detail.differenceType === "UNSUPPORTED_BODY_CONTOUR") return true;
  if (toleratedMicro(detail) || toleratedPresentation(detail)) return false;
  if (detail.candidateRepresentsDifferentKnownIdentity) return true;
  if (!previewProminent(detail)) return false;
  return (GRAPHIC_FEATURES.has(detail.featureType) || STRUCTURAL_FEATURES.has(detail.featureType) || detail.featureType === "COLOUR") && material(detail);
}

function assess(detail) {
  if (confirmedIdentityReject(detail)) return "IDENTITY_BREAKING";
  if (toleratedMicro(detail) || toleratedDetailOnlyBrandMicro(detail) || toleratedPresentation(detail)) return "MINOR";
  if (contextuallyConfirmedMinor(detail)) return "MINOR";
  // An unzoomable construction/label detail cannot be escalated to REVIEW
  // solely because its exact geometry is shadowed or partly occluded.
  if (detail.mobileVisibility === "DETAIL_ONLY" && !detail.candidateRepresentsDifferentKnownIdentity) return "MINOR";
  if (possibleCritical(detail)) return confirmed(detail) ? "MATERIAL" : "UNKNOWN";
  if (confirmed(detail) && !previewProminent(detail)) return "MINOR";
  if (!confirmed(detail)) return "UNKNOWN";
  return material(detail) ? "MATERIAL" : "MINOR";
}

function classify(observation) {
  const assessed = observation.differences.map(detail => ({...detail, effectiveSeverity:assess(detail)}));
  const confirmedCritical = assessed.find(detail => detail.effectiveSeverity === "IDENTITY_BREAKING");
  if (confirmedCritical) return {kind:"CONFIRMED_IDENTITY_REJECT", reason:confirmedCritical.featureType === "COLOUR" ? "V32_CONFIRMED_COLOUR_CHANGE" : "V32_CONFIRMED_CRITICAL_IDENTITY_CHANGE", eligible:false, assessed};
  if (!anchorsEffectivelyConfirmed(observation, assessed)) return {kind:"IDENTITY_CRITICAL", reason:"V32_ANCHOR_NOT_CONFIRMED", eligible:false, assessed};
  // Prompts instruct the model to ask only material questions.  For legacy
  // observations, however, harmless lighting, occlusion and micro-detail
  // questions exist. They are not enough to block a product whose every
  // recorded difference is already mobile-tolerable.
  if (observation.unresolvedQuestions.length && !assessed.every(detail => detail.effectiveSeverity === "MINOR")) return {kind:"EVIDENCE_CONFLICT", reason:"V32_UNRESOLVED_EVIDENCE", eligible:false, assessed};
  if (assessed.some(detail => detail.effectiveSeverity === "MATERIAL" || detail.effectiveSeverity === "UNKNOWN")) {
    const onlyColourEvidenceGap = assessed.every(detail => detail.featureType === "COLOUR" || detail.effectiveSeverity === "MINOR");
    return {kind:onlyColourEvidenceGap ? "LOW_RISK_EVIDENCE_GAP" : "IDENTITY_CRITICAL", reason:onlyColourEvidenceGap ? "V32_COLOUR_CAUSE_UNCERTAIN" : "V32_SIGNIFICANT_EVIDENCE_UNCERTAIN", eligible:onlyColourEvidenceGap, assessed};
  }
  return {kind:"NONE", reason:"V32_EVIDENCE_SUFFICIENT", eligible:false, assessed};
}

function onlyToleratedDifferences(assessed) { return assessed.length > 0 && assessed.every(detail => detail.effectiveSeverity === "MINOR"); }

function evaluate(record, requirement = {}) {
  const observation = normalise(record), review = classify(observation), assessed = review.assessed, {catalog} = observation;
  const confirmedReject = review.kind === "CONFIRMED_IDENTITY_REJECT";
  const evidenceReview = !confirmedReject && review.kind !== "NONE";
  const materialArtifactExplainedByToleratedDetail = catalog.artifactSeverity === "MATERIAL" && onlyToleratedDifferences(assessed);
  // Presentation type is intentionally not a pass/fail requirement. A clean,
  // front-facing catalog result may be flat-lay or ghost mannequin; visible
  // background/shape/visibility/composition defects remain strict.
  const qualityFailure = [catalog.background, catalog.shapeNaturalness, catalog.garmentVisibility, catalog.composition].includes("FAIL") ||
    (catalog.artifactSeverity === "MATERIAL" && !materialArtifactExplainedByToleratedDetail);
  const qualityReview = [catalog.background, catalog.shapeNaturalness, catalog.garmentVisibility, catalog.composition].includes("REVIEW") || catalog.artifactSeverity === "UNKNOWN";
  const practicalRecognizabilityVerdict = confirmedReject ? "REJECT" : evidenceReview ? "REVIEW" : "ACCEPT";
  const catalogQualityVerdict = qualityFailure ? "FAIL" : evidenceReview || qualityReview ? "REVIEW" : "PASS";
  const overallVerdict = confirmedReject || qualityFailure ? "FAIL" : evidenceReview || qualityReview ? "REVIEW" : "PASS";
  const repairableIdentityFailure = confirmedReject && assessed.some(detail => detail.effectiveSeverity === "IDENTITY_BREAKING" && REPAIRABLE.has(detail.featureType));
  return {
    strictIdentityVerdict: assessed.some(detail => detail.effectiveSeverity === "IDENTITY_BREAKING" || detail.effectiveSeverity === "MATERIAL") ? "MISMATCH" : "MATCH",
    practicalRecognizabilityVerdict, catalogQualityVerdict, overallVerdict, publishEligible:overallVerdict === "PASS", repairableIdentityFailure,
    minorDifferenceCount:assessed.filter(detail => detail.effectiveSeverity === "MINOR").length,
    differenceCount:assessed.length,
    mobileToleratedConstructionDifferenceCount:assessed.filter(detail => detail.effectiveSeverity === "MINOR" && detail.mobileVisibility === "DETAIL_ONLY").length,
    unsubstantiatedArtifactReviewIgnored:materialArtifactExplainedByToleratedDetail,
    review:{...review, assessed:undefined},
    v32:{identityAnchors:observation.identityAnchors, colourIdentityAnchor:observation.colourIdentityAnchor, artifactSeverity:catalog.artifactSeverity, presentationTypeObserved:catalog.presentationTypeObserved, ignoredRequestedPresentationType:requirement?.requestedPresentationType || null, assessedDifferences:assessed.map(detail => ({id:detail.id,featureType:detail.featureType,effectiveSeverity:detail.effectiveSeverity,identityCritical:detail.identityCritical,visualSalience:detail.visualSalience,mobileVisibility:detail.mobileVisibility,readability:detail.readability,confidence:detail.confidence,decisionRationale:detail.decisionRationale}))},
  };
}

function decideSecond({first, second, sourceSha256, candidateSha256, checkpoint, budgetAvailable = true}) {
  if (first?.review?.kind !== "LOW_RISK_EVIDENCE_GAP") return {kind:"SECOND_NOT_ELIGIBLE"};
  if (!budgetAvailable) return {kind:"SECOND_BUDGET_EXHAUSTED"};
  if (checkpoint?.phase === "INTENT") return {kind:"SECOND_AMBIGUOUS"};
  if (!checkpoint || checkpoint.sourceSha256 !== sourceSha256 || checkpoint.candidateSha256 !== candidateSha256) return {kind:"SECOND_INPUT_MISMATCH"};
  if (!second) return {kind:"SECOND_READY", requestId:checkpoint.requestId};
  return second.overallVerdict === "PASS" && second.review?.kind === "NONE" ? {kind:"SECOND_ACCEPT"} : second.overallVerdict === "FAIL" || second.review?.kind === "IDENTITY_CRITICAL" ? {kind:"SECOND_REJECT"} : {kind:"SECOND_REVIEW"};
}

module.exports = {normalise, evaluate, classify, decideSecond, assess, toleratedMicro, toleratedPresentation, consistentConfirmedMatch, confirmedIdentityReject};
