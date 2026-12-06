"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const admin = require("firebase-admin");
const {createFirestoreCatalogPhotoQueueStore} = require("./catalog_photo_queue_store_v1");
const {createCatalogPhotoQueueIssuer, createCatalogPhotoQueueWorker} = require("./catalog_photo_queue_runtime_v1");
const {sha256} = require("./catalog_photo_runtime_v1");
const {candidateReuseResumeQueueId} = require("./catalog_photo_queue_v1");

if(!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST||"")) throw Error("LOCAL_FIRESTORE_EMULATOR_REQUIRED");
const projectId = process.env.GCLOUD_PROJECT || "demo-catalog-queue-runtime";
if (!admin.apps.length) admin.initializeApp({projectId});
const db = admin.firestore();
const sources = new Map();
const generations = new Map();
const items = new Map();
const calls = {generation: 0, validation: 0};
let currentNow = Date.now();

const key = (uid, id) => `${uid}/${id}`;
function makeItem(uid, id, mode = "PASS") {
  const storagePath = `wardrobe/${uid}/${id}.jpg`;
  const data = {id, uid, storagePath, canonicalFamily: "sweatshirt", processing: {cutout: "done", product: "done"}, e2eMode: mode};
  items.set(key(uid, id), data);
  // Deliberately large, deterministic emulator-only fixtures exercise the
  // runtime's Buffer lifetime under the production concurrency limit of two.
  // They are not image data sent to any real provider.
  sources.set(storagePath, mode === "LARGE_LONG_PROVIDER"
    ? Buffer.alloc(20 * 1024 * 1024, id.charCodeAt(0) || 65)
    : Buffer.from(`source:${uid}:${id}`));
  generations.set(storagePath, "fixture-generation-1");
  return data;
}
async function clearCollection(name) {
  const snapshot = await db.collection(name).get();
  await Promise.all(snapshot.docs.map(doc => doc.ref.delete()));
}
async function reset() {
  for (const name of ["catalogPhotoQueue", "catalogPhotoOperations", "catalogPhotoBudgets", "catalogPhotoReplayAuthorizations", "catalogPhotoCandidateReuseAuthorizations", "users"]) await clearCollection(name);
  sources.clear(); generations.clear(); items.clear(); calls.generation = 0; calls.validation = 0; currentNow = Date.now();
  await db.collection("catalogPhotoOperations").doc("global").set({enabled: true, providerReady: true, killSwitch: false, activeLeases: 0, maxConcurrentGenerations: 2});
  await db.collection("catalogPhotoBudgets").doc("current").set({pricingVerified: true, expiresAtMs: Date.now() + 600000, maxEstimatedEur: 20, committedEstimatedEur: 0, reservedEstimatedEur: 0});
}
function dependencies(configOverride = null, cutoutPorts = {}) {
  const sourceReader = {async read(path) { const bytes = sources.get(path); if (!bytes) throw new Error("SOURCE_NOT_FOUND"); return {bytes, contentType: "image/jpeg", generation: generations.get(path), catalogUploadMode:"confirmed-catalog-v2"}; }};
  const queueStore = createFirestoreCatalogPhotoQueueStore({db, clock: () => currentNow});
  const configProvider = async () => {
    if (configOverride?.activation?.rolloutId === "v3-runtime") {
      const pending = await db.collection("catalogPhotoQueue").where("state","==","PENDING").get();
      return {...configOverride,activation:{...configOverride.activation,allowedQueueIds:pending.docs.map(doc=>doc.id)}};
    }
    if (configOverride) return configOverride;
    // The production contract deliberately does not dispatch FULL_LIVE.
    // Test fixtures instead use the same bounded allowlist model as a real
    // owner rollout, populated from only their ephemeral queue collection.
    const pending = await db.collection("catalogPhotoQueue").where("state", "==", "PENDING").get();
    return {queueEnabled:true,providerReady:true,generationModel:"fake-nano",validationModel:"fake-carbon",imageSize:"1K",generationThinkingLevel:"minimal",activation:{mode:"LIMITED_LIVE",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"fixture",expiresAtMs:currentNow+100000,maxApprovedItems:100,allowedQueueIds:pending.docs.map(doc=>doc.id)},budget:{approved:true,pricingVerified:true,expiresAtMs:currentNow+100000,maxEstimatedEur:100}};
  };
  const issuer = createCatalogPhotoQueueIssuer({
    queueStore, sourceReader, configProvider,
    findWardrobeItem: async ({uid, sourceStoragePath}) => [...items.values()].find(item => item.uid === uid && item.storagePath === sourceStoragePath) || null,
    findWardrobeType: async () => "male",
    logger: {info() {}},
  });
  const candidateWriter = {async write({job, bytes}) { const storagePath = `wardrobe_ai_candidates/${job.uid}/${job.itemId}/${job.queueId}/${require("crypto").createHash("sha256").update(bytes).digest("hex").slice(0,12)}.jpg`; sources.set(storagePath, bytes); return {id: job.queueId.slice(0, 12), storagePath, downloadUrl: `https://example.invalid/${job.queueId}`}; }};
  const generator = {async generate({job, source}) { calls.generation++; const mode = items.get(key(job.uid, job.itemId)).e2eMode; if (mode === "LONG_PROVIDER" || mode === "LARGE_LONG_PROVIDER") await new Promise(resolve => setTimeout(resolve, 1250)); if (mode === "GENERATION_TIMEOUT") throw new Error("GENERATION_TIMEOUT"); if (mode === "SECRET_UNAVAILABLE") throw new Error("gemini_secret_unavailable"); if (mode === "IMAGE_OUTPUT_MISSING") { const error=new Error("CATALOG_AI_IMAGE_OUTPUT_MISSING"); error.diagnostics={httpStatus:200,providerInteractionIdPresent:true,imageBlockCount:0,textBlockCount:1,imageMimeTypePresent:false,imageReferencePresent:false,usageMetadataPresent:false,parserReason:"IMAGE_BLOCK_MISSING"}; throw error; } return {bytes: mode === "LARGE_LONG_PROVIDER" ? Buffer.from(source.bytes) : Buffer.from(`candidate:${job.uid}:${job.itemId}:${job.generationCalls}`), contentType: "image/jpeg", usageMetadata: {inputTokens: 10}}; }};
  const validator = {async validate({job}) { calls.validation++; const mode = items.get(key(job.uid, job.itemId)).e2eMode; const observation=(featureType="TEXT",originalAppearance="NIKE",candidateAppearance="MIKE")=>({differences:[{featureType,differenceType:"TEXT_DISTORTION",evidenceStrength:"CONFIRMED",practicalImpact:"IDENTITY_BREAKING",originalAppearance,candidateAppearance}],unresolvedQuestions:[]}); const repairObservation=observation(); if (mode === "LONG_PROVIDER") await new Promise(resolve => setTimeout(resolve, 1250)); if (mode === "VALIDATION_TIMEOUT") throw new Error("VALIDATION_TIMEOUT"); if (mode === "V3_REVIEW") return {practicalRecognizabilityVerdict:"REVIEW",catalogQualityVerdict:"REVIEW",overallVerdict:"REVIEW",validationObservation:repairObservation,usageMetadata:{outputTokens:4}}; if (mode === "V3_REJECT_REPAIR") return calls.validation === 1 ? {practicalRecognizabilityVerdict:"REJECT",catalogQualityVerdict:"FAIL",overallVerdict:"FAIL",validationObservation:repairObservation,usageMetadata:{outputTokens:4}} : {practicalRecognizabilityVerdict:"ACCEPT",catalogQualityVerdict:"PASS",overallVerdict:"PASS",usageMetadata:{outputTokens:4}}; if (mode === "V32_REPAIR_TWICE") { const n=Number(job.validationCalls||0)+1; return n===1?{practicalRecognizabilityVerdict:"REJECT",catalogQualityVerdict:"FAIL",overallVerdict:"FAIL",validationObservation:observation("PANEL","left side seam","missing seam"),usageMetadata:{outputTokens:4}}:n===2?{practicalRecognizabilityVerdict:"REJECT",catalogQualityVerdict:"FAIL",overallVerdict:"FAIL",validationObservation:observation("BRAND","PRIMARK","PRIMARA"),usageMetadata:{outputTokens:4}}:{practicalRecognizabilityVerdict:"ACCEPT",catalogQualityVerdict:"PASS",overallVerdict:"PASS",usageMetadata:{outputTokens:4}}; } if (mode === "V32_REPAIR_EXHAUSTED") return {practicalRecognizabilityVerdict:"REJECT",catalogQualityVerdict:"FAIL",overallVerdict:"FAIL",validationObservation:repairObservation,usageMetadata:{outputTokens:4}}; if (mode === "REJECT") return {practicalRecognizabilityVerdict: "REJECT", catalogQualityVerdict: "FAIL", overallVerdict: "FAIL", usageMetadata: {outputTokens: 4}}; if (mode === "REJECT_DIAGNOSTIC") return {practicalRecognizabilityVerdict: "REJECT", catalogQualityVerdict: "FAIL", overallVerdict: "FAIL", usageMetadata: {outputTokens: 4}, diagnostics: {httpStatus:200,responseStatus:"completed",responseParserBranch:"MODEL_OUTPUT_TEXT",validationDisposition:"EXPLICIT_REJECT",normalizedVerdict:{practicalRecognizabilityVerdict:"REJECT",catalogQualityVerdict:"FAIL",overallVerdict:"FAIL"},rejectionReasonCodes:["IDENTITY_REJECT"],qualityFlags:{background:"PASS"},usageMetadataPresent:true}, validationOutcome:{practicalRecognizabilityVerdict:"REJECT",catalogQualityVerdict:"FAIL",overallVerdict:"FAIL",disposition:"EXPLICIT_REJECT",rejectionReasonCodes:["IDENTITY_REJECT"]}}; if (mode === "INVALID") throw new Error("VALIDATION_RESPONSE_INVALID"); return {practicalRecognizabilityVerdict: "ACCEPT", catalogQualityVerdict: "PASS",overallVerdict:"PASS",usageMetadata:{outputTokens:4}}; }};
  const worker = createCatalogPhotoQueueWorker({db, queueStore, sourceReader, candidateWriter, generator, validator, configProvider, ...cutoutPorts, estimateEur: .01, leaseMs: 1000, clock: () => currentNow, logger: {error() {}}});
  return {queueStore, issuer, worker};
}
async function persistItem(item) { await db.collection("users").doc(item.uid).collection("wardrobe").doc(item.id).set(item); }
async function issue(issuer, item) { await persistItem(item); return issuer.onStorageFinalize({name: item.storagePath}); }
async function drain(worker, times = 100) { for (let i = 0; i < times; i++) { const result = await worker.runOnce(); if (!result.processed) return; } throw new Error("QUEUE_DID_NOT_DRAIN"); }

