"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createOpenAiOneBrainModelPortV2} = require("./openai_one_brain_model_port_v2");
const {createStylistModelRecoveryV2, STYLIST_MODEL_DEADLINE_CODE_V2} = require("./stylist_model_deadline_v2");
const OLD = "gpt-5.6-terra", NEW = "gpt-6.1-terra";
const direct = {stage:"tools", request:{latestUserInput:"Co si mam dnes vecer obliect do divadla v Martine?"}, session:{}};
const plan = {kind:"tool_request", action:"none", locationQuery:"Martin", locationTargetField:"eventLocation",
  wardrobeScope:"full_relevant", replaceItemIds:[], retainItemIds:[], allowedSlots:[], allowedCategories:[], selectionAction:"generate_outfit", selectionHandoffIntent:"generate_outfit",
  selectionConstraints:["closed footwear"], patch:{weatherRequired:true, weatherLocationField:"eventLocation"}};
function port(config = {}) {
  const calls = [];
  return {calls, brain:createOpenAiOneBrainModelPortV2({...config, executeStructured:async (spec, trace) => {
    calls.push({spec,trace});
    return spec.schemaName === "stylist_v2_one_brain_answer" ?
      {kind:"final",action:"chat",assistantText:"Confirmed."} :
      spec.schemaName === "stylist_v2_plain_advice" ? {outcome:"answer",assistantText:"Clean, simple styling advice."} : plan;
  }})};
}

test("server opt-in changes only model and permits bounded fallback; full schema, messages, weather handoff and result identical", async () => {
  const a=port(), b=port({newDirectPlannerEnabled:true});
  assert.deepEqual(await a.brain.brainTurn(direct), await b.brain.brainTurn(direct));
  assert.equal(a.calls[0].spec.model,OLD);
  assert.deepEqual(b.calls[0].spec,{...a.calls[0].spec,model:NEW});
  assert.deepEqual(a.calls[0].trace,{modelAttempt:1});
  assert.deepEqual(b.calls[0].trace,{modelAttempt:1,directPlannerFallback:true});
  assert.equal(b.calls.length,1);
});

test("rollout remains disabled by default, invalid config and client-supplied flags cannot activate it",async()=>{
  for(const config of [{},{newDirectPlannerEnabled:false},{newDirectPlannerEnabled:"true"}]){
    const p=port(config);
    await p.brain.brainTurn({...direct, newDirectPlannerEnabled:true,
      request:{...direct.request,clientCapabilities:{newDirectPlannerEnabled:true}}});
    assert.equal(p.calls[0].spec.model,OLD);
  }
});

test("only first eligible direct planner is upgraded; answer, repair and later planning retain old model",async()=>{
  const p=port({newDirectPlannerEnabled:true});
  await p.brain.brainTurn(direct);
  await p.brain.brainTurn({...direct,runtimeConstraints:{structuralRepair:{reason:"fixture"}}});
  await p.brain.brainTurn({...direct,stage:"answer"});
  await p.brain.brainTurn(direct);
  assert.deepEqual(p.calls.map(c=>c.spec.model),[NEW,OLD,OLD,OLD]);
  assert.equal(p.calls.filter(c=>c.trace.directPlannerFallback).length,1);
});

test("edit, pending, reference, structural repair and general advice preserve old routes",async()=>{
  for(const item of [
    {...direct,request:{latestUserInput:"Vymen iba nohavice do divadla dnes."}},
    {...direct,session:{conversationMemory:{pendingQuestion:{field:"destination"}}}},
    {...direct,referenceItems:[{id:"fixture",catalogEvidenceUrl:"https://fixture.invalid/x"}]},
    {...direct,runtimeConstraints:{structuralRepair:{reason:"fixture"}}},
    {...direct,request:{latestUserInput:"Co sa vseobecne nosi do divadla?"}},
  ]){
    const p=port({newDirectPlannerEnabled:true});
    await p.brain.brainTurn(item);
    assert.equal(p.calls[0].spec.model,OLD);
    assert.equal(p.calls[0].trace.directPlannerFallback,undefined);
  }
  const p=port({newDirectPlannerEnabled:true});
  await p.brain.brainTurn({...direct,request:{latestUserInput:"Hodia sa modre rifle ku bielej koseli?"}});
  assert.equal(p.calls[0].spec.model,"gpt-5.6-luna");
  await p.brain.brainTurn(direct);
  assert.equal(p.calls[1].spec.model,OLD);
});

