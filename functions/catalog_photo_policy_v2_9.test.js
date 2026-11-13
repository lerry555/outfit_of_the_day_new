"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const {normalise, evaluate} = require("./catalog_photo_policy_v2_9");

const requirement = {requireGhostMannequin: true, requestedPresentationType: "GHOST_MANNEQUIN"};
function detail(overrides = {}) { return {id:"d1",featureType:"LABEL",originalAppearance:"visible original detail",candidateAppearance:"visible candidate detail",differenceType:"MISSING",visibility:{original:"CLEAR",candidate:"CLEAR"},evidenceStrength:"CONFIRMED",identitySalience:"LOW",practicalImpact:"MINOR",impactReason:"non-defining visible label",uncertaintyReason:"",...overrides}; }
function observation(differences = [detail()]) { return {schemaVersion:"catalog-identity-observation-v2.9",differences,catalog:{presentationTypeObserved:"GHOST_MANNEQUIN",background:"PASS",shapeNaturalness:"PASS",garmentVisibility:"PASS",composition:"PASS",artifacts:"PASS",ghostMannequin:"PASS"},unresolvedQuestions:[]}; }
function historical(relative) {
  const envelope = JSON.parse(fs.readFileSync(path.join(__dirname, "..", relative), "utf8"));
  const raw = JSON.parse(envelope.raw);
  const output = raw.steps.find(step => step.type === "model_output");
  return JSON.parse(output.content.map(part => part.text || "").join(""));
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
test("historical Carbon Chelsea response remains a practical accept", () => {
  const record = historical(".local_audit/catalog_identity_intelligent_observations_v2_9_2026-11-12/authorized_chelsea_gemini_4_carbon_v2_9_2026-11-12/model_response.json");
  const result = evaluate(record, requirement);
  assert.equal(result.practicalRecognizabilityVerdict, "ACCEPT");
  assert.equal(result.catalogQualityVerdict, "PASS");
});
test("characteristic moved distressing remains a reject", () => {
  const record = observation([detail({featureType:"DISTRESSING",differenceType:"MOVED",identitySalience:"DEFINING",practicalImpact:"IDENTITY_BREAKING",impactReason:"characteristic rip moved"})]);
  assert.equal(evaluate(record, requirement).overallVerdict, "FAIL");
});