test.beforeEach(reset);

function v32Observation(differences = []) {
  return {schemaVersion:"catalog-identity-observation-v3.2",differences,catalog:{presentationTypeObserved:"PRODUCT_STUDIO",background:"PASS",shapeNaturalness:"PASS",garmentVisibility:"PASS",composition:"PASS",artifacts:"PASS",ghostMannequin:"NOT_REQUIRED",artifactSeverity:"NONE",artifactRationale:"clean result"},unresolvedQuestions:[],identityAnchors:{confidence:.9,brandPreserved:true,categoryPreserved:true,silhouettePreserved:true,dominantGraphicPreserved:true,rationale:"anchors preserved"},colourIdentityAnchor:{confidence:.9,colourFamilyPreserved:true,colourLayoutPreserved:true,materialWashPreserved:true,rationale:"colour preserved"}};
}
function movedDistressing() {
  return v32Observation([{id:"rip",featureType:"DISTRESSING",originalAppearance:"large ripped hole on left leg",candidateAppearance:"large ripped hole on right leg",differenceType:"MOVED",visibility:{original:"CLEAR",candidate:"CLEAR"},evidenceStrength:"CONFIRMED",identitySalience:"HIGH",practicalImpact:"IDENTITY_BREAKING",impactReason:"defining distressed feature moved",uncertaintyReason:"",identityCritical:"HARD",visualSalience:"HIGH",mobileVisibility:"PREVIEW_VISIBLE",readability:"NOT_APPLICABLE",confidence:.7,brandAnchorPreserved:true,candidateRepresentsDifferentKnownIdentity:false,decisionRationale:"confirmed moved defining hole",colourDifferenceCause:{kind:"NOT_ASSESSABLE",confidence:.9,rationale:"not colour"}}]);
}
async function createCandidateReuseFixture({id="reuse",observation=v32Observation(),mode="PASS"}={}) {
  const {queueStore,worker}=dependencies(); const item=makeItem("reuse-owner",id,mode); await persistItem(item);
  const sourceHash=sha256(sources.get(item.storagePath)), sourceGeneration=generations.get(item.storagePath);
  const original=await queueStore.enqueue({item,sourceSha256:sourceHash,sourceGeneration,providerConfig:{generationModel:"fake-nano",validationModel:"fake-carbon",validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:"minimal",repairEnabled:true,maxRepairAttempts:2}});
  const candidatePath=`wardrobe_ai_candidates/${item.uid}/${item.id}/${original.queueId}/historic.jpg`, candidateBytes=Buffer.from(`historic:${id}`), candidateSha=sha256(candidateBytes), candidateGeneration="candidate-generation-1";
  sources.set(candidatePath,candidateBytes); generations.set(candidatePath,candidateGeneration);
  await db.collection("catalogPhotoQueue").doc(original.queueId).update({state:"FALLBACK",reason:"VALIDATION_REVIEW_NO_AUTOREPAIR",generationCalls:1,validationCalls:1,validationPolicyVersion:"carbon-v3.2",candidate:{id:"historic",storagePath:candidatePath,sha256:candidateSha,contentType:"image/jpeg",downloadUrl:"https://example.invalid/historic"},validationObservation:observation});
  const authId=`auth-${id}`,resumeId=candidateReuseResumeQueueId({uid:item.uid,itemId:item.id,sourceSha256:sourceHash,originalQueueId:original.queueId,resumeAuthorizationId:authId});
  const authRef=db.collection("catalogPhotoCandidateReuseAuthorizations").doc(authId);
  await authRef.set({kind:"CANDIDATE_REUSE_RESUME_V1",resumeAuthorizationId:authId,uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256:sourceHash,sourceGeneration,originalQueueId:original.queueId,candidateStoragePath:candidatePath,candidateSha256:candidateSha,candidateGeneration,observationSha256:sha256(Buffer.from(JSON.stringify(observation))),validationPolicyVersion:"carbon-v3.2",used:false});
  const created=await queueStore.enqueueCandidateReuseResume({item,sourceSha256:sourceHash,originalQueueId:original.queueId,resumeAuthorizationId:authId,authorizationRef:authRef,sourceGenerationEvidence:{currentGeneration:sourceGeneration,currentSourceSha256:sourceHash,verifiedAtMs:currentNow},candidateGenerationEvidence:{storagePath:candidatePath,sha256:candidateSha,generation:candidateGeneration,contentType:"image/jpeg",verifiedAtMs:currentNow},providerConfig:{generationModel:"fake-nano",validationModel:"fake-carbon",validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:"minimal",repairEnabled:true,maxRepairAttempts:2,candidateReuseEnabled:true,candidateReuseAllowedQueueIds:[resumeId]}});
  return {queueStore,worker,item,original,created,authRef,candidatePath};
}

test("candidate reuse publishes an unchanged verified candidate without provider calls", async()=>{
  const {worker,item,original,created,authRef}=await createCandidateReuseFixture({id:"pass"});
  assert.equal(created.kind,"CANDIDATE_REUSE_ENQUEUED"); const result=await worker.runOnce();
  const resumed=(await db.collection("catalogPhotoQueue").doc(created.queueId).get()).data();
  assert.equal(resumed.state,"APPROVED",JSON.stringify(result));assert.equal(resumed.generationCalls,1);assert.equal(resumed.validationCalls,1);assert.equal(resumed.billingBasis,"POLICY_REPLAY_NO_PROVIDER");
  assert.equal(calls.generation,0);assert.equal(calls.validation,0);
  assert.equal((await db.collection("users").doc(item.uid).collection("wardrobe").doc(item.id).get()).data().catalogPhoto.state,"APPROVED");
  assert.equal((await db.collection("catalogPhotoQueue").doc(original.queueId).get()).data().state,"FALLBACK");assert.equal((await authRef.get()).data().used,true);
});

