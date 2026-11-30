"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {isLive}=require("./catalog_photo_validation_canary_v1");
test("validation canary is fail-closed unless a non-expired explicit allowlist is active",()=>{
  const now=1_000;
  assert.equal(isLive({},now),false);
  assert.equal(isLive({mode:"CANARY",validationEnabled:true,dispatchPaused:false,expiresAtMs:999,allowedJobIds:["a"]},now),false);
  assert.equal(isLive({mode:"CANARY",validationEnabled:true,dispatchPaused:false,expiresAtMs:1001,allowedJobIds:[]},now),false);
  assert.equal(isLive({mode:"CANARY",validationEnabled:true,dispatchPaused:false,expiresAtMs:1001,allowedJobIds:["a"]},now),true);
});