test("active experiment wins over rollout and does not silently switch model on failure",async()=>{
  for(const qa of [false,true]){
    const p=port({newDirectPlannerEnabled:true,takePlannerQa:async()=>qa});
    await p.brain.brainTurn(direct);
    assert.equal(p.calls[0].spec.model,qa?NEW:OLD);
    assert.equal(p.calls[0].trace.directPlannerFallback,undefined);
  }
});

const fakeError=(status,providerErrorCode) => Object.assign(new Error("provider"),
  {code:"simple_agent_provider_failed",providerStatus:status,providerErrorCode});
const feature="stylist_v2_one_brain";
const modelRequest={model:NEW,reasoningEffort:"medium",schema:{type:"object"}, messages:[{role:"user",content:"fixture"}]};
function recoverFixture(firstError,{stage=feature,opts={},disabled=false}={}){
  const calls=[], logs=[];
  const now=Date.now();
  const logger={info(name,fields){logs.push({name,fields});},warn(){}};
  const options={feature:stage,turnStartedAt:now,logger,stageBudgetsMs:{[stage]:30},...opts};
  const wrap=createStylistModelRecoveryV2({...options,maxRecoveryMs:50,minRecoveryMs:10});
  const run=wrap(async(spec,trace)=>{
    calls.push({spec,trace});
    if(calls.length===1){if(firstError==="stall")return new Promise(()=>{});throw firstError;}
    return "recovered";
  },options);
  return {calls, logs, run: (spec=modelRequest,trace={directPlannerFallback:!disabled,modelAttempt:1})=>run(spec,trace)};
}

test("unsupported new model or stage deadline uses exactly one old-model recovery with same request and no extra transport retries",async()=>{
  for(const error of [fakeError(404,"model_not_found"),"stall"]){
    const f=recoverFixture(error);
    assert.equal(await f.run(),"recovered");
    assert.deepEqual(f.calls.map(c=>c.spec.model),[NEW,OLD]);
    assert.deepEqual(f.calls[1].spec,{...modelRequest,model:OLD});
    assert.equal(f.calls[1].trace.maxProviderAttempts,1);
    assert.equal(f.calls[1].trace.modelAttempt,2);
    assert.equal(f.logs.filter(c=>c.name==="STYLIST_V2_DIRECT_PLANNER_FALLBACK").length,1);
    if(error==="stall")assert.equal(f.calls[0].trace.signal.aborted,true);
  }
});

test("never fall back for quotas, unrelated 404, or non-planner stages; QA timeout stays on its model",async()=>{
  for(const err of [fakeError(429,"credit_balance_exhausted"),fakeError(404,"not_found"),fakeError(400,"invalid_request")]){
    const f=recoverFixture(err);
    await assert.rejects(f.run(), e=>e===err);
    assert.equal(f.calls.length,1);
  }
  const other=recoverFixture(fakeError(404,"model_not_found"),{stage:"stylist_v2_selector"});
  await assert.rejects(other.run());
  assert.equal(other.calls.length,1);
  const qa=recoverFixture("stall",{disabled:true});
  assert.equal(await qa.run(),"recovered");
  assert.deepEqual(qa.calls.map(c=>c.spec.model),[NEW,NEW]);
});

test("no recovery when original caller cancels or turn budget cannot reserve selection and review",async()=>{
  const cancel=new AbortController();
  cancel.abort(new Error("cancel"));
  const c=recoverFixture(fakeError(404,"model_not_found"));
  await assert.rejects(c.run(modelRequest,{directPlannerFallback:true,signal:cancel.signal}),/cancel/);
  assert.equal(c.calls.length,0);
  const f=recoverFixture(fakeError(404,"model_not_found"),{opts:{turnBudgetMs:15_000}});
  await assert.rejects(f.run(),{providerStatus:404});
  assert.equal(f.calls.length,1);
});


