"use strict";
const test=require("node:test"),assert=require("node:assert/strict"); const {decideDispatch,queueAllowedByScope}=require("./catalog_photo_live_readiness_v1");
const now=100, budget={approved:true,pricingVerified:true,expiresAtMs:200,maxEstimatedEur:1};
const queueId="a".repeat(64);
test("all independent gates and a bounded CANARY allowlist are required",()=>{
 assert.equal(decideDispatch({activation:{mode:"OFF"},budget,nowMs:now}).ok,false);
 assert.equal(decideDispatch({activation:{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"r",expiresAtMs:200,maxApprovedItems:5},budget,nowMs:now}).ok,false);
 const readiness=decideDispatch({activation:{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"r",expiresAtMs:200,maxApprovedItems:5,allowedQueueIds:[queueId]},budget,nowMs:now});
 assert.equal(readiness.ok,true); assert.equal(queueAllowedByScope({readiness,queueId}),true); assert.equal(queueAllowedByScope({readiness,queueId:"b".repeat(64)}),false);
 assert.equal(decideDispatch({activation:{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"r",expiresAtMs:200,maxApprovedItems:5,allowedQueueIds:["a","b","c","d","e","f"].map(x=>x.repeat(64))},budget,nowMs:now}).ok,false);
});
