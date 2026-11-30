"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {evaluate, decideSecond} = require("./catalog_photo_policy_v3_2");

const anchors = {confidence:.92,brandPreserved:true,categoryPreserved:true,silhouettePreserved:true,dominantGraphicPreserved:true,rationale:"dominant product identity preserved"};
const colour = {confidence:.92,colourFamilyPreserved:true,colourLayoutPreserved:true,materialWashPreserved:true,rationale:"same colour family layout and wash"};
function d(overrides = {}) { return {id:"d",featureType:"LABEL",originalAppearance:"small sewn inner label",candidateAppearance:"small printed inner label",differenceType:"TEXT_DISTORTION",visibility:{original:"PARTIAL",candidate:"PARTIAL"},evidenceStrength:"CONFIRMED",identitySalience:"LOW",practicalImpact:"MINOR",impactReason:"not visible in normal app view",uncertaintyReason:"",identityCritical:"CONDITIONAL",visualSalience:"LOW",mobileVisibility:"DETAIL_ONLY",readability:"NOT_READABLE",confidence:.92,brandAnchorPreserved:true,candidateRepresentsDifferentKnownIdentity:false,decisionRationale:"same product anchors; micro detail only",colourDifferenceCause:{kind:"NOT_ASSESSABLE",confidence:.9,rationale:"not a colour difference"},...overrides}; }
function o(differences = [d()], extra = {}) { return {schemaVersion:"catalog-identity-observation-v3.2",differences,catalog:{presentationTypeObserved:"PRODUCT_STUDIO",background:"PASS",shapeNaturalness:"PASS",garmentVisibility:"PASS",composition:"PASS",artifacts:"PASS",ghostMannequin:"NOT_REQUIRED",artifactSeverity:"NONE",artifactRationale:"clean catalog result",},unresolvedQuestions:[],identityAnchors:{...anchors},colourIdentityAnchor:{...colour},...extra}; }
const verdict = (record, requirement = {}) => evaluate(record, requirement);