test("explicitly scheduled first-person visits can use a separate planner flag without forcing outfit generation",async()=>{
 const {isImplicitScheduledPlannerCandidateV2}=require("./openai_one_brain_model_port_v2");
 const examples=["Dnes o 18:00 idem na rodinnu oslavu do restauracie v Martine. Nie je predpisany dress code.",
   "Zajtra o 14:30 idem na vystavu do galerie v Ziline.","V piatok vecer pojdem do kina v Bratislave.","Zajtra rano ideme na stretnutie v Prahe."];
 for(const latestUserInput of examples){const input={...direct,request:{latestUserInput}};assert.equal(isImplicitScheduledPlannerCandidateV2(input),true,latestUserInput);
   const old=port({newDirectPlannerEnabled:true}),next=port({newDirectPlannerEnabled:true,newScheduledPlannerEnabled:true});
   assert.deepEqual(await old.brain.brainTurn(input),await next.brain.brainTurn(input));
   assert.equal(old.calls[0].spec.model,OLD);assert.deepEqual(next.calls[0].spec,{...old.calls[0].spec,model:NEW});
   assert.ok(next.calls[0].spec.schema.properties.action.enum.includes("chat"));
   assert.equal(JSON.parse(next.calls[0].spec.messages[1].content).intentHint,undefined);
   assert.deepEqual(next.calls[0].trace,{modelAttempt:1,directPlannerFallback:true});
 }
});

test("implicit scheduled rollout is default-off, excludes unrelated turns, and QA can compare the first exact account-bound request",async()=>{
 const {isImplicitScheduledPlannerCandidateV2}=require("./openai_one_brain_model_port_v2");
 const own={...direct,request:{latestUserInput:"Zajtra o 14:30 idem na vystavu do galerie v Ziline."}};
 for(const message of ["Zajtra o 15:00 idem do Bratislavy, kedy sa otvara muzeum?","Zajtra sa idem prejst.","Dnes o 18:00 mozno idem do Prahy.","Asi zajtra o 14:30 idem na vystavu do galerie v Ziline.","Kamarat napisal, ze zajtra o 14:30 idem do galerie v Ziline.","Dnes o 18:00 idem na vecierok v Martine. Povinne spolocenske topanky.","Dnes o 18:00 idem na turu v Ziline.","Dnes o 17:00 idem na formalny pohovor v Martine.","Keby zajtra o 14:30 idem do galerie v Prahe.","Dnes o 18:00 idem do Londyna a chcem kupit nohavice."]){
   const i={...own,request:{latestUserInput:message}};assert.equal(isImplicitScheduledPlannerCandidateV2(i),false,message);
   const p=port({newScheduledPlannerEnabled:true});await p.brain.brainTurn(i);assert.equal(p.calls[0].spec.model,OLD,message);
 }
 for(const extra of [{session:{revision:1}},{referenceItems:[{id:"fixture"}]},{session:{conversationMemory:{pendingQuestion:{field:"destination"}}}},{session:{currentOutfit:{itemIds:["fixture"]}}}]){
   assert.equal(isImplicitScheduledPlannerCandidateV2({...own,...extra}),false);
 }
 for(const qa of [false,true]){const p=port({newScheduledPlannerEnabled:true,takePlannerQa:async()=>qa});await p.brain.brainTurn(own);assert.equal(p.calls[0].spec.model,qa?NEW:OLD);assert.equal(p.calls[0].trace.directPlannerFallback,undefined);}
 const off=port({newScheduledPlannerEnabled:false});await off.brain.brainTurn(own);assert.equal(off.calls[0].spec.model,OLD);
 const later=port({newScheduledPlannerEnabled:true});await later.brain.brainTurn(own);await later.brain.brainTurn(own);assert.deepEqual(later.calls.map(c=>c.spec.model),[NEW,OLD]);
});


test("QA scope check is read-only and requires exact account, text, provider and live window",()=>{
 const {createPlannerQaV2}=require("./stylist_planner_qa_v2");const {createHash}=require("node:crypto");
 const text="Zajtra o 14:30 idem na vystavu do galerie v Ziline.";
 let now=100;const grant=JSON.stringify({uid:"owner",runId:"a".repeat(32),startsAtMs:now,expiresAtMs:now+600000,messageSha256:createHash("sha256").update(text).digest("hex")});
 const qa=createPlannerQaV2(grant,{clock:()=>now,db:{collection(){assert.fail("scope match must not reserve a slot");}}});
 const auth={uid:"owner",token:{sub:"owner",firebase:{sign_in_provider:"google.com"}}};
 assert.equal(qa.matchesTurn(auth,text),true);
 assert.equal(qa.matchesTurn(auth,text+"!"),false);
 assert.equal(qa.matchesTurn({...auth,uid:"other"},text),false);
 assert.equal(qa.matchesTurn({...auth,token:{...auth.token,firebase:{sign_in_provider:"anonymous"}}},text),false);
 now+=600000;assert.equal(qa.matchesTurn(auth,text),false);
});
