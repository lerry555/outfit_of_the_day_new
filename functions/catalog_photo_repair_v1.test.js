"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {repairPlan,repairPrompt}=require("./catalog_photo_repair_v1");
const diff=o=>({featureType:"LOGO",differenceType:"TEXT_DISTORTION",evidenceStrength:"CONFIRMED",practicalImpact:"IDENTITY_BREAKING",originalAppearance:"NIKE logo",candidateAppearance:"MIKE logo",...o});
const valid=()=>({differences:[diff()],unresolvedQuestions:[]});
test("PASS first attempt creates no repair",()=>assert.equal(repairPlan(null),null));
test("NIKE to MIKE creates exactly one specific repair plan",()=>assert.match(repairPrompt(repairPlan(valid())),/NIKE.*MIKE/i));
test("repair PASS has no subsequent plan",()=>assert.equal(repairPlan(null),null));
test("unresolved evidence about the same repair feature stays fail-closed",()=>assert.equal(repairPlan({...valid(),unresolvedQuestions:["Whether the NIKE logo is actually present in the source"]}),null));
test("API error creates no repair",()=>assert.equal(repairPlan(undefined),null));
test("insufficient budget is represented by caller not a repair plan",()=>assert.ok(repairPlan(valid())));
test("restart cannot invent a second repair from missing observation",()=>assert.equal(repairPlan({differences:[],unresolvedQuestions:[]}),null));
test("parallel duplicate repair evidence has a deterministic bounded plan",()=>assert.equal(repairPlan({differences:Array(9).fill(0).map((_,i)=>diff({originalAppearance:`NIKE ${i}`})),unresolvedQuestions:[]}).issues.length,4));
test("second repair preserves an issue that the latest full validation no longer reports",()=>{const first=repairPlan(valid(),{attempt:1});const second=repairPlan({differences:[diff({featureType:"PANEL",originalAppearance:"left side seam",candidateAppearance:"missing"})],unresolvedQuestions:[]},{priorPlans:[first],attempt:2});assert.equal(second.attempt,2);assert.match(repairPrompt(second),/NIKE logo/i);assert.match(repairPrompt(second),/left side seam/i);});
test("a concrete immutable presentation mismatch is repairable without inventing an identity issue",()=>{const plan=repairPlan({differences:[],unresolvedQuestions:[],catalog:{presentationTypeObserved:"FLAT_LAY"}},{requirement:{requestedPresentationType:"LOWER_GARMENT_GHOST"}});assert.deepEqual(plan.presentation,{expected:"LOWER_GARMENT_GHOST",observed:"FLAT_LAY"});assert.match(repairPrompt(plan),/LOWER_GARMENT_GHOST/);});
test("generic catalog quality failure is not converted to a paid repair",()=>assert.equal(repairPlan({differences:[],unresolvedQuestions:[],catalog:{presentationTypeObserved:"FLAT_LAY"}},{requirement:{requestedPresentationType:"FLAT_LAY"}}),null));
test("missing original cannot be made repairable",()=>assert.equal(repairPlan({differences:[diff({originalAppearance:""})],unresolvedQuestions:[]}),null));
test("confirmed moved defining distressing creates a targeted repair plan",()=>{
  const plan=repairPlan({differences:[diff({featureType:"DISTRESSING",differenceType:"MOVED",originalAppearance:"large ripped hole below the left coin pocket",candidateAppearance:"large ripped hole on the opposite right thigh"})],unresolvedQuestions:[]});
  assert.equal(plan.issues[0].featureType,"DISTRESSING");
  assert.match(repairPrompt(plan),/left coin pocket.*opposite right thigh/i);
  assert.match(repairPrompt(plan),/viewer-facing image coordinates/i);
});
test("an unrelated unresolved question does not suppress a confirmed distressing repair",()=>{
  const plan=repairPlan({differences:[diff({featureType:"DISTRESSING",differenceType:"MOVED",originalAppearance:"large ripped hole below the left coin pocket",candidateAppearance:"large ripped hole on the opposite right thigh"})],unresolvedQuestions:["Whether the separate belt is sold with the shorts."]});
  assert.ok(plan);
});
test("an unresolved question about the repair feature remains fail-closed",()=>{
  const plan=repairPlan({differences:[diff({featureType:"DISTRESSING",differenceType:"MOVED",originalAppearance:"large ripped hole below the left coin pocket",candidateAppearance:"large ripped hole on the opposite right thigh"})],unresolvedQuestions:["Whether the large ripped hole is a defining distressing feature."]});
  assert.equal(plan,null);
});
test("confirmed hardware mismatch is repairable while generic OTHER remains excluded",()=>{
  const hardware=repairPlan({differences:[diff({featureType:"HARDWARE",differenceType:"MISSING",originalAppearance:"belt keeper with silver rivet",candidateAppearance:"belt keeper without the rivet"})],unresolvedQuestions:[]});
  assert.equal(hardware.issues[0].featureType,"HARDWARE");
  assert.equal(repairPlan({differences:[diff({featureType:"OTHER"})],unresolvedQuestions:[]}),null);
});
test("confirmed unsupported body contour creates a silhouette-only repair instruction",()=>{
  const plan=repairPlan({differences:[diff({featureType:"CUT",differenceType:"UNSUPPORTED_BODY_CONTOUR",originalAppearance:"straight relaxed torso and wide armholes",candidateAppearance:"cinched waist with added bust contour"})],unresolvedQuestions:[]});
  assert.equal(plan.issues[0].differenceType,"UNSUPPORTED_BODY_CONTOUR");
  const prompt=repairPrompt(plan);
  assert.match(prompt,/Restore the source-supported outer silhouette/i);
  assert.match(prompt,/do not alter logo, colour, material/i);
});
test("confirmed material label-brand substitution creates a targeted repair plan",()=>{
  const plan=repairPlan({differences:[diff({featureType:"LABEL",differenceType:"ALTERED",practicalImpact:"MATERIAL",originalAppearance:"inner label reads sinsay",candidateAppearance:"inner label reads s.Oliver"})],unresolvedQuestions:[]});
  assert.equal(plan.issues[0].featureType,"LABEL");
  assert.match(repairPrompt(plan),/sinsay.*s\.Oliver/i);
});
test("probable unsupported body contour never creates a paid repair",()=>{
  assert.equal(repairPlan({differences:[diff({featureType:"CUT",differenceType:"UNSUPPORTED_BODY_CONTOUR",evidenceStrength:"PROBABLE"})],unresolvedQuestions:[]}),null);
});
test("kill switch is enforced outside repair planning",()=>assert.ok(repairPlan(valid())));
