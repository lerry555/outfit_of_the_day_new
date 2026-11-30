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

test("server control may select only a compiled immutable policy for new jobs",async()=>{
 const control={mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"r",expiresAtMs:Date.now()+10000,maxApprovedItems:1,allowedQueueIds:[id],validationPolicyVersion:"carbon-v3.2"};
 const budget={approved:true,pricingVerified:true,expiresAtMs:Date.now()+10000,maxEstimatedEur:.5};
 const active=await createCanaryConfigProvider({db:db(control,budget),codeCanaryCapability:true,codeProviderBinding:true,providerConfig:{validationPolicyVersion:"carbon-v2.9"}})();
 assert.equal(active.validationPolicyVersion,"carbon-v3.2");
 const invalid={...control,validationPolicyVersion:"carbon-v999"};
 assert.deepEqual(await createCanaryConfigProvider({db:db(invalid,budget),codeCanaryCapability:true,codeProviderBinding:true})(),{queueEnabled:false,providerReady:false});
});

test("production-owned repair configuration is preserved in a newly issued immutable job",async()=>{
 const control={mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"r",expiresAtMs:Date.now()+10000,maxApprovedItems:1,allowedQueueIds:[id],validationPolicyVersion:"carbon-v3.2"};
 const budget={approved:true,pricingVerified:true,expiresAtMs:Date.now()+10000,maxEstimatedEur:.5};
 const active=await createCanaryConfigProvider({db:db(control,budget),codeCanaryCapability:true,codeProviderBinding:true,providerConfig:{generationModel:"g",validationModel:"v",validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:"minimal",repairEnabled:true,maxRepairAttempts:2}})();
 assert.equal(active.repairEnabled,true); assert.equal(active.maxRepairAttempts,2);
});

test("prompt audit requires an explicit control flag and immutable allowlist",async()=>{
 const control={mode:"LIMITED_LIVE",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"r",expiresAtMs:Date.now()+10000,maxApprovedItems:1,allowedQueueIds:[id],promptAuditEnabled:true,promptAuditAllowedQueueIds:[id]};
 const budget={approved:true,pricingVerified:true,expiresAtMs:Date.now()+10000,maxEstimatedEur:.5};
 const active=await createCanaryConfigProvider({db:db(control,budget),codeCanaryCapability:true,codeProviderBinding:true})();
 assert.equal(active.activation.promptAuditEnabled,true);assert.deepEqual(active.activation.promptAuditAllowedQueueIds,[id]);
 const disabled=await createCanaryConfigProvider({db:db({...control,promptAuditEnabled:false},budget),codeCanaryCapability:true,codeProviderBinding:true})();
 assert.equal(disabled.activation.promptAuditEnabled,false);
});
