"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {normalise, evaluate} = require("./catalog_photo_policy_v2_9");
const {GEMINI_V29_OBSERVATION_SCHEMA} = require("./catalog_photo_observation_schema_v2_9");

const requirement = {requireGhostMannequin: true, requestedPresentationType: "GHOST_MANNEQUIN"};
function detail(overrides = {}) { return {id:"d1",featureType:"LABEL",originalAppearance:"visible original detail",candidateAppearance:"visible candidate detail",differenceType:"MISSING",visibility:{original:"CLEAR",candidate:"CLEAR"},evidenceStrength:"CONFIRMED",identitySalience:"LOW",practicalImpact:"MINOR",impactReason:"non-defining visible label",uncertaintyReason:"",...overrides}; }
function observation(differences = [detail()]) { return {schemaVersion:"catalog-identity-observation-v2.9",differences,catalog:{presentationTypeObserved:"GHOST_MANNEQUIN",background:"PASS",shapeNaturalness:"PASS",garmentVisibility:"PASS",composition:"PASS",artifacts:"PASS",ghostMannequin:"PASS"},unresolvedQuestions:[]}; }
// A sanitized policy fixture preserves the material semantics of a prior
// accepted validation without depending on an untracked raw provider reply.
// Raw provider output can contain user-image descriptions and must not be a
// release-time test dependency.
function sanitizedHistoricalAcceptObservation() {
  return observation([
    detail({featureType:"LABEL", differenceType:"MISSING", identitySalience:"MEDIUM", practicalImpact:"MATERIAL", impactReason:"non-defining external label"}),
    detail({id:"d2", featureType:"LABEL", differenceType:"ALTERED", identitySalience:"LOW", practicalImpact:"MINOR", impactReason:"minor internal label simplification"}),
    detail({id:"d3", featureType:"LOGO", differenceType:"TEXT_DISTORTION", identitySalience:"HIGH", practicalImpact:"MINOR", impactReason:"recognizable logo has only micro-text distortion"}),
    detail({id:"d4", featureType:"ZIP", differenceType:"MISSING", identitySalience:"LOW", practicalImpact:"MINOR", impactReason:"small zipper-pull omission"}),
    detail({id:"d5", featureType:"PANEL", differenceType:"PERSPECTIVE_ONLY", identitySalience:"HIGH", practicalImpact:"NONE", evidenceStrength:"PROBABLE", impactReason:"three-dimensional presentation reveals a folded source detail"}),
  ]);
}

test("valid V2.9 observation produces an explicit deterministic pass", () => {
  const result = evaluate(observation(), requirement);
  assert.equal(result.practicalRecognizabilityVerdict, "ACCEPT");
  assert.equal(result.catalogQualityVerdict, "PASS");
  assert.equal(result.overallVerdict, "PASS");
});
test("missing, extra, or incoherent observation data is rejected locally", () => {
  const incomplete = observation(); delete incomplete.catalog.ghostMannequin;
  assert.throws(() => normalise(incomplete), /V29_CATALOG_INVALID/);
  const extra = observation(); extra.differences[0].modelVerdict = "PASS";
  assert.throws(() => normalise(extra), /V29_DIFFERENCE_INVALID/);
  const incoherent = observation([detail({visibility:{original:"NOT_ASSESSABLE",candidate:"CLEAR"}})]);
  assert.throws(() => normalise(incoherent), /V29_CONFIRMED_NOT_ASSESSABLE/);
});
test("sanitized historical Carbon acceptance semantics remain a practical accept", () => {
  const record = sanitizedHistoricalAcceptObservation();
  const result = evaluate(record, requirement);
  assert.equal(result.practicalRecognizabilityVerdict, "ACCEPT");
  assert.equal(result.catalogQualityVerdict, "PASS");
});
test("characteristic moved distressing remains a reject", () => {
  const record = observation([detail({featureType:"DISTRESSING",differenceType:"MOVED",identitySalience:"DEFINING",practicalImpact:"IDENTITY_BREAKING",impactReason:"characteristic rip moved"})]);
  assert.equal(evaluate(record, requirement).overallVerdict, "FAIL");
});
test("surface cleanup is allowed but a changed Nike wordmark remains identity-breaking", () => {
  const cleaned = observation([detail({featureType:"SURFACE_CONDITION", differenceType:"ALTERED", identitySalience:"LOW", practicalImpact:"MINOR", impactReason:"ordinary surface dirt removed while construction remains visible"})]);
  assert.equal(evaluate(cleaned, requirement).overallVerdict, "PASS");
  const alteredWordmark = observation([detail({featureType:"TEXT", originalAppearance:"NIKE wordmark", candidateAppearance:"MIKE wordmark", differenceType:"TEXT_DISTORTION", identitySalience:"DEFINING", practicalImpact:"IDENTITY_BREAKING", impactReason:"brand wordmark changed"})]);
  assert.equal(evaluate(alteredWordmark, requirement).overallVerdict, "FAIL");
});
test("mobile catalogue policy accepts tolerable construction drift but never a changed brand", () => {
  const cleanSneakers = observation([
    detail({featureType:"SOLE", differenceType:"ALTERED", identitySalience:"DEFINING", practicalImpact:"IDENTITY_BREAKING", impactReason:"minor toe-bumper and sole-groove geometry differs"}),
    detail({id:"d2", featureType:"SEAM", differenceType:"ALTERED", identitySalience:"HIGH", practicalImpact:"IDENTITY_BREAKING", impactReason:"upper seam geometry differs"}),
    detail({id:"d3", featureType:"SURFACE_CONDITION", differenceType:"ALTERED", identitySalience:"LOW", practicalImpact:"NONE", impactReason:"surface dirt removed"}),
  ]);
  cleanSneakers.catalog.presentationTypeObserved = "PRODUCT_STUDIO";
  cleanSneakers.catalog.ghostMannequin = "NOT_REQUIRED";
  const cleanHoodie = observation([detail({featureType:"PANEL", differenceType:"MISSING", identitySalience:"HIGH", practicalImpact:"MATERIAL", impactReason:"side panel seam is simplified"})]);
  const chelsea = observation([detail({featureType:"ZIP", differenceType:"MISSING", identitySalience:"MEDIUM", practicalImpact:"MATERIAL", impactReason:"small pocket zip is less visible"})]);
  assert.equal(evaluate(cleanSneakers, {requestedPresentationType:"PRODUCT_STUDIO"}).overallVerdict, "PASS");
  assert.equal(evaluate(cleanHoodie, requirement).overallVerdict, "PASS");
  assert.equal(evaluate(chelsea, requirement).overallVerdict, "PASS");
  const mike = observation([detail({featureType:"BRAND", originalAppearance:"NIKE wordmark", candidateAppearance:"MIKE wordmark", differenceType:"TEXT_DISTORTION", identitySalience:"DEFINING", practicalImpact:"IDENTITY_BREAKING", impactReason:"visible primary brand changed"})]);
  assert.equal(evaluate(mike, requirement).overallVerdict, "FAIL");
});
test("Carbon structured output can report surface condition separately from product identity", () => {
  const types = GEMINI_V29_OBSERVATION_SCHEMA.properties.differences.items.properties.featureType.enum;
  assert.ok(types.includes("SURFACE_CONDITION"));
  assert.ok(types.includes("LOGO"));
  assert.ok(types.includes("SOLE"));
});
