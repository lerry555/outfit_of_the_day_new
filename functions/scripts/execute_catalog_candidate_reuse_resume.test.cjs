"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {SMOG_ID,parseSingleItem,actionFor,expectedReplay,activationFor,safeStopped,createExecutor}=require("./execute_catalog_candidate_reuse_resume.cjs");

const accept={practicalRecognizabilityVerdict:"ACCEPT",catalogQualityVerdict:"PASS",overallVerdict:"PASS"};
const reject={practicalRecognizabilityVerdict:"REJECT",catalogQualityVerdict:"PASS",overallVerdict:"FAIL"};

test("single executor requires exactly one explicitly allowlisted wardrobe item",()=>{
  assert.equal(parseSingleItem(["--wardrobe-id=HnuW35HtioHHxnC5988y"]),"HnuW35HtioHHxnC5988y");
  assert.throws(()=>parseSingleItem([]),/CANDIDATE_REUSE_SINGLE_ITEM_REQUIRED_OR_NOT_ALLOWLISTED/);
  assert.throws(()=>parseSingleItem(["--wardrobe-id=a,b"]),/CANDIDATE_REUSE_SINGLE_ITEM_REQUIRED_OR_NOT_ALLOWLISTED/);
});
test("single executor has no implicit LIVE mode and forbids conflicting actions",()=>{
  assert.equal(actionFor([]),"DRY_RUN");
  assert.equal(actionFor(["--execute-owner-approved-candidate-reuse"]),"EXECUTE");
  assert.throws(()=>actionFor(["--execute-owner-approved-candidate-reuse","--stop-owner-approved-candidate-reuse"]),/CANDIDATE_REUSE_ACTION_CONFLICT/);
});
test("accepted reuse canary permits zero provider calls while SMOG alone permits four",()=>{
  assert.deepEqual(expectedReplay("HnuW35HtioHHxnC5988y",accept),{accept:true,repairableReject:false,maxProviderCalls:0});
  assert.deepEqual(expectedReplay(SMOG_ID,reject),{accept:false,repairableReject:true,maxProviderCalls:4});
  assert.throws(()=>expectedReplay("HnuW35HtioHHxnC5988y",reject),/SINGLE_ACCEPT_REPLAY_NOT_CONFIRMED/);
});
test("activation scope contains exactly one job and prompt audit is SMOG-only",()=>{
  const normal=activationFor({rolloutId:"r",expiresAtMs:1,resumeQueueId:"q",itemId:"HnuW35HtioHHxnC5988y"});
  assert.deepEqual(normal.allowedQueueIds,["q"]);assert.equal(normal.maxApprovedItems,1);assert.equal(normal.promptAuditEnabled,false);
  const smog=activationFor({rolloutId:"r",expiresAtMs:1,resumeQueueId:"q",itemId:SMOG_ID});
  assert.deepEqual(smog.promptAuditAllowedQueueIds,["q"]);assert.equal(smog.promptAuditEnabled,true);
});
test("safe stopped invariant requires queue/provider off, kill switch on, no lease, no budget approval and empty scope",()=>{
  const safe={operations:{enabled:false,providerReady:false,killSwitch:true,activeLeases:0},budget:{approved:false,reservedEstimatedEur:0},control:{queueEnabled:false,providerReady:false,dispatchPaused:true,allowedQueueIds:[]}};
  assert.equal(safeStopped(safe),true);assert.equal(safeStopped({...safe,operations:{...safe.operations,killSwitch:false}}),false);assert.equal(safeStopped({...safe,control:{...safe.control,allowedQueueIds:["q"]}}),false);
});
test("single executor fail-closes control-plane cleanup even for an ambiguous terminal job",async()=>{
  const data={
    "catalogPhotoOperations/global":{enabled:true,providerReady:true,killSwitch:false,activeLeases:0},
    "catalogPhotoBudgets/current":{approved:true,reservedEstimatedEur:.2,rolloutBudgetEur:.8},
    "catalogPhotoCanaryControl/current":{rolloutId:"one",mode:"CANARY",maxApprovedItems:1,allowedQueueIds:["queue-one"]},
    "catalogPhotoQueue/queue-one":{state:"AMBIGUOUS"},
  },writes=[];
  const ref=path=>({path});const db={doc:ref,collection:name=>({doc:id=>ref(`${name}/${id}`)}),runTransaction:async callback=>callback({get:async target=>({data:()=>data[target.path]||{}}),set:(target,value)=>writes.push({path:target.path,value})})};
  const executor=createExecutor({db,bucket:{},store:{},clock:()=>7});
  const result=await executor.stop({rolloutId:"one",resumeQueueId:"queue-one",reason:"ambiguous"});
  assert.equal(result.kind,"CANDIDATE_REUSE_SINGLE_STOPPED_FAIL_CLOSED");
  assert.equal(writes.find(write=>write.path==="catalogPhotoOperations/global").value.killSwitch,true);
  assert.equal(writes.find(write=>write.path==="catalogPhotoCanaryControl/current").value.dispatchPaused,true);
  assert.equal(writes.find(write=>write.path==="catalogPhotoBudgets/current").value.approved,false);
});