test("candidate reuse SMOG-style confirmed moved distressing begins at repair one and revalidates", async()=>{
  const {worker,created}=await createCandidateReuseFixture({id:"smog",observation:movedDistressing()});
  const result=await worker.runOnce(); const resumed=(await db.collection("catalogPhotoQueue").doc(created.queueId).get()).data();
  assert.equal(resumed.state,"APPROVED",JSON.stringify(result));assert.equal(resumed.generationCalls,2,"only Repair 1 was generated");assert.equal(resumed.validationCalls,2,"policy replay plus one full Carbon validation");
  assert.equal(resumed.repairHistory.length,1);assert.equal(resumed.repairHistory[0].issues[0].featureType,"DISTRESSING");assert.equal(calls.generation,1);assert.equal(calls.validation,1);
});

test("candidate reuse remains bounded at two Repairs and validates each repaired candidate", async()=>{
  const {worker,created}=await createCandidateReuseFixture({id:"smog-two",observation:movedDistressing(),mode:"V32_REPAIR_TWICE"});
  await worker.runOnce(); const resumed=(await db.collection("catalogPhotoQueue").doc(created.queueId).get()).data();
  assert.equal(resumed.state,"APPROVED");assert.equal(resumed.generationCalls,3);assert.equal(resumed.validationCalls,3);assert.equal(resumed.repairHistory.length,2);assert.equal(calls.generation,2);assert.equal(calls.validation,2);
});

test("candidate reuse is fail-closed for changed candidate, owner/auth mismatch and duplicate authorization", async()=>{
  const a=await createCandidateReuseFixture({id:"changed"});sources.set(a.candidatePath,Buffer.from("changed-bytes"));await a.worker.runOnce();assert.equal((await db.collection("catalogPhotoQueue").doc(a.created.queueId).get()).data().state,"REJECTED");assert.equal(calls.generation,0);assert.equal(calls.validation,0);
  const b=await createCandidateReuseFixture({id:"duplicate"});assert.equal((await b.queueStore.enqueueCandidateReuseResume({item:{...b.item,uid:"other",storagePath:"wardrobe/other/duplicate.jpg"},sourceSha256:"a".repeat(64),originalQueueId:b.original.queueId,resumeAuthorizationId:"auth-duplicate",authorizationRef:b.authRef,sourceGenerationEvidence:{currentGeneration:"x",currentSourceSha256:"a".repeat(64),verifiedAtMs:1},candidateGenerationEvidence:{storagePath:"wardrobe_ai_candidates/other/duplicate/x.jpg",sha256:"a".repeat(64),generation:"x",verifiedAtMs:1},providerConfig:{}})).kind,"CANDIDATE_REUSE_INPUT_INVALID");
  assert.equal((await b.queueStore.enqueueCandidateReuseResume({item:b.item,sourceSha256:sha256(sources.get(b.item.storagePath)),originalQueueId:b.original.queueId,resumeAuthorizationId:"auth-duplicate",authorizationRef:b.authRef,sourceGenerationEvidence:{currentGeneration:generations.get(b.item.storagePath),currentSourceSha256:sha256(sources.get(b.item.storagePath)),verifiedAtMs:currentNow},candidateGenerationEvidence:{storagePath:b.candidatePath,sha256:sha256(sources.get(b.candidatePath)),generation:generations.get(b.candidatePath),verifiedAtMs:currentNow},providerConfig:{generationModel:"fake-nano",validationModel:"fake-carbon",validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:"minimal",repairEnabled:true,maxRepairAttempts:2,candidateReuseEnabled:true,candidateReuseAllowedQueueIds:[b.created.queueId]}})).kind,"CANDIDATE_REUSE_ALREADY_EXISTS");
});

test("candidate reuse rejects changed source, newer approval, incompatible observation and kill-switch processing", async()=>{
  const changedSource=await createCandidateReuseFixture({id:"source-changed"});sources.set(changedSource.item.storagePath,Buffer.from("different-source"));await changedSource.worker.runOnce();assert.equal((await db.collection("catalogPhotoQueue").doc(changedSource.created.queueId).get()).data().state,"REJECTED");
  const approved=await createCandidateReuseFixture({id:"newer-approved"});await db.collection("users").doc(approved.item.uid).collection("wardrobe").doc(approved.item.id).update({catalogPhoto:{state:"APPROVED",displayEligible:true,candidateSha256:"b".repeat(64)}});await approved.worker.runOnce();assert.equal((await db.collection("users").doc(approved.item.uid).collection("wardrobe").doc(approved.item.id).get()).data().catalogPhoto.candidateSha256,"b".repeat(64),"resume must not overwrite a newer approved candidate");
  const incompatible=await createCandidateReuseFixture({id:"incompatible"});await db.collection("catalogPhotoQueue").doc(incompatible.created.queueId).update({candidateReuse:{kind:"CANDIDATE_REUSE_RESUME_V1",runtimeMarker:"catalog-candidate-reuse-runtime-v1",policyReplayRecorded:false,observation:{schemaVersion:"wrong"},candidateGeneration:generations.get(incompatible.candidatePath)}});await incompatible.worker.runOnce();assert.equal((await db.collection("catalogPhotoQueue").doc(incompatible.created.queueId).get()).data().state,"FALLBACK");
  const stopped=await createCandidateReuseFixture({id:"stopped"});await stopped.queueStore.pause();const before=await db.collection("catalogPhotoQueue").doc(stopped.created.queueId).get();const result=await stopped.worker.runOnce();assert.equal(result.processed,0);assert.equal((await db.collection("catalogPhotoQueue").doc(stopped.created.queueId).get()).data().state,before.data().state);
});

test("candidate reuse approval is terminal and a later worker pass cannot republish or dispatch", async()=>{
  const {worker,created}=await createCandidateReuseFixture({id:"approved-idempotent"});
  await worker.runOnce(); const once=(await db.collection("catalogPhotoQueue").doc(created.queueId).get()).data();
  const later=await worker.runOnce(); const twice=(await db.collection("catalogPhotoQueue").doc(created.queueId).get()).data();
  assert.equal(once.state,"APPROVED");assert.equal(later.processed,0);assert.equal(twice.state,"APPROVED");assert.equal(calls.generation,0);assert.equal(calls.validation,0);
});

test("candidate reuse is budget-gated before any policy replay or provider dispatch", async()=>{
  const {worker,created}=await createCandidateReuseFixture({id:"budget-gated"});
  await db.collection("catalogPhotoBudgets").doc("current").update({maxEstimatedEur:0.001});
  const result=await worker.runOnce(); const resumed=(await db.collection("catalogPhotoQueue").doc(created.queueId).get()).data();
  assert.equal(result.processed,0);assert.equal(resumed.state,"PENDING");assert.equal(resumed.validationCalls,0);assert.equal(calls.generation,0);assert.equal(calls.validation,0);
});

test("candidate reuse detects a Storage generation change even when candidate bytes remain identical", async()=>{
  const {worker,created,candidatePath}=await createCandidateReuseFixture({id:"candidate-generation-changed"});
  generations.set(candidatePath,"candidate-generation-rotated"); await worker.runOnce();
  const resumed=(await db.collection("catalogPhotoQueue").doc(created.queueId).get()).data();
  assert.equal(resumed.state,"REJECTED");assert.equal(resumed.reason,"CANDIDATE_REUSE_CANDIDATE_CHANGED");assert.equal(calls.generation,0);assert.equal(calls.validation,0);
});

