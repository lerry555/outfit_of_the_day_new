"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {planBackfill,requireExplicitEnqueue,enqueuePlannedBatch}=require("./catalog_photo_backfill_planner_v1");
const h="a".repeat(64), path="wardrobe/u/a.jpg";
test("dry-run plans eligibility without a count cap and protects approved",()=>{
 const items=Array.from({length:101},(_,i)=>({uid:"u",id:`i${i}`,storagePath:`wardrobe/u/${i}.jpg`,processing:{cutout:"done",product:"done"}}));
 items[0].catalogPhoto={state:"APPROVED",displayEligible:true,sourceStoragePath:items[0].storagePath,sourceSha256:h,candidateSha256:h,validation:{practicalRecognizabilityVerdict:"ACCEPT",catalogQualityVerdict:"PASS",overallVerdict:"PASS"}};
 const sources=new Map(items.map(i=>[i.storagePath,{sha256:h}])); const plan=planBackfill({items,sourceByPath:sources,estimateEur:.05});
 assert.equal(plan.counts.APPROVED_SKIP,1); assert.equal(plan.counts.ELIGIBLE,100); assert.equal(plan.estimatedEligibleEur,5);
});
test("enqueue requires independent explicit project and rollout confirmations",()=>{
 assert.throws(()=>requireExplicitEnqueue({mode:"ENQUEUE",projectId:"p",rolloutId:"r"}));
 assert.equal(requireExplicitEnqueue({mode:"ENQUEUE",projectId:"p",rolloutId:"r",confirmProject:"p",confirmRollout:"r"}),true);
});
test("future enqueue rechecks source and uses the existing idempotent store",async()=>{
 const item={uid:"u",id:"one",storagePath:path,processing:{cutout:"done",product:"done"}}, plan=planBackfill({items:[item],sourceByPath:new Map([[path,{sha256:h}]])});
 const calls=[]; const result=await enqueuePlannedBatch({plan,queueStore:{enqueue:async x=>{calls.push(x);return {kind:"ENQUEUED"}}},currentByItemId:new Map([["one",item]]),sourceByPath:new Map([[path,{sha256:h}]]),providerConfig:{},projectId:"p",rolloutId:"r",confirmProject:"p",confirmRollout:"r"});
 assert.equal(result[0].kind,"ENQUEUED"); assert.equal(calls.length,1);
});
