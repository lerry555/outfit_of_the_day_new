"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {createCatalogPhotoQueueWorker} = require("./catalog_photo_queue_runtime_v1");
const sha = value => createHash("sha256").update(value).digest("hex");
const pass = {practicalRecognizabilityVerdict:"ACCEPT", catalogQualityVerdict:"PASS", overallVerdict:"PASS", usageMetadata:{inputTokens:1, outputTokens:1}};

function fixture({timeout = false} = {}) {
  const source = Buffer.from("source");
  const candidate = Buffer.from("candidate");
  const calls = {generation:0, validation:0, approve:0};
  let queue = {
    queueId:"q", uid:"u", itemId:"i", sourceStoragePath:"wardrobe/u/i.jpg", sourceSha256:sha(source), sourceGeneration:"s1",
    leaseToken:"lease", state:"CLAIMED_NOT_DISPATCHED", generationModel:"g", validationModel:"c", validationPolicyVersion:"carbon-v3.2",
    imageSize:"1K", generationThinkingLevel:"minimal", repairEnabled:true, maxRepairAttempts:3, bestEffortEnabled:true,
    generationCalls:1, validationCalls:0,
    candidate:{id:"c", storagePath:"wardrobe_ai_candidates/u/i/q/c.jpg", sha256:sha(candidate), generation:"c1", contentType:"image/jpeg", downloadUrl:"https://example.invalid/c"},
    candidateValidationRecoveryEnabled:true,
    candidateValidationRecovery:{kind:"CANDIDATE_VALIDATION_RECOVERY_V1", runtimeMarker:"catalog-candidate-validation-recovery-runtime-v1", candidateGeneration:"c1"},
  };
  const queueStore = {
    get: async () => queue,
    recordDispatchIntent: async ({phase}) => {
      assert.equal(phase, "VALIDATION");
      queue = {...queue, state:"DISPATCH_INTENT_RECORDED", dispatchPhase:"VALIDATION", validationCalls:1};
      return {kind:"DISPATCH_INTENT_RECORDED", requestId:"new-validation-id"};
    },
    approve: async input => { calls.approve++; assert.equal(input.queueId, "q"); return {kind:"APPROVED"}; },
    finalize: async input => ({kind:"FINALIZED", ...input}),
  };
  const reader = {read: async path => {
    if (path === queue.sourceStoragePath) return {bytes:source, generation:"s1", contentType:"image/jpeg"};
    if (path === queue.candidate.storagePath) return {bytes:candidate, generation:"c1", contentType:"image/jpeg"};
    throw Error("MISSING");
  }};
  const worker = createCatalogPhotoQueueWorker({
    db:{}, queueStore, sourceReader:reader, candidateReader:reader,
    candidateWriter:{write:async()=>{calls.generation++; throw Error("GENERATION_MUST_NOT_RUN");}},
    generator:{generate:async()=>{calls.generation++; throw Error("GENERATION_MUST_NOT_RUN");}},
    validator:{validate:async input => {
      calls.validation++;
      assert.equal(input.job.validationRequestId, "new-validation-id");
      if (timeout) { const error = Error("Carbon timeout"); error.name = "TimeoutError"; throw error; }
      return pass;
    }},
    configProvider:async()=>({}), estimateEur:.1, logger:{error(){}},
  });
  return {worker, calls};
}

test("candidate-only recovery validates the persisted candidate once and never regenerates", async () => {
  const {worker, calls} = fixture();
  const result = await worker.processClaim("q", "lease");
  assert.equal(result.kind, "APPROVED");
  assert.deepEqual(calls, {generation:0, validation:1, approve:1});
});

test("candidate-only recovery preserves an unknown Carbon result as ambiguous without regeneration", async () => {
  const {worker, calls} = fixture({timeout:true});
  const result = await worker.processClaim("q", "lease");
  assert.equal(result.state, "AMBIGUOUS");
  assert.equal(result.reason, "Carbon timeout");
  assert.deepEqual(calls, {generation:0, validation:1, approve:0});
});
