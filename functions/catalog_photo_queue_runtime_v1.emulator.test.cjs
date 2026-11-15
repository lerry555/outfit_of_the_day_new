"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const admin = require("firebase-admin");
const {createFirestoreCatalogPhotoQueueStore} = require("./catalog_photo_queue_store_v1");
const {createCatalogPhotoQueueIssuer, createCatalogPhotoQueueWorker} = require("./catalog_photo_queue_runtime_v1");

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
  for (const name of ["catalogPhotoQueue", "catalogPhotoOperations", "catalogPhotoBudgets", "users"]) await clearCollection(name);
  sources.clear(); generations.clear(); items.clear(); calls.generation = 0; calls.validation = 0; currentNow = Date.now();
  await db.collection("catalogPhotoOperations").doc("global").set({enabled: true, providerReady: true, killSwitch: false, activeLeases: 0, maxConcurrentGenerations: 2});
  await db.collection("catalogPhotoBudgets").doc("current").set({pricingVerified: true, expiresAtMs: Date.now() + 600000, maxEstimatedEur: 20, committedEstimatedEur: 0, reservedEstimatedEur: 0});
}
function dependencies(configOverride = null) {
  const sourceReader = {async read(path) { const bytes = sources.get(path); if (!bytes) throw new Error("SOURCE_NOT_FOUND"); return {bytes, contentType: "image/jpeg", generation: generations.get(path)}; }};
  const queueStore = createFirestoreCatalogPhotoQueueStore({db, clock: () => currentNow});
  const configProvider = () => configOverride || ({queueEnabled: true, providerReady: true, generationModel: "fake-nano", validationModel: "fake-carbon", imageSize: "1K", generationThinkingLevel: "minimal", activation:{mode:"FULL_LIVE",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"fixture",expiresAtMs:currentNow+100000},budget:{approved:true,pricingVerified:true,expiresAtMs:currentNow+100000,maxEstimatedEur:100}});
  const issuer = createCatalogPhotoQueueIssuer({
    queueStore, sourceReader, configProvider,
    findWardrobeItem: async ({uid, sourceStoragePath}) => [...items.values()].find(item => item.uid === uid && item.storagePath === sourceStoragePath) || null,
    findWardrobeType: async () => "male",
    logger: {info() {}},
  });
  const candidateWriter = {async write({job, bytes}) { const storagePath = `wardrobe_ai_candidates/${job.uid}/${job.itemId}/${job.queueId}.jpg`; sources.set(storagePath, bytes); return {id: job.queueId.slice(0, 12), storagePath, downloadUrl: `https://example.invalid/${job.queueId}`}; }};
  const generator = {async generate({job, source}) { calls.generation++; const mode = items.get(key(job.uid, job.itemId)).e2eMode; if (mode === "LONG_PROVIDER" || mode === "LARGE_LONG_PROVIDER") await new Promise(resolve => setTimeout(resolve, 1250)); if (mode === "GENERATION_TIMEOUT") throw new Error("GENERATION_TIMEOUT"); if (mode === "SECRET_UNAVAILABLE") throw new Error("gemini_secret_unavailable"); if (mode === "IMAGE_OUTPUT_MISSING") { const error=new Error("CATALOG_AI_IMAGE_OUTPUT_MISSING"); error.diagnostics={httpStatus:200,providerInteractionIdPresent:true,imageBlockCount:0,textBlockCount:1,imageMimeTypePresent:false,imageReferencePresent:false,usageMetadataPresent:false,parserReason:"IMAGE_BLOCK_MISSING"}; throw error; } return {bytes: mode === "LARGE_LONG_PROVIDER" ? Buffer.from(source.bytes) : Buffer.from(`candidate:${job.uid}:${job.itemId}`), contentType: "image/jpeg", usageMetadata: {inputTokens: 10}}; }};
  const validator = {async validate({job}) { calls.validation++; const mode = items.get(key(job.uid, job.itemId)).e2eMode; if (mode === "LONG_PROVIDER") await new Promise(resolve => setTimeout(resolve, 1250)); if (mode === "VALIDATION_TIMEOUT") throw new Error("VALIDATION_TIMEOUT"); if (mode === "REJECT") return {practicalRecognizabilityVerdict: "REJECT", catalogQualityVerdict: "FAIL", overallVerdict: "FAIL", usageMetadata: {outputTokens: 4}}; if (mode === "REJECT_DIAGNOSTIC") return {practicalRecognizabilityVerdict: "REJECT", catalogQualityVerdict: "FAIL", overallVerdict: "FAIL", usageMetadata: {outputTokens: 4}, diagnostics: {httpStatus:200,responseStatus:"completed",responseParserBranch:"MODEL_OUTPUT_TEXT",validationDisposition:"EXPLICIT_REJECT",normalizedVerdict:{practicalRecognizabilityVerdict:"REJECT",catalogQualityVerdict:"FAIL",overallVerdict:"FAIL"},rejectionReasonCodes:["IDENTITY_REJECT"],qualityFlags:{background:"PASS"},usageMetadataPresent:true}, validationOutcome:{practicalRecognizabilityVerdict:"REJECT",catalogQualityVerdict:"FAIL",overallVerdict:"FAIL",disposition:"EXPLICIT_REJECT",rejectionReasonCodes:["IDENTITY_REJECT"]}}; if (mode === "INVALID") throw new Error("VALIDATION_RESPONSE_INVALID"); return {practicalRecognizabilityVerdict: "ACCEPT", catalogQualityVerdict: "PASS", overallVerdict: "PASS", usageMetadata: {outputTokens: 4}}; }};
  const worker = createCatalogPhotoQueueWorker({db, queueStore, sourceReader, candidateWriter, generator, validator, configProvider, estimateEur: .01, leaseMs: 1000, clock: () => currentNow, logger: {error() {}}});
  return {queueStore, issuer, worker};
}
async function persistItem(item) { await db.collection("users").doc(item.uid).collection("wardrobe").doc(item.id).set(item); }
async function issue(issuer, item) { await persistItem(item); return issuer.onStorageFinalize({name: item.storagePath}); }
async function drain(worker, times = 100) { for (let i = 0; i < times; i++) { const result = await worker.runOnce(); if (!result.processed) return; } throw new Error("QUEUE_DID_NOT_DRAIN"); }

test.beforeEach(reset);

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

test("CANARY, LIMITED_LIVE and FULL_LIVE process only with a current approved scope", async () => {
  for (const mode of ["CANARY", "LIMITED_LIVE", "FULL_LIVE"]) {
    await reset();
    const activation={mode,queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:`fixture-${mode}`,expiresAtMs:currentNow+100000,...(mode === "CANARY" ? {maxApprovedItems:5,allowedQueueIds:[]} : {})};
    const config={queueEnabled:true,providerReady:true,generationModel:"fake-nano",validationModel:"fake-carbon",imageSize:"1K",generationThinkingLevel:"minimal",activation,budget:{approved:true,pricingVerified:true,expiresAtMs:currentNow+100000,maxEstimatedEur:100}};
    const {issuer,worker}=dependencies(config); const item=makeItem("mode",mode); await issue(issuer,item);
    if (mode === "CANARY") activation.allowedQueueIds=[(await db.collection("catalogPhotoQueue").where("uid","==","mode").get()).docs[0].data().queueId];
    assert.equal((await worker.runOnce()).processed,1); assert.equal(calls.generation,1); assert.equal(calls.validation,1);
  }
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