test("candidate reuse with a missing runtime marker fails closed before any provider dispatch", async()=>{
  const {worker,created}=await createCandidateReuseFixture({id:"runtime-marker"});
  await db.collection("catalogPhotoQueue").doc(created.queueId).update({"candidateReuse.runtimeMarker":"wrong-runtime"});
  await worker.runOnce(); const resumed=(await db.collection("catalogPhotoQueue").doc(created.queueId).get()).data();
  assert.equal(resumed.state,"FALLBACK");assert.equal(resumed.reason,"CANDIDATE_REUSE_RUNTIME_UNAVAILABLE");assert.equal(calls.generation,0);assert.equal(calls.validation,0);
});

test("single-item CANARY allowlist replays only its selected Candidate Reuse job", async()=>{
  const selected=await createCandidateReuseFixture({id:"single-selected"});
  const protectedJob=await createCandidateReuseFixture({id:"single-protected"});
  const config={queueEnabled:true,providerReady:true,generationModel:"fake-nano",validationModel:"fake-carbon",imageSize:"1K",generationThinkingLevel:"minimal",activation:{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"single-candidate-reuse",expiresAtMs:currentNow+100000,maxApprovedItems:1,allowedQueueIds:[selected.created.queueId]},budget:{approved:true,pricingVerified:true,expiresAtMs:currentNow+100000,maxEstimatedEur:100}};
  const {worker}=dependencies(config);const result=await worker.runOnce();
  assert.equal(result.processed,1,JSON.stringify(result));
  assert.equal((await db.collection("catalogPhotoQueue").doc(selected.created.queueId).get()).data().state,"APPROVED");
  assert.equal((await db.collection("catalogPhotoQueue").doc(protectedJob.created.queueId).get()).data().state,"PENDING");
  assert.equal(calls.generation,0);assert.equal(calls.validation,0);
});

test("a review after Repair 1 remains terminal and never spends Repair 2", async()=>{
  const {worker,created}=await createCandidateReuseFixture({id:"repair-review",observation:movedDistressing(),mode:"V3_REVIEW"});
  await worker.runOnce();const resumed=(await db.collection("catalogPhotoQueue").doc(created.queueId).get()).data();
  assert.equal(resumed.state,"FALLBACK");assert.equal(resumed.generationCalls,2);assert.equal(resumed.validationCalls,2);assert.equal(calls.generation,1);assert.equal(calls.validation,1);
});

test("upload issuer is idempotent, waits for processing, and skips a valid approved source", async () => {
  const {issuer} = dependencies();
  const item = makeItem("u1", "shirt");
  item.canonicalType = "tank_top";
  item.colorProfile = {primary: {family: "black", hex: "#121214"}};
  item.fieldConfidence = {canonicalType: .95, primaryColor: .98};
  const issued = await issue(issuer, item);
  assert.equal(issued.kind, "ENQUEUED");
  const queued = await db.collection("catalogPhotoQueue").doc(issued.queueId).get();
  assert.deepEqual(queued.data().analysisConstraints, {version: "catalog-analysis-constraints-v1", canonicalType: "tank_top", primaryColor: {family: "black", hex: "#121214"}, sourceImagePrecedence: true});
  assert.deepEqual(queued.data().wardrobeTypeSnapshot, {version: "wardrobe-type-context-v1", wardrobeType: "male", provenance: "user_style_preferences"});
  assert.equal((await issuer.onStorageFinalize({name: item.storagePath})).kind, "QUEUE_ALREADY_EXISTS");
  const waiting = makeItem("u1", "waiting"); waiting.processing.product = "queued";
  assert.equal((await issue(issuer, waiting)).kind, "QUEUE_ISSUER_WAITING_FOR_PROCESSING");
  waiting.processing.product = "done";
  assert.equal((await issuer.onWardrobeWrite({data: () => waiting}, {params: {uid: "u1", itemId: "waiting"}})).kind, "ENQUEUED");
  const approved = makeItem("u1", "approved");
  const sourceHash = require("./catalog_photo_runtime_v1").sha256(sources.get(approved.storagePath));
  approved.catalogPhoto = {state: "APPROVED", displayEligible: true, sourceStoragePath: approved.storagePath, sourceSha256: sourceHash, candidateSha256: "b".repeat(64), validation: {practicalRecognizabilityVerdict: "ACCEPT", catalogQualityVerdict: "PASS", overallVerdict: "PASS"}};
  assert.equal((await issue(issuer, approved)).kind, "QUEUE_ALREADY_APPROVED");
  assert.equal(calls.generation, 0, "issuer never dispatches a provider call");
  assert.equal(calls.validation, 0, "issuer never dispatches validation");
});

test("100 uploads queue safely and worker finalizes its first two leases", async () => {
  const {issuer, worker} = dependencies();
  const all = [...Array(100)].map((_, index) => makeItem("bulk", `item-${index}`));
  await Promise.all(all.map(item => issue(issuer, item)));
  assert.equal((await db.collection("catalogPhotoQueue").get()).size, 100);
  const first = await worker.runOnce();
  assert.equal(first.processed, 2, JSON.stringify(first));
  assert.equal(calls.generation, 2); assert.equal(calls.validation, 2);
  const approvedQueues = await db.collection("catalogPhotoQueue").where("state", "==", "APPROVED").get();
  assert.equal(approvedQueues.size, 2);
  assert.equal((await db.collection("catalogPhotoQueue").where("state", "==", "PENDING").get()).size, 98);
  const approvedItem = await db.collection("users").doc("bulk").collection("wardrobe").doc(approvedQueues.docs[0].data().itemId).get();
  assert.equal(approvedItem.data().catalogPhoto.state, "APPROVED");
});

test("fair scheduling, concurrency, fallback and budget/kill guards are enforced", async () => {
  const {issuer, worker, queueStore} = dependencies();
  const a1 = makeItem("a", "one"), a2 = makeItem("a", "two"), b1 = makeItem("b", "one", "REJECT");
  await Promise.all([issue(issuer, a1), issue(issuer, a2), issue(issuer, b1)]);
  await worker.runOnce();
  assert.equal(calls.generation, 2, "first fair batch is capped at global concurrency two");
  assert.equal((await db.collection("users").doc("b").collection("wardrobe").doc("one").get()).data().catalogPhoto, undefined);
  await worker.runOnce();
  const rejected = await db.collection("catalogPhotoQueue").where("itemId", "==", "one").where("uid", "==", "b").get();
  assert.equal(rejected.docs[0].data().state, "FALLBACK");
  await queueStore.pause();
  const stopped = makeItem("c", "stopped"); await issue(issuer, stopped);
  assert.equal((await worker.runOnce()).processed, 0); assert.equal(calls.generation, 3);
  await queueStore.resume();
  await db.collection("catalogPhotoBudgets").doc("current").update({maxEstimatedEur: 0});
  assert.equal((await worker.runOnce()).processed, 0);
  assert.equal((await db.collection("catalogPhotoQueue").where("itemId", "==", "stopped").get()).docs[0].data().state, "PENDING");
});

test("crashes before and after dispatch are safe; both provider phases are never retried", async () => {
  const {issuer, worker, queueStore} = dependencies();
  const before = makeItem("u", "before"), after = makeItem("u", "after"), timeout = makeItem("u", "timeout", "GENERATION_TIMEOUT"), validationTimeout = makeItem("u", "validation-timeout", "VALIDATION_TIMEOUT");
  await Promise.all([issue(issuer, before), issue(issuer, after), issue(issuer, timeout), issue(issuer, validationTimeout)]);
  const queued = await db.collection("catalogPhotoQueue").get();
  const beforeQueue = queued.docs.find(doc => doc.data().itemId === "before").data();
  const beforeClaim = await queueStore.claim({queueId: beforeQueue.queueId, estimateEur: .01, leaseMs: 1});
  currentNow += 10000;
  assert.equal((await queueStore.reconcileExpiredLease({queueId: beforeQueue.queueId})).kind, "EXPIRED_RELEASED_BEFORE_DISPATCH");
  const afterQueue = (await db.collection("catalogPhotoQueue").get()).docs.find(doc => doc.data().itemId === "after").data();
  const afterClaim = await queueStore.claim({queueId: afterQueue.queueId, estimateEur: .01, leaseMs: 1});
  assert.equal((await queueStore.recordDispatchIntent({queueId: afterQueue.queueId, leaseToken: afterClaim.leaseToken, phase: "GENERATION"})).kind, "DISPATCH_INTENT_RECORDED");
  currentNow += 10000;
  assert.equal((await queueStore.reconcileExpiredLease({queueId: afterQueue.queueId})).kind, "EXPIRED_AMBIGUOUS");
  await drain(worker);
  const timeoutQueue = (await db.collection("catalogPhotoQueue").get()).docs.find(doc => doc.data().itemId === "timeout").data();
  assert.equal(timeoutQueue.state, "AMBIGUOUS");
  const generationCalls = calls.generation;
  const validationCalls = calls.validation;
  await worker.runOnce();
  assert.equal(calls.generation, generationCalls, "ambiguous generation is not retried");
  const validationTimeoutQueue = (await db.collection("catalogPhotoQueue").get()).docs.find(doc => doc.data().itemId === "validation-timeout").data();
  assert.equal(validationTimeoutQueue.state, "AMBIGUOUS");
  await worker.runOnce();
  assert.equal(calls.validation, validationCalls, "ambiguous validation is not retried");
});

