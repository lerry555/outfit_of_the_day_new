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
const {createV32GeminiTransport} = require("./catalog_photo_v32_gemini_transport");
const {createFirestoreCatalogPhotoQueueStore} = require("./catalog_photo_queue_store_v1");
const {createCatalogPhotoQueueIssuer, createCatalogPhotoQueueWorker} = require("./catalog_photo_queue_runtime_v1");
const {createPrivateCutout,createFinalCatalogCutout}=require("./catalog_final_cutout_v2");
const {buildCatalogGenerationPrompt} = require("./catalog_photo_generation_prompt_v1");
const {createCanaryConfigProvider} = require("./catalog_photo_canary_activation_v1");
const catalogPricingManifest = require("./catalog_photo_pricing_manifest_v1.json");
const {GEMINI_API_KEY_SECRET, resolveGeminiSecret} = require("./clothing_vision/gemini_secret_binding");
const {validationPromptForJob, validationSchemaForJob, normalizeAndEvaluateForJob} = require("./catalog_photo_validation_contract_v1");
const {normaliseWardrobeType} = require("./wardrobe_type_context_v1");
const {createValidationCanaryWorker} = require("./catalog_photo_validation_canary_v1");
const {createCatalogPhotoLoadBatchScheduler} = require("./catalog_photo_load_batch_scheduler_v1");
const {createCatalogPhotoTimeoutRecoveryScheduler} = require("./catalog_photo_timeout_recovery_scheduler_v1");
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
  ? () => ({queueEnabled: true, providerReady: true, generationModel: "gemini-nano-banana-2.1", validationModel: "gemini-4-carbon", validationPolicyVersion:"carbon-v3.2", imageSize: "1K", generationThinkingLevel: "minimal", repairEnabled:true, maxRepairAttempts:3, bestEffortEnabled:true, activation: {mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:"emulator-only",expiresAtMs:Date.now()+600000,maxApprovedItems:5,allowedQueueIds:["a".repeat(64),"b".repeat(64),"c".repeat(64),"d".repeat(64),"e".repeat(64)]}, budget: {approved:true,pricingVerified:true,expiresAtMs:Date.now()+600000,maxEstimatedEur:100}})
  : createCanaryConfigProvider({
    db,
    // A separate future code deployment must deliberately change both values.
    // Environment variables and Firestore cannot activate provider dispatch.
    codeCanaryCapability: true,
    codeProviderBinding: true,
    appUploadReleaseReady: () => process.env.CATALOG_DIRECT_UPLOADS === "true" && !!process.env.CATALOG_PRIVATE_CUTOUT_ORIGIN && Date.now() < Date.parse(catalogPricingManifest.expiresAt),
    // New normal-upload V3.2 jobs persist this bounded repair contract.  It
    // cannot alter historical immutable jobs, and dispatch is still governed
    // independently by the control-plane and budget gates.
    providerConfig: {generationModel: "gemini-nano-banana-2.1", validationModel: "gemini-4-carbon", validationPolicyVersion:"carbon-v3.2", imageSize: "1K", generationThinkingLevel: "minimal", repairEnabled:true, maxRepairAttempts:3, bestEffortEnabled:true},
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
  const v32Transport = emulatorCatalogE2e ? {validate: async ({promptKind}) => {
    const observation = {schemaVersion:"catalog-identity-observation-v3.2",differences:[],catalog:{presentationTypeObserved:"GHOST_MANNEQUIN",ghostMannequin:"PASS",background:"PASS",shapeNaturalness:"PASS",garmentVisibility:"PASS",composition:"PASS",artifacts:"PASS",artifactSeverity:"NONE",artifactRationale:"none"},unresolvedQuestions:[],identityAnchors:{confidence:.95,brandPreserved:true,categoryPreserved:true,silhouettePreserved:true,dominantGraphicPreserved:true,rationale:"fixture anchors"},colourIdentityAnchor:{confidence:.95,colourFamilyPreserved:true,colourLayoutPreserved:true,materialWashPreserved:true,rationale:"fixture colour"}};
    return {observation,usage:{total_input_tokens:10,total_output_tokens:4,thoughts_tokens:null,total_tokens:14},providerInteractionId:`emulator-v32-${promptKind}`};
  }} : createV32GeminiTransport({enabled:true,getApiKey:resolveGeminiSecret});
  const ai = createGeminiAdapters({
    transport, v32Transport,
    generationPrompt: buildCatalogGenerationPrompt,
    validationPrompt: validationPromptForJob,
    validationSchema: validationSchemaForJob,
    normalizeAndEvaluate: normalizeAndEvaluateForJob,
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
    plannerQaGrant: process.env.STYLIST_V2_PLANNER_QA_GRANT,
    selectorQaGrant: process.env.STYLIST_V2_SELECTOR_QA_GRANT,
    judgeQaGrant: process.env.STYLIST_V2_JUDGE_QA_GRANT,
    selectorPrefixQaGrant: process.env.STYLIST_V2_SELECTOR_PREFIX_QA_GRANT,
    newTerraEnabled: process.env.STYLIST_V2_NEW_TERRA_ALL === "true",
    semanticStreamEnabled: process.env.STYLIST_V2_SEMANTIC_STREAM === "true",
    weatherFactStreamEnabled: process.env.STYLIST_V2_WEATHER_FACT_STREAM === "true",
    plainAdviceStreamEnabled: process.env.STYLIST_V2_PLAIN_ADVICE_STREAM === "true",
    // Owner-only, explicitly enabled public-web pilot. The live affiliate
    // catalog remains independently disabled and its rights gate unchanged.
    partnerWebPilotEnabled: process.env.STYLIST_V2_PARTNER_WEB_PILOT_ENABLED === "true",
    partnerWebPilotOwnerUid: process.env.STYLIST_V2_PARTNER_WEB_PILOT_UID || null,
    newDirectPlannerEnabled: process.env.STYLIST_V2_NEW_DIRECT_PLANNER === "true",
    newScheduledPlannerEnabled: process.env.STYLIST_V2_NEW_SCHEDULED_PLANNER === "true",
    explicitEventQuestionFastPathEnabled: process.env.STYLIST_V2_EVENT_QUESTION_FAST_PATH === "true",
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

// Separate public-product pilot: deterministic HTML evidence, no AI or
// provider secrets, and a private server-only wishlist owner document.
const {WishlistWebError,createFirestoreWishlistWebRepository,createWishlistWebService,createWishlistWebPush} =
  require("./shopping/wishlist_web_v1_service");
const {createFirestoreWishlistTokenStore} = require("./shopping/notifications/firestore_notification_stores");
function wishlistWebService() {
  return createWishlistWebService({
    repository:createFirestoreWishlistWebRepository(db),
    ownerUid:process.env.STYLIST_V2_PARTNER_WEB_PILOT_UID||null,
    pilotEnabled:process.env.WISHLIST_WEB_PILOT_ENABLED==="true",
    pollingEnabled:process.env.WISHLIST_WEB_POLLING_ENABLED==="true",
    notify:createWishlistWebPush({messaging:admin.messaging(),tokenStore:createFirestoreWishlistTokenStore(db)}),
    logger,
  });
}
module.exports.wishlistWebV1 = functions.region("us-east1").runWith({
  timeoutSeconds:30,memory:"256MB",
}).https.onCall(async(data,context)=>{
  try {return await wishlistWebService().dispatch(context.auth,data);}
  catch(error){
    if(!(error instanceof WishlistWebError))throw error;
    const code=error.code==="UNAUTHENTICATED"?"unauthenticated":
      error.code==="PILOT_DISABLED"?"permission-denied":
      error.code==="WISHLIST_NOT_FOUND"?"not-found":
      ["WISHLIST_LIMIT","DAILY_LIMIT"].includes(error.code)?"resource-exhausted":
      error.code==="ADD_PENDING"?"aborted":"invalid-argument";
    throw new functions.https.HttpsError(code,error.code);
  }
});
module.exports.wishlistWebV1Poll = functions.region("us-east1").runWith({
  timeoutSeconds:180,memory:"256MB",maxInstances:1,
}).pubsub.schedule("0 * * * *").onRun(()=>wishlistWebService().poll());

const {createMarketplaceService,createMarketplaceFirestoreRepository,MarketplaceError}=require("./shopping/marketplace_v1_service");
module.exports.marketplaceDemoV1=functions.region("us-east1").runWith({
  timeoutSeconds:30,memory:"256MB",
}).https.onCall(async(data,context)=>{
  const service=createMarketplaceService({repository:createMarketplaceFirestoreRepository(db),
    ownerUid:process.env.STYLIST_V2_PARTNER_WEB_PILOT_UID||null,
    pilotEnabled:process.env.MARKETPLACE_DEMO_ENABLED==="true"});
  try{return await service.dispatch(context.auth,data);}
  catch(error){
    if(!(error instanceof MarketplaceError))throw error;
    const code=error.code==="UNAUTHENTICATED"?"unauthenticated":
      error.code==="PILOT_DISABLED"?"permission-denied":
      error.code==="LIMIT"?"resource-exhausted":"invalid-argument";
    throw new functions.https.HttpsError(code,error.code);
  }
});
// Owner-only simulation. Never consumes real subscription events or issues real vouchers.
const {CreditDemoError,createCreditDemoService,createFirestoreCreditDemoRepository}=require("./shopping/ootd_credit_demo_v1");
module.exports.ootdCreditDemoV1=functions.region("us-east1").runWith({
  timeoutSeconds:15,memory:"256MB",
}).https.onCall(async(data,context)=>{
  const service=createCreditDemoService({
    repository:createFirestoreCreditDemoRepository(db),
    ownerUid:process.env.STYLIST_V2_PARTNER_WEB_PILOT_UID||null,
    enabled:process.env.OOTD_CREDIT_DEMO_ENABLED==="true",
  });
  try{return await service.dispatch(context.auth,data);}
  catch(error){
    if(!(error instanceof CreditDemoError))throw error;
    const code=error.code==="UNAUTHENTICATED"?"unauthenticated":
      error.code==="PILOT_DISABLED"?"permission-denied":
      error.code==="STALE"?"aborted":
      error.code==="DEMO_LIMIT"?"resource-exhausted":"invalid-argument";
    throw new functions.https.HttpsError(code,error.code);
  }
});
module.exports.catalogPhotoOnWardrobeCreate = functions.region("us-central1").storage.object()
  // Dependency construction touches the Storage bucket and must happen at
  // invocation time. Firebase CLI trigger discovery runs without a default
  // bucket, so eager construction made the catalog exports invisible and
  // prevented a scoped deployment.
  .onFinalize(object => createCatalogPhotoQueueIssuer({...createCatalogQueueDependencies(), configProvider: catalogQueueConfig, logger}).onStorageFinalize(object));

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
  // must never silently fall back to a cheaper historical usage estimate. A
  // repair-enabled V3.2 job can consume initial generation plus three repairs.
  .onRun(processCatalogQueueNow);

function processCatalogQueueNow() {
    const deps=createCatalogQueueDependencies();
    const cutout=emulatorCatalogE2e ? undefined : createPrivateCutout({
      endpoint:process.env.CATALOG_PRIVATE_CUTOUT_ORIGIN,
      getClient:origin=>new (require("google-auth-library").GoogleAuth)().getIdTokenClient(origin),
    });
    const finalCatalogCutout=cutout ? createFinalCatalogCutout({...deps,cutout}) : undefined;
    return createCatalogPhotoQueueWorker({db,...deps,finalCatalogCutout,requireFinalCatalogCutout:!emulatorCatalogE2e,
      configProvider:catalogQueueConfig,estimateEur:catalogPricingManifest.estimate.conservativeEur,
      repairEstimateEur:catalogPricingManifest.estimate.conservativeEur*4,
      candidateAuditEstimateEur:catalogPricingManifest.candidateAuditValidationEstimate?.conservativeEur,logger}).runOnce();
  }

// The normal upload wakes the same fenced worker immediately. The schedule
// stays as recovery and drains pending heads after an account frees a slot.
module.exports.catalogPhotoOnConfirmedQueueCreate = functions.region("us-central1").runWith({
  timeoutSeconds:540,memory:"512MB",secrets:[GEMINI_API_KEY_SECRET],
}).firestore.document("catalogPhotoQueue/{queueId}").onCreate(snapshot=>{
  if(snapshot.data()?.inputContract!=="confirmed-catalog-v2" || process.env.CATALOG_DIRECT_UPLOADS!=="true") return null;
  return processCatalogQueueNow();
});

// The scheduler is ingress only.  It persists one immutable load-batch state
// in Firestore and adds at most one already-authorized item per minute; it
// has no Gemini secret and cannot dispatch a provider request itself.
module.exports.catalogPhotoLoadBatchScheduler = functions.region("us-central1").runWith({timeoutSeconds:120,memory:"256MB"})
  .pubsub.schedule("every 1 minutes").onRun(() => {
    const deps=createCatalogQueueDependencies();
    return createCatalogPhotoLoadBatchScheduler({db,queueStore:deps.queueStore,sourceReader:deps.sourceReader,
      findWardrobeItem:async({uid,itemId})=>{const s=await db.doc(`users/${uid}/wardrobe/${itemId}`).get();return s.exists?{id:s.id,uid,...s.data()}:null;},
      findWardrobeType:async({uid})=>{const s=await db.doc(`users/${uid}/stylePreferences/main`).get();return normaliseWardrobeType(s.data()?.wardrobeType);},
      configProvider:catalogQueueConfig,logger}).runOnce();
  });

// This scheduler has no provider secret and cannot dispatch by itself.  It is
// inert unless a server-authored control plane explicitly allowlists terminal
// validation timeouts for a separately authorised candidate-only child job.
module.exports.catalogPhotoTimeoutRecoveryScheduler = functions.region("us-central1").runWith({timeoutSeconds:120,memory:"256MB"})
  .pubsub.schedule("every 5 minutes").onRun(() => {
    const deps=createCatalogQueueDependencies();
    return createCatalogPhotoTimeoutRecoveryScheduler({db,queueStore:deps.queueStore,sourceReader:deps.sourceReader,candidateReader:deps.candidateReader,
      findWardrobeItem:async({uid,itemId})=>{const s=await db.doc(`users/${uid}/wardrobe/${itemId}`).get();return s.exists?{id:s.id,uid,...s.data()}:null;},
      configProvider:catalogQueueConfig,logger}).runOnce();
  });

module.exports.catalogPhotoValidationCanaryWorker = functions.region("us-central1").runWith({
  timeoutSeconds: 540, memory: "512MB", secrets: [GEMINI_API_KEY_SECRET],
}).pubsub.schedule("every 1 minutes").onRun(() => {
  const deps=createCatalogQueueDependencies();
  return createValidationCanaryWorker({db,sourceReader:deps.sourceReader,candidateReader:deps.candidateReader,validator:deps.validator,logger}).runOnce();
});
