"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {createCatalogPhotoQueueWorker}=require("./catalog_photo_queue_runtime_v1");
const sha=x=>createHash("sha256").update(x).digest("hex");

function fixture({timeout=false, verdict="REVIEW", snapshot=null, fenceKind="DISPATCH_INTENT_RECORDED", sourceChanged=false, candidateChanged=false}={}) {
  const source=Buffer.from("source"),candidate=Buffer.from("candidate"); let queue={
    queueId:"audit-q",uid:"owner",itemId:"item",sourceStoragePath:"wardrobe/owner/item.jpg",sourceSha256:sha(source),sourceGeneration:"s1",leaseToken:"lease",state:"CLAIMED_NOT_DISPATCHED",
    generationModel:"g",validationModel:"gemini-4-carbon",validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:"minimal",generationCalls:1,validationCalls:0,
    repairEnabled:false,maxRepairAttempts:0,bestEffortEnabled:false,publishDisabled:true,auditOnly:true,candidateAuditRevalidationEnabled:true,
    wardrobeTypeSnapshot:snapshot===null?{version:"wardrobe-type-context-v1",wardrobeType:"male",provenance:"user_style_preferences"}:snapshot,
    candidate:{storagePath:"wardrobe_ai_candidates/owner/item/original/c.jpg",sha256:sha(candidate),generation:"c1",contentType:"image/jpeg"},
    candidateAuditRevalidation:{kind:"CANDIDATE_AUDIT_REVALIDATION_V1",runtimeMarker:"catalog-candidate-audit-revalidation-runtime-v1",candidateGeneration:"c1"},
  }; const calls={generation:0,validation:0,approve:0,finalize:0};
  const reader={read:async path=>{if(path===queue.sourceStoragePath)return {bytes:sourceChanged?Buffer.from("changed-source"):source,generation:sourceChanged?"s2":"s1",contentType:"image/jpeg"};if(path===queue.candidate.storagePath)return {bytes:candidateChanged?Buffer.from("changed-candidate"):candidate,generation:candidateChanged?"c2":"c1",contentType:"image/jpeg"};throw Error("MISSING");}};
  const store={get:async()=>queue,recordDispatchIntent:async()=>{throw Error("GENERIC_DISPATCH_MUST_NOT_RUN");},recordCandidateAuditRevalidationValidationIntent:async({sourceEvidence,candidateEvidence})=>{assert.equal(sourceEvidence.sha256,sha(source));assert.equal(candidateEvidence.sha256,sha(candidate));if(fenceKind!=="DISPATCH_INTENT_RECORDED")return {kind:fenceKind};queue={...queue,state:"DISPATCH_INTENT_RECORDED",dispatchPhase:"VALIDATION",validationCalls:1};return {kind:"DISPATCH_INTENT_RECORDED",requestId:"audit-request"};},finalizeCandidateAuditPreDispatchFailure:async input=>{calls.finalize++;return {state:"FALLBACK",...input};},finalize:async input=>{calls.finalize++;return {kind:"FINALIZED",...input};},approve:async()=>{calls.approve++;throw Error("APPROVE_MUST_NOT_RUN");}};
  const worker=createCatalogPhotoQueueWorker({db:{},queueStore:store,sourceReader:reader,candidateReader:reader,candidateWriter:{write:async()=>{calls.generation++;throw Error("WRITER_MUST_NOT_RUN");}},generator:{generate:async()=>{calls.generation++;throw Error("GENERATOR_MUST_NOT_RUN");}},validator:{validate:async input=>{calls.validation++;assert.equal(input.job.wardrobeTypeSnapshot.wardrobeType,"male");assert.equal(input.job.validationRequestId,"audit-request");if(timeout)throw Error("Carbon TimeoutError");return {practicalRecognizabilityVerdict:verdict==="PASS"?"ACCEPT":verdict,catalogQualityVerdict:verdict==="PASS"?"PASS":"REVIEW",overallVerdict:verdict==="PASS"?"PASS":"REVIEW",validationObservation:{schemaVersion:"catalog-identity-observation-v3.2",differences:[]},usageMetadata:{inputTokens:10,outputTokens:2}};}},configProvider:async()=>({}),estimateEur:.1,logger:{error(){}}});
  return {worker,calls};
}

test("audit-only candidate revalidation reaches Carbon once with the immutable profile and never mutates publication paths",async()=>{
  const {worker,calls}=fixture({verdict:"REVIEW"});const result=await worker.processClaim("audit-q","lease");
  assert.equal(result.kind,"FINALIZED");assert.equal(result.state,"AUDIT_COMPLETED");assert.equal(result.reason,"CANDIDATE_AUDIT_REVALIDATION_COMPLETED_NO_PUBLICATION");
  assert.deepEqual(calls,{generation:0,validation:1,approve:0,finalize:1});
});
test("audit-only timeout is ambiguous and has no automatic second request",async()=>{
  const {worker,calls}=fixture({timeout:true});const result=await worker.processClaim("audit-q","lease");
  assert.equal(result.state,"AMBIGUOUS");assert.deepEqual(calls,{generation:0,validation:1,approve:0,finalize:1});
});
test("audit-only candidate revalidation fails closed before Carbon for an invalid stored profile snapshot",async()=>{
  for(const snapshot of [{version:"wrong",wardrobeType:"male",provenance:"user_style_preferences"},{version:"wardrobe-type-context-v1",wardrobeType:"male"},false]){
    const {worker,calls}=fixture({snapshot});const result=await worker.processClaim("audit-q","lease");
    assert.equal(result.state,"FALLBACK");assert.equal(result.reason,"CANDIDATE_AUDIT_REVALIDATION_UNAVAILABLE");assert.deepEqual(calls,{generation:0,validation:0,approve:0,finalize:1});
  }
});
test("audit-only candidate revalidation does not call Carbon when its atomic dispatch fence is stale",async()=>{
  const {worker,calls}=fixture({fenceKind:"CANDIDATE_AUDIT_REVALIDATION_CATALOG_STALE"});const result=await worker.processClaim("audit-q","lease");
  assert.equal(result.state,"FALLBACK");assert.equal(result.reason,"CANDIDATE_AUDIT_REVALIDATION_CANDIDATE_AUDIT_REVALIDATION_CATALOG_STALE");assert.deepEqual(calls,{generation:0,validation:0,approve:0,finalize:1});
});
test("audit-only candidate revalidation rejects changed source or candidate before its Carbon intent",async()=>{
  for(const options of [{sourceChanged:true},{candidateChanged:true}]){
    const {worker,calls}=fixture(options),result=await worker.processClaim("audit-q","lease");
    assert.equal(result.state,"REJECTED");assert.deepEqual(calls,{generation:0,validation:0,approve:0,finalize:1});
  }
});
