"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const q=require("./catalog_photo_queue_v1");
const hash="a".repeat(64), item={uid:"u",id:"i",storagePath:"wardrobe/u/source.jpg",processing:{}};

test("queue skips an approved source and produces one deterministic identity per original version",()=>{
  const first=q.eligibleForQueue({item,sourceSha256:hash});
  assert.equal(first.ok,true);
  assert.equal(first.queueId,q.eligibleForQueue({item,sourceSha256:hash}).queueId);
  assert.notEqual(first.queueId,q.eligibleForQueue({item,sourceSha256:"b".repeat(64)}).queueId);
  const approved={...item,catalogPhoto:{state:"APPROVED",displayEligible:true,sourceStoragePath:item.storagePath,sourceSha256:hash,candidateSha256:hash,validation:{practicalRecognizabilityVerdict:"ACCEPT",catalogQualityVerdict:"PASS",overallVerdict:"PASS"}}};
  assert.equal(q.eligibleForQueue({item:approved,sourceSha256:hash}).code,"QUEUE_ALREADY_APPROVED");
});

test("pending image processing and invalid source identity never enter the queue",()=>{
  assert.equal(q.eligibleForQueue({item:{...item,processing:{cutout:"running"}},sourceSha256:hash}).code,"QUEUE_SOURCE_PROCESSING_PENDING");
  assert.equal(q.eligibleForQueue({item,sourceSha256:"bad"}).code,"QUEUE_SOURCE_HASH_INVALID");
});

test("global budget, kill switch and two-slot concurrency are independent gates",()=>{
  const operations={enabled:true,providerReady:true,killSwitch:false,activeLeases:1,maxConcurrentGenerations:2};
  const budget={pricingVerified:true,expiresAtMs:Date.now()+60000,committedEstimatedEur:.2,reservedEstimatedEur:.1,maxEstimatedEur:1};
  assert.equal(q.claimDecision({queueItem:{state:"PENDING"},operations,budget,estimateEur:.1}).ok,true);
  assert.equal(q.claimDecision({queueItem:{state:"PENDING"},operations:{...operations,activeLeases:2},budget,estimateEur:.1}).code,"QUEUE_CAPACITY_PAUSED");
  assert.equal(q.claimDecision({queueItem:{state:"PENDING"},operations:{...operations,killSwitch:true},budget,estimateEur:.1}).code,"QUEUE_KILL_SWITCH");
  assert.equal(q.claimDecision({queueItem:{state:"PENDING"},operations,budget:{...budget,maxEstimatedEur:.31},estimateEur:.1}).code,"QUEUE_GLOBAL_BUDGET_EXHAUSTED");
  const exactDecimal={...budget,committedEstimatedEur:18.970226000000007,reservedEstimatedEur:0,maxEstimatedEur:19.254939999999998};
  assert.equal(q.claimDecision({queueItem:{state:"PENDING"},operations,budget:exactDecimal,estimateEur:.284714}).ok,true);
  assert.equal(q.claimDecision({queueItem:{state:"PENDING"},operations,budget:{...exactDecimal,maxEstimatedEur:19.2548},estimateEur:.284714}).code,"QUEUE_GLOBAL_BUDGET_EXHAUSTED");
});

test("a 1,000-item scoped simulation never exceeds its five durable lease slots",()=>{
  const budget={pricingVerified:true,expiresAtMs:Date.now()+60000,committedEstimatedEur:0,reservedEstimatedEur:0,maxEstimatedEur:10000};
  let operations={enabled:true,providerReady:true,killSwitch:false,activeLeases:0,maxConcurrentGenerations:5};
  let started=0,completed=0,maxSeen=0;
  while(completed<1000){
    while(started<1000){const decision=q.claimDecision({queueItem:{state:"PENDING"},operations,budget,estimateEur:.01});if(!decision.ok)break;operations={...operations,activeLeases:decision.nextActiveLeases};started++;maxSeen=Math.max(maxSeen,operations.activeLeases);}
    assert.ok(operations.activeLeases<=5);const releases=Math.min(operations.activeLeases,3);operations={...operations,activeLeases:operations.activeLeases-releases};completed+=releases;
  }
  assert.equal(started,1000);assert.equal(completed,1000);assert.equal(maxSeen,5);
});

test("terminal ambiguous work is never eligible for an automatic repeat",()=>{
  assert.deepEqual(q.terminalResult({state:"AMBIGUOUS",generationCalls:1,validationCalls:0}),{state:"AMBIGUOUS",releaseLease:true,retryAutomatically:false,preserveFallback:true});
  assert.throws(()=>q.terminalResult({state:"AMBIGUOUS",generationCalls:2,validationCalls:0}),/SINGLE_ATTEMPT/);
});

test("recovery identity is deterministic but requires an explicit distinct rollout",()=>{
  const base={uid:"u",itemId:"i",sourceStoragePath:"wardrobe/u/source.jpg",sourceSha256:hash};
  const first=q.recoveryQueueId({...base,recoveryRolloutId:"canary-recovery-001"});
  assert.equal(first,q.recoveryQueueId({...base,recoveryRolloutId:"canary-recovery-001"}));
  assert.notEqual(first,q.recoveryQueueId({...base,recoveryRolloutId:"canary-recovery-002"}));
  assert.notEqual(first,q.queueId(base));
  assert.throws(()=>q.recoveryQueueId({...base,recoveryRolloutId:"x"}),/RECOVERY_ROLLOUT_INVALID/);
});

test("Carbon fallback retry identity is separate from normal and pre-dispatch recovery identities",()=>{
  const base={uid:"u",itemId:"i",sourceStoragePath:"wardrobe/u/source.jpg",sourceSha256:hash};
  const retry=q.fallbackRetryQueueId({...base,retryRolloutId:"carbon-retry-001"});
  assert.equal(retry,q.fallbackRetryQueueId({...base,retryRolloutId:"carbon-retry-001"}));
  assert.notEqual(retry,q.queueId(base));
  assert.notEqual(retry,q.recoveryQueueId({...base,recoveryRolloutId:"carbon-retry-001"}));
  assert.throws(()=>q.fallbackRetryQueueId({...base,retryRolloutId:"x"}),/FALLBACK_RETRY_ROLLOUT_INVALID/);
});

test("presentation canary identity is deterministic and isolated from normal processing",()=>{
  const base={uid:"u",itemId:"i",sourceStoragePath:"wardrobe/u/source.jpg",sourceSha256:hash};
  const canary=q.presentationCanaryQueueId({...base,canaryRolloutId:"clean-product-v1-001"});
  assert.equal(canary,q.presentationCanaryQueueId({...base,canaryRolloutId:"clean-product-v1-001"}));
  assert.notEqual(canary,q.queueId(base));
  assert.notEqual(canary,q.fallbackRetryQueueId({...base,retryRolloutId:"clean-product-v1-001"}));
  assert.throws(()=>q.presentationCanaryQueueId({...base,canaryRolloutId:"x"}),/PRESENTATION_CANARY_ROLLOUT_INVALID/);
});

test("fresh regeneration identity is distinct per immutable rollout",()=>{
  const base={uid:"u",itemId:"i",sourceStoragePath:"wardrobe/u/source.jpg",sourceSha256:hash};
  const first=q.freshRegenerationQueueId({...base,freshRolloutId:"wardrobe-refresh-001"});
  assert.equal(first,q.freshRegenerationQueueId({...base,freshRolloutId:"wardrobe-refresh-001"}));
  assert.notEqual(first,q.freshRegenerationQueueId({...base,freshRolloutId:"wardrobe-refresh-002"}));
  assert.notEqual(first,q.queueId(base));
});