test("detail-only inner label and tiny text distortion pass when anchors are confirmed", () => {
  const record = o([d({identityCritical:"HARD",practicalImpact:"MATERIAL"})], {catalog:{...o().catalog,artifacts:"FAIL",artifactSeverity:"MATERIAL",artifactRationale:"only micro label reconstruction"}});
  const result = verdict(record);
  assert.equal(result.overallVerdict,"PASS");
  assert.equal(result.publishEligible,true);
  assert.equal(result.unsubstantiatedArtifactReviewIgnored,true);
});
test("cleaning stains lint and wrinkles is tolerated", () => {
  const clean = d({featureType:"SURFACE_CONDITION",differenceType:"ALTERED",identityCritical:"NONE",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"MATERIAL",decisionRationale:"removed lint wrinkles and temporary dirt"});
  assert.equal(verdict(o([clean])).overallVerdict,"PASS");
});
test("minor collar seam and closure-position differences outside preview salience pass", () => {
  const collar = d({featureType:"SEAM",differenceType:"ALTERED",identityCritical:"HARD",visualSalience:"LOW",mobileVisibility:"DETAIL_ONLY",practicalImpact:"MATERIAL"});
  const zip = d({id:"zip",featureType:"ZIP",differenceType:"PERSPECTIVE_ONLY",identityCritical:"NONE",visualSalience:"MEDIUM",mobileVisibility:"PREVIEW_VISIBLE",practicalImpact:"NONE"});
  assert.equal(verdict(o([collar,zip])).overallVerdict,"PASS");
});
test("same-family shade changes from lighting or white balance pass", () => {
  for (const cause of ["LIGHTING_NORMALIZATION","WHITE_BALANCE","BACKGROUND_CAST"]) {
    const shade = d({featureType:"COLOUR",differenceType:"COLOUR_CHANGED",visualSalience:"MEDIUM",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"MINOR",identityCritical:"CONDITIONAL",colourDifferenceCause:{kind:cause,confidence:.86,rationale:"same red/burgundy family under different lighting"}});
    assert.equal(verdict(o([shade])).overallVerdict,"PASS",cause);
  }
});
test("colour ambiguity with preserved colour anchors is not automatically rejected", () => {
  const ambiguous = d({featureType:"COLOUR",differenceType:"COLOUR_CHANGED",visualSalience:"MEDIUM",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"MINOR",colourDifferenceCause:{kind:"NOT_ASSESSABLE",confidence:.55,rationale:"source lighting prevents exact cause"}});
  assert.equal(verdict(o([ambiguous])).overallVerdict,"PASS");
});
test("confirmed different dominant colour family, wash or colour layout rejects", () => {
  for (const kind of ["COLOUR_FAMILY_CHANGED","WASH_CHANGED","COLOUR_LAYOUT_CHANGED"]) {
    const change = d({featureType:"COLOUR",differenceType:"COLOUR_CHANGED",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"IDENTITY_BREAKING",colourDifferenceCause:{kind,confidence:.95,rationale:"confirmed visible product colour identity change"}});
    assert.equal(verdict(o([change])).overallVerdict,"FAIL",kind);
  }
});
test("large confirmed changed logo, readable word, silhouette and distressing reject", () => {
  const cases = [
    d({featureType:"LOGO",differenceType:"ALTERED",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"IDENTITY_BREAKING",brandAnchorPreserved:false}),
    d({featureType:"TEXT",differenceType:"TEXT_DISTORTION",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",readability:"READABLE",practicalImpact:"MATERIAL"}),
    d({featureType:"CUT",differenceType:"SHAPE_CHANGED",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"MATERIAL"}),
    d({featureType:"DISTRESSING",differenceType:"MOVED",identityCritical:"HARD",visualSalience:"MEDIUM",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"MATERIAL"}),
  ];
  for (const detail of cases) assert.equal(verdict(o([detail])).overallVerdict,"FAIL",detail.featureType);
});
test("confirmed source-unsupported body contour rejects while probable contour remains review", () => {
  const confirmed = d({featureType:"CUT",differenceType:"UNSUPPORTED_BODY_CONTOUR",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"MATERIAL",originalAppearance:"straight relaxed torso with wide armholes",candidateAppearance:"cinched waist and added bust/hip contour",confidence:.86});
  const rejected = verdict(o([confirmed]));
  assert.equal(rejected.overallVerdict,"FAIL");
  assert.equal(rejected.repairableIdentityFailure,true);
  const probable = d({...confirmed,evidenceStrength:"PROBABLE",confidence:.72});
  assert.equal(verdict(o([probable])).overallVerdict,"REVIEW");
});
test("legacy V3.2 observation without body contour stays compatible", () => {
  assert.equal(verdict(o([d({featureType:"CUT",differenceType:"SHAPE_CHANGED",practicalImpact:"MINOR",identityCritical:"NONE",visualSalience:"LOW",mobileVisibility:"DETAIL_ONLY"})])).overallVerdict,"PASS");
});
test("confirmed moved distressing and confirmed hardware remain strict but repair-eligible", () => {
  const distressing = verdict(o([d({featureType:"DISTRESSING",differenceType:"MOVED",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"IDENTITY_BREAKING"})]));
  const hardware = verdict(o([d({featureType:"HARDWARE",differenceType:"MISSING",identityCritical:"HARD",visualSalience:"MEDIUM",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"MATERIAL"})]));
  assert.equal(distressing.overallVerdict,"FAIL"); assert.equal(distressing.repairableIdentityFailure,true);
  assert.equal(hardware.overallVerdict,"FAIL"); assert.equal(hardware.repairableIdentityFailure,true);
});
test("a potential visible identity change with inadequate evidence remains review", () => {
  const uncertainLogo = d({featureType:"LOGO",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",practicalImpact:"MATERIAL",confidence:.65,evidenceStrength:"PROBABLE"});
  assert.equal(verdict(o([uncertainLogo])).overallVerdict,"REVIEW");
});
test("missing dominant anchors stays review rather than a permissive pass", () => {
  const result = verdict(o([], {identityAnchors:{...anchors,confidence:.78}}));
  assert.equal(result.overallVerdict,"REVIEW");
  assert.equal(result.publishEligible,false);
});
test("consistent positive anchors at 0.70 pass when every observed difference is tolerable", () => {
  const innerLabel = d({confidence:.70});
  const cleaned = d({id:"clean",featureType:"SURFACE_CONDITION",differenceType:"ALTERED",identityCritical:"NONE",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"MINOR",confidence:.70,decisionRationale:"cleaning lint and temporary creases"});
  const result = verdict(o([innerLabel, cleaned], {
    identityAnchors:{...anchors,confidence:.70},
    colourIdentityAnchor:{...colour,confidence:.70},
  }));
  assert.equal(result.overallVerdict,"PASS");
  assert.equal(result.publishEligible,true);
  assert.equal(result.review.reason,"V32_EVIDENCE_SUFFICIENT");
});
test("positive anchors at 0.70 remain review when the model states a material uncertainty", () => {
  const result = verdict(o([d({confidence:.70})], {
    identityAnchors:{...anchors,confidence:.70},
    colourIdentityAnchor:{...colour,confidence:.70},
    unresolvedQuestions:["The visible front construction panel may be missing; source occlusion prevents confirmation."],
  }));
  assert.equal(result.overallVerdict,"REVIEW");
  assert.equal(result.review.reason,"V32_ANCHOR_NOT_CONFIRMED");
});
test("a non-critical minor OTHER styling residual is tolerated but material OTHER is not", () => {
  const cord = d({featureType:"OTHER",identityCritical:"NONE",visualSalience:"MEDIUM",mobileVisibility:"PREVIEW_VISIBLE",practicalImpact:"MINOR",confidence:.70,decisionRationale:"standard hood drawstring styling normalization"});
  const allowed = verdict(o([cord], {identityAnchors:{...anchors,confidence:.70},colourIdentityAnchor:{...colour,confidence:.70}}));
  assert.equal(allowed.overallVerdict,"PASS");
  const structuralUnknown = verdict(o([d({featureType:"OTHER",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",practicalImpact:"MATERIAL",confidence:.70,evidenceStrength:"PROBABLE"})], {identityAnchors:{...anchors,confidence:.70},colourIdentityAnchor:{...colour,confidence:.70}}));
  assert.equal(structuralUnknown.overallVerdict,"REVIEW");
});
test("positive anchors at 0.70 never override a confirmed major identity error", () => {
  const changedLogo = d({featureType:"LOGO",differenceType:"ALTERED",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",practicalImpact:"IDENTITY_BREAKING",confidence:.95,brandAnchorPreserved:false});
  const result = verdict(o([changedLogo], {
    identityAnchors:{...anchors,confidence:.70,brandPreserved:false},
    colourIdentityAnchor:{...colour,confidence:.70},
  }));
  assert.equal(result.overallVerdict,"FAIL");
  assert.equal(result.review.kind,"CONFIRMED_IDENTITY_REJECT");
});
test("explicit confirmed minor evidence at 0.70 supports a practical pass", () => {
  const logoTexture = d({featureType:"LOGO",differenceType:"ALTERED",identityCritical:"NONE",visualSalience:"MEDIUM",mobileVisibility:"PREVIEW_VISIBLE",practicalImpact:"MINOR",confidence:.68,decisionRationale:"same logo; studio texture normalization"});
  const result = verdict(o([logoTexture], {identityAnchors:{...anchors,confidence:.70},colourIdentityAnchor:{...colour,confidence:.68}}));
  assert.equal(result.overallVerdict,"PASS");
});
test("confirmed prominent HARD distressing at 0.70 rejects and stays repair-eligible", () => {
  const moved = d({featureType:"DISTRESSING",differenceType:"MOVED",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",practicalImpact:"IDENTITY_BREAKING",confidence:.70,originalAppearance:"large rip on left thigh",candidateAppearance:"large rip on opposite right thigh"});
  const result = verdict(o([moved], {identityAnchors:{...anchors,confidence:.70,dominantGraphicPreserved:false},colourIdentityAnchor:{...colour,confidence:.70}}));
  assert.equal(result.overallVerdict,"FAIL");
  assert.equal(result.repairableIdentityFailure,true);
});
test("uncertain distressing never receives the relaxed critical path", () => {
  const moved = d({featureType:"DISTRESSING",differenceType:"MOVED",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",practicalImpact:"IDENTITY_BREAKING",confidence:.70,evidenceStrength:"PROBABLE",originalAppearance:"possible left rip",candidateAppearance:"possible right rip"});
  assert.equal(verdict(o([moved], {identityAnchors:{...anchors,confidence:.70,dominantGraphicPreserved:false},colourIdentityAnchor:{...colour,confidence:.70}})).overallVerdict,"REVIEW");
});
test("detail-only inner-label brand hallucination does not override otherwise preserved identity", () => {
  const labelBrand = d({featureType:"BRAND",differenceType:"ALTERED",identityCritical:"HARD",visualSalience:"LOW",mobileVisibility:"DETAIL_ONLY",practicalImpact:"IDENTITY_BREAKING",confidence:.70,brandAnchorPreserved:false,candidateRepresentsDifferentKnownIdentity:true,originalAppearance:"inner sinsay label",candidateAppearance:"inner s.Oliver label"});
  const result=verdict(o([labelBrand], {identityAnchors:{...anchors,confidence:.70,brandPreserved:false},colourIdentityAnchor:{...colour,confidence:.65}}));
  assert.equal(result.overallVerdict,"PASS");
});
test("conflicting or incomplete anchor evidence remains fail-closed", () => {
  const conflict = verdict(o([d({confidence:.70})], {
    identityAnchors:{...anchors,confidence:.70,dominantGraphicPreserved:false},
    colourIdentityAnchor:{...colour,confidence:.70},
  }));
  assert.equal(conflict.overallVerdict,"REVIEW");
  assert.throws(() => verdict({...o(),colourIdentityAnchor:{}}), /V32_COLOUR_ANCHOR_INVALID/);
});
test("presentation type mismatch alone does not fail a professional catalog image", () => {
  const result = verdict(o([], {catalog:{...o().catalog,presentationTypeObserved:"FLAT_LAY",ghostMannequin:"FAIL"}}), {requestedPresentationType:"GHOST_MANNEQUIN",requireGhostMannequin:true});
  assert.equal(result.overallVerdict,"PASS");
});
test("visible broken shape or unexplained material artifact still fails", () => {
  assert.equal(verdict(o([], {catalog:{...o().catalog,shapeNaturalness:"FAIL",artifactSeverity:"NONE"}})).overallVerdict,"FAIL");
  assert.equal(verdict(o([], {catalog:{...o().catalog,artifacts:"FAIL",artifactSeverity:"MATERIAL",artifactRationale:"broken sleeve geometry"}})).overallVerdict,"FAIL");
});
test("stored batch patterns replay as intended: micro-label pass, changed brand reject, and uncertain result review", () => {
  const label = d({featureType:"TEXT",differenceType:"TEXT_DISTORTION",identityCritical:"HARD",practicalImpact:"MATERIAL",visualSalience:"LOW",mobileVisibility:"DETAIL_ONLY",readability:"PARTIAL"});
  assert.equal(verdict(o([label], {catalog:{...o().catalog,artifacts:"FAIL",artifactSeverity:"MATERIAL",artifactRationale:"label only"}})).overallVerdict,"PASS");
  const wrongBrand = d({featureType:"BRAND",differenceType:"ALTERED",identityCritical:"HARD",visualSalience:"MEDIUM",mobileVisibility:"PREVIEW_VISIBLE",readability:"READABLE",practicalImpact:"IDENTITY_BREAKING",brandAnchorPreserved:false,candidateRepresentsDifferentKnownIdentity:true});
  assert.equal(verdict(o([wrongBrand], {identityAnchors:{...anchors,brandPreserved:false}})).overallVerdict,"FAIL");
  const unknownCut = d({featureType:"CUT",differenceType:"SHAPE_CHANGED",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",practicalImpact:"MATERIAL",confidence:.72,evidenceStrength:"PROBABLE"});
  assert.equal(verdict(o([unknownCut])).overallVerdict,"REVIEW");
});
test("second validation stays bounded and cannot turn two reviews into pass", () => {
  const colourGap = verdict(o([d({featureType:"COLOUR",differenceType:"COLOUR_CHANGED",visualSalience:"MEDIUM",mobileVisibility:"PREVIEW_VISIBLE",practicalImpact:"MATERIAL",colourDifferenceCause:{kind:"NOT_ASSESSABLE",confidence:.4,rationale:"colour anchor conflict"}})], {colourIdentityAnchor:{...colour,confidence:.75}}));
  // Missing colour confirmation is critical evidence, not a second-call bypass.
  assert.equal(colourGap.review.kind,"IDENTITY_CRITICAL");
  assert.equal(decideSecond({first:colourGap}).kind,"SECOND_NOT_ELIGIBLE");
});
test("schema and prior policy compatibility remain intact", () => {
  assert.throws(() => verdict({...o(),colourIdentityAnchor:{}}), /V32_COLOUR_ANCHOR_INVALID/);
  assert.equal(typeof require("./catalog_photo_policy_v3_1").evaluate,"function");
  assert.equal(typeof require("./catalog_photo_policy_v3_0").evaluate,"function");
});