test("two workers cannot claim one job twice", async () => {
  const {issuer, worker} = dependencies();
  const item = makeItem("u", "concurrent"); await issue(issuer, item);
  await Promise.all([worker.runOnce(), worker.runOnce()]);
  assert.equal(calls.generation, 1); assert.equal(calls.validation, 1);
  const queue = (await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.state, "APPROVED");
});

test("a source generation change after explicit verification rejects before provider dispatch", async () => {
  const {issuer, worker} = dependencies();
  const item = makeItem("source", "generation-change");
  await issue(issuer, item);
  generations.set(item.storagePath, "fixture-generation-2");
  const result = await worker.runOnce();
  assert.equal(result.processed, 1);
  const queue = (await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.state, "REJECTED");
  assert.equal(queue.reason, "SOURCE_GENERATION_CHANGED");
  assert.equal(calls.generation, 0);
  assert.equal(calls.validation, 0);
});

test("long generation and validation renew the fenced lease without a second dispatch", async () => {
  const {issuer, worker} = dependencies();
  const item = makeItem("lease", "long-provider", "LONG_PROVIDER");
  await issue(issuer, item);
  await worker.runOnce();
  const queue = (await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.state, "APPROVED");
  assert.equal(calls.generation, 1);
  assert.equal(calls.validation, 1);
  assert.ok(queue.audit.filter(entry => entry.event === "LEASE_RENEWED").length >= 2,
    "both provider phases renew the original fenced lease");
});

test("two large slow jobs stay fenced and complete under concurrency two", async () => {
  const {issuer, worker} = dependencies();
  const before = process.memoryUsage().external;
  const first = makeItem("memory", "large-one", "LARGE_LONG_PROVIDER");
  const second = makeItem("memory", "large-two", "LARGE_LONG_PROVIDER");
  await Promise.all([issue(issuer, first), issue(issuer, second)]);
  const result = await worker.runOnce();
  assert.equal(result.processed, 2);
  assert.equal(calls.generation, 2);
  assert.equal(calls.validation, 2);
  const queues = await db.collection("catalogPhotoQueue").get();
  assert.equal(queues.docs.filter(doc => doc.data().state === "APPROVED").length, 2);
  assert.ok(queues.docs.every(doc => doc.data().audit.some(entry => entry.event === "LEASE_RENEWED")), "large slow jobs retain their fencing lease");
  // Fixture lifetime is bounded to two 20 MiB sources and two candidates; the
  // assertion catches accidental unbounded copying without pretending to be a
  // production RSS measurement.
  const externalDelta = process.memoryUsage().external - before;
  console.log(JSON.stringify({kind: "QUEUE_MEMORY_STRESS", fixtureBytesPerJob: 20 * 1024 * 1024, concurrentJobs: 2, externalDeltaBytes: externalDelta}));
  assert.ok(externalDelta < 180 * 1024 * 1024);
});

test("a newly written candidate is validated from the same bounded buffer", async () => {
  const {issuer, worker} = dependencies();
  const item = makeItem("memory", "reuse-candidate");
  await issue(issuer, item);
  const originalRead = sources.get(item.storagePath);
  let candidateReads = 0;
  // The persisted candidate is deliberately unavailable to prove the worker
  // does not download a duplicate during the same generation invocation.
  const originalGet = sources.get.bind(sources);
  sources.get = path => {
    if (String(path).startsWith("wardrobe_ai_candidates/")) candidateReads++;
    return originalGet(path);
  };
  try {
    await worker.runOnce();
  } finally {
    sources.get = originalGet;
  }
  assert.ok(originalRead.length > 0);
  assert.equal(candidateReads, 0);
  assert.equal(calls.generation, 1); assert.equal(calls.validation, 1);
});

test("a known pre-dispatch secret failure releases reservation without false provider spend or retry", async () => {
  const {issuer, worker} = dependencies();
  const item = makeItem("safe", "secret-unavailable", "SECRET_UNAVAILABLE");
  await issue(issuer, item);
  const first = await worker.runOnce();
  assert.equal(first.processed, 1);
  const queue = (await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.state, "FALLBACK");
  assert.equal(queue.generationCalls, 1, "attempt remains terminal under no-retry policy");
  assert.equal(queue.validationCalls, 0);
  assert.equal(queue.reason, "gemini_secret_unavailable");
  assert.equal(queue.chargedEur, 0);
  assert.equal(queue.observedEur, null);
  assert.equal(queue.billingBasis, "NO_PROVIDER_DISPATCH");
  assert.ok(queue.audit.some(entry => entry.event === "FINALIZED_PRE_DISPATCH_FAILURE"));
  const [operations, budget] = await Promise.all([
    db.collection("catalogPhotoOperations").doc("global").get(),
    db.collection("catalogPhotoBudgets").doc("current").get(),
  ]);
  assert.equal(operations.data().activeLeases, 0);
  assert.equal(budget.data().reservedEstimatedEur, 0);
  assert.equal(budget.data().committedEstimatedEur, 0);
  await worker.runOnce();
  assert.equal(calls.generation, 1, "terminal pre-dispatch failure is never retried");
});

test("post-dispatch missing image is terminal and stores only structural diagnostics", async () => {
  const {issuer, worker} = dependencies();
  const item = makeItem("safe", "missing-image", "IMAGE_OUTPUT_MISSING");
  await issue(issuer, item);
  await worker.runOnce();
  const queue = (await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.state, "FALLBACK");
  assert.equal(queue.generationCalls, 1); assert.equal(queue.validationCalls, 0);
  assert.equal(queue.reason, "CATALOG_AI_IMAGE_OUTPUT_MISSING");
  assert.deepEqual(queue.responseDiagnostics, {httpStatus:200,providerInteractionIdPresent:true,imageBlockCount:0,textBlockCount:1,imageMimeTypePresent:false,imageReferencePresent:false,usageMetadataPresent:false,parserReason:"IMAGE_BLOCK_MISSING"});
  assert.equal(JSON.stringify(queue.responseDiagnostics).includes("candidate:"), false);
});

test("validation rejection persists safe normalized diagnostics without a retry", async () => {
  const {issuer, worker} = dependencies();
  const item = makeItem("diagnostic", "reject-with-evidence", "REJECT_DIAGNOSTIC");
  await issue(issuer, item);
  await worker.runOnce();
  const queue = (await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.state, "FALLBACK");
  assert.equal(queue.reason, "VALIDATION_NOT_ACCEPT_PASS");
  assert.equal(queue.generationCalls, 1);
  assert.equal(queue.validationCalls, 1);
  assert.equal(queue.validationDiagnostics.validationDisposition, "EXPLICIT_REJECT");
  assert.deepEqual(queue.validationDiagnostics.rejectionReasonCodes, ["IDENTITY_REJECT"]);
  assert.deepEqual(queue.validationOutcome, {practicalRecognizabilityVerdict:"REJECT",catalogQualityVerdict:"FAIL",overallVerdict:"FAIL",disposition:"EXPLICIT_REJECT",rejectionReasonCodes:["IDENTITY_REJECT"]});
  await worker.runOnce();
  assert.equal(calls.generation, 1);
  assert.equal(calls.validation, 1);
});

