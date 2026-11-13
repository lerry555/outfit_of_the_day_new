"use strict";
const test=require("node:test"),assert=require("node:assert/strict"); const {decideDispatch}=require("./catalog_photo_live_readiness_v1");
const now=100, budget={approved:true,pricingVerified:true,expiresAtMs:200,maxEstimatedEur:1};
test("all independent gates are required",()=>{assert.equal(decideDispatch({activation:{mode:"OFF"},budget,nowMs:now}).ok,false); assert.equal(decideDispatch({activation:{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"r",expiresAtMs:200,maxApprovedItems:5},budget,nowMs:now}).ok,true);});
