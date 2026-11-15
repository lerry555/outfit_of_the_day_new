"use strict";

// Keep every existing Gen1 export untouched. V2 is added beside the legacy
// entrypoints so rollback is only a client/function-name switch. The explicit
// dual emulator guard is used only by the isolated queue ingress E2E: it
// prevents unrelated legacy callable initialization from contaminating a
// Storage-event test. It cannot be enabled in deployed Functions.
const queueEmulatorOnly = process.env.FUNCTIONS_EMULATOR === "true" &&
  process.env.CATALOG_AI_EMULATOR_E2E === "true";
const legacy = queueEmulatorOnly ? {} : require("./index");
module.exports = legacy;

const functions = require("firebase-functions");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const {createFirebaseStorageCatalogAdapter, createNoRetryGeminiTransport, createGeminiAdapters} = require("./catalog_photo_live_adapters_v1");
const {createFirestoreCatalogPhotoQueueStore} = require("./catalog_photo_queue_store_v1");
const {createCatalogPhotoQueueIssuer, createCatalogPhotoQueueWorker} = require("./catalog_photo_queue_runtime_v1");
const {buildCatalogGenerationPrompt} = require("./catalog_photo_generation_prompt_v1");
const {createCanaryConfigProvider} = require("./catalog_photo_canary_activation_v1");
const catalogPricingManifest = require("./catalog_photo_pricing_manifest_v1.json");
const {GEMINI_API_KEY_SECRET, resolveGeminiSecret} = require("./clothing_vision/gemini_secret_binding");
const {evaluate: evaluateCatalogPhotoObservation, select: selectCatalogCandidate} = require("./catalog_photo_policy_v2_9");
const {GEMINI_V29_OBSERVATION_SCHEMA} = require("./catalog_photo_observation_schema_v2_9");
const {normaliseWardrobeType} = require("./wardrobe_type_context_v1");
const {
  OPENAI_API_KEY_SECRET,
  resolveOpenAISecret,
} = require("./stylist/ai_stylist_role_secret_binding_v1");
const {
  createStylistChatV2Handler,
} = require("./stylist/v2/stylist_production_bridge_one_brain_v2");
const {
  createGroundedStylistChatV2Handler,
} = require("./stylist/v2/stylist_production_grounding_guard_v2");
const {
  createServerOnlyFirestoreStylistSessionRepositoryV2,
} = require("./stylist/v2/server_only_stylist_session_repository_v2");
const {
  createGuardedOpenMeteoLocationResolverV2,
} = require("./stylist/v2/guarded_location_resolver_v2");

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();

// Both production gates are code-owned. Only the local Functions Emulator
// test fixture may opt into a fake provider; deploy configuration cannot.
const emulatorCatalogE2e = queueEmulatorOnly;
const catalogQueueConfig = emulatorCatalogE2e
  ? () => ({queueEnabled: true, providerReady: true, generationModel: "gemini-nano-banana-2.1", validationModel: "gemini-4-carbon", imageSize: "1K", generationThinkingLevel: "minimal", activation: {mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"emulator-only",expiresAtMs:Date.now()+600000,maxApprovedItems:5,allowedQueueIds:["a".repeat(64),"b".repeat(64),"c".repeat(64),"d".repeat(64),"e".repeat(64)]}, budget: {approved:true,pricingVerified:true,expiresAtMs:Date.now()+600000,maxEstimatedEur:100}})
  : createCanaryConfigProvider({
    db,
    // A separate future code deployment must deliberately change both values.
    // Environment variables and Firestore cannot activate provider dispatch.
    codeCanaryCapability: true,
    codeProviderBinding: true,
    providerConfig: {generationModel: "gemini-nano-banana-2.1", validationModel: "gemini-4-carbon", imageSize: "1K", generationThinkingLevel: "minimal"},
  });