test("OFF and DRY_RUN modes never dispatch either provider", async () => {
  for (const config of [
    {queueEnabled:false, providerReady:false},
    {queueEnabled:true, providerReady:true, activation:{mode:"DRY_RUN",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"dry",expiresAtMs:currentNow+100000,maxApprovedItems:5},budget:{approved:true,pricingVerified:true,expiresAtMs:currentNow+100000,maxEstimatedEur:100}},
  ]) {
    await reset();
    const {issuer, worker} = dependencies(config);
    const item=makeItem("gated", config.activation?.mode || "off"); await persistItem(item);
    // Queueing may be OFF; seed a pending item to prove manual worker invocation also stops.
    if (config.queueEnabled) await issuer.onStorageFinalize({name:item.storagePath});
    assert.equal((await worker.runOnce()).processed,0);
    assert.equal(calls.generation,0); assert.equal(calls.validation,0);
  }
});

test("CANARY and LIMITED_LIVE process only with a current approved scope; FULL_LIVE is not an escape hatch", async () => {
  for (const mode of ["CANARY", "LIMITED_LIVE"]) {
    await reset();
    const scoped = true;
    const activation={mode,queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:`fixture-${mode}`,expiresAtMs:currentNow+100000,...(mode === "CANARY" ? {maxApprovedItems:5,allowedQueueIds:[]} : {maxApprovedItems:12,allowedQueueIds:[]})};
    const config={queueEnabled:true,providerReady:true,generationModel:"fake-nano",validationModel:"fake-carbon",imageSize:"1K",generationThinkingLevel:"minimal",activation,budget:{approved:true,pricingVerified:true,expiresAtMs:currentNow+100000,maxEstimatedEur:100}};
    const {issuer,worker}=dependencies(config); const item=makeItem("mode",mode); await issue(issuer,item);
    if (scoped) activation.allowedQueueIds=[(await db.collection("catalogPhotoQueue").where("uid","==","mode").get()).docs[0].data().queueId];
    const run = await worker.runOnce();
    assert.equal(run.processed, 1, JSON.stringify({mode, run})); assert.equal(calls.generation,1); assert.equal(calls.validation,1);
  }
  await reset();
  const full={queueEnabled:true,providerReady:true,generationModel:"fake-nano",validationModel:"fake-carbon",imageSize:"1K",generationThinkingLevel:"minimal",activation:{mode:"FULL_LIVE",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"fixture-full",expiresAtMs:currentNow+100000},budget:{approved:true,pricingVerified:true,expiresAtMs:currentNow+100000,maxEstimatedEur:100}};
  const fullPorts=dependencies(full), fullItem=makeItem("full","FULL_LIVE"); await issue(fullPorts.issuer,fullItem); assert.equal((await fullPorts.worker.runOnce()).processed,0);
  for (const invalid of [
    {activation:{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"expired",expiresAtMs:currentNow-1,maxApprovedItems:5},budget:{approved:true,pricingVerified:true,expiresAtMs:currentNow+1000,maxEstimatedEur:100}},
    {activation:{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:true,rolloutId:"paused",expiresAtMs:currentNow+1000,maxApprovedItems:5},budget:{approved:true,pricingVerified:true,expiresAtMs:currentNow+1000,maxEstimatedEur:100}},
    {activation:{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"price",expiresAtMs:currentNow+1000,maxApprovedItems:5},budget:{approved:true,pricingVerified:true,expiresAtMs:currentNow-1,maxEstimatedEur:100}},
  ]) {
    await reset(); const config={queueEnabled:true,providerReady:true,generationModel:"fake-nano",validationModel:"fake-carbon",imageSize:"1K",generationThinkingLevel:"minimal",...invalid};
    const {issuer,worker}=dependencies(config); const item=makeItem("blocked",invalid.activation.rolloutId); await issue(issuer,item);
    assert.equal((await worker.runOnce()).processed,0); assert.equal(calls.generation,0); assert.equal(calls.validation,0);
  }
});

test("audited replay uses the ordinary worker and cannot publish a wardrobe patch", async () => {
  const {queueStore, worker} = dependencies();
  const replayItem = makeItem("replay", "publish-disabled");
  const sourceSha256 = require("./catalog_photo_runtime_v1").sha256(sources.get(replayItem.storagePath));
  const original = await queueStore.enqueue({item: replayItem, sourceSha256, sourceGeneration: "fixture-generation-1"});
  // The historic record is test fixture lineage only, not work eligible for
  // this test; keep the worker focused exclusively on the replay.
  await db.collection("catalogPhotoQueue").doc(original.queueId).update({state: "FALLBACK"});
  const authRef = db.collection("catalogPhotoReplayAuthorizations").doc("runtime-single-use");
  await authRef.set({uid: replayItem.uid, itemId: replayItem.id, sourceSha256, sourceStoragePath: replayItem.storagePath, sourceGeneration: "fixture-generation-1", originalQueueId: original.queueId, used: false});
  const replay = await queueStore.enqueueAuditedReplay({
    item: replayItem, sourceSha256, originalQueueId: original.queueId,
    replayAuthorizationId: "runtime-single-use", authorizationRef: authRef,
    sourceGenerationEvidence: {currentGeneration: "fixture-generation-1", currentSourceSha256: sourceSha256, verifiedAtMs: currentNow},
    providerConfig: {generationModel: "fake-nano", validationModel: "fake-carbon", imageSize: "1K", generationThinkingLevel: "minimal", repairEnabled: true},
  });
  assert.equal(replay.kind, "REPLAY_ENQUEUED");
  const result = await worker.runOnce();
  assert.equal(result.processed, 1, "only the replay is dispatched");
  const replayDoc = (await db.collection("catalogPhotoQueue").doc(replay.queueId).get()).data();
  assert.equal(replayDoc.state, "APPROVED");
  assert.equal(replayDoc.reason, "CANARY_PASS_NOT_PUBLISHED");
  assert.equal(replayDoc.publishDisabled, true);
  assert.equal(calls.generation, 1); assert.equal(calls.validation, 1);
  assert.equal((await db.collection("users").get()).size, 0, "publish-disabled replay performs no wardrobe write");
});

test("a malformed persisted provider snapshot fails before dispatch and never calls either provider", async () => {
  const {issuer, worker} = dependencies();
  const item = makeItem("malformed", "thinking-level");
  const queued = await issue(issuer, item);
  await db.collection("catalogPhotoQueue").doc(queued.queueId).update({generationThinkingLevel: null});
  const result = await worker.runOnce();
  assert.equal(result.processed, 1);
  const queue = (await db.collection("catalogPhotoQueue").doc(queued.queueId).get()).data();
  assert.equal(queue.state, "FALLBACK");
  assert.equal(queue.reason, "QUEUE_PROVIDER_CONFIG_INVALID");
  assert.equal(queue.generationCalls, 0);
  assert.equal(queue.validationCalls, 0);
  assert.equal(calls.generation, 0);
  assert.equal(calls.validation, 0);
});

function v3LiveConfig(validationPolicyVersion = "carbon-v3.0") {
  return {
    queueEnabled: true, providerReady: true,
    generationModel: "fake-nano", validationModel: "fake-carbon",
    validationPolicyVersion, imageSize: "1K", generationThinkingLevel: "minimal",
    // Match normal production V3.2 ingress: only a concrete repair plan may
    // spend either bounded repair attempt.
    repairEnabled: true, maxRepairAttempts: validationPolicyVersion === "carbon-v3.2" ? 2 : 1,
    activation: {mode: "LIMITED_LIVE", maxApprovedItems:100, queueEnabled: true, providerReady: true, dispatchPaused: false, rolloutId: "v3-runtime", expiresAtMs: currentNow + 100000},
    budget: {approved: true, pricingVerified: true, expiresAtMs: currentNow + 100000, maxEstimatedEur: 100},
  };
}

