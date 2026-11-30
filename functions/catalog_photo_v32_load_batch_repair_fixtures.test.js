"use strict";
// Offline regression fixtures distilled from the twelve terminal observations
// in the owner-authorized V3.2 load batch.  They test orchestration only;
// they are not a claim that a mock can re-evaluate the photographs.
const test=require("node:test"),assert=require("node:assert/strict");
const {repairPlan}=require("./catalog_photo_repair_v1");
const confirmed=(featureType,originalAppearance="source feature",candidateAppearance="changed feature")=>({differences:[{featureType,differenceType:"ALTERED",evidenceStrength:"CONFIRMED",practicalImpact:"IDENTITY_BREAKING",originalAppearance,candidateAppearance}],unresolvedQuestions:[]});
const review=()=>({differences:[],unresolvedQuestions:["visual evidence is insufficient"]});
const cases=[
  ["3ylq88QIUzQEyAnM281I colour ambiguity",review(),null],
  ["DQ construction/label",confirmed("CUT"),"CUT"],
  ["fOP moved characteristic distressing",confirmed("DISTRESSING"),"DISTRESSING"],
  ["H9 altered TECPROOF text",confirmed("TEXT"),"TEXT"],
  ["Hnu corrupted sinsay label",confirmed("BRAND"),"BRAND"],
  ["i1 PRIMARK to PRIMARA",confirmed("BRAND","PRIMARK","PRIMARA"),"BRAND"],
  ["oDS label/trim",confirmed("BRAND"),"BRAND"],
  ["pMb wrong flat-lay profile",{differences:[],unresolvedQuestions:[],catalog:{presentationTypeObserved:"FLAT_LAY"}},"PRESENTATION"],
  ["Ql missing panels",confirmed("PANEL"),"PANEL"],
  ["RG sleeve uncertainty",review(),null],
  ["WZ material/scuff uncertainty",confirmed("MATERIAL"),null],
  ["XQ accepted source-equivalent",{differences:[],unresolvedQuestions:[]},null],
];
test("all twelve historical load-batch outcomes map to a bounded repair decision",()=>{
  for(const [name,observation,expected] of cases){
    const plan=repairPlan(observation,{requirement:{requestedPresentationType:"LOWER_GARMENT_GHOST"}});
    if(expected==="PRESENTATION") assert.equal(plan?.presentation?.expected,"LOWER_GARMENT_GHOST",name);
    else assert.equal(plan?.issues?.[0]?.featureType||null,expected,name);
  }
});