function emulatorMockTransport() {
  return {post: async (payload, {job} = {}) => {
    const mode = job?.manifestRequirement?.e2eMode || "PASS";
    const generation = payload?.response_format?.type === "image";
    if (mode === "TIMEOUT_GENERATION" && generation) throw new Error("EMULATOR_GENERATION_TIMEOUT");
    if (mode === "TIMEOUT_VALIDATION" && !generation) throw new Error("EMULATOR_VALIDATION_TIMEOUT");
    if (!generation) return mode === "INVALID_OBSERVATION" ? {output_text: "not-json"} : {output_text: JSON.stringify({schemaVersion: "catalog-identity-observation-v2.9", differences: mode === "REJECT" ? [{id:"identity",featureType:"COLOUR",originalAppearance:"blue",candidateAppearance:"red",differenceType:"COLOUR_CHANGED",visibility:{original:"CLEAR",candidate:"CLEAR"},evidenceStrength:"CONFIRMED",identitySalience:"HIGH",practicalImpact:"IDENTITY_BREAKING",impactReason:"fixture",uncertaintyReason:""}] : [], catalog: {presentationTypeObserved: "GHOST_MANNEQUIN", ghostMannequin: "PASS", background: "PASS", shapeNaturalness: "PASS", garmentVisibility: "PASS", composition: "PASS", artifacts: "PASS"}, unresolvedQuestions: []})};
    return {output_image: {data: Buffer.from("emulator-catalog-candidate").toString("base64")}};
  }};
}
function createCatalogQueueDependencies() {
  const storage = createFirebaseStorageCatalogAdapter({bucket: admin.storage().bucket()});
  const transport = emulatorCatalogE2e ? emulatorMockTransport() : createNoRetryGeminiTransport({providerReady: true, getApiKey: resolveGeminiSecret});
  const ai = createGeminiAdapters({
    transport,
    generationPrompt: buildCatalogGenerationPrompt,
    validationPrompt: () => "Compare the original and candidate garment image. Report concrete visual evidence only. Separate identity preservation from catalog presentation; minor unreadable label or micro-text deviations are not automatically identity changes.",
    validationSchema: GEMINI_V29_OBSERVATION_SCHEMA,
    normalizeAndEvaluate: ({text, job}) => { const evaluation = evaluateCatalogPhotoObservation(JSON.parse(text), job.manifestRequirement || {}); return {...evaluation, selector: selectCatalogCandidate({candidateId: job.queueId || job.jobId, evaluation})}; },
  });
  return {...storage, ...ai, sourceReader: storage.sourceReader, candidateReader: storage.sourceReader, queueStore: createFirestoreCatalogPhotoQueueStore({db}), findWardrobeItem: async ({uid, sourceStoragePath}) => { const snapshot = await db.collection("users").doc(uid).collection("wardrobe").where("storagePath", "==", sourceStoragePath).limit(2).get(); return snapshot.size === 1 ? {id: snapshot.docs[0].id, ...snapshot.docs[0].data()} : null; }, findWardrobeType: async ({uid}) => { const snapshot = await db.collection("users").doc(uid).collection("stylePreferences").doc("main").get(); return normaliseWardrobeType(snapshot.data()?.wardrobeType); }};
}

module.exports.stylistChatV2 = functions
  .region("us-east1")
  .runWith({
    timeoutSeconds: 120,
    memory: "512MB",
    secrets: [OPENAI_API_KEY_SECRET],
  })
  .https.onCall(createGroundedStylistChatV2Handler({
    handlerFactory: createStylistChatV2Handler,
    db,
    admin,
    logger,
    fetchImpl: fetch,
    resolveOpenAISecret,
    locationResolver: createGuardedOpenMeteoLocationResolverV2({fetchImpl: fetch}),
    // Production canonical memory lives outside /users/**. The currently
    // deployed legacy Firestore rules allow owner writes to most user
    // subcollections, so this top-level Admin-only path is fail-closed even
    // before a rules deployment is available.
    sessionRepository: createServerOnlyFirestoreStylistSessionRepositoryV2(db),
  }));

module.exports.catalogPhotoOnWardrobeCreate = functions.region("us-central1").storage.object()
  .onFinalize(createCatalogPhotoQueueIssuer({...createCatalogQueueDependencies(), configProvider: catalogQueueConfig, logger}).onStorageFinalize);

module.exports.catalogPhotoQueueOnWardrobeProcessingReady = functions.region("us-central1")
  .firestore.document("users/{uid}/wardrobe/{itemId}").onWrite((change, context) => {
    if (!change.after.exists) return null;
    return createCatalogPhotoQueueIssuer({...createCatalogQueueDependencies(), configProvider: catalogQueueConfig, logger}).onWardrobeWrite(change.after, context);
  });

// Only the worker can send an external Gemini request.  Bind the secret here
// (and nowhere on ingress functions) so it is available only to that runtime.
// A provider response can legitimately outlast the Gen1 default 60-second
// invocation. The worker renews its fenced lease while waiting; 540 seconds
// is Gen1's documented ceiling and avoids a runtime timeout creating an
// artificial post-dispatch AMBIGUOUS result.
module.exports.catalogPhotoQueueWorker = functions.region("us-central1").runWith({
  timeoutSeconds: 540,
  // A paired generation/validation invocation exceeded the former 256 MiB
  // ceiling in production.  512 MiB preserves the same bounded runtime while
  // leaving enough headroom for source/candidate buffers and Firestore SDK.
  memory: "512MB",
  secrets: [GEMINI_API_KEY_SECRET],
}).pubsub.schedule("every 1 minutes")
  // The reservation is code-owned and comes from the audited manifest.  It
  // must never silently fall back to a cheaper historical usage estimate.
  .onRun(() => createCatalogPhotoQueueWorker({db, ...createCatalogQueueDependencies(), configProvider: catalogQueueConfig, estimateEur: catalogPricingManifest.estimate.conservativeEur, logger}).runOnce());