test("V3 REVIEW is terminal non-publish and never starts Intelligent Repair", async () => {
  const {issuer, worker} = dependencies(v3LiveConfig());
  const item = makeItem("v3", "review", "V3_REVIEW");
  await issue(issuer, item);
  const result = await worker.runOnce();
  assert.equal(result.processed, 1);
  const queue = (await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.validationPolicyVersion, "carbon-v3.0");
  assert.equal(queue.state, "FALLBACK");
  assert.equal(queue.reason, "VALIDATION_REVIEW_NO_AUTOREPAIR");
  assert.equal(queue.generationCalls, 1);
  assert.equal(queue.validationCalls, 1);
  assert.equal(calls.generation, 1);
  assert.equal(calls.validation, 1);
  assert.equal((await db.collection("users").doc("v3").collection("wardrobe").doc("review").get()).data().catalogPhoto, undefined);
});

test("V3.1 REVIEW is terminal non-publish and never starts Intelligent Repair", async () => {
  const {issuer, worker} = dependencies(v3LiveConfig("carbon-v3.1"));
  const item = makeItem("v31", "review", "V3_REVIEW");
  await issue(issuer, item);
  await worker.runOnce();
  const queue = (await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.validationPolicyVersion, "carbon-v3.1");
  assert.equal(queue.state, "FALLBACK");
  assert.equal(queue.reason, "VALIDATION_REVIEW_NO_AUTOREPAIR");
  assert.equal(queue.generationCalls, 1); assert.equal(queue.validationCalls, 1);
  assert.equal(calls.generation, 1); assert.equal(calls.validation, 1);
  assert.equal((await db.collection("users").doc("v31").collection("wardrobe").doc("review").get()).data().catalogPhoto, undefined);
});

test("V3.2 REVIEW is terminal non-publish and V3.2 REJECT never invokes unqualified Repair", async () => {
  const {issuer, worker} = dependencies(v3LiveConfig("carbon-v3.2"));
  const review = makeItem("v32", "review", "V3_REVIEW"), rejected = makeItem("v32", "reject", "REJECT");
  await issue(issuer, review); await issue(issuer, rejected);
  await worker.runOnce(); await worker.runOnce();
  const queues = (await db.collection("catalogPhotoQueue").get()).docs.map(doc => doc.data());
  const reviewQueue = queues.find(queue => queue.itemId === "review"), rejectQueue = queues.find(queue => queue.itemId === "reject");
  assert.equal(reviewQueue.validationPolicyVersion, "carbon-v3.2");
  assert.equal(reviewQueue.state, "FALLBACK");
  assert.equal(reviewQueue.reason, "VALIDATION_REVIEW_NO_AUTOREPAIR");
  assert.equal(rejectQueue.state, "FALLBACK");
  assert.equal(rejectQueue.generationCalls, 1); assert.equal(rejectQueue.validationCalls, 1);
  assert.equal(rejectQueue.audit.some(entry => entry.event === "REPAIR_PREPARED"), false);
  assert.equal((await db.collection("users").doc("v32").collection("wardrobe").doc("review").get()).data().catalogPhoto, undefined);
  assert.equal((await db.collection("users").doc("v32").collection("wardrobe").doc("reject").get()).data().catalogPhoto, undefined);
});

test("V3 confirmed REJECT may prepare one repair and remains bounded to two calls per provider", async () => {
  const {issuer, worker} = dependencies(v3LiveConfig());
  const item = makeItem("v3", "repair", "V3_REJECT_REPAIR");
  await issue(issuer, item);
  const result = await worker.runOnce();
  assert.equal(result.processed, 1);
  const queue = (await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.state, "APPROVED");
  assert.equal(queue.generationCalls, 2);
  assert.equal(queue.validationCalls, 2);
  assert.equal(calls.generation, 2);
  assert.equal(calls.validation, 2);
  assert.ok(queue.audit.some(entry => entry.event === "REPAIR_PREPARED"));
});

test("V3.2 performs at most two repairs, retains prior fixes, and publishes only the third PASS", async () => {
  const config={...v3LiveConfig("carbon-v3.2"),repairEnabled:true,maxRepairAttempts:2};
  const {issuer,worker}=dependencies(config);
  const item=makeItem("v32-repair","two-repairs","V32_REPAIR_TWICE");
  await issue(issuer,item); await worker.runOnce();
  const queue=(await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.state,"APPROVED");
  assert.equal(queue.generationCalls,3); assert.equal(queue.validationCalls,3);
  assert.equal(calls.generation,3); assert.equal(calls.validation,3);
  assert.equal(queue.repairHistory.length,2);
  assert.match(JSON.stringify(queue.repairHistory[1].preserve),/left side seam/);
  assert.equal(queue.candidateHistory.length,3);
  assert.equal(new Set(queue.candidateHistory.map(x=>x.storagePath)).size,3);
});


test("V3.2 terminates after two failed repairs without a fourth provider call", async () => {
  const config={...v3LiveConfig("carbon-v3.2"),repairEnabled:true,maxRepairAttempts:2};
  const {issuer,worker}=dependencies(config);
  const item=makeItem("v32-repair","exhausted","V32_REPAIR_EXHAUSTED");
  await issue(issuer,item); await worker.runOnce();
  const queue=(await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.state,"FALLBACK");
  assert.equal(queue.generationCalls,3); assert.equal(queue.validationCalls,3);
  assert.equal(calls.generation,3); assert.equal(calls.validation,3);
  assert.equal(queue.repairHistory.length,2);
  await worker.runOnce();
  assert.equal(calls.generation,3); assert.equal(calls.validation,3);
});

