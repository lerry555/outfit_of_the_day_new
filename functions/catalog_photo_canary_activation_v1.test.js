"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createCanaryConfigProvider}=require("./catalog_photo_canary_activation_v1");
const id="a".repeat(64);
function db(control,budget){return {doc:()=>({get:async()=>({exists:!!control,data:()=>control})}),collection:()=>({doc:()=>({get:async()=>({exists:!!budget,data:()=>budget})})})};}
test("Firestore scope cannot activate dispatch without both code-owned capabilities",async()=>{
 const control={mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"r",expiresAtMs:Date.now()+10000,maxApprovedItems:1,allowedQueueIds:[id]};
 const budget={approved:true,pricingVerified:true,expiresAtMs:Date.now()+10000,maxEstimatedEur:.5};
 assert.deepEqual(await createCanaryConfigProvider({db:db(control,budget),codeCanaryCapability:false,codeProviderBinding:true})(),{queueEnabled:false,providerReady:false});
 assert.deepEqual(await createCanaryConfigProvider({db:db(control,budget),codeCanaryCapability:true,codeProviderBinding:false})(),{queueEnabled:false,providerReady:false});
 const active=await createCanaryConfigProvider({db:db(control,budget),codeCanaryCapability:true,codeProviderBinding:true,providerConfig:{generationModel:"g",validationModel:"v",imageSize:"1K"}})();
 assert.equal(active.activation.rolloutId,"r");assert.equal(active.budget.maxEstimatedEur,.5);
});

test("configuration-read failure is fail-closed before any transport can be enabled",async()=>{
 const unavailable={doc:()=>({get:async()=>{throw new Error("FIRESTORE_UNAVAILABLE");}}),collection:()=>({doc:()=>({get:async()=>({exists:false,data:()=>({})})})})};
 // The production code-owned OFF state does not even read Firestore.
 assert.deepEqual(await createCanaryConfigProvider({db:unavailable})(),{queueEnabled:false,providerReady:false});
 await assert.rejects(createCanaryConfigProvider({db:unavailable,codeCanaryCapability:true,codeProviderBinding:true})(),/FIRESTORE_UNAVAILABLE/);
});
