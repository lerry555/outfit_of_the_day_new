"use strict";

// This is intentionally stricter than ordinary approval.  It may select only
// a fully evaluated candidate with confirmed product identity; missing or
// ambiguous validation is never converted into a best-effort publication.
function hasCriticalIdentityDifference(observation = {}) {
  return (observation.differences || []).some(d => d && d.evidenceStrength === "CONFIRMED" &&
    (d.practicalImpact === "IDENTITY_BREAKING" || d.candidateRepresentsDifferentKnownIdentity === true ||
      (d.featureType === "CUT" && d.differenceType === "UNSUPPORTED_BODY_CONTOUR")));
}

// A REVIEW may be a conservative policy aggregation rather than evidence of a
// different product.  It is eligible for best-effort publication only when
// the structured record itself proves a practical mobile match.  This is not
// a confidence-threshold bypass: no unknown anchor, unresolved question,
// material difference, or quality uncertainty qualifies.
function confirmedPracticalMatch({outcome = {}, observation = {}}) {
  const identity = observation.identityAnchors || {};
  const colour = observation.colourIdentityAnchor || {};
  const anchors = [identity.brandPreserved, identity.categoryPreserved, identity.silhouettePreserved,
    identity.dominantGraphicPreserved, colour.colourFamilyPreserved, colour.colourLayoutPreserved,
    colour.materialWashPreserved];
  if (Number(identity.confidence) < .65 || Number(colour.confidence) < .65 || anchors.some(value => value !== true)) return false;
  if (Array.isArray(observation.unresolvedQuestions) && observation.unresolvedQuestions.length) return false;
  const catalog = observation.catalog || {};
  if (["background","shapeNaturalness","garmentVisibility","composition","artifacts"].some(key => catalog[key] !== "PASS")) return false;
  if (!["NONE", undefined].includes(catalog.artifactSeverity)) return false;
  return Array.isArray(observation.differences) && observation.differences.every(detail => detail &&
    detail.candidateRepresentsDifferentKnownIdentity !== true &&
    !["MATERIAL", "IDENTITY_BREAKING"].includes(detail.practicalImpact) &&
    ["NONE", "MINOR", undefined].includes(detail.practicalImpact) &&
    detail.evidenceStrength === "CONFIRMED");
}

function minimallyCatalogSafe({outcome = {}, observation = {}}) {
  const practicalPass = outcome.practicalRecognizabilityVerdict === "ACCEPT";
  const reviewProvenSafe = outcome.practicalRecognizabilityVerdict === "REVIEW" && confirmedPracticalMatch({outcome, observation});
  if (!practicalPass && !reviewProvenSafe) return false;
  if (outcome.overallVerdict === "FAIL") return false;
  if (outcome.catalogQualityVerdict === "FAIL") return false;
  if (hasCriticalIdentityDifference(observation)) return false;
  if (Array.isArray(observation.unresolvedQuestions) && observation.unresolvedQuestions.length) return false;
  const catalog = observation.catalog || {};
  return !["background","shapeNaturalness","garmentVisibility","composition","artifacts"].some(key => catalog[key] === "FAIL");
}

function score({outcome = {}, observation = {}, attempt = 0}) {
  const anchors = observation.identityAnchors || {};
  const colour = observation.colourIdentityAnchor || {};
  const passed = [anchors.brandPreserved, anchors.categoryPreserved, anchors.silhouettePreserved,
    anchors.dominantGraphicPreserved, colour.colourFamilyPreserved, colour.colourLayoutPreserved,
    colour.materialWashPreserved].filter(Boolean).length;
  return (outcome.overallVerdict === "PASS" ? 10000 : 0) +
    (outcome.catalogQualityVerdict === "PASS" ? 500 : 0) + passed * 20 +
    Number(anchors.confidence || 0) + Number(colour.confidence || 0) - Number(attempt || 0) / 1000;
}

function selectBestCandidate(entries) {
  const eligible = (Array.isArray(entries) ? entries : []).filter(entry => entry?.candidate?.storagePath &&
    /^[a-f0-9]{64}$/.test(entry.candidate.sha256 || "") && minimallyCatalogSafe(entry))
    .map(entry => ({...entry, score: score(entry)})).sort((a,b) => b.score - a.score || Number(a.attempt) - Number(b.attempt));
  return eligible[0] || null;
}

// Internal cutout only. A candidate selected here is not a publication decision.
function selectBestForDiagnosticCutout(entries) {
  return selectBestCandidate(entries) || (Array.isArray(entries)?entries:[])
    .filter(e=>e?.candidate?.storagePath && /^[a-f0-9]{64}$/.test(e.candidate.sha256||"") &&
      ["REVIEW","FAIL"].includes(e.outcome?.overallVerdict) && Array.isArray(e.observation?.differences))
    .sort((a,b)=>diagnosticScore(b)-diagnosticScore(a)||Number(a.attempt)-Number(b.attempt))[0] || null;
}
function diagnosticScore(entry) {
  return score(entry) + (hasCriticalIdentityDifference(entry.observation)?-10000:0) +
    ({ACCEPT:2000,REVIEW:1000,REJECT:0}[entry.outcome?.practicalRecognizabilityVerdict]||0);
}

module.exports = {selectBestForDiagnosticCutout,hasCriticalIdentityDifference, confirmedPracticalMatch, minimallyCatalogSafe, selectBestCandidate};