test("V3.2 persists per-attempt provider usage instead of only the final attempt", async () => {
  const config={...v3LiveConfig("carbon-v3.2"),repairEnabled:true,maxRepairAttempts:2};
  const {issuer,worker}=dependencies(config);
  await issue(issuer,makeItem("v32-repair","usage","V32_REPAIR_TWICE")); await worker.runOnce();
  const queue=(await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(queue.state,"APPROVED");
  assert.equal(queue.generationUsageHistory.length,3);
  assert.equal(queue.validationUsageHistory.length,2);
  assert.equal(queue.usageMetadata.generationAttempts.length,3);
  assert.equal(queue.usageMetadata.validationAttempts.length,3);
});

test("V3 publish-disabled PASS takes the existing no-wardrobe publication path", async () => {
  const {issuer, worker} = dependencies(v3LiveConfig());
  const item = makeItem("v3", "publish-disabled");
  const queued = await issue(issuer, item);
  await db.collection("catalogPhotoQueue").doc(queued.queueId).update({publishDisabled: true});
  await worker.runOnce();
  const queue = (await db.collection("catalogPhotoQueue").doc(queued.queueId).get()).data();
  assert.equal(queue.state, "APPROVED");
  assert.equal(queue.reason, "CANARY_PASS_NOT_PUBLISHED");
  assert.equal((await db.collection("users").doc("v3").collection("wardrobe").doc("publish-disabled").get()).data().catalogPhoto, undefined);
});

test("unknown immutable validation policy fails before any provider dispatch", async () => {
  const {issuer, worker} = dependencies();
  const item = makeItem("v3", "unknown-policy");
  const queued = await issue(issuer, item);
  await db.collection("catalogPhotoQueue").doc(queued.queueId).update({validationPolicyVersion: "carbon-v999"});
  await worker.runOnce();
  const queue = (await db.collection("catalogPhotoQueue").doc(queued.queueId).get()).data();
  assert.equal(queue.state, "FALLBACK");
  assert.equal(queue.reason, "QUEUE_PROVIDER_CONFIG_INVALID");
  assert.equal(calls.generation, 0);
  assert.equal(calls.validation, 0);
});

test("normal upload publishes the cutout URL, never the JPEG", async()=>{
  let checked=0;
  const {issuer,worker} = dependencies(null,{requireFinalCatalogCutout:true,
    finalCatalogCutout:async ({job,candidate,bytes,canPersist})=>{
      assert.equal(sha256(bytes),candidate.sha256);
      assert.equal(await canPersist(),true);
      checked++;
      const png=Buffer.from("fixture of verified PNG");
      return {verdict:"PASS",candidate:{id:"final-png",sha256:sha256(png),cutoutVersion:"contrast-v2",catalogInputSha256:candidate.sha256,
        storagePath:"wardrobe_ai_candidates/"+job.uid+"/"+job.itemId+"/"+job.queueId+"/final.png",
        downloadUrl:"https://example.invalid/final.png"}};
    }});
  const item=makeItem("cutout-owner","confirmed-item");
  await issue(issuer,item);
  await drain(worker);
  const x=(await db.collection("users").doc(item.uid).collection("wardrobe").doc(item.id).get()).data();
  assert.equal(checked,1);assert.equal(x.catalogPhoto.state,"APPROVED");
  assert.equal(x.catalogPhoto.cutoutVersion,"contrast-v2");assert.equal(x.catalogPhoto.candidateImageUrl,"https://example.invalid/final.png");
});
test("failed final transparency check never replaces the Wardrobe item", async()=>{
  const {issuer,worker} = dependencies(null,{requireFinalCatalogCutout:true,
    finalCatalogCutout:async()=>({verdict:"BACKGROUND_RETAINED"})});
  const item=makeItem("cutout-owner","item-with-background");
  await issue(issuer,item);await drain(worker);
  const x=(await db.collection("users").doc(item.uid).collection("wardrobe").doc(item.id).get()).data();
  assert.equal(x.catalogPhoto,undefined);
  const q=(await db.collection("catalogPhotoQueue").get()).docs[0].data();
  assert.equal(q.reason,"FINAL_CUTOUT_NOT_APPROVED");
});

test("app-wide route admits all confirmed accounts, blocks pre-confirmation, and preserves one active photo per account",async()=>{
 const budget={approved:true,pricingVerified:true,expiresAtMs:currentNow+100000,maxEstimatedEur:20,committedEstimatedEur:0,reservedEstimatedEur:0};
 const activation={mode:"APP_UPLOADS",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"app-uploads-fixture",
   openedAtMs:currentNow-100, expiresAtMs:currentNow+100000,allowedQueueIds:[]};
 await db.doc("catalogPhotoCanaryControl/current").set(activation);
 await db.doc("catalogPhotoBudgets/current").set(budget);
 const config={queueEnabled:true,providerReady:true,generationModel:"fake",validationModel:"fake",validationPolicyVersion:"carbon-v3.2",
   imageSize:"1K",generationThinkingLevel:"minimal",activation,budget};
 const {issuer,worker,queueStore}=dependencies(config,{requireFinalCatalogCutout:true,
   finalCatalogCutout:async ({job,candidate})=>({verdict:"PASS",candidate:{id:"png",sha256:"8".repeat(64),cutoutVersion:"contrast-v2",
     catalogInputSha256:candidate.sha256,storagePath:"wardrobe_ai_candidates/"+job.uid+"/"+job.itemId+"/"+job.queueId+"/final.png",
     downloadUrl:"https://example.invalid/final.png"}})});
 function direct(uid,i,confirmed=true){
  const item=makeItem(uid,i);
  Object.assign(item,{catalogUploadMode:"confirmed-catalog-v2",catalogUploadConfirmed:confirmed,processing:{catalogAi:"queued"}});
  generations.set(item.storagePath,"123");
  return item;
 }
 assert.equal((await issue(issuer,direct("user-Z","unconfirmed",false))).kind,"QUEUE_ISSUER_WAITING_FOR_CONFIRMATION");
 const a=direct("user-A","first"),aa=direct("user-A","second"),b=direct("user-B","first");
 const first=await issue(issuer,a);currentNow++;const second=await issue(issuer,aa);currentNow++;
 const other=await issue(issuer,b);
 assert.equal(first.kind,"ENQUEUED");assert.equal(second.kind,"ENQUEUED");assert.equal(other.kind,"ENQUEUED");
 assert.equal((await queueStore.claim({queueId:second.queueId,estimateEur:.01})).kind,"QUEUE_ACCOUNT_BUSY_OR_EARLIER_ITEM");
 const result=await worker.runOnce();
 assert.equal(result.processed,2,JSON.stringify(result));assert.equal(calls.generation,2);
 assert.equal((await queueStore.get(first.queueId)).state,"APPROVED");
 assert.equal((await queueStore.get(other.queueId)).state,"APPROVED");
 assert.equal((await queueStore.get(second.queueId)).state,"PENDING");
 await db.doc("catalogPhotoOperations/global").set({killSwitch:true},{merge:true});
 await worker.runOnce();assert.equal(calls.generation,2);
});

for (const passOnSecond of [true,false]) test("direct catalogue retries REVIEW before selecting the cutout: " + (passOnSecond?"second passes":"best of four"),async()=>{
  const budget={approved:true,pricingVerified:true,expiresAtMs:currentNow+100000,maxEstimatedEur:20,committedEstimatedEur:0,reservedEstimatedEur:0};
  const activation={mode:"APP_UPLOADS",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"app-uploads-fixture",
    openedAtMs:currentNow-100,expiresAtMs:currentNow+100000,allowedQueueIds:[]};
  await db.doc("catalogPhotoCanaryControl/current").set(activation);
  await db.doc("catalogPhotoBudgets/current").set(budget);
  const config={queueEnabled:true,providerReady:true,generationModel:"fake",validationModel:"fake",validationPolicyVersion:"carbon-v3.2",
    imageSize:"1K",generationThinkingLevel:"minimal",repairEnabled:true,maxRepairAttempts:3,bestEffortEnabled:true,activation,budget};
  const validated=[],cutout=[];
  const {issuer,worker,queueStore}=dependencies(config,{requireFinalCatalogCutout:true,
    validator:{async validate({candidate}) {
      validated.push(candidate.sha256);
      const n=validated.length, observation=v32Observation();
      observation.identityAnchors.confidence=n===1?.72:.69;
      if(!passOnSecond||n===1)observation.differences.push({featureType:"ZIP",evidenceStrength:"PROBABLE",practicalImpact:"MINOR"});
      const verdict=passOnSecond&&n===2
        ?{practicalRecognizabilityVerdict:"ACCEPT",catalogQualityVerdict:"PASS",overallVerdict:"PASS"}
        :{practicalRecognizabilityVerdict:"REVIEW",catalogQualityVerdict:"REVIEW",overallVerdict:"REVIEW"};
      return {...verdict,validationOutcome:verdict,validationObservation:observation,usageMetadata:{outputTokens:4}};
    }},
    finalCatalogCutout:async ({job,candidate})=>{
      cutout.push(candidate.sha256);
      return {verdict:"PASS",candidate:{id:"png",sha256:"8".repeat(64),cutoutVersion:"contrast-v2",
         catalogInputSha256:candidate.sha256,storagePath:"wardrobe_ai_candidates/"+job.uid+"/"+job.itemId+"/"+job.queueId+"/final.png",
         downloadUrl:"https://example.invalid/final.png"}};
    }});
  const item=makeItem("fixture-owner","pants");
  Object.assign(item,{canonicalFamily:"bottom",catalogUploadMode:"confirmed-catalog-v2",catalogUploadConfirmed:true,processing:{catalogAi:"queued"}});
  generations.set(item.storagePath,"123");
  const issued=await issue(issuer,item);
  assert.equal(issued.kind,"ENQUEUED");
  await drain(worker);
  const job=await queueStore.get(issued.queueId);
  assert.equal(job.generationCalls,passOnSecond?2:4);
  assert.equal(job.validationCalls,passOnSecond?2:4);
  assert.deepEqual(cutout,[validated[passOnSecond?1:0]]);
  const stored=(await db.doc("users/"+item.uid+"/wardrobe/"+item.id).get()).data();
  assert.equal(job.state,passOnSecond?"APPROVED":"FALLBACK");
  if(passOnSecond)assert.equal(stored.catalogPhoto?.state,"APPROVED");
  else {assert.equal(job.reason,"BEST_CUTOUT_AVAILABLE_WITHOUT_CARBON_PASS");assert.equal(stored.catalogPhoto,undefined);}
});
