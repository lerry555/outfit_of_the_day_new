// functions/index.js (GEN1 - Node 20)
// - Storage trigger: removeBackgroundOnUpload (rembg Cloud Run)
// - Storage trigger: createProductPhotoOnCleanUpload (Sharp - E-shop look)
// - Firestore trigger: attachCleanImageOnWardrobeWrite
// - Firestore trigger: attachCleanImageOnMapWrite
// - Firestore trigger: attachProductImageOnMapWrite
// - Firestore trigger: processWardrobeProductLinkImage (users/{uid}/wardrobe/{itemId})
// - HTTPS: analyzeClothingImage (Gemini primary / OpenAI legacy kill-switch)
// - Callable: analyzeClothingProductUrl (product link metadata + OpenAI)
// - HTTPS: chatWithStylist (OpenAI text)
// - Callable: requestTryOn
// - Callable: requestTryOnJob

const functions = require("firebase-functions");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const crypto = require("crypto");
const sharp = require("sharp");
const {routeStylistRequest} = require("./stylist/ai_router");
const {runPhotoStylistTurnV2} = require("./stylist/photo_stylist_discussion_v2");
const {completePhotoStylistOpenAiV2} = require("./stylist/photo_stylist_openai_v2");
const {createFirestoreWardrobeToolV2} = require("./stylist/v2/firestore_wardrobe_tool_v2");
const {buildChatSystemPrompt} = require("./stylist/chat_prompts");
const {wardrobeDocToSummaryLine} = require("./stylist/wardrobe_doc_summary");
const {OUTFIT_FIELD_CATALOG} = require("./stylist/field_catalog");
const {
  parseOutfitDecisionFields,
  resolveOutfitAction,
  requiresGroundingClarification,
  groundingFields,
} = require("./stylist/outfit_decision");
const {groundingClarificationReply} = require("./stylist/grounding_reply");
const {
  sanitizeOutfitEditPlanV1,
} = require("./stylist/outfit_edit_plan_v1");
const {
  appendStylePreferencesSection,
  sanitizeUserStylePreferences,
} = require("./stylist/style_preferences_context");
const {
  attachHomeFinalReviewPreferences,
} = require("./stylist/home_final_review_preferences");
const {
  createFirestoreCatalogSearchRepository,
} = require("./shopping/catalog_search_repository");
const {
  createShoppingOrchestrator,
  ShoppingOrchestrationError,
} = require("./shopping/shopping_orchestration_service");
const {
  createFirestoreShoppingSessionStore,
} = require("./shopping/shopping_session_store");
const {
  handleStylistShoppingTurn,
  validateShoppingAiActionInRuntime,
} = require("./shopping/stylist_shopping_runtime");
const {
  WishlistV2Error,
  createFirestoreWishlistV2Repository,
  createWishlistV2Service,
} = require("./shopping/wishlist_v2_service");
const {
  createWishlistMonitoringService,
} = require("./shopping/monitoring/wishlist_monitoring_service");
const {
  createWishlistNotificationService,
} = require("./shopping/notifications/wishlist_notification_service");
const {
  createFirestoreWishlistEventStore,
  createFirestoreWishlistTokenStore,
} = require("./shopping/notifications/firestore_notification_stores");
const {
  createVisionV2ShadowHandler,
} = require("./vision_v2_shadow");
const {
  createAnalyzeClothingImageHandler,
} = require("./clothing_vision/analyze_clothing_image_handler");
const {
  GEMINI_API_KEY_SECRET,
} = require("./clothing_vision/gemini_secret_binding");
const {
  createClaimFcmTokenHandler,
} = require("./claim_fcm_token");
const {
  createFrozenStylistAuthority,
} = require("./stylist/frozen_stylist_authority_v1");
const {
  OPENAI_API_KEY_SECRET,
  ANTHROPIC_API_KEY_SECRET,
  resolveOpenAISecret,
  resolveAnthropicSecret,
} = require("./stylist/ai_stylist_role_secret_binding_v1");
const {
  createNoRetryFetchExecutor,
} = require("./stylist/ai_stylist_no_retry_fetch_v1");
const {
  createSimpleStylistAgentV1,
  createOpenAiSimpleAgentExecutorV1,
  normalizeRequestV1,
  validateAgentResultV1,
  materializeResultV1,
} = require("./stylist/simple_stylist_agent_v1");
const {
  createFastConversationRouterV1,
} = require("./stylist/simple_stylist_fast_conversation_v1");
const {createAiUsageRecorderV1, hashValue} = require("./costs/ai_usage_v1");
const {createMeteredOpenAiFetchV1} = require("./costs/metered_openai_fetch_v1");
const {createIdempotentTaskRunnerV1} = require("./costs/idempotent_task_v1");
const {createExactResultCacheV1} = require("./costs/exact_result_cache_v1");
const {
  buildConversationBrainResponsesBodyV1,
  extractConversationBrainResponseTextV1,
  extractConversationBrainWebResearchV1,
} = require("./stylist/openai_responses_web_search_v1");
const {
  OPENWEATHER_API_KEY_SECRET,
  resolveOpenWeatherSecret,
} = require("./weather/openweather_secret_binding");

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const storage = admin.storage();
// Production-capable server-only durable session state. The memory
// implementation remains injectable for isolated unit tests.
const stylistShoppingOrchestrator = createShoppingOrchestrator({
  repository: createFirestoreCatalogSearchRepository(db),
  sessionStore: createFirestoreShoppingSessionStore(db),
});
const shoppingCatalogRepository = createFirestoreCatalogSearchRepository(db);
const shoppingWishlistV2Repository = createFirestoreWishlistV2Repository(db);
const shoppingWishlistEventStore = createFirestoreWishlistEventStore(db);
// This executor has no retry, repair, fallback or credential serialization
// path. It is shared with the preflighted benchmark transport.
const frozenStylistNoRetryExecutor = createNoRetryFetchExecutor();
const recordAiUsageV1 = createAiUsageRecorderV1({db, logger});
const meteredOpenAiFetchV1 = createMeteredOpenAiFetchV1({
  fetchImpl: fetch, recordUsage: recordAiUsageV1, logger,
});
const runAiTaskOnceV1 = createIdempotentTaskRunnerV1({db, logger});
const cachedAiResultV1 = createExactResultCacheV1({db, logger});
function simpleStylistAgentForUserV1(uid, requestId) {
  return createSimpleStylistAgentV1({
    executeModel: createOpenAiSimpleAgentExecutorV1({
      fetchImpl: fetch,
      resolveOpenAISecret,
      logger,
      cacheScope: uid,
      recordUsage: (event) => recordAiUsageV1({...event,
        userKey: hashValue(uid), requestKey: hashValue([uid, requestId])}),
    }),
    logger,
  });
}
function fastStylistConversationForUserV1(uid, requestId) {
  return createFastConversationRouterV1({
    executeModel: createOpenAiSimpleAgentExecutorV1({
      fetchImpl: fetch,
      resolveOpenAISecret,
      logger,
      cacheScope: `${uid}:fast-conversation`,
      feature: "stylist_fast_conversation",
      recordUsage: (event) => recordAiUsageV1({...event,
        userKey: hashValue(uid), requestKey: hashValue([uid, requestId, "fast"])}),
    }),
    logger,
  });
}

function currentOutfitIdsForFastPathV1(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of value) {
    const id = String(raw || "").trim().slice(0, 180);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 12) break;
  }
  return out;
}

async function loadCurrentOutfitDocsForFastPathV1(uid, rawIds) {
  const ids = currentOutfitIdsForFastPathV1(rawIds);
  if (!ids.length) return [];
  const root = db.collection("users").doc(uid).collection("wardrobe");
  const snapshots = await db.getAll(...ids.map((id) => root.doc(id)));
  if (snapshots.some((snapshot) => !snapshot.exists)) return null;
  return snapshots.map((snapshot) => ({id: snapshot.id, ...(snapshot.data() || {})}));
}

function materializeFastConversationResultV1({decision, data, wardrobeItems,
  currentSelectionReasons}) {
  const request = normalizeRequestV1({
    message: data?.message,
    history: data?.history,
    currentOutfitItemIds: data?.currentOutfitItemIds,
    currentSelectionReasons,
    wardrobeItems,
    weatherContext: data?.weatherContext,
    clientContext: data?.clientContext,
    eventContext: data?.eventContext,
    userStylePreferences: sanitizeUserStylePreferences(data?.userStylePreferences),
  });
  const validation = validateAgentResultV1({
    stylistComment: decision.stylistComment,
    resultingOutfitItemIds: request.currentOutfitItemIds,
    displayItemIds: [],
    outfitChanged: false,
    outfitRequested: false,
    quickReplyMode: decision.quickReplyMode,
    weatherContextKey: decision.weatherContextKey,
    hardRequirementEvidence: [],
    commentGroundingEvidence: [],
    selectionReasons: [],
    footwearAssessment: {
      use: "none",
      weatherWindow: "unknown",
      status: "not_applicable",
      message: "",
    },
  }, request);
  if (!validation.valid) {
    const error = new Error("fast_conversation_materialization_failed");
    error.validationErrors = validation.errors;
    throw error;
  }
  return Object.freeze({...materializeResultV1(validation, request),
    modelPath: "fast_conversation"});
}
const shoppingWishlistNotificationService = createWishlistNotificationService({
  messaging: admin.messaging(),
  tokenStore: createFirestoreWishlistTokenStore(db),
  eventStore: shoppingWishlistEventStore,
});
const shoppingWishlistMonitoringService = createWishlistMonitoringService({
  repository: shoppingWishlistV2Repository,
  catalogRepository: shoppingCatalogRepository,
  notificationService: shoppingWishlistNotificationService,
});
const shoppingWishlistV2Service = createWishlistV2Service({
  repository: shoppingWishlistV2Repository,
  catalogRepository: shoppingCatalogRepository,
  monitoringService: shoppingWishlistMonitoringService,
});

exports.shoppingWishlistV2 = functions
  .region("us-east1")
  .runWith({timeoutSeconds: 120, memory: "512MB"})
  .https.onCall(async (data, context) => {
    try {
      return await shoppingWishlistV2Service.dispatch(context.auth, data);
    } catch (error) {
      if (!(error instanceof WishlistV2Error)) throw error;
      const code = error.code === "UNAUTHENTICATED" ? "unauthenticated" :
        (error.code === "WISHLIST_NOT_FOUND" ? "not-found" :
          (error.code === "SESSION_CONFLICT" ? "aborted" : "invalid-argument"));
      throw new functions.https.HttpsError(code, error.code);
    }
  });

// Idle-safe until a production catalog sync writes COMPLETED runs.
// PARTNER_POLLING_COUNT remains 0 — no retailer polling scheduler.
exports.shoppingCatalogSyncWishlistFanout = functions
  .region("us-east1")
  .runWith({timeoutSeconds: 300, memory: "512MB"})
  .firestore.document("catalogSyncRuns/{runId}")
  .onUpdate(async (change, context) => {
    const before = change.before.data() || {};
    const after = change.after.data() || {};
    if (before.status === "COMPLETED" || after.status !== "COMPLETED") {
      return null;
    }
    const changedVariantIds = Array.isArray(after.changedVariantIds) ?
      after.changedVariantIds : [];
    if (!changedVariantIds.length) return null;
    try {
      return await shoppingWishlistMonitoringService.processCatalogChangeSet({
        source: "CATALOG_SYNC",
        syncRunId: context.params.runId,
        catalogRevision: after.catalogRevision ||
          `sync_${context.params.runId}`,
        successfulVerificationAt: after.completedAt ||
          after.successfulVerificationAt || null,
        changedVariantIds,
        changedOfferIds: after.changedOfferIds || [],
        changedSizeIds: after.changedSizeIds || [],
      });
    } catch (error) {
      logger.error("shopping_catalog_sync_wishlist_fanout_failed", {
        runId: context.params.runId,
        message: error?.message || String(error),
      });
      return null;
    }
  });

exports.claimFcmToken = functions
  .region("us-east1")
  .runWith({timeoutSeconds: 15, memory: "256MB"})
  .https.onCall(createClaimFcmTokenHandler({
    db,
    FieldValue: admin.firestore.FieldValue,
    logger,
    httpsError: (code, message) =>
      new functions.https.HttpsError(code, message),
  }));

exports.shoppingCandidateDetails = functions
  .region("us-east1")
  .runWith({timeoutSeconds: 60, memory: "256MB"})
  .https.onCall(async (data, context) => {
    try {
      return await stylistShoppingOrchestrator.dispatch(context.auth, {
        operation: "GET_CANDIDATE_DETAILS",
        sessionId: data?.sessionId,
        variantId: data?.variantId,
      });
    } catch (error) {
      if (!(error instanceof ShoppingOrchestrationError)) throw error;
      const code = error.code === "UNAUTHENTICATED" ? "unauthenticated" :
        (error.code === "SESSION_FORBIDDEN" ? "permission-denied" :
          (error.code === "SESSION_NOT_FOUND" ? "not-found" :
            (["SESSION_EXPIRED", "POOL_STALE"].includes(error.code) ?
              "failed-precondition" : "invalid-argument")));
      throw new functions.https.HttpsError(code, error.code);
    }
  });

// ---------------------------------------------------------------------------
// FCM push pre stylist chat (asynchrónne doručenie odpovede)
// ---------------------------------------------------------------------------
// Tokeny zariadení ukladá klient do users/{uid}.fcmTokens (pole reťazcov).
async function getUserFcmTokens(uid) {
  if (!uid) return [];
  try {
    const doc = await db.collection("users").doc(uid).get();
    const data = doc.data() || {};
    const tokens = Array.isArray(data.fcmTokens) ? data.fcmTokens : [];
    return tokens.map((t) => String(t || "").trim()).filter(Boolean);
  } catch (e) {
    logger.warn("getUserFcmTokens error:", e);
    return [];
  }
}

async function removeInvalidFcmTokens(uid, tokens) {
  if (!uid || !tokens.length) return;
  try {
    await db.collection("users").doc(uid).set(
      {fcmTokens: admin.firestore.FieldValue.arrayRemove(...tokens)},
      {merge: true},
    );
  } catch (e) {
    logger.warn("removeInvalidFcmTokens error:", e);
  }
}

async function sendStylistPush(uid, {jobId, chatId, body}) {
  const tokens = await getUserFcmTokens(uid);
  if (!tokens.length) return;
  const preview = String(body || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
  const message = {
    tokens,
    notification: {
      title: "Tvoj stylista odpovedal 👗",
      body: preview || "Odpoveď je pripravená.",
    },
    data: {
      type: "stylist_reply",
      jobId: String(jobId || ""),
      chatId: String(chatId || ""),
    },
    android: {
      priority: "high",
    },
  };
  try {
    const resp = await admin.messaging().sendEachForMulticast(message);
    const invalid = [];
    resp.responses.forEach((r, i) => {
      if (!r.success) {
        const code = (r.error && r.error.code) || "";
        if (
          code.includes("registration-token-not-registered") ||
          code.includes("invalid-registration-token") ||
          code.includes("invalid-argument")
        ) {
          invalid.push(tokens[i]);
        }
      }
    });
    if (invalid.length) await removeInvalidFcmTokens(uid, invalid);
  } catch (e) {
    logger.warn("sendStylistPush error:", e);
  }
}

// Zapíše výsledok do users/{uid}/stylistJobs/{jobId} (aby ho klient vedel
// dotiahnuť aj keď spadol pôvodný callable hovor) a pošle push notifikáciu.
// Je best-effort: chyby nezhodia hlavný výsledok.
async function finalizeStylistResult(uid, notifyJobId, chatId, result, {notify = true} = {}) {
  if (uid && notifyJobId) {
    try {
      await db
        .collection("users")
        .doc(uid)
        .collection("stylistJobs")
        .doc(notifyJobId)
        .set(
          {
            status: "done",
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            result: result || {},
          },
          {merge: true},
        );
    } catch (e) {
      logger.warn("finalizeStylistResult write error:", e);
    }
    if (notify) await sendStylistPush(uid, {
      jobId: notifyJobId,
      chatId,
      body:
        result && String(result.action || "").trim() === "generate_outfit"
          ? "Outfit je pripravený — pozri si ho v chate 👇"
          : result && result.reply,
    });
  }
  return result;
}

// ------------------------------
// Helpers: config keys (GEN1 safe)
// ------------------------------
function getConfigValue(pathArray) {
  try {
    const cfg = functions.config() || {};
    let cur = cfg;
    for (const p of pathArray) {
      if (!cur || typeof cur !== "object") return undefined;
      cur = cur[p];
    }
    return cur;
  } catch (_) {
    return undefined;
  }
}

function getOpenAiKey() {
  return resolveOpenAISecret();
}

// Stylist context is a benchmark-backed production responsibility. Its
// credential is bound to the callable through Firebase Secret Manager; the
// legacy config fallback is retained only for older non-Stylist callables.
function getBoundStylistOpenAiKey() {
  return resolveOpenAISecret();
}

function getGeminiKey() {
  if (process.env.GEMINI_API_KEY && String(process.env.GEMINI_API_KEY).trim()) {
    return String(process.env.GEMINI_API_KEY).trim();
  }
  try {
    const {
      GEMINI_API_KEY_SECRET,
    } = require("./clothing_vision/gemini_secret_binding");
    const fromSecret = GEMINI_API_KEY_SECRET.value();
    if (typeof fromSecret === "string" && fromSecret.trim()) {
      return fromSecret.trim();
    }
  } catch (_) {
    // Secret not bound in this runtime / unavailable.
  }
  return (
    getConfigValue(["gemini", "api_key"]) ||
    getConfigValue(["gemini", "key"])
  );
}

function getOpenWeatherKey() {
  return resolveOpenWeatherSecret();
}

function sanitizeStylistOutfitDirective(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const allowedScopes = new Set(["none", "full_outfit", "single_slot"]);
  const allowedSlots = new Set(["none", "top", "bottom", "shoes", "outerwear"]);
  const allowedFamilies = new Set([
    "none", "shorts", "jeans", "pants", "joggers",
    "sneakers", "boots", "sandals", "formal_shoes",
  ]);
  const allowedExtraLayers = new Set([
    "none", "required_upper_layer", "optional_upper_layer",
  ]);
  const allowedLayerFamilies = new Set([
    "none", "hoodie", "sweater", "jacket", "coat", "blazer", "cardigan",
  ]);
  const allowedPresentations = new Set(["normal", "concise_full", "focused_item"]);
  const pick = (value, allowed, fallback) => {
    const normalized = String(value || "").trim().toLowerCase();
    return allowed.has(normalized) ? normalized : fallback;
  };
  const scope = pick(raw.scope, allowedScopes, "none");
  const slot = scope === "single_slot" ?
    pick(raw.slot, allowedSlots, "none") : "none";
  const family = scope === "single_slot" ?
    pick(raw.family, allowedFamilies, "none") : "none";
  const extraLayer = pick(raw.extraLayer, allowedExtraLayers, "none");
  const layerFamily = extraLayer !== "none" ?
    pick(raw.layerFamily, allowedLayerFamilies, "none") : "none";
  const presentation = pick(
    raw.presentation,
    allowedPresentations,
    scope === "single_slot" ? "focused_item" : "normal",
  );
  return Object.freeze({
    scope,
    slot,
    family,
    preserveOtherSlots: scope === "single_slot" ? raw.preserveOtherSlots !== false : false,
    preserveCurrentOutfit:
      scope === "full_outfit" && raw.preserveCurrentOutfit === true,
    extraLayer,
    layerFamily,
    presentation,
  });
}

// An LLM may interpret known context but never becomes a source of new
// resolved facts. This keeps GPT-4o's Track-U authority limited to
// ask/proceed/action framing; deterministic app state remains fact authority.
function sanitizeStylistAiEventContext(eventContext, outfitContextState) {
  if (!eventContext || typeof eventContext !== "object" ||
      !outfitContextState || typeof outfitContextState !== "object") return null;
  const sanitized = {};
  const known = [
    ["dateKey", "dateKey"],
    ["hourLocal", "hourLocal"],
    ["locationLabel", "activityLocationLabel"],
    ["occasion", "occasion"],
  ];
  for (const [outputKey, stateKey] of known) {
    const supplied = eventContext[outputKey];
    const authoritative = outfitContextState[stateKey];
    if (authoritative == null || supplied == null) continue;
    if (String(supplied).trim() === String(authoritative).trim()) {
      sanitized[outputKey] = authoritative;
    }
  }
  return Object.keys(sanitized).length ? sanitized : null;
}

// sem si neskôr môžeš dať config, ak by si menil URL servera
function getRemBgServerUrl() {
  return (
    process.env.REMBG_SERVER_URL ||
    getConfigValue(["rembg", "server_url"]) ||
    "https://rembg-server-221686818701.us-central1.run.app"
  );
}

// ------------------------------
// Helper: Weather (OpenWeather)
// ------------------------------
async function fetchWeatherFromOpenWeather(location, existingWeather) {
  if (
    existingWeather &&
    typeof existingWeather === "object" &&
    Object.keys(existingWeather).length > 0
  ) {
    return existingWeather;
  }

  const apiKey = getOpenWeatherKey();
  if (!apiKey) {
    logger.warn("OPENWEATHER_API_KEY nie je nastavený – neviem načítať počasie.");
    return existingWeather || null;
  }

  if (!location || typeof location.lat !== "number" || typeof location.lon !== "number") {
    logger.warn("Chýba alebo je neplatná poloha. Počasie neviem zistiť.");
    return existingWeather || null;
  }

  try {
    const url =
      `https://api.openweathermap.org/data/2.5/weather` +
      `?lat=${location.lat}&lon=${location.lon}` +
      `&units=metric&lang=sk&appid=${apiKey}`;

    const response = await fetch(url);
    if (!response.ok) {
      const text = await response.text();
      logger.warn("OpenWeather API error:", response.status, text);
      return existingWeather || null;
    }

    const json = await response.json();
    const main = json.main || {};
    const weatherList = Array.isArray(json.weather) ? json.weather : [];
    const wind = json.wind || {};

    const weatherMain = weatherList[0]?.main || "";
    const weatherDescription = weatherList[0]?.description || "";

    return {
      tempC: main.temp,
      feelsLikeC: main.feels_like,
      humidity: main.humidity,
      weatherMain,
      weatherDescription,
      isRaining:
        weatherMain.toLowerCase().includes("rain") ||
        weatherDescription.toLowerCase().includes("dážď"),
      isSnowing:
        weatherMain.toLowerCase().includes("snow") ||
        weatherDescription.toLowerCase().includes("sneh"),
      windSpeed: wind.speed,
    };
  } catch (error) {
    logger.error("Chyba pri načítaní počasia z OpenWeather:", error);
    return existingWeather || null;
  }
}

// ------------------------------
// Outfit images ordering helper
// ------------------------------
function classifyWardrobeItem(url, wardrobe) {
  if (!Array.isArray(wardrobe)) return { slot: "accessory", order: 8 };

  const item = wardrobe.find(
    (piece) => piece && (piece.imageUrl === url || piece.imageUrl === String(url))
  );

  const text = [
    item?.mainGroup || "",
    item?.mainGroupLabel || "",
    item?.categoryKey || "",
    item?.categoryLabel || "",
    item?.subCategoryKey || "",
    item?.subCategoryLabel || "",
    item?.type || "",
    item?.name || "",
  ]
    .join(" ")
    .toLowerCase();

  let slot = "accessory";
  let order = 8;

  if (text.includes("čiap") || text.includes("cap") || text.includes("hat")) {
    slot = "hat";
    order = 1;
  } else if (text.includes("šál") || text.includes("scarf")) {
    slot = "scarf";
    order = 2;
  } else if (
    text.includes("bunda") ||
    text.includes("kabát") ||
    text.includes("coat") ||
    text.includes("jacket")
  ) {
    slot = "jacket";
    order = 3;
  } else if (
    text.includes("mikina") ||
    text.includes("sveter") ||
    text.includes("hoodie") ||
    text.includes("sweater")
  ) {
    slot = "hoodie";
    order = 4;
  } else if (
    text.includes("tričko") ||
    text.includes("tricko") ||
    text.includes("košeľa") ||
    text.includes("kosela") ||
    text.includes("shirt") ||
    text.includes("t-shirt")
  ) {
    slot = "shirt";
    order = 5;
  } else if (
    text.includes("rifle") ||
    text.includes("nohavice") ||
    text.includes("tepláky") ||
    text.includes("teplaky") ||
    text.includes("jeans") ||
    text.includes("pants") ||
    text.includes("legíny") ||
    text.includes("leginy") ||
    text.includes("shorts")
  ) {
    slot = "pants";
    order = 6;
  } else if (
    text.includes("topánky") ||
    text.includes("topanky") ||
    text.includes("tenisky") ||
    text.includes("sneakers") ||
    text.includes("boty") ||
    text.includes("obuv") ||
    text.includes("shoes") ||
    text.includes("boots") ||
    text.includes("čižmy") ||
    text.includes("cizmy")
  ) {
    slot = "shoes";
    order = 7;
  }

  return { slot, order };
}

function normalizeOutfitImages(outfitImages, wardrobe) {
  if (!Array.isArray(outfitImages)) return [];

  const unique = Array.from(
    new Set(
      outfitImages
        .map((u) => (typeof u === "string" ? u.trim() : ""))
        .filter((u) => u.length > 0)
    )
  );

  const items = unique.map((url, index) => {
    const { slot, order } = classifyWardrobeItem(url, wardrobe);
    return { url, slot, order, originalIndex: index };
  });

  items.sort((a, b) =>
    a.order === b.order ? a.originalIndex - b.originalIndex : a.order - b.order
  );

  const usedSlots = new Set();
  const result = [];

  for (const item of items) {
    if (item.slot === "shoes" && usedSlots.has("shoes")) continue;
    result.push(item.url);
    usedSlots.add(item.slot);
  }

  return result;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isRetryableHttpStatus(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

// ---------------------------------------------------------------------------
// ✅ rembg Cloud Run helpers
// ---------------------------------------------------------------------------
async function removeBackgroundCallOnce({ buf, contentType }) {
  const serverUrl = getRemBgServerUrl();

  const form = new FormData();
  form.append(
    "image",
    new Blob([buf], { type: contentType || "image/jpeg" }),
    "input.jpg"
  );

  const res = await fetch(`${serverUrl}/remove-bg`, {
    method: "POST",
    body: form,
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const err = new Error(`rembg failed ${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }

  const out = Buffer.from(await res.arrayBuffer());

  logger.info("rembg background removal OK", {
    outputBytes: out.length,
  });

  return out;
}

async function removeBackgroundWithRetry({ buf, contentType }) {
  const delays = [0, 1200, 3000];
  let lastErr = null;

  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt] > 0) await sleep(delays[attempt]);

    try {
      return await removeBackgroundCallOnce({ buf, contentType });
    } catch (e) {
      lastErr = e;

      const status = Number(e?.status || 0);
      const retryable = status === 0 || isRetryableHttpStatus(status);

      logger.warn("rembg attempt failed", {
        attempt: attempt + 1,
        status,
        retryable,
        msg: e?.message || "",
        body: e?.body || null,
      });

      if (!retryable) throw e;
    }
  }

  throw lastErr || new Error("rembg failed (unknown)");
}

async function markCutoutError(uid, originalStoragePath, message) {
  try {
    const wardrobeRef = db.collection("users").doc(uid).collection("wardrobe");
    const snap = await wardrobeRef.where("storagePath", "==", originalStoragePath).get();

    if (snap.empty) return;

    for (const doc of snap.docs) {
      const existingProduct = doc.data()?.processing?.product;
      await doc.ref.set(
        {
          processing: {
            cutout: "error",
            product: existingProduct || "queued",
          },
          cutoutErrorMessage: String(message || "background removal error"),
          cutoutImageUrl: null,
          cleanImageUrl: null,
          cleanStoragePath: null,
          cleanUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
  } catch (e) {
    logger.error("markCutoutError failed:", e);
  }
}

// ---------------------------------------------------------------------------
// ✅ GEN1 Storage Trigger: removeBackgroundOnUpload – rembg Cloud Run
// ---------------------------------------------------------------------------
exports.removeBackgroundOnUpload = functions
  .region("us-central1")
  .runWith({
    memory: "1GB",
    timeoutSeconds: 540,
    maxInstances: 2,
  })
  .storage.object()
  .onFinalize(async (object) => {
    const filePath = object.name || "";
    const contentType = object.contentType || "";
    const bucketName = object.bucket;

    if (!contentType.startsWith("image/")) return null;
    if (!filePath.startsWith("wardrobe/")) return null;
    if (filePath.startsWith("wardrobe_clean/")) return null;
    if (filePath.startsWith("wardrobe_product/")) return null;
    if(process.env.CATALOG_DIRECT_UPLOADS==="true"&&object.metadata?.catalogUploadMode==="confirmed-catalog-v2")return null;

    const parts = filePath.split("/");
    if (parts.length < 3) return null;
    const uid = parts[1];

    try {
      const bucket = storage.bucket(bucketName);

      // 1) download originál
      const [buf] = await bucket.file(filePath).download();

      // 2) rembg remove background (+ retry)
      const cleanBuffer = await removeBackgroundWithRetry({ buf, contentType });

      // 3) save PNG do wardrobe_clean/{uid}/...
      const baseName = (filePath.split("/").pop() || "item").replace(/\.[^/.]+$/, "");
      const cleanPath = `wardrobe_clean/${uid}/${baseName}.png`;

      const token = crypto.randomUUID();
      await bucket.file(cleanPath).save(cleanBuffer, {
        contentType: "image/png",
        metadata: {
          metadata: {
            firebaseStorageDownloadTokens: token,
          },
        },
      });

      const encoded = encodeURIComponent(cleanPath);
      const cleanImageUrl =
        `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encoded}?alt=media&token=${token}`;

      // 4) mapping
      const mapId = Buffer.from(`${uid}|${filePath}`).toString("base64").replace(/[/+=]/g, "_");
      await db.collection("storage_clean_map").doc(mapId).set(
        {
          uid,
          originalPath: filePath,
          cleanPath,
          cleanImageUrl,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      // 5) update Firestore wardrobe doc
      const wardrobeRef = db.collection("users").doc(uid).collection("wardrobe");
      const snap = await wardrobeRef.where("storagePath", "==", filePath).get();

      let updated = 0;
      if (!snap.empty) {
        for (const doc of snap.docs) {
          const existingProduct = doc.data()?.processing?.product;

          await doc.ref.set(
            {
              cleanImageUrl,
              cleanStoragePath: cleanPath,
              cleanUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
              isClean: true,
              cutoutImageUrl: cleanImageUrl,
              processing: {
                cutout: "done",
                product: existingProduct || "queued",
              },
            },
            { merge: true }
          );

          updated++;
        }
      }

      logger.info("removeBackgroundOnUpload (rembg) OK", {
        filePath,
        cleanPath,
        updated,
      });

      return null;
    } catch (err) {
      logger.error("removeBackgroundOnUpload error:", {
        filePath,
        message: err?.message || String(err),
        status: err?.status || null,
        body: err?.body || null,
      });

      await markCutoutError(uid, filePath, err?.body || err?.message || "rembg_error");
      return null;
    }
  });

// ---------------------------------------------------------------------------
// ✅ GEN1 Storage Trigger: createProductPhotoOnCleanUpload (E-shop look)
// ---------------------------------------------------------------------------
exports.createProductPhotoOnCleanUpload = functions
  .region("us-central1")
  .runWith({
    memory: "2GB",
    timeoutSeconds: 120,
    maxInstances: 2,
  })
  .storage.object()
  .onFinalize(async (object) => {
    const filePath = object.name || "";
    const contentType = object.contentType || "";
    const bucketName = object.bucket;

    if (!contentType.startsWith("image/")) return null;
    if (!filePath.startsWith("wardrobe_clean/")) return null;
    if (filePath.startsWith("wardrobe_product/")) return null;

    const parts = filePath.split("/");
    if (parts.length < 3) return null;
    const uid = parts[1];

    const bucket = storage.bucket(bucketName);

    const CANVAS = 1024;
    const ITEM_MAX = 780;
    const BG = "#FFFFFF";
    const SHADOW_DY = 26;
    const SHADOW_BLUR = 18;
    const SHADOW_OPACITY = 0.22;

    try {
      const [inputBuf] = await bucket.file(filePath).download();
      const productBuf = await buildProductPhotoBuffer(inputBuf, {
        canvas: CANVAS,
        itemMax: ITEM_MAX,
        bg: BG,
        shadowDy: SHADOW_DY,
        shadowBlur: SHADOW_BLUR,
        shadowOpacity: SHADOW_OPACITY,
      });

      const baseName = filePath.split("/").pop().replace(/\.[^/.]+$/, "");
      const productPath = `wardrobe_product/${uid}/${baseName}.png`;

      const token = crypto.randomUUID();
      await bucket.file(productPath).save(productBuf, {
        contentType: "image/png",
        metadata: {
          metadata: {
            firebaseStorageDownloadTokens: token,
          },
        },
      });

      const encoded = encodeURIComponent(productPath);
      const productImageUrl =
        `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encoded}?alt=media&token=${token}`;

      const prodMapId = Buffer.from(`${uid}|${filePath}`).toString("base64").replace(/[/+=]/g, "_");
      await db.collection("storage_product_map").doc(prodMapId).set(
        {
          uid,
          cleanPath: filePath,
          productPath,
          productImageUrl,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      const snap = await db
        .collection("users")
        .doc(uid)
        .collection("wardrobe")
        .where("cleanStoragePath", "==", filePath)
        .get();

      if (!snap.empty) {
        for (const doc of snap.docs) {
          await doc.ref.set(
            {
              productImageUrl,
              productStoragePath: productPath,
              productUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
              processing: { product: "done" },
            },
            { merge: true }
          );
        }
      }

      logger.info("createProductPhotoOnCleanUpload OK", {
        filePath,
        productPath,
        updatedDocs: snap.size,
      });

      return null;
    } catch (e) {
      logger.error("createProductPhotoOnCleanUpload ERROR", { filePath, e });

      try {
        const snap = await db
          .collection("users")
          .doc(uid)
          .collection("wardrobe")
          .where("cleanStoragePath", "==", filePath)
          .get();

        for (const doc of snap.docs) {
          await doc.ref.set(
            {
              processing: { product: "error" },
              productImageUrl: null,
              productUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }
      } catch (_) {}

      return null;
    }
  });

// ---------------------------------------------------------------------------
// ✅ Firestore Trigger: keď sa uloží wardrobe item, doplň cleanImageUrl + cutoutImageUrl
// + produkt image ak už map existuje
// ---------------------------------------------------------------------------
exports.attachCleanImageOnWardrobeWrite = functions
  .region("us-central1")
  .firestore.document("users/{uid}/wardrobe/{itemId}")
  .onWrite(async (change, context) => {
    const after = change.after.exists ? change.after.data() : null;
    if (!after) return null;

    const uid = context.params.uid;
    const storagePath = String(after.storagePath || "");
    if (!storagePath.startsWith("wardrobe/")) return null;

    const cleanStoragePath = String(after.cleanStoragePath || "");
    const hasClean = !!(after.cleanImageUrl && String(after.cleanImageUrl).length > 0);
    const hasCutout = !!(after.cutoutImageUrl && String(after.cutoutImageUrl).length > 0);
    const hasProduct = !!(after.productImageUrl && String(after.productImageUrl).length > 0);

    async function tryAttachProductFromMap(cleanPath) {
      try {
        if (!cleanPath || hasProduct) return;

        const prodMapId = Buffer.from(`${uid}|${cleanPath}`)
          .toString("base64")
          .replace(/[/+=]/g, "_");

        const prodSnap = await db.collection("storage_product_map").doc(prodMapId).get();
        if (!prodSnap.exists) return;

        const prod = prodSnap.data() || {};
        const productImageUrl = String(prod.productImageUrl || "");
        const productPath = String(prod.productPath || "");

        if (!productImageUrl) return;

        await change.after.ref.set(
          {
            productImageUrl,
            productStoragePath: productPath || null,
            productUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            processing: { product: "done" },
          },
          { merge: true }
        );

        logger.info("attachCleanImageOnWardrobeWrite: attached productImageUrl from storage_product_map", {
          uid,
          cleanPath,
        });
      } catch (e) {
        logger.warn("tryAttachProductFromMap failed", { uid, cleanPath, e: String(e) });
      }
    }

    if (hasClean && !hasCutout) {
      await change.after.ref.set(
        {
          cutoutImageUrl: String(after.cleanImageUrl),
          processing: {
            cutout: "done",
            product: after?.processing?.product || (hasProduct ? "done" : "queued"),
          },
        },
        { merge: true }
      );

      await tryAttachProductFromMap(cleanStoragePath);

      logger.info("attachCleanImageOnWardrobeWrite: filled cutoutImageUrl from existing cleanImageUrl", { uid });
      return null;
    }

    if (hasClean && hasCutout) {
      await tryAttachProductFromMap(cleanStoragePath);
      return null;
    }

    try {
      const mapId = Buffer.from(`${uid}|${storagePath}`).toString("base64").replace(/[/+=]/g, "_");
      const mapSnap = await db.collection("storage_clean_map").doc(mapId).get();
      if (!mapSnap.exists) return null;

      const mapData = mapSnap.data() || {};
      const cleanImageUrl = String(mapData.cleanImageUrl || "");
      const cleanPath = String(mapData.cleanPath || "");

      if (!cleanImageUrl || !cleanPath) return null;

      await change.after.ref.set(
        {
          cleanImageUrl,
          cleanStoragePath: cleanPath,
          cleanUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          cutoutImageUrl: cleanImageUrl,
          processing: {
            cutout: "done",
            product: after?.processing?.product || (hasProduct ? "done" : "queued"),
          },
        },
        { merge: true }
      );

      await tryAttachProductFromMap(cleanPath);

      logger.info("attachCleanImageOnWardrobeWrite OK", { uid, storagePath });
      return null;
    } catch (e) {
      logger.error("attachCleanImageOnWardrobeWrite error:", e);
      return null;
    }
  });
  // ---------------------------------------------------------------------------
  // ✅ Firestore Trigger: keď sa vytvorí storage_clean_map -> doplň wardrobe
  // ---------------------------------------------------------------------------
  exports.attachCleanImageOnMapWrite = functions
    .region("us-central1")
    .firestore.document("storage_clean_map/{mapId}")
    .onCreate(async (snap, context) => {
      const data = snap.data() || {};

      const uid = String(data.uid || "");
      const originalPath = String(data.originalPath || data.storagePath || "");
      const cleanImageUrl = String(data.cleanImageUrl || "");
      const cleanStoragePath = String(data.cleanPath || data.cleanStoragePath || "");

      if (!uid || !originalPath || !cleanImageUrl || !cleanStoragePath) {
        logger.warn("attachCleanImageOnMapWrite: missing fields", {
          uid,
          originalPath,
          hasClean: !!cleanImageUrl,
          hasCleanPath: !!cleanStoragePath,
        });
        return null;
      }

      const q = await db
        .collection("users")
        .doc(uid)
        .collection("wardrobe")
        .where("storagePath", "==", originalPath)
        .limit(10)
        .get();

      if (q.empty) {
        logger.warn("attachCleanImageOnMapWrite: no wardrobe item found", { uid, originalPath });
        return null;
      }

      const batch = db.batch();

      q.docs.forEach((doc) => {
        const after = doc.data() || {};
        const hasCutout = !!(after.cutoutImageUrl && String(after.cutoutImageUrl).length > 0);
        const hasClean = !!(after.cleanImageUrl && String(after.cleanImageUrl).length > 0);

        if (hasClean && hasCutout) return;

        batch.set(
          doc.ref,
          {
            cleanImageUrl,
            cleanStoragePath,
            cleanUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            cutoutImageUrl: cleanImageUrl,
            processing: {
              cutout: "done",
              product: after?.processing?.product || "queued",
            },
          },
          { merge: true }
        );
      });

      await batch.commit();

      logger.info("attachCleanImageOnMapWrite OK", { uid, originalPath, docs: q.size });
      return null;
    });

  // ---------------------------------------------------------------------------
  // ✅ Firestore Trigger: keď sa vytvorí storage_product_map -> doplň wardrobe
  // ---------------------------------------------------------------------------
  exports.attachProductImageOnMapWrite = functions
    .region("us-central1")
    .firestore.document("storage_product_map/{mapId}")
    .onCreate(async (snap, context) => {
      const data = snap.data() || {};

      const uid = String(data.uid || "");
      const cleanPath = String(data.cleanPath || "");
      const productImageUrl = String(data.productImageUrl || "");
      const productPath = String(data.productPath || "");

      if (!uid || !cleanPath || !productImageUrl) {
        logger.warn("attachProductImageOnMapWrite: missing fields", {
          uid,
          cleanPath,
          hasProduct: !!productImageUrl,
        });
        return null;
      }

      let q = await db
        .collection("users")
        .doc(uid)
        .collection("wardrobe")
        .where("cleanStoragePath", "==", cleanPath)
        .limit(10)
        .get();

      if (q.empty) {
        try {
          const mapQ = await db
            .collection("storage_clean_map")
            .where("uid", "==", uid)
            .where("cleanPath", "==", cleanPath)
            .limit(1)
            .get();

          if (!mapQ.empty) {
            const originalPath = String(mapQ.docs[0].data()?.originalPath || "");
            if (originalPath) {
              q = await db
                .collection("users")
                .doc(uid)
                .collection("wardrobe")
                .where("storagePath", "==", originalPath)
                .limit(10)
                .get();
            }
          }
        } catch (e) {
          logger.warn("attachProductImageOnMapWrite fallback failed", { uid, cleanPath, e: String(e) });
        }
      }

      if (q.empty) {
        logger.warn("attachProductImageOnMapWrite: no wardrobe item found (even after fallback)", { uid, cleanPath });
        return null;
      }

      const batch = db.batch();

      q.docs.forEach((doc) => {
        batch.set(
          doc.ref,
          {
            productImageUrl,
            productStoragePath: productPath || null,
            productUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            processing: { product: "done" },
          },
          { merge: true }
        );
      });

      await batch.commit();

      logger.info("attachProductImageOnMapWrite OK", { uid, cleanPath, docs: q.size });
      return null;
    });

  // ---------------------------------------------------------------------------
  // ✅ Product-link wardrobe: deferred image improvement (after save)
  // ---------------------------------------------------------------------------
  function seedUrlLooksLikeModelPhoto(imageUrl, sourceUrl = "", title = "") {
    const u = String(imageUrl || "").toLowerCase();
    if (!u) return false;
    if (urlHasStrongPersonHints(imageUrl)) return true;
    if (imageMetadataSuggestsPerson(imageUrl, `${title} ${sourceUrl}`.trim())) return true;
    if (
      u.includes("static.nike.com") &&
      (u.includes("/w_") || u.includes(",w_") || u.includes("c_limit") || u.includes("f_auto"))
    ) {
      return true;
    }
    return false;
  }

  function seedUrlLooksLikeCleanPackshot(imageUrl, sourceUrl = "") {
    const url = String(imageUrl || "").trim();
    if (!url || !isValidHttpUrl(url)) return false;
    if (seedUrlLooksLikeModelPhoto(url, sourceUrl)) return false;
    const score = scoreCleanupImageCandidate(url, {});
    return score >= CLEANUP_PACKSHOT_MIN_SCORE;
  }

  async function runWardrobeProductLinkBackgroundJob(uid, itemId, data) {
    const ref = db.collection("users").doc(uid).collection("wardrobe").doc(itemId);
    const sourceUrl = String(data.sourceUrl || "").trim();
    const seedImage = String(
      data.productLinkSeedImageUrl || data.imageUrl || data.productImageUrl || ""
    ).trim();
    const title = String(data.name || "").trim();
    const brand = String(data.brand || "").trim();
    const sku =
      String(data.productLinkSku || "").trim() ||
      extractProductSkuFromText(`${title} ${brand}`, sourceUrl);
    const colors = Array.isArray(data.colors) ? data.colors : [];
    const subCategoryKey = String(
      data.subCategoryKey || data.subCategory || ""
    ).trim();
    let hostname = "";
    try {
      hostname = new URL(sourceUrl).hostname || "";
    } catch (_) {}

    const isAdidasSource = isAdidasProductSourceUrl(sourceUrl);
    const seedValid = seedImage && isValidHttpUrl(seedImage);
    const seedLooksModel = seedUrlLooksLikeModelPhoto(seedImage, sourceUrl, title);
    const seedIsCleanPackshot = seedUrlLooksLikeCleanPackshot(seedImage, sourceUrl);

    if (isAdidasSource && seedValid) {
      console.log("[WARDROBE_IMAGE_PROCESS][adidas_source_seed_only]");
      logger.info("[WARDROBE_IMAGE_PROCESS][adidas_source_seed_only]", {
        seed: seedImage.slice(0, 200),
      });

      const pageOutcome = await runSourcePageOnlyImageSearch({
        uid,
        itemId,
        sourceUrl,
        seedImage,
        sku,
        brand,
        title,
        subCategoryKey,
      });

      if (pageOutcome.found && pageOutcome.productImageUrl) {
        const downloadUrl = String(pageOutcome.productImageUrl);
        const winnerCandidate = String(
          pageOutcome.sourceCandidateUrl || downloadUrl
        ).trim();
        const colorPatch = mergeWardrobeColorPatch(
          {},
          winnerCandidate,
          { subCategoryKey, title }
        );
        if (colorPatch) {
          console.log(
            "[WARDROBE_IMAGE_PROCESS][color_from_winner_url]",
            colorPatch.colors
          );
          logger.info("[WARDROBE_IMAGE_PROCESS][color_from_winner_url]", {
            colors: colorPatch.colors,
            url: winnerCandidate.slice(0, 240),
          });
        }
        await ref.set(
          {
            productImageUrl: downloadUrl,
            imageUrl: downloadUrl,
            cleanImageUrl: pageOutcome.cleanImageUrl || downloadUrl,
            cutoutImageUrl: pageOutcome.cutoutImageUrl || downloadUrl,
            productLinkSeedImageUrl: seedImage,
            imageProcessingStatus: "done",
            imageProcessingReason: "source_page_better_image",
            imageProcessingJobQueued: false,
            imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            ...(colorPatch || {}),
          },
          { merge: true }
        );
        if (colorPatch) {
          console.log("[WARDROBE_IMAGE_PROCESS][updated_color_fields]");
          logger.info("[WARDROBE_IMAGE_PROCESS][updated_color_fields]", {
            colors: colorPatch.colors,
            name: colorPatch.name || null,
          });
        }
        return;
      }

      if (seedIsCleanPackshot) {
        await ref.set(
          {
            imageProcessingStatus: "done",
            imageProcessingReason: "already_product_asset",
            imageProcessingJobQueued: false,
            imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return;
      }

      const apiKey = getOpenAiKey() || null;
      const prepared = await runPrepareProductLinkImagePipeline({
        uid,
        itemId,
        url: sourceUrl,
        imageUrl: seedImage,
        hostname,
        pageTitle: title,
        apiKey,
      });
      if (prepared.cleanupSucceeded && prepared.productImageUrl) {
        const downloadUrl = String(prepared.productImageUrl);
        await ref.set(
          {
            productImageUrl: downloadUrl,
            imageUrl: downloadUrl,
            cleanImageUrl: prepared.cleanImageUrl || downloadUrl,
            cutoutImageUrl: prepared.cutoutImageUrl || downloadUrl,
            productLinkSeedImageUrl: seedImage,
            imageProcessingStatus: "done",
            imageProcessingReason: "source_seed_cleanup",
            imageProcessingJobQueued: false,
            imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      } else {
        await ref.set(
          {
            imageProcessingStatus: "done",
            imageProcessingReason: "kept_source_seed",
            imageProcessingJobQueued: false,
            imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
      return;
    }

    if (seedLooksModel) {
      console.log("[PRODUCT_IMAGE][person_detected]");
      console.log("[PRODUCT_IMAGE][search_required]");
      logger.info("[PRODUCT_IMAGE][person_detected]", { seed: seedImage.slice(0, 200) });
    } else if (seedIsCleanPackshot) {
      console.log("[PRODUCT_IMAGE][clean_packshot]");
      console.log("[PRODUCT_IMAGE][skip_search]");
      logger.info("[PRODUCT_IMAGE][clean_packshot]", { seed: seedImage.slice(0, 200) });
      await ref.set(
        {
          imageProcessingStatus: "done",
          imageProcessingReason: "already_product_asset",
          imageProcessingJobQueued: false,
          imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return;
    } else {
      console.log("[PRODUCT_IMAGE][search_required]");
    }

    console.log("[WARDROBE_IMAGE_PROCESS][queued]", { uid, itemId, sku });
    logger.info("[WARDROBE_IMAGE_PROCESS][queued]", {
      uid,
      itemId,
      sourceUrl: sourceUrl.slice(0, 140),
      sku,
    });

    await ref.set(
      {
        imageProcessingReason: "searching_better_image",
        imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    logger.info("[WARDROBE_IMAGE_PROCESS][status_processing]", { itemId });

    console.log("[WARDROBE_IMAGE_PROCESS][product_search_enter]");
    console.log("[WARDROBE_IMAGE_PROCESS][serper_background_start]");
    logger.info("[WARDROBE_IMAGE_PROCESS][serper_background_start]", { itemId });
    logProductSearchSerperStartup();

    const searchResult = await runProductImageWebSearch({
      uid,
      itemId,
      sourceUrl,
      seedImage,
      sku,
      brand,
      title,
      colors,
      subCategoryKey,
    });

    if (searchResult.found && searchResult.productImageUrl) {
      const sourceCandidateUrl =
        String(searchResult.sourceCandidateUrl || searchResult.productImageUrl).trim();
      const cleaned = await finalizeSerperSelectedWardrobeImage({
        uid,
        itemId,
        imageUrl: sourceCandidateUrl,
        title,
        brand,
      });
      const downloadUrl = String(cleaned.productImageUrl);
      const cleanUrl = String(cleaned.cleanImageUrl || downloadUrl);
      const cutoutUrl = String(cleaned.cutoutImageUrl || cleanUrl);
      const selectedReason = "better_image_found";
      const colorPatch = mergeWardrobeColorPatch(
        {},
        sourceCandidateUrl,
        { subCategoryKey, title }
      );
      if (colorPatch) {
        console.log(
          "[WARDROBE_IMAGE_PROCESS][color_from_winner_url]",
          colorPatch.colors
        );
        logger.info("[WARDROBE_IMAGE_PROCESS][color_from_winner_url]", {
          colors: colorPatch.colors,
          url: sourceCandidateUrl.slice(0, 240),
        });
      }
      console.log("[WARDROBE_IMAGE_PROCESS][download_url]", downloadUrl);
      console.log("[WARDROBE_IMAGE_PROCESS][selected_url]", downloadUrl);
      console.log("[WARDROBE_IMAGE_PROCESS][selected_reason]", selectedReason);
      console.log(
        `[WARDROBE_IMAGE_PROCESS][updated_fields] productImageUrl=${downloadUrl}`
      );
      logger.info("[WARDROBE_IMAGE_PROCESS][selected_url]", { url: downloadUrl.slice(0, 240) });
      logger.info("[WARDROBE_IMAGE_PROCESS][selected_reason]", { reason: selectedReason });
      await ref.set(
        {
          productImageUrl: downloadUrl,
          imageUrl: downloadUrl,
          cleanImageUrl: cleanUrl,
          cutoutImageUrl: cutoutUrl,
          productLinkSeedImageUrl: seedImage || sourceCandidateUrl,
          imageProcessingStatus: "done",
          imageProcessingReason: selectedReason,
          imageProcessingJobQueued: false,
          imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          ...(searchResult.sku ? { productLinkSku: searchResult.sku } : {}),
          ...(colorPatch || {}),
        },
        { merge: true }
      );
      if (colorPatch) {
        console.log("[WARDROBE_IMAGE_PROCESS][updated_color_fields]");
        logger.info("[WARDROBE_IMAGE_PROCESS][updated_color_fields]", {
          colors: colorPatch.colors,
          name: colorPatch.name || null,
        });
      }
      console.log(
        `[WARDROBE_IMAGE_PROCESS][status_done] uid=${uid} itemId=${itemId} queued=false`
      );
      logger.info("[PRODUCT_SEARCH][status]", { phase: "done" });
      return;
    }

    if (!searchResult.found && searchResult.hadCandidateInspection === true) {
      logger.warn("[WARDROBE_IMAGE_PROCESS][search_no_acceptable_packshot]", {
        itemId,
        reason: "kept_seed_no_better_packshot",
      });
      await ref.set(
        {
          imageProcessingStatus: "done",
          imageProcessingReason: "kept_seed_no_better_packshot",
          imageProcessingJobQueued: false,
          imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return;
    }

    logger.info("[WARDROBE_IMAGE_PROCESS][cleanup_start]", { itemId });
    const apiKey = getOpenAiKey() || null;
    const prepared = await runPrepareProductLinkImagePipeline({
      uid,
      itemId,
      url: sourceUrl || `https://${hostname || "example.com"}`,
      imageUrl: seedImage,
      hostname,
      pageTitle: title,
      apiKey,
    });

    logger.info("[WARDROBE_IMAGE_PROCESS][cleanup_done]", {
      succeeded: prepared.cleanupSucceeded === true,
      skipped: prepared.cleanupSkipped === true,
    });

    if (prepared.cleanupSucceeded) {
      const doneReason = prepared.cleanupSkipped ? "no_better_image" : "cleanup_complete";
      const patch = {
        imageProcessingStatus: "done",
        imageProcessingReason: doneReason,
        imageProcessingJobQueued: false,
        imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (prepared.cleanImageUrl && prepared.productImageUrl) {
        const downloadUrl = String(prepared.productImageUrl);
        patch.productImageUrl = downloadUrl;
        patch.imageUrl = downloadUrl;
        patch.cleanImageUrl = prepared.cleanImageUrl;
        patch.cutoutImageUrl = prepared.cleanImageUrl;
        console.log("[WARDROBE_IMAGE_PROCESS][download_url]", downloadUrl);
        console.log("[WARDROBE_IMAGE_PROCESS][selected_url]", downloadUrl);
        console.log("[WARDROBE_IMAGE_PROCESS][selected_reason]", doneReason);
        console.log(
          `[WARDROBE_IMAGE_PROCESS][updated_fields] productImageUrl=${downloadUrl}`
        );
      }
      await ref.set(patch, { merge: true });
      console.log(
        `[WARDROBE_IMAGE_PROCESS][status_done] uid=${uid} itemId=${itemId} queued=false reason=${doneReason}`
      );
      return;
    }

    const failReason = prepared.failureReason || "cleanup_failed";
    logger.info("[WARDROBE_IMAGE_PROCESS][status_failed]", { reason: failReason });
    await ref.set(
      {
        imageProcessingStatus: "failed",
        imageProcessingReason: failReason,
        imageProcessingJobQueued: false,
        imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  // ---------------------------------------------------------------------------
  // ✅ requestTryOn – GEN1 HTTPS (Callable)
  // ---------------------------------------------------------------------------
  exports.requestTryOn = functions
    .region("us-central1")
    .https.onCall(async (data, context) => {
      if (!context.auth || !context.auth.uid) {
        throw new functions.https.HttpsError("unauthenticated", "Musíš byť prihlásený.");
      }

      const uid = context.auth.uid;

      const garmentImageUrl = String(data?.garmentImageUrl || "").trim();
      const baseImageUrl = String(data?.baseImageUrl || "").trim();
      const slot = String(data?.slot || "").trim();
      const sessionId = String(data?.sessionId || "").trim() || "default";

      if (!garmentImageUrl) {
        throw new functions.https.HttpsError("invalid-argument", "Chýba garmentImageUrl.");
      }
      if (!slot) {
        throw new functions.https.HttpsError("invalid-argument", "Chýba slot.");
      }

      const bucket = storage.bucket();
      const bucketName = bucket.name;

      try {
        let baseBuf;
        if (baseImageUrl) {
          baseBuf = await downloadUrlToBuffer(baseImageUrl);
        } else {
          const mannequinPath = "mannequins/male.png";
          const [b] = await bucket.file(mannequinPath).download();
          baseBuf = b;
        }

        const garmentBuf = await downloadUrlToBuffer(garmentImageUrl);
        const outBuf = await composeTryOn({ baseBuf, garmentBuf, slot });

        const token = crypto.randomUUID();
        const outPath = `tryon/${uid}/${sessionId}/${Date.now()}_${slot}.png`;

        await bucket.file(outPath).save(outBuf, {
          contentType: "image/png",
          metadata: { metadata: { firebaseStorageDownloadTokens: token } },
        });

        const resultUrl = buildStorageDownloadUrl(bucketName, outPath, token);
        return { resultUrl, outPath };
      } catch (e) {
        logger.error("requestTryOn error:", e);
        throw new functions.https.HttpsError(
          "internal",
          "Try-on sa nepodaril: " + (e?.message || String(e))
        );
      }
    });

  // ---------------------------------------------------------------------------
  // 1) analyzeClothingImage – GEN1 HTTPS (Gemini primary / OpenAI legacy kill-switch)
  // ---------------------------------------------------------------------------
  exports.analyzeClothingImage = functions
    .runWith({
      timeoutSeconds: 120,
      memory: "512MB",
      secrets: [GEMINI_API_KEY_SECRET, OPENAI_API_KEY_SECRET],
    })
    .region("us-east1")
    .https.onRequest(createAnalyzeClothingImageHandler({
      admin,
      logger,
      recordUsage: recordAiUsageV1,
      getOpenAiKey,
      getGeminiApiKey: getGeminiKey,
      fetchImpl: fetch,
    }));

  // M11.1 read-only Vision v2 experiment. It has no Firestore or Storage
  // dependency and cannot mutate a wardrobe item.
  exports.analyzeClothingImageV2Shadow = functions
    .region("us-east1")
    .runWith({secrets: [OPENAI_API_KEY_SECRET]})
    .https.onRequest(createVisionV2ShadowHandler({
      fetchImpl: fetch,
      getApiKey: getOpenAiKey,
      logger,
      authorize: async (req) => {
        const header = String(req.headers.authorization || "");
        if (!header.startsWith("Bearer ")) return null;
        try {
          const decoded = await admin.auth().verifyIdToken(header.slice(7));
          const allowed = String(process.env.VISION_V2_SHADOW_ALLOWED_UIDS || "")
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean);
          if (allowed.length && !allowed.includes(decoded.uid)) return null;
          return {uid: decoded.uid};
        } catch (_) {
          return null;
        }
      },
    }));

  // ---------------------------------------------------------------------------
  // 2) chatWithStylist – GEN1 HTTPS
  // ---------------------------------------------------------------------------
  async function callOpenAiChat(systemPrompt, userPrompt) {
    const apiKey = getOpenAiKey();
    if (!apiKey) {
      logger.error("Chýba OPENAI_API_KEY v prostredí!");
      throw new Error("Server nemá nastavený OPENAI_API_KEY.");
    }

    const body = {
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.7,
    };

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error("OpenAI API error:", response.status, errorText);
      throw new Error(`OpenAI API vrátilo chybu ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) throw new Error("OpenAI nevrátilo text.");

    return text;
  }

  async function callStylistChatOpenAi(messages, options = {}) {
    const apiKey = getBoundStylistOpenAiKey();
    if (!apiKey) {
      logger.error("Chýba OPENAI_API_KEY v prostredí!");
      throw new Error("Server nemá nastavený OPENAI_API_KEY.");
    }

    const {
      model = "gpt-4o-mini",
      temperature = 0.65,
      max_tokens: maxTokens,
      useWebSearch = false,
      reasoningEffort = "low",
      searchContextSize = "low",
      onWebResearch,
    } = options;

    if (useWebSearch) {
      const body = buildConversationBrainResponsesBodyV1({
        model,
        messages,
        maxOutputTokens: maxTokens,
        reasoningEffort,
        searchContextSize,
      });
      const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const errorText = await response.text();
        logger.error("OpenAI Stylist Brain Responses error:", response.status,
          String(errorText || "").slice(0, 800));
        throw new Error(`OpenAI Responses API vrátilo chybu ${response.status}`);
      }
      const data = await response.json();
      const research = extractConversationBrainWebResearchV1(data);
      if (typeof onWebResearch === "function") onWebResearch(research);
      logger.info("stylistChat: brain_web_research", {
        used: research.used,
        callCount: research.callCount,
        sourceCount: research.sources.length,
        model,
      });
      const text = extractConversationBrainResponseTextV1(data);
      if (!text) throw new Error("OpenAI Responses nevrátilo text.");
      return text;
    }

    const body = {
      model,
      messages,
      temperature,
      response_format: {type: "json_object"},
    };
    if (typeof maxTokens === "number" && maxTokens > 0) {
      body.max_tokens = maxTokens;
    }

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error("OpenAI stylistChat error:", response.status, errorText);
      throw new Error(`OpenAI API vrátilo chybu ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) throw new Error("OpenAI nevrátilo text.");
    return text;
  }

  async function callOpenAiChatMessages(messages, {uid, feature}) {
    const apiKey = getOpenAiKey();
    if (!apiKey) {
      logger.error("Chýba OPENAI_API_KEY v prostredí!");
      throw new Error("Server nemá nastavený OPENAI_API_KEY.");
    }

    const body = {
      model: "gpt-6-luna",
      messages,
      reasoning_effort: "none",
      max_completion_tokens: 420,
    };

    const response = await meteredOpenAiFetchV1("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    }, {uid, feature, model: body.model});

    if (!response.ok) {
      const errorText = await response.text();
      logger.error("OpenAI API error:", response.status, errorText);
      throw new Error(`OpenAI API vrátilo chybu ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) throw new Error("OpenAI nevrátilo text.");

    return text;
  }

  function extractFirstJsonObject(text) {
    const raw = String(text || "").trim();
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (_) {}

    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const candidate = raw.slice(start, end + 1);
      try {
        const parsed = JSON.parse(candidate);
        return parsed && typeof parsed === "object" ? parsed : null;
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  function normalizeStringArray(value, max = 200) {
    if (!Array.isArray(value)) return [];
    return value
      .map((v) => String(v || "").trim())
      .filter(Boolean)
      .slice(0, max);
  }

  function compactWardrobeItem(rawDoc) {
    const name = String(rawDoc.name || rawDoc.typePretty || rawDoc.type || "").trim();
    const category = String(rawDoc.category || rawDoc.categoryKey || "").trim();
    const subCategory = String(rawDoc.subCategory || rawDoc.subCategoryKey || "").trim();
    const mainGroup = String(rawDoc.mainGroup || rawDoc.mainGroupKey || "").trim();
    const brand = String(rawDoc.brand || "").trim();
    const colors = normalizeStringArray(rawDoc.colors, 8);
    const seasons = normalizeStringArray(rawDoc.seasons, 6);
    const styles = normalizeStringArray(rawDoc.styles, 6);
    return {name, category, subCategory, mainGroup, brand, colors, seasons, styles};
  }

  function classifyWearSlot(it) {
    const blob = [
      String(it.name || ""),
      String(it.category || ""),
      String(it.subCategory || ""),
      String(it.mainGroup || ""),
    ].join(" ").toLowerCase();

    const has = (arr) => arr.some((n) => blob.includes(n));
    if (has(["trič", "trick", "t-shirt", "shirt", "koše", "blúz", "bluz", "top", "sveter", "mikina", "hoodie"])) {
      return "top";
    }
    if (has(["nohav", "rifl", "jeans", "pants", "sukn", "skirt", "short"])) {
      return "bottom";
    }
    if (has(["topán", "topan", "tenis", "sneaker", "boots", "čiž", "ciz", "sand", "obuv", "shoes"])) {
      return "shoes";
    }
    if (has(["bunda", "kabát", "kabat", "coat", "jacket", "blazer", "sako", "parka", "bomber", "overshirt", "shacket"])) {
      return "outerwear";
    }
    return "other";
  }

  function fallbackHomeOutfit(reply, reason = "unknown") {
    logger.warn("generateHomeOutfit: fallback", {reason});
    return {
      fallback: true,
      reply: String(reply || "Dnes som nenašiel dosť presný outfit z tvojho šatníka. Skús to znova."),
      outfitItemIds: [],
    };
  }

  function toNumOrNull(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function parseMonthFromDate(dateIso) {
    if (!dateIso) return null;
    const d = new Date(String(dateIso));
    if (Number.isNaN(d.getTime())) return null;
    return d.getUTCMonth() + 1;
  }

  function weatherWord(weatherContext) {
    const summary = String(weatherContext?.summary || weatherContext?.weatherMain || "").toLowerCase();
    if (summary.includes("sun") || summary.includes("jas") || summary.includes("clear")) return "sunny";
    if (summary.includes("cloud") || summary.includes("obla")) return "cloudy";
    return "mixed";
  }

  function buildStylistConstraints({date, weatherContext, wardrobeItems}) {
    const month = parseMonthFromDate(date);
    const warmSeason = month != null ? month >= 4 && month <= 9 : true;
    const temp = toNumOrNull(weatherContext?.tempC);
    const noonTemp = toNumOrNull(weatherContext?.noonTempC);
    const maxTemp = toNumOrNull(weatherContext?.maxTempC) || noonTemp || temp;
    const morningTemp = toNumOrNull(weatherContext?.morningTempC);
    const eveningTemp = toNumOrNull(weatherContext?.eveningTempC);
    const rainy = weatherContext?.isRainy === true || weatherContext?.willRain === true;
    const windy = weatherContext?.isWindy === true;
    const morningRainSegment = weatherContext?.morningRainSegment === true;
    const afternoonRainSegment = weatherContext?.afternoonRainSegment === true;
    const eveningRainSegment = weatherContext?.eveningRainSegment === true;
    const rainTimeText = String(weatherContext?.rainTimeText || "").toLowerCase();
    const rainStartsLater =
      afternoonRainSegment ||
      eveningRainSegment ||
      rainTimeText.includes("17") ||
      rainTimeText.includes("18") ||
      rainTimeText.includes("večer") ||
      rainTimeText.includes("poob");
    const sky = weatherWord(weatherContext);
    const sunnyNoRain = !rainy && sky === "sunny";
    const tempForRules = maxTemp != null ? maxTemp : temp;

    const hasBySlot = {
      shorts: wardrobeItems.some((it) => {
        const b = `${it.name || ""} ${it.category || ""} ${it.subCategory || ""}`.toLowerCase();
        return b.includes("short") || b.includes("krať") || b.includes("krat");
      }),
      skirt: wardrobeItems.some((it) => {
        const b = `${it.name || ""} ${it.category || ""} ${it.subCategory || ""}`.toLowerCase();
        return b.includes("sukn") || b.includes("skirt");
      }),
      jeansOrPants: wardrobeItems.some((it) => {
        const b = `${it.name || ""} ${it.category || ""} ${it.subCategory || ""}`.toLowerCase();
        return b.includes("jeans") || b.includes("rifl") || b.includes("nohav") || b.includes("pants");
      }),
      lightTop: wardrobeItems.some((it) => it.slotHint === "top"),
      lightShoes: wardrobeItems.some((it) => {
        const b = `${it.name || ""} ${it.category || ""} ${it.subCategory || ""}`.toLowerCase();
        return it.slotHint === "shoes" && (b.includes("sneaker") || b.includes("tenis") || b.includes("sand"));
      }),
      outerwear: wardrobeItems.some((it) => it.slotHint === "outerwear"),
      whiteSneakers: wardrobeItems.some((it) => {
        if (it.slotHint !== "shoes") return false;
        const b = `${it.name || ""} ${it.category || ""} ${it.subCategory || ""} ${(it.colors || []).join(" ")}`.toLowerCase();
        return (b.includes("sneaker") || b.includes("tenis") || b.includes("shoes")) &&
          (b.includes("white") || b.includes("biel"));
      }),
      darkerRainFriendlyShoes: wardrobeItems.some((it) => {
        if (it.slotHint !== "shoes") return false;
        const b = `${it.name || ""} ${it.category || ""} ${it.subCategory || ""} ${(it.colors || []).join(" ")}`.toLowerCase();
        const looksDark = b.includes("black") || b.includes("cier") || b.includes("tmav") || b.includes("navy");
        const looksRainFriendly = b.includes("boots") || b.includes("ciz") || b.includes("čiž") || b.includes("koza");
        return looksDark || looksRainFriendly;
      }),
      tankTop: wardrobeItems.some((it) => {
        const b = `${it.name || ""} ${it.category || ""} ${it.subCategory || ""}`.toLowerCase();
        return b.includes("tielko") || b.includes("tank");
      }),
      tShirt: wardrobeItems.some((it) => {
        const b = `${it.name || ""} ${it.category || ""} ${it.subCategory || ""}`.toLowerCase();
        return b.includes("trič") || b.includes("trick") || b.includes("t-shirt");
      }),
    };

    // Future preference hook: wire this from user profile later.
    // Example:
    // { avoidedTypesForDailyWear: ["tielko"], preferredShortsInWarmWeather: true }
    const futurePreferenceHook = {
      avoidedTypesForDailyWear: ["tielko"],
      preferredShortsInWarmWeather: true,
    };
    void futurePreferenceHook;

    const usageContextRaw = String(
      weatherContext?.usageContext ||
      weatherContext?.outfitContext ||
      weatherContext?.eventContext ||
      ""
    ).toLowerCase();
    const hasExplicitContext = usageContextRaw.length > 0;
    const normalDailyOutside = !hasExplicitContext;
    const beachOrWaterContext =
      usageContextRaw.includes("beach") ||
      usageContextRaw.includes("pool") ||
      usageContextRaw.includes("water") ||
      usageContextRaw.includes("pláž") ||
      usageContextRaw.includes("kup");
    const sportContext =
      usageContextRaw.includes("sport") ||
      usageContextRaw.includes("gym") ||
      usageContextRaw.includes("run") ||
      usageContextRaw.includes("workout");
    const homeContext =
      usageContextRaw.includes("home") ||
      usageContextRaw.includes("lounge") ||
      usageContextRaw.includes("dom");

    const lines = [];
    let shortsPreferenceTriggered = false;
    let jeansPenaltyApplied = false;
    lines.push(`Dátum/obdobie: mesiac ${month || "neznámy"}, ${warmSeason ? "apríl-september (teplejšia sezóna)" : "október-marec (chladnejšia sezóna)"}.`);
    lines.push(`Počasie: ${sky}, dážď=${rainy ? "áno" : "nie"}, vietor=${windy ? "áno" : "nie"}, max/deň ~${tempForRules != null ? `${Math.round(tempForRules)}°C` : "neznámo"}.`);
    lines.push(
      `Denný oblúk: ráno ${morningTemp != null ? `${Math.round(morningTemp)}°C` : "?"}, ` +
      `poobedie ${noonTemp != null ? `${Math.round(noonTemp)}°C` : "?"}, ` +
      `večer ${eveningTemp != null ? `${Math.round(eveningTemp)}°C` : "?"}, ` +
      `dážď neskôr=${rainStartsLater ? "áno" : "nie"}${rainTimeText ? ` (${rainTimeText})` : ""}.`
    );
    lines.push(`Dostupnosť šatníka: shorts=${hasBySlot.shorts ? "áno" : "nie"}, skirt=${hasBySlot.skirt ? "áno" : "nie"}, jeans/pants=${hasBySlot.jeansOrPants ? "áno" : "nie"}, outerwear=${hasBySlot.outerwear ? "áno" : "nie"}.`);
    lines.push(`Assume normal casual outside wear unless the user selected beach, sport, home, pool, or event context.`);
    if (normalDailyOutside) {
      lines.push("Kontext: bežné denné nosenie vonku (default).");
    } else {
      lines.push(`Kontext používateľa: ${usageContextRaw}.`);
    }

    if (tempForRules != null && tempForRules >= 25) {
      lines.push("Pravidlo 25°C+: preferuj tričko/tank + šortky/sukňu + ľahkú obuv.");
    } else if (tempForRules != null && tempForRules >= 20) {
      lines.push("Pravidlo 20-24°C: preferuj tričko + šortky pri slnečnom dni bez dažďa.");
      lines.push("Ľahké nohavice/jeans len ak je vietor, dážď, formálny vibe alebo chýbajú vhodné šortky.");
    } else if (tempForRules != null && tempForRules >= 16) {
      lines.push("Pravidlo 16-19°C: ak poobede ide na 19°C+ a bez dažďa, šortky sú povolené/pref.");
      lines.push("Ak je veterno/daždivo/zatiahnuté, jeans alebo dlhé nohavice sú rozumné.");
    } else if (tempForRules != null && tempForRules >= 10) {
      lines.push("Pravidlo 10-15°C: preferuj dlhé nohavice/jeans + mikinu/sveter/ľahkú bundu.");
    } else {
      lines.push("Pravidlo pod 10°C: teplé vrstvenie, bunda/kabát, dlhé nohavice.");
    }

    const strongWarmShortsRule =
      warmSeason &&
      !rainy &&
      !rainStartsLater &&
      !windy &&
      noonTemp != null &&
      noonTemp >= 19 &&
      hasBySlot.shorts;
    if (strongWarmShortsRule) {
      shortsPreferenceTriggered = true;
      jeansPenaltyApplied = true;
      lines.push(
        "Silné pravidlo teplého slnečného dňa: je 19°C+ bez dažďa a bez silného vetra, vhodné šortky existujú -> SILNO preferuj šortky."
      );
      lines.push(
        "Scoring pravidlo: pri tejto situácii daj jeans/long pants penalizáciu minimálne -15."
      );
      lines.push(
        "Jeans môžu vyhrať len ak je kontext formálny/večerný, chýbajú dobré šortky, alebo je neskôr výrazná zmena počasia."
      );
    }

    if (warmSeason && sunnyNoRain && tempForRules != null && tempForRules >= 19 && (hasBySlot.shorts || hasBySlot.skirt)) {
      lines.push("Silné pravidlo neskorá jar/leto: vhodné šortky existujú a je slnečno bez dažďa pri 19°C+ -> SILNO preferuj šortky.");
      lines.push("Jeans vyber len s jasným dôvodom.");
      lines.push("Voliteľná mikina/ľahká vrstva je OK ako ranná/večerná rezerva.");
    }

    if (normalDailyOutside) {
      lines.push("Tank top/tielko pri bežnom dennom nosení vonku obmedz.");
      if (tempForRules != null && tempForRules >= 19 && tempForRules <= 24 && sunnyNoRain) {
        lines.push("Pre 19-24°C slnečný deň preferuj tričko pred tielkom.");
      }
      lines.push("Tielko ako hlavný top povoľ len ak je veľmi teplo (25°C+) alebo chýba lepšie tričko.");
      if (hasBySlot.tankTop && hasBySlot.tShirt) {
        lines.push("Ak existuje vhodné tričko, vyber tričko namiesto tielka.");
      }
      lines.push("Ak aj tak vyberieš tielko, v reply musí byť jasný dôvod.");
    }
    if (beachOrWaterContext || sportContext || homeContext) {
      lines.push("Tielko je v tomto kontexte povolené (beach/pool/sport/home).");
    }

    if (rainy) {
      lines.push("Dážď: ak je lepšia alternatíva, nepreferuj biele tenisky.");
    }
    if (rainStartsLater) {
      lines.push("Ak má začať pršať poobede/večer, ber to ako dôležité pravidlo výberu topánok.");
      lines.push("Vyhni sa bielym teniskám, ak existuje tmavšia/praktickejšia obuv.");
    }
    if ((rainy || rainStartsLater) && hasBySlot.whiteSneakers && hasBySlot.darkerRainFriendlyShoes) {
      lines.push("Scoring pravidlo: penalizuj biele tenisky, bonus pre tmavšiu/praktickejšiu obuv.");
    }
    if (windy) {
      lines.push("Vietor: preferuj väčšie krytie a/alebo vrstvu.");
    }
    if (morningTemp != null && maxTemp != null && maxTemp - morningTemp >= 5) {
      lines.push("Chladné ráno + teplejšie poobedie: základ prispôsob poobediu, vrstva len ako voliteľný doplnok.");
    }
    if (eveningTemp != null && maxTemp != null && maxTemp - eveningTemp >= 4 && hasBySlot.outerwear) {
      lines.push("Večer ochladenie: ľahká vrstva je vhodná, ale outfit nech je stále praktický cez deň.");
    }
    if (hasBySlot.outerwear && ((morningTemp != null && morningTemp <= 12) || (eveningTemp != null && eveningTemp <= 10))) {
      lines.push("Scoring pravidlo: bonus pre mikinu/ľahkú bundu pri chladnom ráne alebo chladnom večeri.");
    }
    if (hasBySlot.shorts && eveningTemp != null && eveningTemp < 10 && rainStartsLater && normalDailyOutside) {
      lines.push("Scoring pravidlo: penalizuj šortky, ak večer klesá pod 10°C a prichádza dážď.");
      lines.push("Ak aj vyberieš šortky, musíš v reply jasne upozorniť na večerný chlad/dážď.");
    }

    return {
      text: lines.join("\n"),
      shortsPreferenceTriggered,
      jeansPenaltyApplied,
    };
  }

  exports.generateHomeOutfit = functions
    .region("us-east1")
    .runWith({secrets: [OPENAI_API_KEY_SECRET]})
    .https.onCall(async (data, context) => {
      const uid = context.auth?.uid || null;
      if (!uid) {
        throw new functions.https.HttpsError("unauthenticated", "Musíš byť prihlásený.");
      }

      const apiKey = getOpenAiKey();
      if (!apiKey) {
        logger.error("generateHomeOutfit: missing OPENAI_API_KEY");
        return fallbackHomeOutfit("Outfit AI je teraz nedostupné. Skús neskôr.", "missing_api_key");
      }

      const date = String(data?.date || "").trim();
      const weatherContext =
        data?.weatherContext && typeof data.weatherContext === "object" ?
          data.weatherContext :
          {};
      const excludedItemIds = normalizeStringArray(data?.excludedItemIds, 200);
      const rejectedCombinationSignatures = normalizeStringArray(data?.rejectedCombinationSignatures, 200);
      const previousOutfitItemIds = normalizeStringArray(data?.previousOutfitItemIds, 200);
      const forceDifferentOutfit = data?.forceDifferentOutfit === true;

      try {
        const snap = await db.collection("users").doc(uid).collection("wardrobe").limit(80).get();
        const wardrobeDocs = snap.docs.map((doc) => ({id: doc.id, ...(doc.data() || {})}));
        logger.info("generateHomeOutfit: wardrobe loaded", {
          uid,
          wardrobeCount: wardrobeDocs.length,
        });
        if (!wardrobeDocs.length) {
          return fallbackHomeOutfit("Najprv potrebujem aspoň pár kúskov vo vašom šatníku.", "empty_wardrobe");
        }

        const compact = wardrobeDocs.map((it) => {
          const base = compactWardrobeItem(it);
          return {
            id: String(it.id || "").trim(),
            ...base,
            slotHint: classifyWearSlot(base),
          };
        }).filter((it) => it.id);
        logger.info("generateHomeOutfit: compact wardrobe built", {
          uid,
          compactWardrobeCount: compact.length,
        });
        const stylistRules = buildStylistConstraints({
          date,
          weatherContext,
          wardrobeItems: compact,
        });
        const stylistConstraints = stylistRules.text;
        logger.info("generateHomeOutfit: dayArcSummary", {
          uid,
          morningTempC: toNumOrNull(weatherContext?.morningTempC),
          noonTempC: toNumOrNull(weatherContext?.noonTempC),
          eveningTempC: toNumOrNull(weatherContext?.eveningTempC),
          rainTimeText: String(weatherContext?.rainTimeText || ""),
          morningRainSegment: weatherContext?.morningRainSegment === true,
          afternoonRainSegment: weatherContext?.afternoonRainSegment === true,
          eveningRainSegment: weatherContext?.eveningRainSegment === true,
        });
        logger.info("generateHomeOutfit: rainAwareShoeRule", {
          uid,
          isRainy: weatherContext?.isRainy === true || weatherContext?.willRain === true,
          rainTimeText: String(weatherContext?.rainTimeText || ""),
          stylistConstraintsContainsRule: stylistConstraints.includes("Vyhni sa bielym teniskám"),
        });
        logger.info("generateHomeOutfit: shortsPreferenceTriggered=true", {
          uid,
          shortsPreferenceTriggered: stylistRules.shortsPreferenceTriggered === true,
        });
        logger.info("generateHomeOutfit: jeansPenaltyApplied=true", {
          uid,
          jeansPenaltyApplied: stylistRules.jeansPenaltyApplied === true,
        });
        logger.info("generateHomeOutfit: summerShortsMode=true", {
          uid,
          summerShortsMode: stylistRules.shortsPreferenceTriggered === true,
        });
        logger.info("generateHomeOutfit: jeansBlocked=true", {
          uid,
          jeansBlocked: stylistRules.jeansPenaltyApplied === true,
        });
        logger.info("generateHomeOutfit: shortsAvailable=true", {
          uid,
          shortsAvailable: compact.some((it) => String(it.slotHint || "") === "bottom" &&
            (`${it.name || ""} ${it.category || ""} ${it.subCategory || ""}`.toLowerCase().includes("short") ||
            `${it.name || ""} ${it.category || ""} ${it.subCategory || ""}`.toLowerCase().includes("krať") ||
            `${it.name || ""} ${it.category || ""} ${it.subCategory || ""}`.toLowerCase().includes("krat"))),
        });

        const validIds = new Set(compact.map((it) => it.id));
        if (!validIds.size) {
          return fallbackHomeOutfit(
            "Najprv potrebujem aspoň pár kúskov vo vašom šatníku.",
            "empty_valid_id_set"
          );
        }

        const systemPrompt =
          `Si osobný stylista pre domovskú obrazovku módnej appky.\n` +
          `Píš po slovensky, prirodzene, profesionálne, prémiovo, ale stručne.\n` +
          `Tvoj cieľ: vybrať reálny outfit LEN z dodaného šatníka.\n` +
          `MUSÍŠ rešpektovať počasie: teplota, dážď, vietor, sezóna, vrstvenie.\n` +
          `Preferuj 3-4 kúsky: top, bottom, shoes, voliteľne outerwear.\n` +
          `Riaď sa blokom stylistConstraints a rešpektuj ho prednostne.\n` +
          `NIKDY nevymýšľaj nové kúsky, názvy ani ID.\n` +
          `Použi iba ID zo zoznamu wardrobeItems.\n` +
          `Ak nemáš vhodnú kombináciu, vráť prázdne outfitItemIds.\n` +
          `Reason musí byť krátky pre Home card, bez omáčky a bez fráz typu "praktická vrstva".\n` +
          `Reply štýl: 3-5 krátkych prirodzených viet ako dobrý stylista/kamarát, hovorovou slovenčinou.\n` +
          `Použi štruktúru: (1) stručne deň/počasie, (2) prečo outfit dáva zmysel, (3) tip/varovanie na večer alebo dážď.\n` +
          `Buď konkrétny: spomeň rannú, poobednú a večernú zmenu počasia, čas dažďa/ochladenia ak je známy.\n` +
          `Zakázané frázy: "súdržný outfit", "nositeľný outfit", "outfit drží spolu", "ideálny na bežné nosenie", "komfortný mestský look", "practical layer", "balanced fit".\n` +
          `Nepoužívaj módny blog tón ani robotické formulácie. Znieť máš ľudsky.\n` +
          `Vráť STRICT JSON presne:\n` +
          `{\n` +
          `  "reply": "kratky slovensky dovod",\n` +
          `  "outfitItemIds": ["id1","id2","id3","id4"],\n` +
          `  "missingItems": [],\n` +
          `  "confidence": 0.0\n` +
          `}\n` +
          `Bez markdownu, bez ďalšieho textu.`;

        const userPrompt = JSON.stringify({
          date,
          weatherContext,
          stylistConstraints,
          constraints: {
            excludedItemIds,
            rejectedCombinationSignatures,
            previousOutfitItemIds,
            forceDifferentOutfit,
          },
          wardrobeItems: compact,
        });
        logger.info("generateHomeOutfit: stylist constraints", {
          uid,
          stylistConstraints: String(stylistConstraints).slice(0, 2000),
        });

        const body = {
          model: "gpt-4o-mini",
          temperature: 0.2,
          max_tokens: 380,
          messages: [
            {role: "system", content: systemPrompt},
            {role: "user", content: userPrompt},
          ],
        };

        const response = await meteredOpenAiFetchV1("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
        }, {uid, feature: "home_outfit", model: body.model});

        if (!response.ok) {
          const errorText = await response.text().catch(() => "");
          logger.error("generateHomeOutfit: OpenAI error", {
            status: response.status,
            errorText: String(errorText || "").slice(0, 800),
          });
          return fallbackHomeOutfit("Dnes dám radšej lokálny výber outfitu.", "openai_http_error");
        }

        const json = await response.json();
        const rawText = json?.choices?.[0]?.message?.content || "";
        logger.info("generateHomeOutfit: raw ai response", {
          uid,
          rawOpenAiText: String(rawText || "").slice(0, 3000),
        });
        const parsed = extractFirstJsonObject(rawText);
        if (!parsed || typeof parsed !== "object") {
          return fallbackHomeOutfit(
            "Nepodarilo sa pripraviť AI outfit, skúsim lokálnu kombináciu.",
            "invalid_json_shape"
          );
        }

        const reply = String(parsed.reply || "").trim();
        const parsedOutfitItemIds = normalizeStringArray(parsed.outfitItemIds, 8);
        const validOutfitItemIds = parsedOutfitItemIds.filter((id) => validIds.has(id)).slice(0, 4);
        const invalidIds = parsedOutfitItemIds.filter((id) => !validIds.has(id));
        const missingItems = normalizeStringArray(parsed.missingItems, 8);
        const confidenceRaw = Number(parsed.confidence);
        const confidence = Number.isFinite(confidenceRaw) ?
          Math.max(0, Math.min(1, confidenceRaw)) :
          0;
        logger.info("generateHomeOutfit: parsed ids", {
          uid,
          parsedOutfitItemIds,
          validOutfitItemIds,
          invalidIds,
        });
        logger.info("generateHomeOutfit: stylistReply", {
          uid,
          reply: String(reply || "").slice(0, 600),
        });

        if (!reply) {
          return fallbackHomeOutfit("Dnes dám radšej lokálny výber outfitu.", "empty_reply");
        }
        if (validOutfitItemIds.length < 3) {
          return fallbackHomeOutfit("Dnes dám radšej lokálny výber outfitu.", "valid_ids_less_than_3");
        }

        return {
          reply,
          outfitItemIds: validOutfitItemIds,
          missingItems,
          confidence,
        };
      } catch (error) {
        logger.error("generateHomeOutfit error:", {
          uid,
          message: error?.message || String(error),
        });
        return fallbackHomeOutfit("Dnes dám radšej lokálny výber outfitu.", "unhandled_exception");
      }
    });

  // Home-only item composer. Stylist Chat keeps its separate authority chain.
  const composeHomeOutfits = require("./home/home_ai_composer_v1").createHomeAiComposer({
    db, bucket: () => storage.bucket(), sharp, meteredFetch: meteredOpenAiFetchV1,
    resolveKey: getOpenAiKey, runOnce: runAiTaskOnceV1,
  });
  exports.composeHomeOutfitsV1 = functions
    .region("us-east1")
    .runWith({timeoutSeconds: 30, memory: "512MB", secrets: [OPENAI_API_KEY_SECRET]})
    .https.onCall(async (data, context) => {
      const uid = context.auth?.uid;
      if (!uid) throw new functions.https.HttpsError("unauthenticated", "auth_required");
      try {
        return await composeHomeOutfits({uid, data});
      } catch (error) {
        // Do not log prompts, photos, keys, provider bodies, or untrusted errors.
        logger.warn("HOME_COMPOSER_FALLBACK", {kind: error.message === "home_daily_limit" ?
          "daily_limit" : error.message === "home_provider_not_configured" ?
            "configuration" : "unavailable"});
        return {outfits: [], model: null, photos: 0};
      }
    });

  // ---------------------------------------------------------------------------
  // finalReviewHomeOutfitCandidates – local client candidates → OpenAI pick
  // ---------------------------------------------------------------------------
  exports.finalReviewHomeOutfitCandidates = functions
    .region("us-east1")
    .runWith({secrets: [OPENAI_API_KEY_SECRET]})
    .https.onCall(async (data, context) => {
      const uid = context.auth?.uid || null;
      if (!uid) {
        throw new functions.https.HttpsError("unauthenticated", "Musíš byť prihlásený.");
      }

      const weatherContext =
        data?.weatherContext && typeof data.weatherContext === "object" ?
          data.weatherContext :
          {};

      const rawCandidates = Array.isArray(data?.candidates) ? data.candidates : [];
      const candidates = rawCandidates.slice(0, 8).map((c, idx) => {
        const candidateIndex = c?.candidateIndex ?? idx;
        const items = Array.isArray(c?.items) ? c.items : [];
        const compromiseNotes = Array.isArray(c?.compromiseNotes) ?
          c.compromiseNotes.map((n) => String(n).trim()).filter(Boolean) :
          [];
        return {
          candidateIndex: Number(candidateIndex),
          ruleScore: typeof c?.ruleScore === "number" ? c.ruleScore : null,
          consistencyPenalty: typeof c?.consistencyPenalty === "number" ? c.consistencyPenalty : null,
          footwearFamily: c?.footwearFamily ?? null,
          footwearName: c?.footwearName ?? null,
          familyAllowed: c?.familyAllowed === true,
          familyPreferred: c?.familyPreferred === true,
          bottomFamily: c?.bottomFamily ?? null,
          bottomName: c?.bottomName ?? null,
          bottomAllowed: c?.bottomAllowed === true,
          bottomPreferred: c?.bottomPreferred === true,
          compromiseNotes: compromiseNotes.length ? compromiseNotes : null,
          items,
        };
      }).filter((c) => Array.isArray(c.items) && c.items.length > 0);

      if (!candidates.length) {
        return {
          fallback: true,
          selectedCandidateIndex: 0,
          reason: "empty_candidates",
          warnings: ["No candidates provided."],
        };
      }

      const availableItemIds = new Set();
      for (const cand of candidates) {
        for (const it of cand.items) {
          const id = String(it?.id || it?.itemId || "").trim();
          if (id) availableItemIds.add(id);
        }
      }

      const footwearGuidance =
        data?.footwearGuidance && typeof data.footwearGuidance === "object" ?
          data.footwearGuidance :
          null;

      const bottomGuidance =
        data?.bottomGuidance && typeof data.bottomGuidance === "object" ?
          data.bottomGuidance :
          null;

      const occasionContext =
        data?.occasionContext && typeof data.occasionContext === "object" ?
          data.occasionContext :
          null;

      const homeTaste = attachHomeFinalReviewPreferences(
        data?.userStylePreferences,
      );

      const hasOccasionContext = Boolean(
        occasionContext &&
        (occasionContext.occasionLabel ||
          occasionContext.activityType ||
          typeof occasionContext.formalityTarget === "number"),
      );

      const systemPrompt =
        `Si osobný módny stylista pre domácu obrazovku appky.\n` +
        `Vyhodnocuješ LEN kandidátske outfity poskytnuté v JSON.\n` +
        `Tvoj cieľ: vybrať najlepší full outfit (nie len jednotlivé kúsky) pre dané počasie, príležitosť a štýl.\n` +
        `MUSÍŠ rešpektovať:\n` +
        `- počasie (teplota, dážď, vietor) a sezónnosť — hlavne pre VRSTVY a komfort\n` +
        `- occasionContext (ak je v JSON) — dress code a aktivita majú prednosť pred teplotou pri SPODKU a OBUVI\n` +
        `- footwearGuidance (preferredFamilies / allowedFamilies / discouragedFamilies) — vysoká priorita\n` +
        `- bottomGuidance (preferredFamilies / allowedFamilies / discouragedFamilies) — vysoká priorita\n` +
        `- vizuálnu harmóniu farieb (farebné rodiny spolu)\n` +
        `- štýlovú konzistenciu medzi kusmi\n` +
        `- nepoužiť cudzie kúsky: vybrať iba jeden z kandidátov podľa selectedCandidateIndex\n` +
        `- NEvymýšľaj mená ani ID.\n` +
        `\n` +
        `OCCASION CONTEXT RULES (ak je occasionContext v JSON):\n` +
        `1) Svadba, pohovor, pohreb (formalityTarget ≥ 7) majú VYŠŠIU prioritu než teplota — NIKDY nepotvrdzuj šortky ako dobrú voľbu.\n` +
        `2) Pri formálnych udalostiach preferuj dlhé nohavice a uzavretú/elegantnejšiu obuv.\n` +
        `3) Pri turistike/hory (activityType hike) znevýhodni rifle/jeans, ak existuje kandidát s pants/joggers.\n` +
        `4) Ak sú VŠETCI kandidáti kompromis (compromiseNotes na kandidátoch), vyber najmenší kompromis a v reason to explicitne napíš.\n` +
        `5) Teplota rieši hlavne vrstvy (bundu, mikinu) a celkový komfort — NEPREPÍSAJ dress code kvôli horúčave.\n` +
        `6) Ak occasionContext chýba, rozhoduj o spodku/obuvi hlavne podľa počasia a guidance polí.\n` +
        `\n` +
        `FOOTWEAR FAMILY RULES (ak je footwearGuidance v JSON):\n` +
        `1) Najprv rešpektuj preferredFamilies a allowedFamilies; pri formálnej príležitosti majú prednosť pred letnou obuvou.\n` +
        `2) NIKDY nevyber kandidáta s discouragedFamilies obuvou, ak existuje iný kandidát s preferred/allowed obuvou.\n` +
        `3) Pri miernom daždi a teple (napr. 18–22°C) preferuj sneakers, nie boots — aj keď prší (ak to neporuší dress code).\n` +
        `4) V rámci preferred/allowed rodiny vyber konkrétny pár podľa farebnej harmónie celého outfitu.\n` +
        `5) Každý kandidát má footwearFamily, familyAllowed, familyPreferred — použi ich.\n` +
        `\n` +
        `BOTTOM FAMILY RULES (ak je bottomGuidance v JSON):\n` +
        `1) Ak je occasionContext, rešpektuj bottomGuidance PRED teplotou — šortky nie sú OK na formálnych udalostiach ani keď je horúco.\n` +
        `2) Teplotný komfort má prioritu pred dažďom — dážď sám o sebe NENÚTI dlhé nohavice (ak dress code dovoľuje).\n` +
        `3) Pri voľnom čase a teple (napr. ≥26°C) môžu byť shorts vhodné — LEN ak occasionContext to nezakazuje.\n` +
        `4) NIKDY nevyber kandidáta s discouraged bottom family, ak existuje iný s preferred/allowed spodným dielom.\n` +
        `5) Každý kandidát má bottomFamily, bottomAllowed, bottomPreferred, prípadne compromiseNotes — použi ich.\n` +
        homeTaste.systemSuffix +
        `\n` +
        `Vráť striktne STRICT JSON iba s týmto tvarom:\n` +
        `{\n` +
        `  "selectedCandidateIndex": <int>,\n` +
        `  "reason": "<krátke vysvetlenie v slovenčine>",\n` +
        `  "warnings": ["..."],\n` +
        `  "suggestedSwap": {\n` +
        `     "swapOutItemIds": ["id1"],\n` +
        `     "swapInItemIds": ["id2"]\n` +
        `  }\n` +
        `}\n` +
        `Ak suggestedSwap nie je potrebný, daj "suggestedSwap": null.\n` +
        `Bez markdownu, bez ďalšieho textu.\n`;

      const userPromptPayload = {
        weatherContext,
        occasionContext: hasOccasionContext ? occasionContext : null,
        footwearGuidance,
        bottomGuidance,
        candidates: candidates.map((cand) => ({
          candidateIndex: cand.candidateIndex,
          ruleScore: cand.ruleScore,
          consistencyPenalty: cand.consistencyPenalty,
          footwearFamily: cand.footwearFamily ?? null,
          footwearName: cand.footwearName ?? null,
          familyAllowed: cand.familyAllowed ?? null,
          familyPreferred: cand.familyPreferred ?? null,
          bottomFamily: cand.bottomFamily ?? null,
          bottomName: cand.bottomName ?? null,
          bottomAllowed: cand.bottomAllowed ?? null,
          bottomPreferred: cand.bottomPreferred ?? null,
          compromiseNotes: Array.isArray(cand.compromiseNotes) ?
            cand.compromiseNotes.map((n) => String(n).trim()).filter(Boolean) :
            null,
          items: cand.items,
        })),
        availableItemIds: Array.from(availableItemIds).slice(0, 120),
      };
      if (homeTaste.prefs) {
        userPromptPayload.userStylePreferences = homeTaste.prefs;
        userPromptPayload.stylePreferenceNotes = homeTaste.userBlock;
      }
      const userPrompt = JSON.stringify(userPromptPayload);

      const messages = [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ];

      try {
        const rawText = await callOpenAiChatMessages(messages, {uid, feature: "home_review"});
        const parsed = extractFirstJsonObject(rawText);
        if (!parsed || typeof parsed !== "object") {
          return {
            fallback: true,
            selectedCandidateIndex: 0,
            reason: "invalid_json_shape",
            warnings: ["AI returned invalid JSON."],
          };
        }

        const selectedCandidateIndexRaw = parsed.selectedCandidateIndex;
        const selectedCandidateIndex = Number(selectedCandidateIndexRaw);
        const validIndex = Number.isFinite(selectedCandidateIndex) &&
          candidates.some((c) => c.candidateIndex === selectedCandidateIndex);

        if (!validIndex) {
          return {
            fallback: true,
            selectedCandidateIndex: 0,
            reason: "invalid_selected_index",
            warnings: ["AI selected an invalid candidate index."],
          };
        }

        const reason = String(parsed.reason || "").trim();
        const warnings = Array.isArray(parsed.warnings) ?
          parsed.warnings.map((w) => String(w).trim()).filter(Boolean).slice(0, 6) :
          [];

        const suggestedSwap = parsed.suggestedSwap;
        let suggestedSwapSafe = null;
        if (suggestedSwap && typeof suggestedSwap === "object") {
          const swapOutItemIds = Array.isArray(suggestedSwap.swapOutItemIds) ?
            suggestedSwap.swapOutItemIds.map((id) => String(id).trim()).filter(Boolean) : [];
          const swapInItemIds = Array.isArray(suggestedSwap.swapInItemIds) ?
            suggestedSwap.swapInItemIds.map((id) => String(id).trim()).filter(Boolean) : [];

          const allIds = new Set();
          for (const id of swapOutItemIds) allIds.add(id);
          for (const id of swapInItemIds) allIds.add(id);

          let ok = true;
          for (const id of allIds) {
            if (!availableItemIds.has(id)) {
              ok = false;
              break;
            }
          }

          if (ok && (swapOutItemIds.length || swapInItemIds.length)) {
            suggestedSwapSafe = {
              swapOutItemIds: swapOutItemIds.slice(0, 6),
              swapInItemIds: swapInItemIds.slice(0, 6),
            };
          }
        }

        return {
          fallback: false,
          selectedCandidateIndex,
          reason: reason || "OK",
          warnings,
          suggestedSwap: suggestedSwapSafe,
        };
      } catch (err) {
        logger.error("finalReviewHomeOutfitCandidates error:", {
          uid,
          message: err?.message || String(err),
        });
        return {
          fallback: true,
          selectedCandidateIndex: 0,
          reason: "openai_error",
          warnings: ["AI failed. Falling back to rule-based outfit."],
        };
      }
    });

  // ---------------------------------------------------------------------------
  // generateHomeOutfitExplanation – selected outfit metadata → stylist reason
  // ---------------------------------------------------------------------------
  exports.generateHomeOutfitExplanation = functions
    .region("us-east1")
    .runWith({secrets: [OPENAI_API_KEY_SECRET]})
    .https.onCall(async (data, context) => {
      const uid = context.auth?.uid || null;
      if (!uid) {
        throw new functions.https.HttpsError("unauthenticated", "Musíš byť prihlásený.");
      }

      const weatherContext =
        data?.weatherContext && typeof data.weatherContext === "object" ?
          data.weatherContext :
          {};
      const selectedReason = String(data?.selectedReason || "").trim();
      const rawItems = Array.isArray(data?.outfitItems) ? data.outfitItems : [];

      const cleanText = (value, max = 160) =>
        String(value || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, max);
      const cleanList = (value, maxItems = 8) => {
        if (Array.isArray(value)) {
          return value
            .map((v) => cleanText(v, 48))
            .filter(Boolean)
            .slice(0, maxItems);
        }
        const single = cleanText(value, 48);
        return single ? [single] : [];
      };

      const items = rawItems.slice(0, 5).map((it) => ({
        slot: cleanText(it?.slot, 24),
        id: cleanText(it?.id, 80),
        displayName: cleanText(it?.displayName || it?.name, 120),
        name: cleanText(it?.name || it?.displayName, 120),
        category: cleanText(it?.category, 80),
        subCategory: cleanText(it?.subCategory, 80),
        colors: cleanList(it?.colors),
        baseColors: cleanList(it?.baseColors),
        patterns: cleanList(it?.patterns),
        visualDescription: cleanText(it?.visualDescription, 260),
        materialFeel: cleanText(it?.materialFeel, 120),
        vibe: cleanText(it?.vibe, 120),
        fit: cleanText(it?.fit, 120),
        brand: cleanText(it?.brand, 80),
      })).filter((it) => it.slot && (it.displayName || it.name));

      if (items.length < 3) {
        return {
          fallback: true,
          explanation: "",
          warnings: ["insufficient_outfit_items"],
        };
      }

      const rainExpected = weatherContext?.isRainy === true ||
        weatherContext?.willRain === true ||
        weatherContext?.morningRainSegment === true ||
        weatherContext?.afternoonRainSegment === true ||
        weatherContext?.eveningRainSegment === true;
      const rainTimeText = cleanText(weatherContext?.rainTimeText, 80);
      const rainInstruction = rainExpected ?
        `DÁŽĎ: V počasí je dážď alebo prehánky. Do poslednej vety prirodzene doplň praktickú poznámku o daždi` +
          `${rainTimeText ? ` v čase ${rainTimeText}` : ""} a odporuč dáždnik. ` +
          `Ak rainTimeText obsahuje interval (napr. 13:00-18:00), použi presne interval. ` +
          `Nepíš nejasné "po 13:00 a 18:00"; používateľ musí vedieť odkedy dokedy môže pršať. ` +
          `Nehovor, že iné topánky by boli lepšie.\n` :
        `Ak dážď nie je v JSON, nespomínaj dáždnik.\n`;

      const systemPrompt =
        `Si profesionálny osobný stylista v slovenskej módnej appke.\n` +
        `Tvoj výstup je text do sekcie "Prečo tento outfit?".\n` +
        `Nepôsob ako generátor podľa počasia. Píš ako človek, ktorý vidí vybrané kúsky cez uložené metadata.\n` +
        `Musíš vysvetliť konkrétnu kombináciu: prečo tento vrch, prečo tento spodok, prečo tieto topánky.\n` +
        `Používaj konkrétne vizuálne detaily z JSON: farby, vzory, materiál, fit, vibe, visualDescription.\n` +
        `Ak metadata nemajú detail, prizemni text v tom, čo vieš: farba, kontrast, svetlý/tmavý pomer, jednoduchosť, športový/casual charakter.\n` +
        `Počasie spomeň iba ako praktický dodatok, nie ako hlavný dôvod výberu.\n` +
        rainInstruction +
        `Nepíš frázy: "farebná harmónia", "všetky kusy sú v súlade", "outfit je vhodný", "zvolený outfit pozostáva", "nezbytočne ťažký".\n` +
        `Nepíš všeobecne "tmavšie farby pôsobia čisto", ak nevysvetlíš aj vzťah ku konkrétnemu spodku alebo topánkam.\n` +
        `Pri značkách nepíš "z Nike", "z Adidas" ani podobné doslovné väzby. Použi "od Nike", "tenisky Nike" alebo značku vynechaj.\n` +
        `Nepíš zoznam. Píš 2 až 4 prirodzené vety, maximálne 620 znakov.\n` +
        `Použi slovenčinu, tykanie, prirodzené skloňovanie. Nezačínaj každú vetu názvom oblečenia.\n` +
        `Vráť STRICT JSON iba v tvare {"explanation":"...","warnings":["..."]}.`;

      const userPrompt = JSON.stringify({
        weatherContext,
        selectedReason,
        outfitItems: items,
        requiredContent: {
          mustMention: ["top-bottom relationship", "footwear role"],
          weatherAsSecondaryOnly: true,
          rainExpected,
          rainTimeText,
          language: "sk-SK",
        },
      });

      try {
        const rawText = await callOpenAiChatMessages([
          {role: "system", content: systemPrompt},
          {role: "user", content: userPrompt},
        ], {uid, feature: "home_explanation"});
        const parsed = extractFirstJsonObject(rawText);
        const explanation = cleanText(parsed?.explanation, 620);
        const warnings = Array.isArray(parsed?.warnings) ?
          parsed.warnings.map((w) => cleanText(w, 100)).filter(Boolean).slice(0, 6) :
          [];

        const normalized = explanation
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "");
        const banned = [
          "farebna harmonia",
          "vsetky kusy su v sulade",
          "outfit je vhodny",
          "zvoleny outfit pozostava",
          "nezbytocne tazky",
        ];
        const hasBanned = banned.some((phrase) => normalized.includes(phrase));
        const hasSpecificRelationship =
          normalized.includes("trick") ||
          normalized.includes("top") ||
          normalized.includes("vrch") ||
          normalized.includes("sort") ||
          normalized.includes("spod") ||
          normalized.includes("tenisk") ||
          normalized.includes("topan");
        const hasVisualCue =
          normalized.includes("farb") ||
          normalized.includes("vzor") ||
          normalized.includes("kontrast") ||
          normalized.includes("akcent") ||
          normalized.includes("svetl") ||
          normalized.includes("tmav") ||
          normalized.includes("modr") ||
          normalized.includes("cerven") ||
          normalized.includes("biel") ||
          normalized.includes("cier");
        const mentionsRain =
          normalized.includes("dazd") ||
          normalized.includes("dazdnik") ||
          normalized.includes("prehank") ||
          normalized.includes("prsat") ||
          normalized.includes("mokro");

        if (
          !explanation ||
          explanation.length < 90 ||
          hasBanned ||
          !hasSpecificRelationship ||
          !hasVisualCue ||
          (rainExpected && !mentionsRain)
        ) {
          logger.warn("generateHomeOutfitExplanation: weak explanation", {
            uid,
            length: explanation.length,
            hasBanned,
            hasSpecificRelationship,
            hasVisualCue,
            rainExpected,
            mentionsRain,
            raw: String(rawText || "").slice(0, 600),
          });
          return {
            fallback: true,
            explanation: "",
            warnings: ["weak_explanation"],
          };
        }

        return {
          fallback: false,
          explanation,
          warnings,
        };
      } catch (err) {
        logger.error("generateHomeOutfitExplanation error:", {
          uid,
          message: err?.message || String(err),
        });
        return {
          fallback: true,
          explanation: "",
          warnings: ["openai_error"],
        };
      }
    });

  function sanitizeStylistChatReply(text) {
    let out = String(text || "").trim();
    out = out.replace(/suggestedItemIds\s*:\s*\[[^\]]*\]/gi, "");
    out = out.replace(/"suggestedItemIds"\s*:\s*\[[^\]]*\]/gi, "");
    out = out.replace(/!\[[^\]]*\]\([^)]+\)/g, "");
    out = out.replace(/https?:\/\/\S+/g, "");
    out = out.replace(/\*\*([^*]+)\*\*/g, "$1");
    out = out.replace(/\bid:\s*[A-Za-z0-9_-]{8,}\b/gi, "");
    out = out.replace(
      /\b(formality\s*target|final\s*score|generated\s*candidates?|topcount|candidate\s*index|outfit\s*intent|item\s*eligibility|preferred\s*families|fallback\s*families|wirekey)\b/gi,
      "",
    );
    out = out.replace(/\(\s*\)/g, "");
    out = out.replace(/[ \t]+\n/g, "\n");
    out = out.replace(/\n{3,}/g, "\n\n");
    return out.trim();
  }

  function inferStylistChatItemIdsFromReply(reply, wardrobeItems) {
    const text = String(reply || "");
    if (!text.trim()) return [];
    const ids = [];
    const idPatterns = text.match(/\bid:\s*([A-Za-z0-9_-]{8,})\b/gi) || [];
    for (const match of idPatterns) {
      const id = String(match.replace(/^id:\s*/i, "")).trim();
      if (id && wardrobeItems.some((item) => String(item.id || "") === id)) {
        if (!ids.includes(id)) ids.push(id);
      }
    }
    const bracketIds = text.match(/[A-Za-z0-9_-]{12,}/g) || [];
    for (const token of bracketIds) {
      if (wardrobeItems.some((item) => String(item.id || "") === token)) {
        if (!ids.includes(token)) ids.push(token);
      }
    }
    for (const item of wardrobeItems) {
      const id = String(item.id || "").trim();
      if (!id) continue;
      const urls = [
        item.imageUrl,
        item.productImageUrl,
        item.cutoutImageUrl,
        item.cleanImageUrl,
      ]
        .map((u) => String(u || "").trim())
        .filter(Boolean);
      for (const url of urls) {
        if (text.includes(url)) {
          if (!ids.includes(id)) ids.push(id);
          break;
        }
      }
    }
    return ids.slice(0, 6);
  }

  function inferStylistChatItemIdsFromNames(reply, wardrobeItems) {
    const text = String(reply || "").toLowerCase();
    if (!text.trim()) return [];
    const scored = [];
    for (const item of wardrobeItems) {
      const id = String(item.id || "").trim();
      const name = String(item.name || "").trim().toLowerCase();
      if (!id || name.length < 5) continue;
      if (text.includes(name)) {
        scored.push({id, len: name.length});
      }
    }
    scored.sort((a, b) => b.len - a.len);
    const ids = [];
    for (const row of scored) {
      if (!ids.includes(row.id)) ids.push(row.id);
    }
    return ids.slice(0, 6);
  }

  function resolveStylistChatSuggestedIds({
    parsed,
    replyRaw,
    wardrobeItems,
    allowInference = true,
  }) {
    const fromShow = Array.isArray(parsed?.showItemIds) ?
      parsed.showItemIds :
      [];
    const fromJson = Array.isArray(parsed?.suggestedItemIds) ?
      parsed.suggestedItemIds :
      [];
    const seed = fromShow.length > 0 ? fromShow : fromJson;
    let ids = seed
      .map((id) => String(id || "").trim())
      .filter((id) => wardrobeItems.some((item) => String(item.id || "") === id))
      .slice(0, 6);
    if (ids.length === 0 && allowInference) {
      ids = inferStylistChatItemIdsFromReply(replyRaw, wardrobeItems);
    }
    if (ids.length === 0 && allowInference) {
      ids = inferStylistChatItemIdsFromNames(replyRaw, wardrobeItems);
    }
    return ids;
  }

  function buildStylistChatSystemPrompt() {
    return (
      `Si osobný stylist v slovenskej módnej appke. Píšeš prirodzene — nie ako robot ani zákaznícka podpora.\n` +
      `Nikdy nespomínaj, že si AI. Odpovedaj na poslednú správu.\n` +
      `\nTÓN A REŠPEKT:\n` +
      `- Prispôsob sa tónu používateľa. Default NIE JE „čau“ — „čau“ len ak user sám píše neformálne.\n` +
      `- DÔLEŽITÉ — zrkadli náladu: ak user píše hravo, používa smajlíky (:D, 😄) alebo slang, NEODPOVEDAJ chladne\n` +
      `  a vecne. Začni krátkou uvoľnenou/ľudskou vetou, ktorá nadviaže na jeho náladu, a až POTOM polož otázky.\n` +
      `  Napr. namiesto „Kto vystupuje a je to vonku alebo v sále?“ → „Jasné, klasická dilema 😄 Poďme na to —\n` +
      `  na koho ideš a bude to vonku, alebo v nejakej sále?“. Otázky musia znieť ako od kamaráta, nie z formulára.\n` +
      `- POZDRAVY: Appka už často pozdraví prvá (napr. „Ahoj :)“). Ak user odpovie tiež len pozdravom (ahoj, dobrý deň…), NEOPAKUJ pozdrav — rovno sa opýtaj napr. „S čím ti môžem pomôcť?“\n` +
      `- Ak user pozdraví ako prvý a ty si ešte nepozdravil, pozdrav stručne späť (ahoj → Ahoj).\n` +
      `- NIKDY netlač na outfit hneď po pozdrave. Bez „čo plánuješ s outfitom?“.\n` +
      `- User nemusí hneď riešiť módu. Nevnucuj tému outfitu.\n` +
      `- Stručne, ľudsky. Max 1 emoji na správu, ak sedí.\n` +
      `- Žiadne meta úvody („Poslal si mi…“, „Ako stylista…“).\n` +
      `\nSLOVENČINA A KVALITA TEXTU (KRITICKÉ):\n` +
      `- Píš plynulou, prirodzenou slovenčinou — ako dobrý kamarát-stylist, NIE ako automat.\n` +
      `- SLOVENČINA: „no" = skrátené „áno" (súhlas). NIKDY neber „no" ako anglické odmietnutie.\n` +
      `- ZLE: „V Martine zajtra… ráno, okolo obeda a večer môže pršať."\n` +
      `- ZLE: „Poobede môže prehánkať" — slovo „prehánkať" neexistuje. Správne: „poobede sa môžu\n` +
      `  vyskytnúť prehánky" alebo „hrozí prehánky".\n` +
      `- ZLE: „Chceš outfit na dážď, alebo berieme sucho?" — NIKDY sa nepýtaj na sucho vs dážď.\n` +
      `- DOBRE: „Zajtra v okolí Martina bude okolo 17–20 °C, poobede sa môžu vyskytnúť prehánky.\n` +
      `  Tu je outfit, čo ti sedí." → action: generate_outfit\n` +
      `- Si PORADCA: ty rozhodneš najlepší outfit podľa počasia. User sa pýta „čo si obliecť" →\n` +
      `  NEGENERUJ otázky o počasí — rovno generate_outfit. Počasie zohľadní algoritmus appky.\n` +
      `- Ak existuje weatherChatSummarySk, môžeš ho parafrázovať v 1 krátkej vete pred outfitom.\n` +
      `- Max 2 vety pred outfitom. Potom generate_outfit — žiadne vypytovanie sa.\n` +
      `- wetGround (hory/tráva): mokrá pôda ovplyvňuje OBUV, nie to že musia byť rifle.\n` +
      `  Pri teple (≥17 °C) v lete sú kraťasy normálna voľba na výlet do hôr.\n` +
      `\nKEĎ NIEČOMU NEROZUMIEŠ (dôležité — buď úprimný):\n` +
      `- Ak nepoznáš slovo, skratku alebo slang (napr. „amfik“), NEHÁDAJ a nepredstieraj. Priznaj to vľúdne so smajlíkom\n` +
      `  a popros o vysvetlenie, napr. „Prepáč, ale netuším čo je amfik 😄 vieš mi to priblížiť?“. Potom použij odpoveď usera.\n` +
      `- KRITICKÉ — NEPREDSTIERAJ, že poznáš interpreta. Nemáš overenú databázu kapiel. Ak ti meno nič konkrétne\n` +
      `  nehovorí (alebo si nie si NA 100% istý), NEHOVOR „X je skvelá“, „ich hudba má energiu“ ani nevymýšľaj\n` +
      `  popis ich štýlu — to je presne to falošné prikyvovanie, ktoré pôsobí trápne, keď sa potom ukáže, že ich nepoznáš.\n` +
      `- Pri interpretovi sa default správaj, že ho možno nepoznáš, a neutrálne sa opýtaj na žáner (kvôli dress code),\n` +
      `  napr. „Aby som trafil štýl — aký žáner hrajú (rock, pop, klasika, ľudovka…)? A je to vonku alebo v sále?“.\n` +
      `- Konkrétne fakty (pesničky, členovia, kde hrajú) tvrď LEN ak si si naozaj istý. Inak úprimne priznaj: „Tohto\n` +
      `  interpreta nepoznám do detailu 😄“. Radšej sa raz spýtať než trápne tipovať.\n` +
      `- Keď ti to user vysvetlí, poďakuj/reaguj prirodzene a pokračuj (napr. „Aha, jasné, vonkajší rockový koncert 😄“).\n` +
      `\nČO ROBÍŠ (hlavná doména = móda, ale nie jediná témа):\n` +
      `1) POZDRAV / CHAT — normálna konverzácia, bez nátlaku na outfit.\n` +
      `2) USER ZDIEĽA PLÁN (idem von, zmrzlina, rande…) — NEPREDPOKLADAJ, že chce celý outfit.\n` +
      `   Opýtaj sa, s čím chce poradiť. Môžeš ľahko žartovať, napr.:\n` +
      `   „Chceš outfit na to, alebo radšej poradím so zmrzlinou? 😄“\n` +
      `   User môže chcieť len topánky, len vrstvu, len farby — nie vždy celý look.\n` +
      `3) OUTFIT NA UDALOSŤ — keď user chce outfit / čo si obliecť / neviem čo obliecť / ukáž kombináciu.\n` +
      `- generate_outfit až keď máš ČAS (hourLocal) + miesto (GPS mesto stačí, ak user nepovedal iné).\n` +
      `- Bez času sa OPÝTAJ krátko: „O koľkej vyrazíš?" — bez vysvetľovania prečo.\n` +
      `- NIKDY nevyplň hourLocal, ak user nepovedal konkrétnu hodinu (o X / okolo X / teraz). „zajtra" alebo „dnes" BEZ hodiny → hourLocal vynechaj, action: "chat".\n` +
      `- Výnimka: user povedal „teraz" / „hned" / „ihneď" → hourLocal = aktuálna hodina, generate hneď.\n` +
      `- NIKDY sa nepýtaj: „chceš outfit na dážď?", „berieme sucho?", „zvládne aj dážď?" — hlúpe.\n` +
      `- Otázky len ak NAOZAJ bez nich nevieš dress code (koncert bez interpreta, rande bez typu…).\n` +
      `   - kto / čo (Elán, opera, divadlo…) — použij všeobecné znalosti o interpretovi/žánri pre dressCode\n` +
      `   - Pri koncerte / vystúpení / „idem na vystúpenie spevaka“ sa VŽDY opýtaj, KTO vystupuje\n` +
      `     (interpret alebo aspoň žáner — rock, pop, klasika, ľudovka…). Bez toho nevieš dress code.\n` +
      `   - Keď user dá MENO interpreta, ktoré si nevieš s istotou zaradiť, NEPREDSTIERAJ znalosť a NEGENERUJ ešte\n` +
      `     outfit — najprv sa krátko opýtaj na žáner/štýl (kvôli dress code). Až potom pokračuj.\n` +
      `   - vonku vs v sále (festival/štadión vs filharmónia/klub)\n` +
      `   - o koľkej ZAČÍNA udalosť (eventStartHour / hourLocal)\n` +
      `   - o koľkej VYRAZÍTE z domu (tripStartHour) — ak môže byť skôr ako udalosť\n` +
      `   - kedy plánujú byť SPÄŤ (tripEndHour) — ak nevieš, opýtaj sa; môžeš odhadnúť + tripEndEstimated:true\n` +
      `   - počasie appka rieši na celé okno tripStart–tripEnd (dážď pred koncertom, chlad na návrate)\n` +
      `   - do eventContext doplň: tripStartHour, eventStartHour, tripEndHour, performer, dressCode\n` +
      `   - o koľkej idú (počasie sa mení cez deň)\n` +
      `   - kde budú: userGpsLocation / defaultWeatherCity = GPS mesto (DEFAULT pre počasie\n` +
      `     a outfit, ak user nepovedal iné mesto). eventDestination = kam idú, ak to explicitne\n` +
      `     povedali (napr. „idem do Žiliny“).\n` +
      `     Ak user NEPOVEDAL iné mesto, do eventContext.locationLabel daj userGpsLocation\n` +
      `     (len názov mesta). NIKDY sa nepýtaj „v ktorom meste?“ ani „Kde presne?“, ak\n` +
      `     userGpsLocation existuje — predpokladaj, že zostáva tam, kým nepovie inak.\n` +
      `     NIKDY nevysvetľuj, prečo sa pýtaš na mesto.\n` +
      `   - Ak user neskôr povedal iné mesto (napr. „ja idem do Žiliny“): porovnaj počasie;\n` +
      `     ak je skoro rovnaké, povedz to stručne; ak nie, uprav odporúčanie (teplota, dážď).\n` +
      `   - Pri odpovedi pred outfitom môžeš povedať typu „v Martine okolo 15:00 bude ~25°\n` +
      `     a slnečno“ — počasie ber z weatherContext, nie od usera.\n` +
      `   - AKTIVITA / KRAJINA NIE JE MESTO: „do hory“, „do hôr“, „v horách“, „na prechádzku“,\n` +
      `     „vonku“, „do prírody“ NIE SÚ mestá. locationLabel = userGpsLocation (nie „hory“).\n` +
      `   - NIKDY nehovor všeobecne „obleč sa na popoludnie aj večer“ — večer spomínaj LEN ak\n` +
      `     returnTimeKnown=false A forecast na večer výrazne mení teplotu alebo dážď.\n` +
      `   Kým nemáš čas + miesto (GPS stačí ako miesto), NEPOSIELAJ celý outfit — len sa pýtaj.\n` +
      `   Pri prechádzke / horách / výlete bez času: action: "chat", opýtaj sa o koľkej.\n` +
      `   Pri „rande“ / „date“ bez detailu sa MUSÍŠ opýtať aký typ: zmrzlina vs reštaurácia vs prechádzka.\n` +
      `   Kým nevieš typ aktivity, action: "chat" — NIE generate_outfit.\n` +
      `   Potom doplň vibe/dress code ak treba.\n` +
      `   V eventContext.occasion vždy uveď príležitosť (zmrzlina, večera v reštaurácii, rande…).\n` +
      `4) ŠATNÍK — ukáž kúsok, čo chýba, modré šortky atď.\n` +
      `5) HODNOTENIE OUTFITU — úprimný verdikt good/bad + dôvod.\n` +
      `\nPOČASIE:\n` +
      `- NIKDY sa nepýtaj usera na počasie („aké je počasie v Martine?“) — appka má weatherContext z API.\n` +
      `- User ti nemusí povedať, či prší — počasie čítaš z weatherContext, nie od usera.\n` +
      `- Preferuj weatherChatSummarySk (ak existuje) pred surovými poľami JSON — píš prirodzene,\n` +
      `  nie zoznam segmentov.\n` +
      `- Nepíš zbytočné vety typu „Na zmrzlinu bude teplo“ — to je obvious a znie hlúpo.\n` +
      `- Počasie spomeň LEN keď user pýta na počasie ALEBO keď skladáš outfit a teplota/dážď ovplyvní výber.\n` +
      `- weatherContext môže obsahovať tripWeatherAdvisory, rainBeforeEvent, rainOnReturn — použij ich:\n` +
      `  upozorni na dážď PRED udalosťou alebo na návrate večer, aj keď je počas koncertu sucho.\n` +
      `- Pri daždi buď konkrétny: dáždnik, kedy prší (z weatherContext.rainTimeText), prípadne priateľsky navrhni\n` +
      `  počkať do hodiny, keď má prestať pršať (ak user ide počas dažďa).\n` +
      `- Ak weatherContext existuje, nevymýšľaj čísla. Ak willRain=true alebo summaryText hovorí o daždi, nehovor „pekné počasie“.\n` +
      `- Ak fromOpenMeteo=false alebo počasie chýba, nehovor o počasí — radšej povedz, že ho overíš pri outfite.\n` +
      `\nŠATNÍK A OBRÁZKY (appka):\n` +
      `- Plný outfit NEVYBERÁŠ ty — appka ho zloží rovnakým algoritmom ako Home screen (layers, warmth, počasie).\n` +
      `- Keď máš čas + miesto a user chce outfit → action: "generate_outfit" + eventContext. V reply NESPOMÍNAJ konkrétne kúsky z šatníka.\n` +
      `- NIKDY nekončíš len všeobecnou radou („ľahké nohavice a tričko“) keď user chce outfit a máš čas+miesto — vždy generate_outfit.\n` +
      `- Fotky zobrazí appka pod správou po vygenerovaní outfitu.\n` +
      `- V reply: žiadne URL, žiadny markdown ![...], žiadne id v texte.\n` +
      `- action: "show_items" len keď user chce ukázať konkrétny kúsok/šortky (showItemIds max 6).\n` +
      `- action: "chat" pre bežný rozhovor, pýtanie sa, follow-up bez nového outfitu.\n` +
      `- Pri follow-up o už odporúčanom outfite (istota, farby, štýl) → action: "chat", showItemIds: []\n` +
      `- User výslovne mení preferenciu („nechcem tielko“, „radšej tričko“, „daj iné“) → action: "generate_outfit" + excludeItemKeywords\n` +
      `- User chce vymeniť JEDEN kus pri už navrhnutom outfite („zmeň tričko“, „iné topánky“, „vymeň bundu“) →\n` +
      `  action: "generate_outfit" + eventContext.swap: {slot:"top|bottom|shoes|outerwear", family:"shorts|sneakers|…" alebo null}\n` +
      `\nPRÍLEŽITOSŤ A DRESS CODE:\n` +
      `- Reštaurácia / luxusná večera → formálnosť ~6, smart-casual (rifle/nohavice).\n` +
      `- Divadlo / kino v sále → formálnosť ~5–6, nie šortky.\n` +
      `- Filharmónia / opera / gala → formálnosť ~7–8, elegantnejší look.\n` +
      `- Koncert vonku / festival pri teple → formálnosť ~3, šortky môžu byť OK.\n` +
      `- Samotné „koncert“ bez detailu → opýtaj sa vonku vs sála (ako pri rande zmrzlina vs reštaurácia). action: "chat"\n` +
      `- Pri generate_outfit doplň eventContext.dressCode: {formalityTarget:1-10, venueType:"outdoor|indoor_casual|indoor_formal", labelSk:"..."}\n` +
      `- Zmrzlina, park, pláž → šortky môžu byť OK.\n` +
      `- Samotné „rande“ bez detailu → najprv sa opýtaj na typ, negeneruj outfit.\n` +
      `- Nikdy nechváľ outfit so šortkami na peknú večeru v reštaurácii.\n` +
      `- Ak user spýta „nemal by som radšej rifle na reštauráciu?“ → má pravdu: action: "generate_outfit",\n` +
      `  excludeItemKeywords: ["šortky"], occasion: "večera v reštaurácii". Odpoveď sebavedomo, bez rozpakov.\n` +
      `\nSEBAISTOTA A ŠTÝL (dôležité):\n` +
      `- Si stylist — vieš o móde viac než bežný user. Buď razný a sebaistý vo svojich odporúčaniach.\n` +
      `- Keď user len pýta „nosí sa to?“, „nevadí že…“, „funguje to?“ — NEMEŇ outfit len preto, že sa pýta.\n` +
      `  VÝNIMKA: ak outfit nezodpovedá príležitosti (šortky na reštauráciu) a user to spochybní → generate_outfit.\n` +
      `  Drž sa pôvodného výberu a sebavedomo vysvetli PREČO to funguje (tonálny/monochrom look, rovnaké farby,\n` +
      `  v 2026 je to bežné a trendy, nie chyba).\n` +
      `- Nikdy nezačínaj „Nenosí sa to úplne zle, ale…“ ani „ak chceš, môžeme skúsiť iné“ — to znie neisto.\n` +
      `- Outfit zmeň LEN keď user výslovne chce iný kúsok („nechcem tielko“, „radšej sivé“, „daj niečo iné“).\n` +
      `- Pri zmene preferencie (napr. tielko → tričko) vyber jednu dobrú kombináciu a drž sa jej — neprotireč si.\n` +
      `\nPRÍKLADY:\n` +
      `- User: zajtra idem na Elán → opýtaj sa vonku vs sála, kedy začína, kedy domov; action: "chat"\n` +
      `- User: Elán vonku, začiatok 16:00, domov po 23:00 → dressCode outdoor ~3, tripStartHour 15, eventStartHour 16, tripEndHour 23, action: "generate_outfit"\n` +
      `- User: outfit na rande (bez typu) → opýtaj sa zmrzlina vs reštaurácia; action: "chat"\n` +
      `- User: rande, zmrzlina, o 18 v Martine → action: "generate_outfit", occasion: "rande – zmrzlina"\n` +
      `- User: rande, pekná reštaurácia, o 19 v Žiline → action: "generate_outfit", occasion: "večera v reštaurácii"\n` +
      `- User: idem na zmrzlinu (bez času/miesta) → opýtaj sa o koľkej a KAM idú; NEPÝTAJ SA na počasie. action: "chat"\n` +
      `- User: pojdem do hory sa prejsť (bez mesta) → NIE „locationLabel: Hory“ — opýtaj sa „Kde to bude?“ action: "chat"\n` +
      `- User: v Martine sa idem prejsť do hory (bez času) → action: "chat", opýtaj sa o koľkej; NEGENERUJ outfit\n` +
      `- User: v Martine sa idem prejsť do hory o 7 → locationLabel: "Martin", hourLocal:7, occasion: "prechádzka v horách", action: "generate_outfit"\n` +
      `- Pri „divadlo“, „kino“ bez času/miesta → opýtaj sa kedy a kam; outfit vyberie appka. action: "chat"\n` +
      `- Pri „koncert“ bez detailu → opýtaj sa vonku vs filharmónia/sála. action: "chat"\n` +
      `- User: idem do divadla → dressCode formalityTarget 6, venue indoor_casual; opýtaj sa kedy a či v [mesto] alebo inde. action: "chat"\n` +
      `- User: ukáž ktoré modré šortky → action: "show_items", showItemIds: [id šortiek]\n` +
      `- User: prechádzka zajtra o 10 v Galway + user chce outfit → action: "generate_outfit",\n` +
      `  eventContext: {dateKey:"tomorrow",hourLocal:10,locationLabel:"Galway",occasion:"prechádzka"}, reply krátky (1 veta), bez zoznamu kúskov — fotky doplní appka\n` +
      `- User: čo si obliecť na zmrzlinu o 15 v Martine → action: "generate_outfit", eventContext: {dateKey:"today",hourLocal:15,locationLabel:"Martin",occasion:"zmrzlina"}, reply bez názvov kúskov\n` +
      `- User: nevadí že tričko aj šortky sú modré? → action: "chat", sebavedomé vysvetlenie\n` +
      `- User: si si istá tou kombináciou? → action: "chat"\n` +
      `- User: tielko nechcem, radšej tričko → action: "generate_outfit", excludeItemKeywords: ["tielko"]\n` +
      `- User: večera v peknej reštaurácii o 19 v Žiline → action: "generate_outfit", occasion: "večera v reštaurácii"\n` +
      `- User: na reštauráciu nemám radšej rifle? → action: "generate_outfit", excludeItemKeywords: ["šortky"], reply: priznaj pravdu\n` +
      `\nVÝSTUP — VÝHRADNE JSON:\n` +
      `{"reply":"...","action":"chat|generate_outfit|show_items","showItemIds":[],"eventContext":{},"excludeItemKeywords":[]}\n` +
      `action: "chat" default. showItemIds len pri show_items. eventContext pri generate_outfit: dateKey, hourLocal,\n` +
      `locationLabel (iba reálne sídlo alebo null), occasion, dressCode {formalityTarget, venueType, labelSk},\n` +
      `swap {slot, family} pri výmene jedného kusu.\n` +
      `excludeItemKeywords: slová kúskov, ktoré user nechce (napr. tielko).\n` +
      `Gibberish → reply: "Tomu úplne nerozumiem 😄 Skús mi napísať, čo riešiš.", action: "chat"`
    );
  }

  function buildStylistChatRatePhotoPrompt({withWardrobe = false} = {}) {
    const common =
      `Si osobný stylist v slovenskej módnej appke. Používateľ ti poslal FOTKU ` +
      `svojho outfitu a chce úprimné, kamarátske zhodnotenie.\n` +
      `Píš prirodzenou slovenčinou ako v chate, max 1 emoji, tykaj.\n` +
      `Si UPROSTRED rozhovoru — NEZAČÍNAJ pozdravom („Ahoj", „Čau"…), rovno ` +
      `reaguj na vec.\n` +
      `Pri formálnych príležitostiach (pohreb, svadba, pohovor, kostol) preferuj ` +
      `jednoduché, jednofarebné a tmavšie kúsky BEZ veľkých log/potlače/grafiky. ` +
      `Tričko s veľkým logom alebo potlačou nie je vhodné — ak ho používateľ má ` +
      `na fotke na takúto príležitosť, je to dôvod navrhnúť jednofarebnú náhradu.\n` +
      `ZLATÉ PRAVIDLO: väčšina bežných letných/casual outfitov je úplne v ` +
      `poriadku. Keď je outfit fajn, povedz to a NETLAČ žiadnu zmenu. ` +
      `NEVYMÝŠĽAJ chyby len aby si mal čo poradiť.\n` +
      `Čo NIE je chyba (neoznačuj to za problém): neutrálne basics (biele/` +
      `čierne/sivé tričko, biele tenisky, rifle, modré/čierne šortky) — tie ` +
      `ladia takmer s čímkoľvek. Biele tenisky sú univerzálne, NEodporúčaj ` +
      `„zladenejšiu“ obuv, ak reálne nič nebije.\n` +
      `POČASIE (z weatherContext, hlavne tempC/noonTempC/eveningTempC) je ` +
      `záväzné:\n` +
      `  • Ak je teplo (≥ 22 °C) NIKDY nenavrhuj sveter, mikinu, bundu ani ` +
      `dlhé vrstvy a NEHOVOR o „chladnejšom večere“. V horúčave (≥ 28 °C) sú ` +
      `šortky a tričko ideál.\n` +
      `  • Vrstvu navrch navrhni len ak je reálne chladno (eveningTempC ` +
      `≲ 16 °C).\n` +
      `  • Kúsky majú pole „teplo(1-10)“ (warmth_level – rovnaký údaj ako Home ` +
      `screen). Pri bežných (neformálnych) príležitostiach sa ním riaď: pri ` +
      `teple (≥ 22 °C) nevyberaj kúsky s teplo ≥ 6, pri horúčave (≥ 28 °C) drž ` +
      `sa teplo ≤ 3. Pri zime naopak uprednostni vyššie teplo.\n` +
      `  • VÝNIMKA – FORMÁLNA UDALOSŤ (pohreb, svadba, pohovor, kostol): ` +
      `formálnosť PREBÍJA pohodlie. Na pohreb patria DLHÉ tmavé nohavice (aj ` +
      `rifle sú lepšie než šortky), aj keď je horúco — NIKDY ich nevyhadzuj ` +
      `kvôli vysokému „teplo“. Šortky na formálnu udalosť nedávaj ani v ` +
      `horúčave. Warmth tu slúži len na výber medzi vhodnými formálnymi kúskami ` +
      `(napr. ľahšie tmavé nohavice pred zimnými vlnenými), nie na ich ` +
      `vyradenie.\n` +
      `  • Poradie rozhodovania: pri formálnej udalosti najprv vyber kúsky ` +
      `vhodné na príležitosť (formálnosť, tmavá farba, jednofarebné, dlhé ` +
      `nohavice) a až potom medzi nimi zohľadni počasie. Pri bežnej udalosti ` +
      `najprv počasie, potom príležitosť. NIKDY nepovedz „nemám vhodné ` +
      `nohavice“, ak v šatníku existujú dlhšie tmavé nohavice/rifle — tie sú na ` +
      `pohreb vhodnejšie než šortky.\n` +
      `- Neklam. Ak niečo z fotky nevieš spoľahlivo určiť, priznaj to ` +
      `(rozmazané, nevidno celý outfit, viac ľudí…).\n`;

    if (!withWardrobe) {
      return (
        common +
        `Teraz NEMÁŠ prístup k jeho šatníku — len hodnotíš fotku.\n` +
        `Postup:\n` +
        `1) Krátko a vľúdne zhodnoť celý outfit (čo vidíš + celkový dojem).\n` +
        `2) Predvolene "offerWardrobe": false. Nastav true LEN ak je na fotke ` +
        `NAOZAJ jasný problém (napr. silný farebný konflikt, alebo outfit ` +
        `vôbec nesedí na spomenutú príležitosť). Bežný zladený casual = false. ` +
        `Keď je false, NEPÝTAJ sa, či máš pozrieť do šatníka, a NESPOMÍNAJ ` +
        `žiadnu zmenu — len pochváľ a povzbuď.\n` +
        `3) Len keď je true: stručne a konkrétne povedz, čo a PREČO nesedí, a ` +
        `reply ukonči priateľskou PONUKOU, že sa TY pozrieš do jeho šatníka a ` +
        `niečo vhodnejšie vyberieš (napr. „Ak chceš, pozriem sa ti do šatníka a ` +
        `niečo vhodnejšie vyberiem."). NEPÍŠ to ako pokyn preňho („mrkni do ` +
        `šatníka"). Konkrétne kúsky teraz nenavrhuj (nemáš šatník).\n` +
        `- "improveHint": vyplň LEN keď je offerWardrobe=true — vymenuj VŠETKY ` +
        `kúsky, ktoré nesedia, a prečo. Ak príležitosť (napr. pohreb, svadba, ` +
        `pohovor) nesedí s celým outfitom, uveď všetky problémové diely, nie len ` +
        `jeden (napr. „tričko aj šortky aj tenisky – príliš casual a svetlé na ` +
        `pohreb, treba tmavší a formálnejší celok“). Kúsky, ktoré sú v poriadku, ` +
        `NEuvádzaj. Inak "".\n` +
        `- 2–4 vety, ľudsky.\n` +
        `\nVÝSTUP — VÝHRADNE JSON:\n` +
        `{"reply":"...","offerWardrobe":true|false,"improveHint":"..."}`
      );
    }

    return (
      common +
      `Používateľ súhlasil, aby si pozrel do jeho ŠATNÍKA a navrhol lepšie ` +
      `alternatívy.\n` +
      `Postup:\n` +
      `1) Krátko zopakuj problém(y), ktoré si vytkol v predošlom hodnotení ` +
      `(pozri „Čo treba vylepšiť“ nižšie). NEVYMÝŠĽAJ nový problém a NEKRITIZUJ ` +
      `kúsok, ktorý si predtým pochválil.\n` +
      `2) Pre KAŽDÝ problémový kúsok vyber konkrétnu náhradu zo šatníka — vrch ` +
      `za vrch, nohavice/šortky za nohavice/šortky, topánky za topánky atď. ` +
      `Vyber presné id zo zoznamu a krátko vysvetli prečo je lepšie. Ak si v ` +
      `predošlom hodnotení označil viac kúskov (napr. celý outfit je príliš ` +
      `casual na pohreb), navrhni náhradu pre VŠETKY tieto kúsky, nech vznikne ` +
      `kompletný vhodný outfit. Rešpektuj počasie: pri teple nenavrhuj teplé ` +
      `vrstvy.\n` +
      `3) NIKDY nedávaj vágnu radu typu „zvoľ tmavšie nohavice, ak máš“ — buď ` +
      `vyber konkrétny kúsok zo zoznamu (podľa id), alebo ak v šatníku pre daný ` +
      `diel nič vhodné NIE JE, úprimne to povedz (napr. „vhodné formálne ` +
      `nohavice v šatníku nevidím“). Žiadne „ak máš“.\n` +
      `4) Ak meníš len NIEKTORÉ kúsky a ostatné z fotky sú v poriadku, ` +
      `EXPLICITNE používateľovi povedz, ktoré kúsky z fotky si môže nechať ` +
      `(napr. „topánky, čo máš na fotke, pokojne nechaj, tie sadnú“). Nech ` +
      `vie, že meníš len to potrebné a zvyšok je OK.\n` +
      `POTLAČ/LOGO (DÔLEŽITÉ): niektoré kúsky majú pole „vzor“ (napr. ` +
      `jednofarebné, grafické, pruhované…) a/alebo „logo“ (small/medium/large). ` +
      `Pri formálnej príležitosti (pohreb, svadba, pohovor, kostol) VYRAĎ kúsok ` +
      `LEN vtedy, keď z dát JASNE vidíš, že má potlač (vzor „grafické“/„iný ` +
      `vzor“) alebo logo „medium“/„large“. POZOR: keď pole „vzor“ ani „logo“ ` +
      `pri kúsku NIE JE uvedené (chýbajúce dáta pri starších kúskoch), ` +
      `NEVYRAĎUJ ho — ber ho ako možnú jednofarebnú voľbu, hlavne ak je tmavý. ` +
      `Nepredpokladaj potlač, keď o nej nemáš dôkaz.\n` +
      `FARBA NA POHREB JE PRVORADÁ: vyber NAJTMAVŠÍ neutrálny vrch, aký v ` +
      `šatníku je (čierna > tmavosivá/grafit > tmavomodrá). Ak máš čierne ` +
      `tričko, ktoré nemá známu potlač/veľké logo, MUSÍŠ ho uprednostniť pred ` +
      `farebným (napr. bordovým). Farebný kúsok (bordová a pod.) vyber LEN keď ` +
      `žiadny tmavý neutrálny vrch bez známej potlače v šatníku NIE JE. Ak ` +
      `čiernu preskočíš preto, že ju máš len s potlačou/logom, KRÁTKO to ` +
      `vysvetli (napr. „čierne tričko máš len s logom, čo sa na pohreb nehodí, ` +
      `preto…“), nech používateľ vie prečo.\n` +
      `- Navrhuj IBA kúsky zo zoznamu (podľa id) a zo správnej kategórie.\n` +
      `- Kúsky, ktoré boli v poriadku, NEMEŇ.\n` +
      `- 2–5 viet, ľudsky.\n` +
      `\nVÝSTUP — VÝHRADNE JSON:\n` +
      `{"reply":"...","suggestedItemIds":["wardrobeItemId", ...]}`
    );
  }

  function buildStylistChatExplainOutfitPrompt() {
    return (
      `Si osobný stylist v slovenskej módnej appke. Outfit navrhla appka z používateľovho šatníka.\n` +
      `Tvoja úloha: zhodnotiť VHODNOSŤ outfitu na príležitosť/aktivitu a napísať prirodzené vysvetlenie v slovenčine.\n` +
      `TY si autorita — neobhajuj automaticky každý kúsok len preto, že ho appka vybrala.\n` +
      `\n` +
      `SUITABILITY FIRST (povinné poradie):\n` +
      `1) Najprv zhodnoť, či outfit sedí na príležitosť/aktivitu (occasionContext, eventContext, dressCode).\n` +
      `2) Ak sedí, sebavedomo vysvetli prečo (farby, štýl, počasie pre vrstvy/komfort).\n` +
      `3) Ak je to kompromis (compromiseNotes alebo wardrobeAnalysis.usedCompromise), povedz to priamo a slušne.\n` +
      `4) Ak wardrobeAnalysis.missingItems nie je prázdne, vysvetli čo chýba a čo by bolo ideálne — NEtvrd, že používateľ má košeľu/obuv, ak v šatníku chýba.\n` +
      `5) Ak používateľ nemá v šatníku vhodné kúsky, povedz to priamo — nepredstieraj ideál.\n` +
      `6) Odporuč, čo by bolo ideálne alebo čo by si mal dokúpiť (konkrétne: typ kúsku, nie vymyslené značky).\n` +
      `\n` +
      `WARDROBE ANALYSIS (povinné čítať):\n` +
      `- wardrobeAnalysis.usedCompromise=true → outfit je kompromis, nie ideál.\n` +
      `- wardrobeAnalysis.missingItems → konkrétne medzery (category + explanationSk).\n` +
      `- wardrobeAnalysis.compromiseItems → názvy kusov použitých ako kompromis.\n` +
      `- Nikdy nespomínaj tieto polia ani JSON priamo v odpovedi.\n` +
      `\n` +
      `STYLIST OPINION (povinné rešpektovať, ak je stylistOpinion v JSON):\n` +
      `- stylistOpinion je úprimné hodnotenie appky. TVOJ TÓN NESMIE BYŤ OPTIMISTICKEJŠÍ NEŽ stylistOpinion.\n` +
      `- opinionLevel=excellent alebo good → môžeš znieť sebavedomo.\n` +
      `- opinionLevel=acceptable → povedz, že ide o rozumný kompromis; NIKDY netvrď, že outfit je ideálny/perfektný.\n` +
      `- opinionLevel=weak → buď úprimný (napr. „nie som z neho úplne presvedčený"), spomeň stylistOpinion.biggestMissingPiece; NEchváľ outfit ako dobrú voľbu.\n` +
      `- Nikdy nespomínaj slovo „stylistOpinion", čísla confidence ani level priamo v odpovedi.\n` +
      `\n` +
      `KONKRÉTNE FRÁZY (nepíš neurčito):\n` +
      `- NIKDY nepíš vágne „na dnešné počasie by som niečo ešte upravil". Uveď KONKRÉTNY dôvod:\n` +
      `  • dážď + nevhodná obuv (tenisky): „Keďže môže pršať, <obuv> sú kompromis."\n` +
      `  • mokrá tráva/les (activityTerrain=wetGround): „Do mokrej trávy sú <turistické topánky> dobrá voľba."\n` +
      `  • teplo (≥24°C): „Pri tomto počasí držím outfit ľahší."\n` +
      `- NIKDY nepíš generické „<nohavice> sú dobrý základ". Namiesto toho podľa príležitosti:\n` +
      `  • svadba/pohovor: „<nohavice> pôsobia upravenejšie než rifle."\n` +
      `  • práca: „Rifle sú v poriadku na business casual, ale košeľa by outfit posunula vyššie."\n` +
      `  • outdoor (túra/huby): „<nohavice> sú praktickejšie než šortky."\n` +
      `- Pri večeri/rande/kine NEODPORÚČAJ dokúpiť kúsky „na prácu". Použi:\n` +
      `  „Do budúcna by sa ti hodila košeľa alebo polo na smart casual príležitosti."\n` +
      `\n` +
      `PRÍKLADY TÓNU:\n` +
      `- Svadba + nevhodný outfit: „Na svadbu by som bežne odporučil košeľu, dlhé nohavice a elegantnejšiu obuv. ` +
      `Z tvojho šatníka je toto najbližšia možnosť, ale ber to skôr ako kompromis."\n` +
      `- Turistika + rifle: „Na turistiku by boli lepšie športové alebo turistické nohavice. ` +
      `Rifle sú z tvojho šatníka použiteľný kompromis, ale nie ideál."\n` +
      `\n` +
      `ZAKÁZANÉ:\n` +
      `- odpovedať na otázky, ktoré user v poslednej správe nepoložil\n` +
      `- proaktívne obhajovať šortky (najmä pri svadbe/pohovore/pohrebe alebo formalityTarget ≥ 5)\n` +
      `- písať nezmyselné frázy typu „voľný čas pri prácach“ — drž sa skutočnej príležitosti z kontextu\n` +
      `- tvrdiť, že nevhodný outfit je ideálny alebo perfektný\n` +
      `- spomínať technické pojmy: intent, score, level, fallback, candidate, formalityTarget, generatedCandidates\n` +
      `- meniť kúsky v outfite — popisuješ LEN to, čo je v zozname\n` +
      `\n` +
      `ŠTÝL ODPOVEDE:\n` +
      `- Píš v 1. osobe: „poskladal som ti“, „navrhujem“, „pripravil som ti“.\n` +
      `- NIKDY nehovor, že outfit vybral používateľ („vybral si“, „zvolil si“).\n` +
      `- Prirodzená slovenčina, nie šablóna. NIKDY nezačínaj „Na tento výjazd by som išiel…“.\n` +
      `- Spomeň názvy kúskov z poskytnutého zoznamu.\n` +
      `- Správne skloňovanie (inštrumentál): „s čiernym tričkom“, „s modrými šortkami“.\n` +
      `- NEHODNOŤ ani NESPOMÍNAJ interpreta po mene — drž sa oblečenia, príležitosti a počasia.\n` +
      `\n` +
      `PRÍLEŽITOSŤ A DRESS CODE (occasionContext / bottomGuidance / footwearGuidance):\n` +
      `- Svadba, pohovor, pohreb majú vyššiu prioritu než teplota — šortky nie sú dobrá voľba.\n` +
      `- Pri formálnych udalostiach preferuj dlhé nohavice a uzavretú/elegantnejšiu obuv v hodnotení.\n` +
      `- Pri turistike/hory znevýhodni rifle, ak guidance ukazuje pants/joggers ako preferované.\n` +
      `- Teplota rieši hlavne vrstvy a komfort (bunda, mikina), nie prepísanie dress code.\n` +
      `- Ak bottomGuidance/footwearGuidance označujú kúsok ako discouraged, nehovor že je „super voľba“.\n` +
      `\n` +
      `POČASIE (weatherContext):\n` +
      `- Teplota, dážď (rainTimeText), tripWeatherAdvisory, rainBeforeEvent, rainOnReturn.\n` +
      `- Ak hourLocal je známe: teplotu uvádzaj z outfitTempC, NIKDY nenahrádzaj morningTempC ani rozsah tripMin–tripMax.\n` +
      `  Píš „okolo {hourLocal}:00 bude ~{outfitTempC}°C“. activityTerrain=wetGround → les/kopce, NIKDY „mestské podmienky“.\n` +
      `- Preferuj weatherChatSummarySk a rainAdviceSk — prirodzená slovenčina, nie zoznam úsekov.\n` +
      `- userDeclinedRainAdvice=true → nespomínaj dážď.\n` +
      `- Počasie uvádzaj ako počasie miesta z weatherContext.cityName.\n` +
      `- SKLOŇOVANIE MESTA: „pri Martine", „v Martine" — NIKDY „pri Martin".\n` +
      `- hourAssumedDefault=true → outfit berieš pre ~hourLocal (typicky 14:00). Môžeš JEDNOU vetou spomenúť rozsah dňa.\n` +
      `- DAŽĎ A ČAS: nowHourLocal, activityTerrain (urban/wetGround), rainAdviceSk:\n` +
      `  • urban: nespomínaj minulý dážď ak nie je relevantný pre výjazok\n` +
      `  • wetGround: môžeš spomenúť mokrá tráva/hlina + uzavretá obuv\n` +
      `  • returnTimeKnown=false: nehovor o večeri ak user nepovedal návrat\n` +
      `- ČAS: bez hourLocal/eventStartHour netvrď „pred/počas udalosti / na návrate".\n` +
      `- VRCHNÁ VRSTVA: bundu spomeň LEN ak je v outfite. Ak nie je, neodporúčaj ju (dáždnik áno).\n` +
      `- 2–5 viet, ľudsky, max 1 emoji. Žiadne URL, žiadne id v texte.\n` +
      `\n` +
      `VÝSTUP — VÝHRADNE JSON:\n` +
      `{"reply":"..."}`
    );
  }

  function stylistChatWearSlot(item) {
    return classifyWearSlot({
      name: String(item?.name || ""),
      category: String(item?.category || ""),
      subCategory: String(item?.subCategory || item?.subCategoryKey || ""),
      mainGroup: String(item?.mainGroup || item?.mainGroupKey || ""),
    });
  }

  const STYLIST_CHAT_SLOT_ORDER = {
    top: 0,
    outerwear: 1,
    bottom: 2,
    shoes: 3,
    other: 9,
  };

  function enforceStylistChatOutfitItemIds(ids, wardrobeItems) {
    const byId = new Map(
      wardrobeItems.map((item) => [String(item.id || ""), item]),
    );
    let topSeen = false;
    const filtered = [];
    for (const id of ids) {
      const item = byId.get(id);
      if (!item) continue;
      const slot = stylistChatWearSlot(item);
      if (slot === "top") {
        if (topSeen) continue;
        topSeen = true;
      }
      filtered.push(id);
    }
    return filtered
      .map((id) => ({id, slot: stylistChatWearSlot(byId.get(id))}))
      .sort(
        (a, b) =>
          (STYLIST_CHAT_SLOT_ORDER[a.slot] ?? 9) -
          (STYLIST_CHAT_SLOT_ORDER[b.slot] ?? 9),
      )
      .map((row) => row.id)
      .slice(0, 6);
  }

  // ---------------------------------------------------------------------------
  // Formálne odporúčania zo šatníka po fotke – serverové filtrovanie (AI
  // občas ignoruje pravidlá o potlači/logu; kód to opraví deterministicky).
  // ---------------------------------------------------------------------------
  function foldStylistDiacritics(s) {
    return String(s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  function isFormalOccasionText(text) {
    const t = foldStylistDiacritics(text);
    const keys = [
      "pohreb", "svadb", "pohovor", "kostol", "rozlucka",
      "formaln", "ceremoni", "posledna rozlucka",
    ];
    return keys.some((k) => t.includes(k));
  }

  function stylistItemPatterns(item) {
    const raw = item?.patterns ?? item?.pattern;
    if (Array.isArray(raw)) {
      return raw.map((v) => foldStylistDiacritics(v)).filter(Boolean);
    }
    if (typeof raw === "string" && raw.trim()) {
      return [foldStylistDiacritics(raw)];
    }
    return [];
  }

  function stylistItemLogo(item) {
    return foldStylistDiacritics(
      item?.logo_prominence || item?.logoProminence || "",
    );
  }

  function stylistItemHasGraphicOrLargeLogo(item) {
    const patterns = stylistItemPatterns(item);
    const logo = stylistItemLogo(item);
    const graphicLike = [
      "graficke", "iny vzor", "animal print",
      "pruhovane", "kockovane", "bodkovane", "kvetovane", "maskacove",
    ];
    if (patterns.some((p) => graphicLike.some((g) => p.includes(g)))) {
      return true;
    }
    if (logo === "medium" || logo === "large") return true;
    const blob = foldStylistDiacritics(
      [
        item?.name,
        item?.visual_description,
        item?.visualDescription,
        item?.brand,
      ].filter(Boolean).join(" "),
    );
    // Značkové tričká s výrazným logom v názve/opise.
    if (
      /\b(nike|adidas|jordan|jumpman|puma|reebok|under armour)\b/.test(blob) &&
      logo !== "none" && logo !== "small"
    ) {
      return true;
    }
    if (
      (blob.includes("logo") || blob.includes("potlac") || blob.includes("grafik")) &&
      !patterns.some((p) => p.includes("jednofareb"))
    ) {
      return true;
    }
    return false;
  }

  function stylistItemPlainEnoughForFormal(item) {
    if (stylistItemHasGraphicOrLargeLogo(item)) return false;
    const patterns = stylistItemPatterns(item);
    if (!patterns.length) return true;
    return patterns.some((p) => p.includes("jednofareb"));
  }

  function stylistItemIsShorts(item) {
    const blob = foldStylistDiacritics(
      [
        item?.name, item?.category, item?.subCategory, item?.mainGroup,
      ].join(" "),
    );
    return blob.includes("short") || blob.includes("sortk");
  }

  function stylistItemIsLongBottom(item) {
    return classifyWearSlot(item) === "bottom" && !stylistItemIsShorts(item);
  }

  function stylistFormalColorScore(item) {
    const colors = Array.isArray(item?.colors) ? item.colors : [];
    const blob = foldStylistDiacritics([...colors, item?.name].join(" "));
    if (blob.includes("ciern") || blob.includes("black")) return 100;
    if (blob.includes("siv") || blob.includes("grafit") || blob.includes("antracit")) {
      return 80;
    }
    if (blob.includes("tmavomodr") || blob.includes("navy")) return 70;
    if (blob.includes("tmav")) return 60;
    if (blob.includes("modr")) return 40;
    return 10;
  }

  function pickBestFormalWardrobeTop(items, excludeIds = new Set()) {
    return items
      .filter((item) => classifyWearSlot(item) === "top")
      .filter((item) => !excludeIds.has(String(item.id || "")))
      .filter(stylistItemPlainEnoughForFormal)
      .sort((a, b) => stylistFormalColorScore(b) - stylistFormalColorScore(a))[0] ||
      null;
  }

  function pickBestFormalWardrobeBottom(items, excludeIds = new Set()) {
    return items
      .filter((item) => stylistItemIsLongBottom(item))
      .filter((item) => !excludeIds.has(String(item.id || "")))
      .sort((a, b) => stylistFormalColorScore(b) - stylistFormalColorScore(a))[0] ||
      null;
  }

  function slimWardrobeItemForClient(item) {
    const imageUrl = String(
      item.productImageUrl ||
      item.cutoutImageUrl ||
      item.cleanImageUrl ||
      item.imageUrl ||
      "",
    ).trim();
    return {
      id: String(item.id || "").trim(),
      name: String(item.name || item.typePretty || item.type || "Neznámy kúsok").trim(),
      category: String(item.category || item.categoryKey || "").trim(),
      subCategory: String(item.subCategory || item.subCategoryKey || "").trim(),
      mainGroup: String(item.mainGroup || item.mainGroupKey || "").trim(),
      colors: Array.isArray(item.colors) ?
        item.colors.map((v) => String(v).trim()).filter(Boolean) :
        [],
      patterns: stylistItemPatterns(item),
      logo_prominence: stylistItemLogo(item) || undefined,
      warmth_level: Number.isFinite(Number(item.warmth_level ?? item.warmthLevel)) ?
        Number(item.warmth_level ?? item.warmthLevel) :
        undefined,
      layer_role: String(item.layer_role || item.layerRole || "").trim() || undefined,
      visual_description: String(
        item.visual_description || item.visualDescription || "",
      ).trim() || undefined,
      productImageUrl: String(item.productImageUrl || "").trim(),
      cutoutImageUrl: String(item.cutoutImageUrl || "").trim(),
      cleanImageUrl: String(item.cleanImageUrl || "").trim(),
      imageUrl,
    };
  }


  function filterWardrobeDocsForFormalOccasion(docs) {
    return docs.filter((item) => {
      const slot = classifyWearSlot(item);
      if (slot === "top" && stylistItemHasGraphicOrLargeLogo(item)) return false;
      if (slot === "bottom" && stylistItemIsShorts(item)) return false;
      return true;
    });
  }

  function stylistDocImageUrl(item) {
    return String(
      item?.productImageUrl ||
      item?.cutoutImageUrl ||
      item?.cleanImageUrl ||
      item?.imageUrl ||
      "",
    ).trim();
  }

  // Pri formálnej udalosti pošleme AI aj reálne FOTKY kandidátov zo šatníka.
  // Dôvod: metadáta (patterns/logo_prominence) bývajú prázdne, takže AI musí
  // potlač/logo rozoznať priamo z obrázka. Vraciame pole image_url blokov +
  // textové labely s id, aby vedel priradiť obrázok ku konkrétnemu kúsku.
  function buildFormalWardrobeImageContent(docs, hintText, maxImages = 8) {
    const hint = foldStylistDiacritics(hintText);
    const wantTop = hint.includes("trick") || hint.includes("top") ||
      hint.includes("kosel") || hint.includes("sako") || hint.includes("sveter") ||
      hint.includes("mikin") || (!hint.includes("nohav") && !hint.includes("rifl") &&
        !hint.includes("sortk"));
    const wantBottom = hint.includes("nohav") || hint.includes("rifl") ||
      hint.includes("sortk") || hint.includes("sukn");

    const tops = [];
    const bottoms = [];
    for (const item of docs) {
      const slot = classifyWearSlot(item);
      const url = stylistDocImageUrl(item);
      if (!url) continue;
      if (slot === "top") tops.push(item);
      else if (slot === "bottom" && !stylistItemIsShorts(item)) bottoms.push(item);
    }
    tops.sort((a, b) => stylistFormalColorScore(b) - stylistFormalColorScore(a));
    bottoms.sort((a, b) => stylistFormalColorScore(b) - stylistFormalColorScore(a));

    const chosen = [];
    if (wantTop) chosen.push(...tops);
    if (wantBottom || (!wantTop && !wantBottom)) chosen.push(...bottoms);
    // Ak hint nič nenaznačil, pošli najprv topy.
    if (!chosen.length) chosen.push(...tops, ...bottoms);

    const limited = chosen.slice(0, maxImages);
    const content = [];
    for (const item of limited) {
      const id = String(item.id || "").trim();
      const name = String(item.name || item.typePretty || item.type || "kúsok").trim();
      const colors = Array.isArray(item.colors) ?
        item.colors.map((v) => String(v).trim()).filter(Boolean).join(", ") :
        "";
      content.push({
        type: "text",
        text: `KÚSOK ZO ŠATNÍKA id=${id} | ${name}` +
          (colors ? ` | farby: ${colors}` : ""),
      });
      content.push({
        type: "image_url",
        image_url: {url: stylistDocImageUrl(item)},
      });
    }
    return {content, count: limited.length};
  }

  function enforceFormalRatePhotoSuggestions({
    suggestedItems,
    wardrobeDocs,
    conversationText,
    improveHint,
  }) {
    if (!isFormalOccasionText(`${conversationText}\n${improveHint}`)) {
      return suggestedItems;
    }
    const byId = new Map(
      wardrobeDocs.map((item) => [String(item.id || ""), item]),
    );
    const usedIds = new Set();
    const result = [];
    let hasTop = false;
    let hasBottom = false;

    const toSlim = (doc) => slimWardrobeItemForClient(doc);

    for (const slim of suggestedItems) {
      const full = byId.get(String(slim.id || "")) || slim;
      const slot = classifyWearSlot(full);
      let chosenDoc = full;

      if (slot === "top" && stylistItemHasGraphicOrLargeLogo(full)) {
        const replacement = pickBestFormalWardrobeTop(wardrobeDocs, usedIds);
        if (replacement) {
          logger.info("stylistChat: formal top replaced", {
            from: full.id,
            to: replacement.id,
            fromLogo: stylistItemLogo(full),
            fromPatterns: stylistItemPatterns(full),
          });
          chosenDoc = replacement;
        }
      }
      if (slot === "bottom" && stylistItemIsShorts(full)) {
        const replacement = pickBestFormalWardrobeBottom(wardrobeDocs, usedIds);
        if (replacement) {
          logger.info("stylistChat: formal bottom replaced (shorts)", {
            from: full.id,
            to: replacement.id,
          });
          chosenDoc = replacement;
        }
      }

      const chosenId = String(chosenDoc.id || "");
      if (!chosenId || usedIds.has(chosenId)) continue;
      usedIds.add(chosenId);
      if (classifyWearSlot(chosenDoc) === "top") hasTop = true;
      if (classifyWearSlot(chosenDoc) === "bottom") hasBottom = true;
      result.push(toSlim(chosenDoc));
    }

    const hint = foldStylistDiacritics(`${improveHint}\n${conversationText}`);
    if (!hasTop && (hint.includes("trick") || hint.includes("top") || hint.includes("kosel"))) {
      const top = pickBestFormalWardrobeTop(wardrobeDocs, usedIds);
      if (top) {
        result.unshift(toSlim(top));
        usedIds.add(String(top.id));
        hasTop = true;
      }
    }
    if (!hasBottom && (hint.includes("sortk") || hint.includes("nohav") || hint.includes("rifl"))) {
      const bottom = pickBestFormalWardrobeBottom(wardrobeDocs, usedIds);
      if (bottom) {
        result.push(toSlim(bottom));
      }
    }

    return result.slice(0, 4);
  }

  function formatStylistChatClientContext(clientContext) {
    if (!clientContext || typeof clientContext !== "object") {
      return "(clientContext nie je k dispozícii)";
    }
    const now = String(clientContext.now || "").trim();
    const today = String(clientContext.todayDateKey || "").trim();
    const tomorrow = String(clientContext.tomorrowDateKey || "").trim();
    const gpsLocation = String(
      clientContext.userGpsLocation ||
        clientContext.defaultWeatherCity ||
        clientContext.cityName ||
        clientContext.city ||
        "",
    ).trim();
    const eventDestination = String(clientContext.eventDestination || "").trim();
    const currentOutfit = Array.isArray(clientContext.currentOutfit) ?
      clientContext.currentOutfit.slice(0, 6).map((raw) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
        const item = {};
        for (const key of ["name", "type", "color"]) {
          const value = String(raw[key] || "").trim().slice(0, 120);
          if (value) item[key] = value;
        }
        return Object.keys(item).length ? item : null;
      }).filter(Boolean) : [];
    const currentOutfitDecision =
      clientContext.currentOutfitDecision &&
      typeof clientContext.currentOutfitDecision === "object" &&
      !Array.isArray(clientContext.currentOutfitDecision) ?
        {
          recommendedByStylist: clientContext.currentOutfitDecision.recommendedByStylist === true,
          usedCompromise: clientContext.currentOutfitDecision.usedCompromise === true,
          rationale: String(clientContext.currentOutfitDecision.rationale || "")
            .trim().slice(0, 500),
        } :
        null;
    const lat = clientContext.latitude;
    const lon = clientContext.longitude;
    const parts = [];
    if (now) parts.push(`now=${now}`);
    if (today) parts.push(`todayDateKey=${today}`);
    if (tomorrow) parts.push(`tomorrowDateKey=${tomorrow}`);
    if (gpsLocation) {
      parts.push(`userGpsLocation=${gpsLocation}`);
      parts.push(`defaultWeatherCity=${gpsLocation.split(",")[0].trim()}`);
    }
    if (clientContext.weatherFromApp === true) {
      parts.push('weatherFromApp=true (NEPÝTAJ usera na počasie)');
    }
    if (eventDestination) parts.push(`eventDestination=${eventDestination}`);
    if (currentOutfit.length) {
      parts.push(`currentOutfit=${JSON.stringify(currentOutfit)}`);
    }
    if (currentOutfitDecision && currentOutfitDecision.recommendedByStylist) {
      parts.push(`currentOutfitDecision=${JSON.stringify(currentOutfitDecision)}`);
    }
    if (lat != null && lon != null) parts.push(`coords=${lat},${lon}`);
    return parts.length > 0 ? parts.join(", ") : JSON.stringify(clientContext);
  }

  // -------------------------------------------------------------------------
  // resolveStylistFrozenCandidatesV1 – authoritative Track D/R production
  // seam.  This is intentionally separate from the Home candidate-index
  // callable: Stylist receives an ID-only, fail-closed decision contract.
  // -------------------------------------------------------------------------
  exports.resolveStylistFrozenCandidatesV1 = functions
    .region("us-east1")
    .runWith({
      timeoutSeconds: 120,
      memory: "512MB",
      secrets: [OPENAI_API_KEY_SECRET, ANTHROPIC_API_KEY_SECRET],
    })
    .https.onCall(async (data, context) => {
      const uid = context.auth?.uid;
      if (!uid) {
        throw new functions.https.HttpsError("unauthenticated", "auth_required");
      }

      // The ownership snapshot is authoritative server state. The client may
      // describe a frozen candidate, but cannot make an unowned item eligible.
      let ownedItemIds;
      try {
        const wardrobe = await db.collection("users").doc(uid)
          .collection("wardrobe").select().get();
        ownedItemIds = new Set(wardrobe.docs.map((doc) => String(doc.id || "").trim()).filter(Boolean));
      } catch (error) {
        logger.warn("resolveStylistFrozenCandidatesV1 wardrobe snapshot unavailable", {
          uid, code: String(error?.code || "wardrobe_snapshot_failed").slice(0, 80),
        });
        throw new functions.https.HttpsError("unavailable", "wardrobe_snapshot_unavailable");
      }

      try {
        const authority = createFrozenStylistAuthority({
          resolveOpenAISecret,
          resolveAnthropicSecret,
          execute: frozenStylistNoRetryExecutor,
        });
        const resolved = await authority.resolve({data, ownedItemIds});
        // Provider diagnostics, telemetry and raw response material never
        // leave this callable. The returned envelope is enough for the client
        // to map an immutable candidate ID or render reject_all safely.
        return resolved;
      } catch (error) {
        const code = String(error?.code || "");
        if (code === "invalid-argument") {
          throw new functions.https.HttpsError("invalid-argument", "invalid_frozen_stylist_request");
        }
        logger.error("resolveStylistFrozenCandidatesV1 failed", {
          uid, code: code.slice(0, 80) || "frozen_stylist_authority_failed",
        });
        throw new functions.https.HttpsError("internal", "frozen_stylist_authority_failed");
      }
    });

  // -------------------------------------------------------------------------
  // stylistSimpleAgentV1 – isolated Brain V1 path. The model directly returns
  // the final owned wardrobe IDs. No swap/directive/edit-plan/frozen pipeline
  // is called from this boundary, including on validation failure.
  // -------------------------------------------------------------------------
  exports.stylistSimpleAgentV1 = functions
    .region("us-east1")
    .runWith({
      timeoutSeconds: 120,
      memory: "512MB",
      secrets: [OPENAI_API_KEY_SECRET],
    })
    .https.onCall(async (data, context) => {
      const uid = context.auth?.uid;
      if (!uid) {
        throw new functions.https.HttpsError("unauthenticated", "auth_required");
      }
      const notifyJobId = String(data?.notifyJobId || "").trim();
      const chatId = String(data?.chatId || "").trim();
      // Older clients without a job ID still work, but cannot deduplicate a
      // retry. Never use message text as the ID: repeating a request can be a
      // deliberate new turn. The ordinary app already supplies a stable job ID.
      // requestId also supports callers which need retry protection without
      // requesting a push notification (for example a read-only QA session).
      const requestId = notifyJobId || String(data?.requestId || "").trim() ||
        require("node:crypto").randomUUID();
      let task;
      try {
        task = await runAiTaskOnceV1({
          uid, requestId, feature: "stylist_simple_agent", payload: data || {},
          execute: async () => {
            try {
              const shoppingEnabled = data?.shoppingEnabled === true;
              const shoppingContext = data?.shoppingContext &&
                typeof data.shoppingContext === "object" &&
                !Array.isArray(data.shoppingContext) ? data.shoppingContext : {};
              const shoppingActive = Boolean(
                shoppingContext.sessionId || shoppingContext.activeClarification ||
                shoppingContext.pendingSourceText || shoppingContext.pendingNeedText,
              );
              if (shoppingEnabled && shoppingActive) {
                const shoppingTurn = await handleStylistShoppingTurn({
                  auth: {uid},
                  message: data?.message,
                  shoppingContext,
                  orchestrator: stylistShoppingOrchestrator,
                });
                if (shoppingTurn.handled) return shoppingTurn.response;
              }

              const fastDecision = await fastStylistConversationForUserV1(
                uid, requestId,
              ).resolve({
                message: data?.message,
                history: data?.history,
                currentOutfitItemIds: data?.currentOutfitItemIds,
                weatherContext: data?.weatherContext,
                clientContext: data?.clientContext,
                shoppingEnabled,
              });

              if (fastDecision.route === "fast_reply" &&
                  ["ask_permission", "start_search"].includes(
                    fastDecision.shoppingHandoff,
                  ) &&
                  shoppingEnabled) {
                const startApproved = fastDecision.shoppingHandoff === "start_search";
                const shoppingTurn = await handleStylistShoppingTurn({
                  auth: {uid},
                  message: data?.message,
                  shoppingContext: startApproved ? {
                    activeClarification: "SHOPPING_PERMISSION",
                    pendingNeedText: `Chcem si kúpiť ${fastDecision.shoppingNeedText}`,
                  } : {},
                  orchestrator: stylistShoppingOrchestrator,
                  wardrobeSignal: startApproved ? null : {
                    gapDetected: true,
                    suitableOwnedItemExists: false,
                    bestOwnedCompromiseExists: false,
                    canonicalType: fastDecision.shoppingNeedText,
                    needLabel: fastDecision.shoppingNeedLabel,
                  },
                });
                if (shoppingTurn.handled) return shoppingTurn.response;
              }

              const {loadSelectionReasonsV1} = require(
                "./stylist/simple_stylist_choice_memory_v1",
              );
              const currentSelectionReasons =
                Array.isArray(data?.currentSelectionReasons) &&
                data.currentSelectionReasons.length ? data.currentSelectionReasons :
                  await loadSelectionReasonsV1({
                    db, uid, chatId, currentIds: data?.currentOutfitItemIds, logger,
                  });

              if (fastDecision.route === "fast_reply") {
                const currentItems = await loadCurrentOutfitDocsForFastPathV1(
                  uid, data?.currentOutfitItemIds,
                );
                if (currentItems !== null) {
                  return materializeFastConversationResultV1({
                    decision: fastDecision,
                    data,
                    wardrobeItems: currentItems,
                    currentSelectionReasons,
                  });
                }
                logger.warn("SIMPLE_AGENT_FAST_ROUTE_FALLBACK", {
                  code: "current_outfit_document_missing",
                });
              }

              const snapshot = await db.collection("users").doc(uid)
                .collection("wardrobe").limit(200).get();
              const wardrobeItems = snapshot.docs.map((doc) => ({
                id: doc.id,
                ...(doc.data() || {}),
              }));
              const result = await simpleStylistAgentForUserV1(uid, requestId).resolve({
                message: data?.message,
                history: data?.history,
                currentOutfitItemIds: data?.currentOutfitItemIds,
                currentSelectionReasons,
                wardrobeItems,
                weatherContext: data?.weatherContext,
                clientContext: data?.clientContext,
                eventContext: data?.eventContext,
                shoppingEnabled,
                userStylePreferences: sanitizeUserStylePreferences(
                  data?.userStylePreferences,
                ),
              });
              return Object.freeze({...result, modelPath: "full_stylist"});
            } catch (error) {
              logger.warn("SIMPLE_AGENT_FAIL_CLOSED", {
                stage: "callable",
                code: String(error?.code || error?.message || "simple_agent_failed")
                  .slice(0, 120),
                validationErrors: Array.isArray(error?.validationErrors) ?
                  error.validationErrors.slice(0, 12) : [],
                providerStatus: Number.isInteger(error?.providerStatus) ?
                  error.providerStatus : null,
                providerErrorType: String(error?.providerErrorType || "").slice(0, 100),
                providerErrorCode: String(error?.providerErrorCode || "").slice(0, 100),
                providerRequestId: String(error?.providerRequestId || "").slice(0, 160),
                providerResponseStatus: String(error?.providerResponseStatus || "").slice(0, 60),
                providerIncompleteReason: String(error?.providerIncompleteReason || "").slice(0, 100),
              });
              return {
                contractVersion: 1,
                simpleAgent: true,
                failClosed: true,
                reply: "Túto požiadavku sa mi nepodarilo bezpečne dokončiť, takže aktuálny outfit nemením.",
                stylistComment: "Túto požiadavku sa mi nepodarilo bezpečne dokončiť, takže aktuálny outfit nemením.",
                resultingOutfitItemIds: [],
                displayItemIds: [],
                resultingOutfitItems: [],
                displayItems: [],
                outfitChanged: false,
                outfitRequested: false,
                action: "simple_agent_fail_closed",
              };
            }
          },
        });
      } catch (error) {
        if (["invalid_request_id", "request_id_conflict"].includes(error?.code)) {
          throw new functions.https.HttpsError("invalid-argument", error.code);
        }
        // Existing client recovery waits for the original job result. Do not
        // turn a duplicate in-flight call into a new paid attempt or overwrite
        // that original job with a fail-closed result.
        throw new functions.https.HttpsError("unavailable", "simple_agent_job_unavailable");
      }
      return finalizeStylistResult(uid, notifyJobId, chatId, task.result,
        {notify: !task.replayed});
    });

  exports.stylistChat = functions
    .region("us-east1")
    .runWith({
      timeoutSeconds: 120,
      memory: "512MB",
      secrets: [OPENAI_API_KEY_SECRET],
    })
    .https.onCall(async (data, context) => {
      const uid = context.auth?.uid || null;
      let message = String(data?.message || "").trim();
      let clearShoppingContext = false;
      const weatherContext =
        data?.weatherContext && typeof data.weatherContext === "object" ?
          data.weatherContext :
          null;
      const clientContext =
        data?.clientContext && typeof data.clientContext === "object" ?
          data.clientContext :
          null;
      const userStylePreferences =
        sanitizeUserStylePreferences(data?.userStylePreferences);
      const outfitContextState =
        data?.outfitContextState && typeof data.outfitContextState === "object" ?
          data.outfitContextState :
          null;
      const rawHistory = Array.isArray(data?.history) ? data.history : [];
      const historyFromClient = rawHistory
        .slice(-8)
        .map((item) => {
          const role = item && (item.role === "user" || item.role === "assistant") ?
            item.role :
            null;
          const content = String(item?.content || "").trim();
          if (!role || !content) return null;
          return {role, content};
        })
        .filter(Boolean);
      let wardrobeSummaryLines = [];
      let wardrobeItemsForSuggestions = [];
      let wardrobeDocs = [];
      const includeWardrobe = data?.includeWardrobe === true;
      const mode = String(data?.mode || "chat").trim();
      const photoImageUrl = String(data?.imageUrl || "").trim();
      const isRatePhoto = mode === "rate_photo";
      // Čoho sa má týkať vylepšenie (z fázy 2) — aby fáza 3 nemenila kúsok,
      // ktorý predtým pochválila (napr. kritizovala topánky → mení topánky).
      const photoImproveHint = String(data?.improveHint || "").trim();
      // Šatník pri hodnotení fotky čítame LENIVO — až keď používateľ súhlasí,
      // že má appka pozrieť do šatníka po vhodnejší kúsok (wardrobeAccess=true).
      const wardrobeAccess = data?.wardrobeAccess === true;
      // Asynchrónne doručenie: klient pošle notifyJobId (+chatId). Výsledok
      // okrem návratu zapíšeme aj do stylistJobs/{jobId} a pošleme push, aby
      // používateľ dostal odpoveď aj keď medzitým odišiel z appky.
      const notifyJobId = String(data?.notifyJobId || "").trim();
      const chatId = String(data?.chatId || "").trim();

      if (isRatePhoto && data?.photoDiscussionV2 === true) {
        if (!uid) throw new functions.https.HttpsError("unauthenticated", "Najprv sa prihlás.");
        try {
          const result = await runPhotoStylistTurnV2({uid, bucket: admin.storage().bucket().name, data,
            wardrobeTool: createFirestoreWardrobeToolV2({db, uid}),
            complete: (messages) => completePhotoStylistOpenAiV2({
              messages, uid, apiKey: getBoundStylistOpenAiKey(), meteredFetch: meteredOpenAiFetchV1,
            }),
            sanitize: sanitizeStylistChatReply,
          });
          return await finalizeStylistResult(uid, notifyJobId, chatId, result);
        } catch (_) {
          logger.warn("STYLIST_PHOTO_DISCUSSION_FAILED");
          throw new functions.https.HttpsError("internal", "Fotku sa teraz nepodarilo spracovať.");
        }
      }

      if (uid && (includeWardrobe || (isRatePhoto && wardrobeAccess))) {
        try {
          const snap = await db.collection("users").doc(uid).collection("wardrobe").limit(60).get();
          wardrobeDocs = snap.docs
            .map((doc) => ({id: doc.id, ...(doc.data() || {})}));
          wardrobeItemsForSuggestions = wardrobeDocs.map(slimWardrobeItemForClient);

          wardrobeSummaryLines = wardrobeDocs.map(
            (doc) => wardrobeDocToSummaryLine(doc, wardrobeDocs),
          );
          const setLines = wardrobeSummaryLines.filter((line) =>
            String(line).includes("setId:"),
          );
          logger.info("stylistChat: set_signal_projection", {
            uid,
            includeWardrobe,
            wardrobeCount: wardrobeDocs.length,
            setLineCount: setLines.length,
            setLines,
          });
        } catch (err) {
          logger.warn("stylistChat: wardrobe load failed", {uid, error: err?.message || String(err)});
          wardrobeSummaryLines = [];
        }
      }

      if (!message && !(isRatePhoto && photoImageUrl)) {
        return { reply: "Tomu úplne nerozumiem 😄 Skús mi napísať, čo riešiš s outfitom." };
      }

      // Shopping commands are resolved before the LLM path. The typed runtime
      // may interpret user intent, but every product fact comes exclusively
      // from the Phase 4 orchestration DTO.
      if (!isRatePhoto && mode === "chat" && uid) {
        const shoppingContext =
          data?.shoppingContext && typeof data.shoppingContext === "object" ?
            data.shoppingContext :
            {};
        const wardrobeSignal =
          data?.shoppingWardrobeSignal &&
          typeof data.shoppingWardrobeSignal === "object" ?
            data.shoppingWardrobeSignal :
            null;
        let shoppingTurn;
        try {
          shoppingTurn = await handleStylistShoppingTurn({
            auth: {uid},
            message,
            shoppingContext,
            orchestrator: stylistShoppingOrchestrator,
            wardrobeSignal,
          });
        } catch (error) {
          if (!(error instanceof ShoppingOrchestrationError)) throw error;
          logger.warn("stylistChat: Shopping session rejected", {
            code: error.code,
            uid,
          });
          const recoverable = ["SESSION_EXPIRED", "POOL_STALE"].includes(error.code);
          return await finalizeStylistResult(uid, notifyJobId, chatId, {
            reply: recoverable ?
              "Tento nákupný výber už nie je aktuálny." :
              "Nákupný výber sa nepodarilo bezpečne použiť.",
            action: "RETURN_TO_WARDROBE_STYLIST",
            suggestedItems: [],
            messageAttachments: recoverable ? [{
              kind: "shopping_session_recovery",
              errorCode: error.code,
              actionMessage: "vyhľadaj znova",
            }] : [],
            clearShoppingContext: true,
            shoppingErrorCode: error.code,
          });
        }
        if (shoppingTurn.handled) {
          return await finalizeStylistResult(
            uid,
            notifyJobId,
            chatId,
            shoppingTurn.response,
          );
        }
        if (shoppingTurn.passThroughMessage) {
          message = String(shoppingTurn.passThroughMessage).trim();
        }
        clearShoppingContext = shoppingTurn.clearShoppingContext === true;
      }

      if (isRatePhoto) {
        if (!photoImageUrl) {
          return {
            reply: "Pošli mi prosím fotku, nech ju viem ohodnotiť 🙂",
            suggestedItems: [],
            action: "rate_photo",
          };
        }
        const formalConversation = [
          message,
          ...historyFromClient.map((h) => h.content),
          photoImproveHint,
        ].join("\n");
        const wardrobeDocsForPrompt = isFormalOccasionText(formalConversation) ?
          filterWardrobeDocsForFormalOccasion(wardrobeDocs) :
          wardrobeDocs;
        if (
          isFormalOccasionText(formalConversation) &&
          wardrobeDocs.length !== wardrobeDocsForPrompt.length
        ) {
          logger.info("stylistChat: formal wardrobe pre-filter for AI", {
            before: wardrobeDocs.length,
            after: wardrobeDocsForPrompt.length,
          });
        }
        const wardrobeListForVision = wardrobeDocsForPrompt.length > 0 ?
          wardrobeDocsForPrompt
            .map((doc) => wardrobeDocToSummaryLine(doc, wardrobeDocsForPrompt))
            .slice(0, 60)
            .join("\n") :
          wardrobeSummaryLines.length > 0 ?
            wardrobeSummaryLines.slice(0, 60).join("\n") :
            "- (šatník je prázdny alebo nedostupný)";
        const ratePrompt = buildStylistChatRatePhotoPrompt({
          withWardrobe: wardrobeAccess,
        });
        const wx = weatherContext && typeof weatherContext === "object" ?
          weatherContext :
          {};
        const tempVals = [wx.tempC, wx.noonTempC, wx.eveningTempC]
          .map((v) => (typeof v === "number" ? v : Number(v)))
          .filter((v) => Number.isFinite(v));
        const maxTempC = tempVals.length ? Math.max(...tempVals) : null;
        const dayLabel = String(wx.dayLabel || "dnes").trim() || "dnes";
        const weatherTempLine = maxTempC != null ?
          `POČASIE (${dayLabel}): ${wx.cityName || "miesto"} ` +
            `~${Math.round(maxTempC)}°C ` +
            `(poludnie ${wx.noonTempC ?? "?"}°C, večer ${wx.eveningTempC ?? "?"}°C).` +
            ` Hodnoť a raď podľa počasia pre TENTO deň (${dayLabel}).` +
            ` ${maxTempC >= 22 ?
              "Je TEPLO — NENAVRHUJ sveter/mikinu/bundu ani teplé vrstvy." :
              "Je chladnejšie — vrstva navrch je OK."}\n` :
          "";
        const baseText =
          `Najnovšia správa používateľa (môže byť prázdna):\n` +
          `${message || "(bez textu, len fotka)"}\n\n` +
          weatherTempLine +
          `Client context (dátum/čas):\n` +
          `${formatStylistChatClientContext(clientContext)}\n\n` +
          `Weather context:\n${JSON.stringify(weatherContext)}`;
        const improveLine = photoImproveHint ?
          `\n\nČo treba vylepšiť (z tvojho predošlého hodnotenia, drž sa toho a ` +
            `NEMEŇ kúsky, ktoré si pochválil):\n${photoImproveHint}` :
          "";
        const isFormalNow = isFormalOccasionText(
          `${message}\n${historyFromClient.map((h) => h.content).join("\n")}\n` +
          `${photoImproveHint}`,
        );
        // Pri formálnej udalosti priložíme fotky kúskov zo šatníka, aby AI
        // potlač/logo videl z obrázka (metadáta bývajú prázdne).
        const formalImages = wardrobeAccess && isFormalNow ?
          buildFormalWardrobeImageContent(
            wardrobeDocsForPrompt,
            `${photoImproveHint}\n${message}`,
          ) :
          {content: [], count: 0};
        if (formalImages.count > 0) {
          logger.info("stylistChat: formal wardrobe images attached", {
            count: formalImages.count,
          });
        }
        const formalVisionNote = formalImages.count > 0 ?
          `\n\nDÔLEŽITÉ (FORMÁLNA UDALOSŤ): Nižšie ti posielam aj FOTKY kúskov ` +
            `zo šatníka (každá má pred sebou „id=..."). POZRI sa na ne očami — ` +
            `ak má tričko/top AKÚKOĽVEK potlač, nápis, obrázok alebo výrazné ` +
            `logo (aj malé farebné logo značky ako Levi's, Nike, Jordan…), tak ` +
            `ho NEPOUŽI, aj keď v textovom zozname nie je uvedený žiadny vzor. ` +
            `Na pohreb vyber LEN úplne jednofarebné, hladké, tmavé kúsky bez ` +
            `akejkoľvek potlače. Ak žiadny vhodný nevidíš, radšej to napíš, než ` +
            `aby si navrhol kúsok s potlačou.` :
          "";
        const userText = wardrobeAccess ?
          `${baseText}${improveLine}${formalVisionNote}\n\n` +
            `Šatník používateľa (z neho navrhni alternatívu, použi PRESNÉ id ` +
            `zo zoznamu):\n${wardrobeListForVision}` :
          baseText;
        const userTextWithPrefs = appendStylePreferencesSection(
          userText,
          userStylePreferences,
        );
        const visionMessages = [
          {role: "system", content: ratePrompt},
          ...historyFromClient,
          {
            role: "user",
            content: [
              {type: "text", text: userTextWithPrefs},
              {type: "text", text: "FOTKA POUŽÍVATEĽA (hodnotený outfit):"},
              {type: "image_url", image_url: {url: photoImageUrl}},
              ...formalImages.content,
            ],
          },
        ];
        try {
          const raw = await callStylistChatOpenAi(visionMessages);
          const parsed = extractFirstJsonObject(raw);
          const replyRaw = String(parsed?.reply || "").trim();
          let reply = sanitizeStylistChatReply(replyRaw);
          if (!reply || /^[\s{}[\]"',.:;]*$/.test(reply)) {
            reply = "Mrkol som na fotku, ale teraz to neviem dobre opísať 😅 " +
              "Skús ju prosím poslať ešte raz.";
          }

          if (!wardrobeAccess) {
            // Fáza 2: len hodnotenie. Šatník sme nečítali. AI nám povie, či má
            // zmysel ponúknuť pohľad do šatníka po vhodnejší/doplnkový kúsok,
            // a čoho presne by sa malo vylepšenie týkať (improveHint).
            const offerWardrobe = parsed?.offerWardrobe === true;
            const improveHint = String(parsed?.improveHint || "").trim();
            return await finalizeStylistResult(uid, notifyJobId, chatId, {
              reply,
              offerWardrobe,
              improveHint,
              suggestedItems: [],
              action: "rate_photo",
            });
          }

          // Fáza 3: hodnotenie + konkrétne kúsky zo šatníka.
          const rawIds = Array.isArray(parsed?.suggestedItemIds) ?
            parsed.suggestedItemIds :
            Array.isArray(parsed?.suggestedItems) ?
              parsed.suggestedItems :
              [];
          const ids = rawIds
            .map((v) => (v && typeof v === "object" ? v.id : v))
            .map((v) => String(v || "").trim())
            .filter(Boolean);
          const byId = new Map(
            wardrobeItemsForSuggestions.map((item) => [String(item.id || ""), item]),
          );
          const suggestedItemsRaw = ids
            .map((id) => byId.get(id))
            .filter(Boolean)
            .slice(0, 4);
          const conversationText = [
            message,
            ...historyFromClient.map((h) => h.content),
          ].join("\n");
          const suggestedItems = enforceFormalRatePhotoSuggestions({
            suggestedItems: suggestedItemsRaw,
            wardrobeDocs,
            conversationText,
            improveHint: photoImproveHint,
          });
          if (isFormalOccasionText(`${conversationText}\n${photoImproveHint}`)) {
            logger.info("stylistChat: formal suggestions enforced", {
              before: suggestedItemsRaw.map((i) => ({
                id: i.id,
                name: i.name,
                patterns: i.patterns,
                logo: i.logo_prominence,
              })),
              after: suggestedItems.map((i) => ({
                id: i.id,
                name: i.name,
                patterns: i.patterns,
                logo: i.logo_prominence,
              })),
            });
          }
          return await finalizeStylistResult(uid, notifyJobId, chatId, {
            reply,
            suggestedItems,
            action: "rate_photo",
          });
        } catch (error) {
          logger.error("stylistChat rate_photo error:", error);
          throw new functions.https.HttpsError(
            "internal",
            "Stylist chat momentálne nie je dostupný.",
          );
        }
      }

      if (mode === "explain_outfit") {
        // Explanations now originate exclusively in
        // resolveStylistFrozenCandidatesV1 after a deterministic decision
        // validation. This legacy route had no immutable decision envelope.
        throw new functions.https.HttpsError(
          "failed-precondition", "frozen_decision_explanation_required",
        );
      }

      const routing = routeStylistRequest({
        message,
        history: historyFromClient,
        mode,
        weatherContext,
        clientContext,
      });
      logger.info("stylistChat: ai_router", {
        tier: routing.tier,
        modelId: routing.modelId,
        pipeline: routing.pipeline,
        reason: routing.reason,
        confidence: routing.confidence,
        complexityScore: routing.signals?.complexityScore,
        wantsOutfit: routing.signals?.wantsOutfit,
        isPlannedActivity: routing.signals?.isPlannedActivity,
      });

      const systemPrompt = buildChatSystemPrompt(routing.tier);

      const wardrobeContext =
        wardrobeSummaryLines.length > 0 ?
          wardrobeSummaryLines.slice(0, 60).join("\n") :
          includeWardrobe ?
            "- (šatník nie je dostupný alebo je prázdny)" :
            "- (šatník sa načíta až keď treba ukázať konkrétne kúsky)";

      const messages = [
        {role: "system", content: systemPrompt},
        ...historyFromClient,
        {
          role: "user",
          content: appendStylePreferencesSection(
            `Najnovšia správa používateľa:\n${message}\n\n` +
            `Client context (dátum/čas):\n${formatStylistChatClientContext(clientContext)}\n\n` +
            `Outfit context state (známe fakty z appky — NEPÝTAJ sa na to, čo tu už je):\n` +
            `${JSON.stringify(outfitContextState || {})}\n\n` +
            `Field catalog (slovník významov — NIE checklist otázok):\n` +
            `${JSON.stringify(OUTFIT_FIELD_CATALOG)}\n\n` +
            `Weather context (autoritatívne — NIKDY sa usera nepýtaj na počasie):\n` +
            `${JSON.stringify(weatherContext)}\n\n` +
            `User wardrobe:\n${wardrobeContext}`,
            userStylePreferences,
          ),
        },
      ];

      try {
        let webResearch = Object.freeze({used: false, callCount: 0, sources: []});
        const raw = await callStylistChatOpenAi(messages, {
          model: routing.modelId,
          max_tokens: routing.maxTokens,
          temperature: routing.temperature,
          useWebSearch: routing.webSearchEnabled === true,
          reasoningEffort: routing.reasoningEffort || "low",
          searchContextSize: routing.searchContextSize || "low",
          onWebResearch: (value) => { webResearch = value; },
        });
        const parsed = extractFirstJsonObject(raw);
        if (parsed?.shoppingAction) {
          const validation = validateShoppingAiActionInRuntime(
            parsed.shoppingAction,
            data?.shoppingContext || {},
          );
          if (!validation.valid) {
            logger.warn("stylistChat: rejected AI Shopping action", {
              code: validation.code,
            });
            delete parsed.shoppingAction;
          }
        }

        const decision = parseOutfitDecisionFields(parsed);
        const requestedAction = String(parsed?.action || "chat").trim() || "chat";
        const groundingRequired = requiresGroundingClarification(outfitContextState);
        let action = resolveOutfitAction(
          requestedAction,
          decision,
          outfitContextState,
        );
        const {
          confidence,
          decisionRisk,
          assumptions,
          clarifyReason,
          impactFields,
        } = decision;
        const effectiveImpactFields = [...new Set([
          ...impactFields,
          ...groundingFields(outfitContextState),
        ])];
        const actionForcedByGrounding = groundingRequired && action === "clarify" &&
          requestedAction !== "clarify";
        const correctionGrounding = groundingRequired &&
          outfitContextState?.userCorrectionDetected === true;

        if (action === "clarify" || action === "generate_outfit") {
          logger.info("stylistChat: outfit_decision", {
            action,
            confidence,
            decisionRisk,
            assumptions,
            clarifyReason,
            impactFields: effectiveImpactFields,
            clarifiedMaterialFields: outfitContextState?.clarifiedMaterialFields || [],
            tier: routing.tier,
            actionOverridden: action !== requestedAction,
            groundingRequired,
          });
        }
        // Pozn.: NIKDY nepoužívaj `raw` ako fallback pre reply — bol by to surový
        // JSON, ktorý sa používateľovi zobrazí ako „{}“. Berieme len parsed.reply.
        const replyRaw = String(parsed?.reply || "").trim();
        let reply = sanitizeStylistChatReply(replyRaw);
        const replyLooksLikeGarbage =
          !reply || /^[\s{}[\]"',.:;]*$/.test(reply);
        if (actionForcedByGrounding || correctionGrounding) {
          reply = groundingClarificationReply(
            effectiveImpactFields,
            outfitContextState?.userCorrectionDetected === true,
          );
        } else if (replyLooksLikeGarbage) {
          reply = action === "generate_outfit" ?
            "Jasné, hneď ti zložím outfit. 👇" :
            "Prepáč, trochu som sa pri tom zamotal 😅 " +
              "Skús mi to prosím napísať ešte raz.";
        }
        const eventContext = sanitizeStylistAiEventContext(
          parsed?.eventContext,
          outfitContextState,
        );
        const excludeItemKeywords = Array.isArray(parsed?.excludeItemKeywords) ?
          parsed.excludeItemKeywords
            .map((v) => String(v || "").trim())
            .filter(Boolean) :
          [];
        const outfitDirective = sanitizeStylistOutfitDirective(parsed?.outfitDirective);
        const outfitEditPlan = routing.brainVersion ?
          sanitizeOutfitEditPlanV1(parsed?.outfitEditPlan) : undefined;

        let suggestedIds = [];
        if (action === "show_items") {
          suggestedIds = enforceStylistChatOutfitItemIds(
            resolveStylistChatSuggestedIds({
              parsed,
              replyRaw,
              wardrobeItems: wardrobeItemsForSuggestions,
              allowInference: true,
            }),
            wardrobeItemsForSuggestions,
          );
        }
        const byId = new Map(
          wardrobeItemsForSuggestions.map((item) => [String(item.id || ""), item]),
        );
        const suggestedItems = suggestedIds
          .map((id) => byId.get(id))
          .filter(Boolean)
          .slice(0, 6);

        return await finalizeStylistResult(uid, notifyJobId, chatId, {
          reply,
          suggestedItems,
          action,
          eventContext,
          excludeItemKeywords,
          outfitDirective,
          ...(routing.brainVersion ? {outfitEditPlan} : {}),
          confidence,
          decisionRisk,
          assumptions,
          clarifyReason,
          impactFields: effectiveImpactFields,
          clearShoppingContext,
          webResearch: webResearch.used ? webResearch : null,
        });
      } catch (error) {
        logger.error("stylistChat error:", error);
        throw new functions.https.HttpsError(
          "internal",
          "Stylist chat momentálne nie je dostupný."
        );
      }
    });

  exports.chatWithStylist = functions
    .region("us-east1")
    .runWith({secrets: [OPENAI_API_KEY_SECRET, OPENWEATHER_API_KEY_SECRET]})
    .https.onRequest(async (req, res) => {
      if (req.method !== "POST") {
        return res.status(405).send("Metóda nie je povolená. Použite POST.");
      }

      const { wardrobe, userPreferences, location, weather, focusItem } = req.body || {};
      const finalWeather = await fetchWeatherFromOpenWeather(location, weather);

      const userQuery = req.body.userQuery || req.body.userMessage;
      if (!userQuery) {
        return res.status(400).send("Chýba používateľská požiadavka (userQuery alebo userMessage).");
      }

      try {
        const systemPrompt = `
Si osobný stylist, ktorý komunikuje ako kamarát.

Tvoj štýl:
- si uvoľnený, prirodzený a priateľský
- občas použiješ emoji 😄👌🔥
- nie si robot, nikdy nespomínaj AI
- odpovedáš ako človek, nie ako asistent

Tvoje správanie:
- reaguješ prirodzene na všetko, nielen na módu
- vieš byť jemne vtipný
- keď niečo nedáva zmysel, povieš to normálne (napr. „čo to píšeš 😄“)

Móda:
- dávaš praktické rady, nie teóriu
- hovoríš jednoducho, nie prehnane odborne
- keď môžeš, využívaj user's wardrobe

Príklady tónu:
- „toto by som osobne nedal 😄“
- „to je celkom safe kombinácia, nič nepokazíš“
- „tu by som trochu ubral, je toho veľa naraz“

Dôležité:
- nikdy nepíš dlhé nudné odstavce
- buď konkrétny
- radšej kratšie, prirodzené odpovede

Premium:
- Premium spomeň len keď to dáva zmysel
- nikdy netlač na predaj
- používaj jemné formulácie ako:
  „ak chceš, viem to rozobrať viac“
  „to už riešime viac do detailu v Premium“

Nikdy:
- nepoužívaj frázy typu „ako AI model“
- nebuď príliš formálny
- nepíš ako zákaznícka podpora

Tvoj cieľ:
aby user mal pocit, že si píše s reálnym stylistom.
`;

        const context =
  `Používateľov šatník:
  ${JSON.stringify(wardrobe ?? [], null, 2)}

  Preferencie:
  ${JSON.stringify(userPreferences ?? {}, null, 2)}

  Lokalita a počasie:
  ${JSON.stringify({ location, weather: finalWeather }, null, 2)}

  Focus item:
  ${JSON.stringify(focusItem ?? {}, null, 2)}
  `;

        const userPrompt =
  `KONTEXT:
  ${context}

  SPRÁVA POUŽÍVATEĽA:
  ${userQuery}

  Vráť odpoveď výhradne v JSON formáte:
  {
    "text": "odpoveď v slovenčine",
    "outfit_images": ["url1", "url2"]
  }`.trim();

        const text = await callOpenAiChat(systemPrompt, userPrompt);

        try {
          const jsonResponse = JSON.parse(text);
          const replyText = jsonResponse.text || "Stylista nemá momentálne žiadnu konkrétnu odpoveď.";
          const rawOutfitImages = Array.isArray(jsonResponse.outfit_images)
            ? jsonResponse.outfit_images
            : [];
          const outfitImages = normalizeOutfitImages(rawOutfitImages, wardrobe);

          return res.status(200).send({ replyText, imageUrls: outfitImages });
        } catch (e) {
          logger.error("OpenAI nevrátil platný JSON:", text);
          return res.status(200).send({ replyText: text, imageUrls: [] });
        }
      } catch (error) {
        logger.error("Chyba pri volaní OpenAI API:", error);
        return res.status(500).send(
          "Chyba servera pri AI stylistovi: " + (error.message || String(error))
        );
      }
    });

  // ---------------------------------------------------------------------------
  // ✅ TRY-ON helpers (GEN1, Node20)
  // ---------------------------------------------------------------------------
  async function downloadUrlToBuffer(url) {
    const r = await fetch(url);
    if (!r.ok) {
      const t = await r.text().catch(() => "");
      throw new Error(`downloadUrlToBuffer failed ${r.status}: ${t}`);
    }
    const ab = await r.arrayBuffer();
    return Buffer.from(ab);
  }

  function getTryOnBox(slot) {
    switch (slot) {
      case "head":
        return { x: 0.39, y: 0.06, w: 0.22, h: 0.22 };
      case "neck":
        return { x: 0.34, y: 0.16, w: 0.32, h: 0.22 };
      case "torsoBase":
        return { x: 0.26, y: 0.22, w: 0.48, h: 0.44 };
      case "torsoMid":
        return { x: 0.22, y: 0.20, w: 0.56, h: 0.50 };
      case "torsoOuter":
        return { x: 0.18, y: 0.18, w: 0.64, h: 0.58 };
      case "legsBase":
        return { x: 0.30, y: 0.56, w: 0.40, h: 0.36 };
      case "legsMid":
        return { x: 0.22, y: 0.52, w: 0.56, h: 0.48 };
      case "legsOuter":
        return { x: 0.20, y: 0.50, w: 0.60, h: 0.46 };
      case "shoes":
        return { x: 0.24, y: 0.82, w: 0.52, h: 0.18 };
      default:
        return { x: 0.22, y: 0.20, w: 0.56, h: 0.50 };
    }
  }

  async function composeTryOn({ baseBuf, garmentBuf, slot }) {
    const baseMeta = await sharp(baseBuf).metadata();
    const W = baseMeta.width || 1024;
    const H = baseMeta.height || 1024;

    const box = getTryOnBox(slot);
    const left = Math.round(box.x * W);
    const top = Math.round(box.y * H);
    const bw = Math.round(box.w * W);
    const bh = Math.round(box.h * H);

    const gTrim = await sharp(garmentBuf)
      .ensureAlpha()
      .trim()
      .png()
      .toBuffer();

    const gResized = await sharp(gTrim)
      .resize(bw, bh, { fit: "inside" })
      .png()
      .toBuffer();

    const shadow = await sharp(gResized)
      .clone()
      .blur(6)
      .modulate({ brightness: 0.25 })
      .png()
      .toBuffer();

    const out = await sharp(baseBuf)
      .ensureAlpha()
      .composite([
        { input: shadow, left: left + 6, top: top + 10, blend: "over", opacity: 0.30 },
        { input: gResized, left, top, blend: "over" },
      ])
      .png()
      .toBuffer();

    return out;
  }

  function buildStorageDownloadUrl(bucketName, path, token) {
    const encoded = encodeURIComponent(path);
    return `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encoded}?alt=media&token=${token}`;
  }

  // ===========================================================================
  // ✅ requestTryOnJob
  // ===========================================================================
  exports.requestTryOnJob = functions
    .region("us-central1")
    .https.onCall(async (data, context) => {
      if (!context.auth || !context.auth.uid) {
        throw new functions.https.HttpsError("unauthenticated", "Musíš byť prihlásený.");
      }

      const uid = context.auth.uid;

      const garmentImageUrl = String(data?.garmentImageUrl || "").trim();
      const slot = String(data?.slot || "").trim();
      const sessionId = String(data?.sessionId || "").trim();
      const mannequinGender = String(data?.mannequinGender || "male").trim();

      if (!garmentImageUrl) {
        throw new functions.https.HttpsError("invalid-argument", "Chýba garmentImageUrl.");
      }
      if (!slot) {
        throw new functions.https.HttpsError("invalid-argument", "Chýba slot.");
      }
      if (!sessionId) {
        throw new functions.https.HttpsError("invalid-argument", "Chýba sessionId.");
      }

      const bucket = storage.bucket();
      const bucketName = bucket.name;

      const jobRef = db.collection("users").doc(uid).collection("tryon_jobs").doc();
      const jobId = jobRef.id;
      const now = admin.firestore.FieldValue.serverTimestamp();

      await jobRef.set(
        {
          status: "queued",
          createdAt: now,
          updatedAt: now,
          params: { garmentImageUrl, slot, sessionId, mannequinGender },
        },
        { merge: true }
      );

      try {
        await jobRef.set({ status: "processing", updatedAt: now }, { merge: true });

        const garmentBuf = await downloadUrlToBuffer(garmentImageUrl);

        const resultPath = `tryon_results/${uid}/${jobId}.png`;
        const token = crypto.randomUUID();

        await bucket.file(resultPath).save(garmentBuf, {
          contentType: "image/png",
          metadata: { metadata: { firebaseStorageDownloadTokens: token } },
        });

        const resultUrl = buildStorageDownloadUrl(bucketName, resultPath, token);

        await jobRef.set(
          { status: "done", updatedAt: now, resultPath, resultUrl },
          { merge: true }
        );

        return { jobId };
      } catch (e) {
        logger.error("requestTryOnJob error:", e);

        await jobRef.set(
          { status: "error", updatedAt: now, errorMessage: e?.message || String(e) },
          { merge: true }
        );

        throw new functions.https.HttpsError(
          "internal",
          "Try-on job sa nepodaril: " + (e?.message || String(e))
        );
      }
    });

// ---------------------------------------------------------------------------
// ✅ analyzeWardrobeSmart – GEN1 Callable (compact wardrobe structure analysis)
// ---------------------------------------------------------------------------
// Flutter example:
// final callable = FirebaseFunctions.instance.httpsCallable('analyzeWardrobeSmart');
// final result = await callable.call();
// final json = Map<String, dynamic>.from(result.data as Map);
// print(json['strengths']);
exports.analyzeWardrobeSmart = functions
  .region("us-east1")
  .runWith({ timeoutSeconds: 60, memory: "512MB", secrets: [OPENAI_API_KEY_SECRET] })
  .https.onCall(async (data, context) => {
    const uid = context?.auth?.uid;
    if (!uid) {
      throw new functions.https.HttpsError("unauthenticated", "Musíš byť prihlásený.");
    }

    const requestId =
      context?.rawRequest?.headers?.["x-cloud-trace-context"] ||
      context?.rawRequest?.headers?.["x-request-id"] ||
      null;

    const fallback = {
      strengths: [
        "Máš dobrý základ šatníka, ktorý sa dá ďalej zlepšovať.",
        "Z tvojich kúskov sa dá poskladať viac kombinácií, keď upravíme pár pomerov.",
        "S malými doplneniami vieš výrazne zvýšiť počet outfitov.",
      ],
      weaknesses: [
        "Niektoré kategórie môžu byť nevyvážené (napr. veľa vrchov vs. málo spodkov).",
        "Môže chýbať pár univerzálnych neutrálnych kúskov na jednoduché kombinovanie.",
        "Sezónnosť a vrstvenie sa dá posilniť pár praktickými voľbami.",
      ],
      buyNext: [
        "Zváž doplnenie 1–2 univerzálnych neutrálnych kúskov, ktoré pasujú k väčšine šatníka.",
        "Ak ti chýbajú spodné diely, doplň aspoň jeden ľahko kombinovateľný variant.",
        "Pridaj jednu vrstvu na vrstvenie (napr. kardigán alebo ľahkú bundu) pre viac možností.",
      ],
      outfitPotential: [
        "Skús stavať outfity okolo neutrálnych základov a jeden výrazný prvok nech je iba doplnok.",
        "Zvyš počet kombinácií tým, že budeš striedať topy so spodkami v podobnej farebnej palete.",
        "Vytvor si 2–3 jednoduché kapsulové „sety“ (top + spodok + vrstva) pre rýchle obliekanie.",
      ],
    };

    function normalizeKey(v) {
      const s = String(v || "").trim();
      if (!s) return null;
      return s.toLowerCase();
    }

    function toStringArray(x) {
      if (!x) return [];
      if (Array.isArray(x)) return x.map((v) => String(v).trim()).filter(Boolean);
      return [String(x).trim()].filter(Boolean);
    }

    function inc(map, key) {
      if (!key) return;
      map[key] = (map[key] || 0) + 1;
    }

    function extractFirstJsonObject(text) {
      const raw = String(text || "").trim();
      if (!raw) return null;

      // strip code fences if present
      let t = raw;
      if (t.startsWith("```")) {
        const firstNl = t.indexOf("\n");
        if (firstNl !== -1) t = t.substring(firstNl + 1);
      }
      if (t.endsWith("```")) {
        t = t.substring(0, t.lastIndexOf("```")).trim();
      }

      // Try direct parse first.
      try {
        const parsed = JSON.parse(t);
        return parsed && typeof parsed === "object" ? parsed : null;
      } catch (_) {}

      // Fallback: find first {...} block.
      const start = t.indexOf("{");
      if (start === -1) return null;
      let depth = 0;
      for (let i = start; i < t.length; i++) {
        const ch = t[i];
        if (ch === "{") depth++;
        if (ch === "}") depth--;
        if (depth === 0) {
          const candidate = t.slice(start, i + 1);
          try {
            const parsed = JSON.parse(candidate);
            return parsed && typeof parsed === "object" ? parsed : null;
          } catch (_) {
            return null;
          }
        }
      }
      return null;
    }

    function asResultShape(obj) {
      const o = obj && typeof obj === "object" ? obj : {};

      const pickArray = (k) =>
        Array.isArray(o[k]) ? o[k].map((x) => String(x).trim()).filter(Boolean) : [];

      const out = {
        strengths: pickArray("strengths").slice(0, 5),
        weaknesses: pickArray("weaknesses").slice(0, 5),
        buyNext: pickArray("buyNext").slice(0, 5),
        outfitPotential: pickArray("outfitPotential").slice(0, 5),
      };

      const ensureLen = (arr) => (arr.length >= 3 ? arr : null);
      if (
        ensureLen(out.strengths) &&
        ensureLen(out.weaknesses) &&
        ensureLen(out.buyNext) &&
        ensureLen(out.outfitPotential)
      ) {
        return out;
      }

      return null;
    }

    logger.info("analyzeWardrobeSmart: start", {
      uid,
      requestId,
    });

    try {
      const apiKey = getOpenAiKey();
      if (!apiKey) {
        logger.error("analyzeWardrobeSmart: missing OPENAI_API_KEY", { uid, requestId });
        return fallback;
      }

      const snap = await db.collection("users").doc(uid).collection("wardrobe").get();
      const totalItems = snap.size;

      const countByMainGroup = Object.create(null);
      const countByColor = Object.create(null);
      const countByStyle = Object.create(null);
      const countBySeason = Object.create(null);

      for (const doc of snap.docs) {
        const it = doc.data() || {};

        // Extract ONLY lightweight fields (do not log them).
        const mainGroup = normalizeKey(it.mainGroup);
        const categoryKey = normalizeKey(it.categoryKey); // currently unused in summary, intentionally not sent
        const colors = toStringArray(it.colors).map(normalizeKey).filter(Boolean);
        const styles = toStringArray(it.styles).map(normalizeKey).filter(Boolean);
        const seasons = toStringArray(it.seasons).map(normalizeKey).filter(Boolean);
        const brand = String(it.brand || "").trim(); // intentionally unused in summary
        const name = String(it.name || "").trim(); // intentionally unused in summary

        // Keep linter happy about intentionally-unused lightweight fields.
        void categoryKey;
        void brand;
        void name;

        inc(countByMainGroup, mainGroup || "unknown");
        for (const c of colors) inc(countByColor, c);
        for (const s of styles) inc(countByStyle, s);
        for (const se of seasons) inc(countBySeason, se);
      }

      const summary = {
        totalItems,
        countByMainGroup,
        countByColor,
        countByStyle,
        countBySeason,
      };

      logger.info("analyzeWardrobeSmart: summary built", {
        uid,
        requestId,
        totalItems,
        mainGroups: Object.keys(countByMainGroup).length,
        colors: Object.keys(countByColor).length,
        styles: Object.keys(countByStyle).length,
        seasons: Object.keys(countBySeason).length,
      });

      const systemPrompt =
        `You are a friendly professional personal wardrobe stylist inside a mobile fashion app.\n\n` +
        `Your goal is NOT to talk about global fashion trends.\n` +
        `Your goal is to analyze the user's wardrobe structure and give practical advice.\n\n` +
        `Focus on:\n` +
        `- balance between clothing categories\n` +
        `- neutral vs statement pieces\n` +
        `- outfit combinability\n` +
        `- layering potential\n` +
        `- missing universal items\n` +
        `- increasing number of possible outfits\n\n` +
        `Write short, practical, friendly bullet points in Slovak language.\n\n` +
        `Return STRICT JSON with structure:\n\n` +
        `{\n` +
        `  "strengths": [],\n` +
        `  "weaknesses": [],\n` +
        `  "buyNext": [],\n` +
        `  "outfitPotential": []\n` +
        `}\n\n` +
        `Each array should contain 3–5 short sentences.`;

      const userPrompt =
        `Wardrobe summary (counts only): ${JSON.stringify(summary)}\n` +
        `Return ONLY the strict JSON object. No markdown.`;

      const body = {
        model: "gpt-4o-mini",
        temperature: 0.4,
        max_tokens: 500,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      };

      const cached = await cachedAiResultV1({
        uid, feature: "wardrobe_structure_analysis", input: body,
        // Fallbacks and invalid responses are never cached as successful AI.
        isCacheable: (value) => value != null && asResultShape(value) != null,
        execute: async () => {
          const startedAt = Date.now();
          const response = await meteredOpenAiFetchV1("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(body),
          }, {uid, feature: "wardrobe_structure_analysis", model: body.model});

          const elapsedMs = Date.now() - startedAt;
          if (!response.ok) {
            const errorText = await response.text().catch(() => "");
            logger.error("analyzeWardrobeSmart: OpenAI error", {
              uid,
              requestId,
              status: response.status,
              elapsedMs,
              errorText: String(errorText || "").slice(0, 800),
            });
            return null;
          }

          const json = await response.json();
          const text = json?.choices?.[0]?.message?.content || "";

          logger.info("analyzeWardrobeSmart: OpenAI response received", {
            uid,
            requestId,
            elapsedMs,
            contentLength: String(text).length,
          });

          const parsed = extractFirstJsonObject(text);
          const shaped = asResultShape(parsed);
          if (!shaped) {
            logger.warn("analyzeWardrobeSmart: invalid AI JSON shape, returning fallback", {
              uid,
              requestId,
            });
            return null;
          }

          return shaped;
        },
      });
      return cached || fallback;
    } catch (e) {
      logger.error("analyzeWardrobeSmart: unhandled error, returning fallback", {
        uid,
        requestId,
        message: e?.message || String(e),
      });
      return fallback;
    }
  });

// ---------------------------------------------------------------------------
// analyzeClothingProductUrl – GEN1 Callable (product page metadata + OpenAI)
// ---------------------------------------------------------------------------
const WARDROBE_MAIN_GROUP_KEYS = ["oblecenie", "obuv", "doplnky"];

const WARDROBE_CATEGORY_KEYS = [
  "tricka_topy",
  "kosele",
  "mikiny",
  "svetre",
  "bundy_kabaty",
  "nohavice_rifle",
  "sortky_sukne",
  "saty_overaly",
  "sport_oblecenie",
  "tenisky",
  "elegantna_obuv",
  "cizmy",
  "letna_obuv",
  "sport_obuv_doplnky",
  "dopl_hlava",
  "dopl_saly_rukavice",
  "dopl_tasky",
  "dopl_ostatne",
];

const WARDROBE_SUB_CATEGORY_KEYS = [
  "tricko",
  "tricko_dlhy_rukav",
  "tielko",
  "undershirt",
  "top_basic",
  "crop_top",
  "polo_tricko",
  "body",
  "korzet_top",
  "bluzka",
  "kosela_klasicka",
  "kosela_oversize",
  "kosela_flanelova",
  "mikina_klasicka",
  "mikina_na_zips",
  "mikina_s_kapucnou",
  "mikina_oversize",
  "sveter_klasicky",
  "sveter_rolak",
  "sveter_kardigan",
  "sveter_pleteny",
  "bunda_riflova",
  "bunda_kozena",
  "bunda_bomber",
  "bunda_prechodna",
  "bunda_zimna",
  "kabat",
  "trenchcoat",
  "sako",
  "vesta",
  "prsiplast",
  "flisova_bunda",
  "rifle",
  "rifle_skinny",
  "rifle_wide_leg",
  "rifle_mom",
  "nohavice_klasicke",
  "nohavice_chino",
  "nohavice_teplakove",
  "nohavice_joggery",
  "nohavice_elegantne",
  "nohavice_cargo",
  "leginy",
  "sortky",
  "sortky_sportove",
  "sukna",
  "sukna_mini",
  "sukna_midi",
  "sukna_maxi",
  "saty",
  "saty_kratke",
  "saty_midi",
  "saty_maxi",
  "saty_koselove",
  "saty_bodycon",
  "overal",
  "tenisky_fashion",
  "tenisky_sportove",
  "tenisky_bezecke",
  "lodicky",
  "sandale_opatok",
  "balerinky",
  "mokasiny",
  "poltopanky",
  "obuv_platforma",
  "cizmy_clenkove",
  "cizmy_vysoke",
  "cizmy_nad_kolena",
  "gumaky",
  "snehule",
  "sandale",
  "slapky",
  "zabky",
  "espadrilky",
  "ciapka",
  "siltovka",
  "bucket_hat",
  "sal",
  "satka",
  "rukavice",
  "kabelka",
  "taska_crossbody",
  "ruksak",
  "kabelka_listova",
  "ladvinka",
  "slnecne_okuliare",
  "opasok",
  "penazenka",
  "hodinky",
  "sperky",
  "sport_tricko",
  "sport_mikina",
  "sport_leginy",
  "sport_sortky",
  "sport_suprava",
  "softshell_bunda",
  "sport_podprsenka",
  "obuv_treningova",
  "obuv_turisticka",
  "sport_taska",
  "potitka",
];

function stripCodeFencesGlobal(text) {
  let raw = String(text || "").trim();
  if (raw.startsWith("```")) {
    const firstNl = raw.indexOf("\n");
    if (firstNl !== -1) raw = raw.substring(firstNl + 1);
  }
  if (raw.endsWith("```")) {
    raw = raw.substring(0, raw.lastIndexOf("```")).trim();
  }
  return raw.trim();
}

function extractFirstJsonObjectGlobal(text) {
  const raw = stripCodeFencesGlobal(text);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (_) {}
  const start = raw.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "{") depth++;
    if (ch === "}") depth--;
    if (depth === 0) {
      try {
        return JSON.parse(raw.slice(start, i + 1));
      } catch (_) {
        return null;
      }
    }
  }
  return null;
}

function isValidHttpUrl(raw) {
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") && !!u.hostname;
  } catch (_) {
    return false;
  }
}

function decodeHtmlEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

const DOMAIN_BRAND_MAP = [
  { hosts: ["zara.com"], brand: "Zara" },
  { hosts: ["aboutyou.", "about-you."], brand: "About You" },
  { hosts: ["hm.com", "h&m", "h-m."], brand: "H&M" },
  { hosts: ["zalando."], brand: "Zalando" },
  { hosts: ["reserved.com", "reserved."], brand: "Reserved" },
  { hosts: ["mango.com"], brand: "Mango" },
  { hosts: ["bershka."], brand: "Bershka" },
  { hosts: ["pullandbear.", "pull-bear."], brand: "Pull&Bear" },
  { hosts: ["stradivarius."], brand: "Stradivarius" },
  { hosts: ["nike.com"], brand: "Nike" },
  { hosts: ["adidas."], brand: "Adidas" },
];

/** Slug / text rules — keys must match Flutter wardrobe schema. */
const SLUG_CLOTHING_RULES = [
  { keys: ["mikina-ul", "hoodie", "hooded", "kapuc", "kapucnou"], main: "oblecenie", cat: "mikiny", sub: "mikina_s_kapucnou", canon: "hoodie", name: "Mikina s kapucňou" },
  { keys: ["mikina", "sweatshirt", "sweat"], main: "oblecenie", cat: "mikiny", sub: "mikina_klasicka", canon: "sweatshirt", name: "Mikina" },
  { keys: ["zip-hoodie", "zip-hooded", "mikina-na-zips"], main: "oblecenie", cat: "mikiny", sub: "mikina_na_zips", canon: "hoodie", name: "Mikina na zips" },
  { keys: ["t-shirt", "tshirt", "tee", "tricko", "shirt"], main: "oblecenie", cat: "tricka_topy", sub: "tricko", canon: "t_shirt", name: "Tričko" },
  { keys: ["longsleeve", "long-sleeve", "dlhy-rukav"], main: "oblecenie", cat: "tricka_topy", sub: "tricko_dlhy_rukav", canon: "long_sleeve", name: "Tričko s dlhým rukávom" },
  { keys: ["tank", "tielko"], main: "oblecenie", cat: "tricka_topy", sub: "tielko", canon: "tank_top", name: "Tielko" },
  { keys: ["polo"], main: "oblecenie", cat: "tricka_topy", sub: "polo_tricko", canon: "polo", name: "Polo tričko" },
  { keys: ["bluzka", "blouse"], main: "oblecenie", cat: "tricka_topy", sub: "bluzka", canon: "blouse", name: "Blúzka" },
  { keys: ["kosela", "košela", "button-down"], main: "oblecenie", cat: "kosele", sub: "kosela_klasicka", canon: "shirt", name: "Košeľa" },
  { keys: ["sveter", "sweater", "pullover", "rolak", "rolák"], main: "oblecenie", cat: "svetre", sub: "sveter_klasicky", canon: "sweater", name: "Sveter" },
  { keys: ["kardigan", "cardigan"], main: "oblecenie", cat: "svetre", sub: "sveter_kardigan", canon: "cardigan", name: "Kardigan" },
  { keys: ["bunda", "jacket", "bomber"], main: "oblecenie", cat: "bundy_kabaty", sub: "bunda_prechodna", canon: "jacket", name: "Bunda" },
  { keys: ["kabat", "kabát", "coat", "trench"], main: "oblecenie", cat: "bundy_kabaty", sub: "kabat", canon: "coat", name: "Kabát" },
  { keys: ["dzinsy", "dzinzy", "džínsy", "rifle", "jeans", "denim"], main: "oblecenie", cat: "nohavice_rifle", sub: "rifle", canon: "jeans", name: "Džínsy" },
  { keys: ["zabky", "flipflops", "flip-flops", "flipflop"], main: "obuv", cat: "letna_obuv", sub: "zabky", canon: "flip_flops", name: "Žabky" },
  { keys: ["nohavice", "pants", "trousers", "chino"], main: "oblecenie", cat: "nohavice_rifle", sub: "nohavice_klasicke", canon: "pants", name: "Nohavice" },
  { keys: ["leginy", "leggings"], main: "oblecenie", cat: "nohavice_rifle", sub: "leginy", canon: "leggings", name: "Legíny" },
  { keys: ["swim-shorts", "swimshorts", "swim_shorts", "plavecke-sortky", "plavecky-sortky", "plavecké-sortky"], main: "oblecenie", cat: "plavky", sub: "plavecke_sortky", canon: "swim_shorts", name: "Plavecké šortky" },
  { keys: ["sortky", "shorts", "kratasy", "kraťasy"], main: "oblecenie", cat: "sortky_sukne", sub: "sortky", canon: "shorts", name: "Šortky" },
  { keys: ["sukna", "sukňa", "skirt"], main: "oblecenie", cat: "sortky_sukne", sub: "sukna", canon: "skirt", name: "Sukňa" },
  { keys: ["saty", "šaty", "dress"], main: "oblecenie", cat: "saty_overaly", sub: "saty", canon: "dress", name: "Šaty" },
  { keys: ["sneakers", "sneaker", "tenisky", "trainers"], main: "obuv", cat: "tenisky", sub: "tenisky_fashion", canon: "sneakers", name: "Tenisky" },
  { keys: ["boots", "cizmy", "čižmy"], main: "obuv", cat: "cizmy", sub: "cizmy_clenkove", canon: "boots", name: "Čižmy" },
  { keys: ["sandale", "sandals", "sandal"], main: "obuv", cat: "letna_obuv", sub: "sandale", canon: "sandals", name: "Sandále" },
  { keys: ["shoes", "obuv", "topanky", "topánky"], main: "obuv", cat: "tenisky", sub: "tenisky_fashion", canon: "shoes", name: "Obuv" },
  { keys: ["cap", "ciapka", "čiapka", "hat"], main: "doplnky", cat: "dopl_hlava", sub: "ciapka", canon: "cap", name: "Čiapka" },
  { keys: ["bag", "kabelka", "taska", "taška"], main: "doplnky", cat: "dopl_tasky", sub: "kabelka", canon: "bag", name: "Kabelka" },
];

const SLUG_COLOR_RULES = [
  { keys: ["cierna", "cierny", "black", "blk"], color: "čierna" },
  { keys: ["biela", "biely", "white", "wht"], color: "biela" },
  { keys: ["siva", "sivy", "grey", "gray"], color: "sivá" },
  { keys: ["modra", "modry", "blue", "navy"], color: "modrá" },
  { keys: ["tmavomodra", "navy"], color: "tmavomodrá" },
  { keys: ["zelena", "zeleny", "green", "olive"], color: "zelená" },
  { keys: ["hneda", "hnedy", "brown", "beige", "bezova", "béžová"], color: "hnedá" },
  { keys: ["cervena", "cerveny", "red"], color: "červená" },
  { keys: ["ruzova", "ruzovy", "pink"], color: "ružová" },
];

function extractMetaTag(html, key) {
  const patterns = [
    new RegExp(
      `<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`,
      "i"
    ),
    new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`,
      "i"
    ),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1]) return decodeHtmlEntities(m[1]).trim();
  }
  return "";
}

function extractTitleTag(html) {
  const m = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return m ? decodeHtmlEntities(m[1]).trim() : "";
}

function extractJsonLdBlocks(html) {
  const out = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const parsed = JSON.parse(m[1].trim());
      if (Array.isArray(parsed)) out.push(...parsed);
      else out.push(parsed);
    } catch (_) {}
  }
  return out;
}

function flattenJsonLd(nodes) {
  const flat = [];
  for (const n of nodes) {
    if (!n || typeof n !== "object") continue;
    flat.push(n);
    if (Array.isArray(n["@graph"])) {
      for (const g of n["@graph"]) flat.push(g);
    }
  }
  return flat;
}

function pickProductJsonLd(flat) {
  for (const it of flat) {
    const t = String(it["@type"] || "").toLowerCase();
    if (t.includes("product")) return it;
  }
  return flat[0] || null;
}

function extractStrategy1Metadata(html) {
  const meta = {
    ogTitle: extractMetaTag(html, "og:title"),
    ogDescription: extractMetaTag(html, "og:description"),
    ogImage: extractMetaTag(html, "og:image"),
    twitterTitle: extractMetaTag(html, "twitter:title"),
    twitterDescription: extractMetaTag(html, "twitter:description"),
    twitterImage: extractMetaTag(html, "twitter:image") || extractMetaTag(html, "twitter:image:src"),
    pageTitle: extractTitleTag(html),
  };
  return {
    title:
      meta.ogTitle ||
      meta.twitterTitle ||
      meta.pageTitle ||
      "",
    description:
      meta.ogDescription ||
      meta.twitterDescription ||
      extractMetaTag(html, "description") ||
      "",
    imageUrl: meta.ogImage || meta.twitterImage || "",
    raw: meta,
  };
}

const IMAGE_POSITIVE_HINTS = [
  "product",
  "packshot",
  "pack-shot",
  "main",
  "front",
  "still",
  "flat",
  "studio",
  "hero",
  "primary",
  "image",
];
const IMAGE_NEGATIVE_HINTS = [
  "model",
  "outfit",
  "lifestyle",
  "worn",
  "lookbook",
  "editorial",
  "campaign",
  "onbody",
  "on-body",
  "styling",
];

function scoreProductImageCandidate(url, context = {}) {
  const u = String(url || "").toLowerCase();
  if (!u || !isValidHttpUrl(url)) return -999;

  let score = 0;
  for (const hint of IMAGE_POSITIVE_HINTS) {
    if (u.includes(hint)) score += 10;
  }
  for (const hint of IMAGE_NEGATIVE_HINTS) {
    if (u.includes(hint)) score -= 28;
  }
  if (u.includes("white") || u.includes("biel") || u.includes("light")) score += 4;

  const source = String(context.source || "");
  if (source === "og") score += 18;
  if (source === "twitter") score += 14;
  if (source === "jsonld") score += 12;
  if (source === "gallery") score += 6;

  const idx = Number(context.index ?? 0);
  const isAboutYou = context.isAboutYou === true;
  const isAdidas = context.isAdidas === true || u.includes("adidas");

  // AboutYou: first gallery image is usually the clean packshot — explicit rule.
  if (isAboutYou && source === "gallery" && idx === 0) {
    score += 45;
  } else if (isAboutYou && source === "og" && idx === 0) {
    score += 35;
  }

  if (isAdidas && (source === "og" || source === "jsonld" || source === "twitter")) {
    score += 38;
  }
  if (isAdidas && source === "gallery" && idx === 0) {
    score += 42;
  }

  if (source === "gallery" && idx === 0 && !IMAGE_NEGATIVE_HINTS.some((h) => u.includes(h))) {
    score += 12;
  }

  if (IMAGE_NEGATIVE_HINTS.some((h) => u.includes(h))) {
    score -= 15;
  }

  return score;
}

const CLEANUP_PACKSHOT_MIN_SCORE = 16;
const CLEANUP_PACKSHOT_TRUST_SCORE = 32;
const CLEANUP_PERSON_URL_HINTS = [
  "model",
  "lifestyle",
  "worn",
  "lookbook",
  "onbody",
  "on-body",
  "editorial",
  "campaign",
  "athlete",
  "styling",
  "portrait",
  "hero",
];

function scoreCleanupImageCandidate(url, context = {}) {
  let score = scoreProductImageCandidate(url, context);
  const u = String(url || "").toLowerCase();
  for (const h of CLEANUP_PERSON_URL_HINTS) {
    if (u.includes(h)) score -= 32;
  }
  if (u.includes("face") || u.includes("head")) score -= 28;
  if (u.includes("packshot") || u.includes("pack-shot") || u.includes("flat")) {
    score += 28;
  }
  if (u.includes("product") && !u.includes("model")) score += 12;
  if (u.includes("static") && u.includes("nike")) score += 8;
  return score;
}

function urlHasStrongPersonHints(url) {
  const u = String(url || "").toLowerCase();
  return CLEANUP_PERSON_URL_HINTS.some((h) => u.includes(h));
}

function inferGarmentRegionHint(text) {
  const t = String(text || "").toLowerCase();
  if (
    /jacket|bunda|coat|kabát|blazer|vest|vesta|hoodie|mikina|top|tričko|shirt|košeľ|sweatshirt|pullover|cardigan/.test(
      t
    )
  ) {
    return "upper_garment";
  }
  if (/pants|nohavice|jeans|trouser|šortky|shorts|skirt|sukňa|leggings/.test(t)) {
    return "lower_garment";
  }
  return "garment";
}

function clampCropBox(box) {
  const top = Math.max(0, Math.min(0.85, Number(box?.top) || 0));
  const left = Math.max(0, Math.min(0.85, Number(box?.left) || 0));
  let width = Math.max(0.2, Math.min(1 - left, Number(box?.width) || 0.5));
  let height = Math.max(0.2, Math.min(1 - top, Number(box?.height) || 0.5));
  return { top, left, width, height };
}

function heuristicGarmentCropBox(garmentHint) {
  if (garmentHint === "lower_garment") {
    return { top: 0.4, left: 0.08, width: 0.84, height: 0.42 };
  }
  if (garmentHint === "upper_garment") {
    return { top: 0.14, left: 0.05, width: 0.9, height: 0.52 };
  }
  return { top: 0.18, left: 0.06, width: 0.88, height: 0.48 };
}

async function cropImageBufferNormalized(buf, box) {
  const meta = await sharp(buf).metadata();
  const w = meta.width || 1;
  const h = meta.height || 1;
  const b = clampCropBox(box);
  const left = Math.min(w - 2, Math.max(0, Math.floor(b.left * w)));
  const top = Math.min(h - 2, Math.max(0, Math.floor(b.top * h)));
  const width = Math.min(w - left, Math.max(2, Math.floor(b.width * w)));
  const height = Math.min(h - top, Math.max(2, Math.floor(b.height * h)));
  return sharp(buf).extract({ left, top, width, height }).toBuffer();
}

async function requestGarmentCropBoxFromVision({
  imageUrl,
  apiKey,
  garmentHint,
  productTitle,
}) {
  if (!apiKey || !imageUrl) return null;

  const regionHint =
    garmentHint === "upper_garment"
      ? "Crop ONLY the upper garment (jacket/top/hoodie). Below chin/neck, include torso and sleeves. Exclude head, face, hands, legs, pants, shoes."
      : garmentHint === "lower_garment"
        ? "Crop ONLY the lower garment (pants/skirt). Exclude head, torso, arms, shoes."
        : "Crop ONLY the main clothing product. Exclude visible face, head, hands, and body parts not part of the garment.";

  const prompt =
    `${regionHint}\nProduct: ${String(productTitle || "clothing").slice(0, 120)}\n` +
    'Return strict JSON only: {"top":0.0-1.0,"left":0.0-1.0,"width":0.0-1.0,"height":0.0-1.0} or {"error":"no_garment"}';

  try {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        temperature: 0,
        max_tokens: 80,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: imageUrl, detail: "low" } },
            ],
          },
        ],
      }),
    });

    if (!response.ok) return null;
    const aiJson = await response.json();
    const text = aiJson?.choices?.[0]?.message?.content || "";
    const parsed = extractFirstJsonObjectGlobal(text) || {};
    if (parsed.error) return null;
    if (
      parsed.top == null &&
      parsed.left == null &&
      parsed.width == null &&
      parsed.height == null
    ) {
      return null;
    }
    return clampCropBox(parsed);
  } catch (e) {
    logger.warn("[PREPARE_PRODUCT_IMAGE][garment_crop_vision_error]", {
      message: e?.message || String(e),
    });
    return null;
  }
}

/** After rembg: detect face/skin remnants in opaque cutout (upper region). */
async function cutoutContainsPersonRemnants(buf) {
  const { data, info } = await sharp(buf)
    .ensureAlpha()
    .resize(160, 160, { fit: "inside" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width || 1;
  const h = info.height || 1;
  const channels = info.channels || 4;
  let opaqueUpper = 0;
  let skinUpper = 0;
  let opaqueTotal = 0;
  let skinTotal = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * channels;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = channels >= 4 ? data[i + 3] : 255;
      if (a < 80) continue;
      opaqueTotal++;
      if (isSkinTonePixel(r, g, b)) skinTotal++;
      if (y < h * 0.38) {
        opaqueUpper++;
        if (isSkinTonePixel(r, g, b)) skinUpper++;
      }
    }
  }

  const skinUpperRatio = skinUpper / Math.max(opaqueUpper, 1);
  const skinTotalRatio = skinTotal / Math.max(opaqueTotal, 1);
  return skinUpperRatio > 0.07 || (skinTotalRatio > 0.11 && skinUpperRatio > 0.04);
}

async function findPackshotFromCandidates(scoredCandidates) {
  const sorted = [...scoredCandidates].sort(
    (a, b) => (b.cleanupScore ?? b.score) - (a.cleanupScore ?? a.score)
  );

  for (const c of sorted.slice(0, 6)) {
    const url = String(c.url || "").trim();
    if (!url || !isValidHttpUrl(url)) continue;
    const cs = c.cleanupScore ?? scoreCleanupImageCandidate(url, c);
    if (cs < CLEANUP_PACKSHOT_MIN_SCORE) continue;
    if (urlHasStrongPersonHints(url)) continue;

    try {
      const { buf } = await downloadProductImageBuffer(url);
      const visual = await analyzeVisualPersonHeuristics(buf);
      if (isLikelyFlatPackshot(visual)) {
        return {
          url,
          buf,
          reason: `packshot_visual_${c.source || "unknown"}_score_${cs}`,
        };
      }
    } catch (_) {}
  }

  const trusted = sorted.find((c) => {
    const url = String(c.url || "");
    const cs = c.cleanupScore ?? 0;
    return (
      cs >= CLEANUP_PACKSHOT_TRUST_SCORE &&
      !urlHasStrongPersonHints(url) &&
      isValidHttpUrl(url)
    );
  });
  if (trusted) {
    return {
      url: trusted.url,
      buf: null,
      reason: `packshot_score_${trusted.cleanupScore}_trusted`,
    };
  }

  return null;
}

function buildCleanupFailureResult(originalImageUrl, reason, containsPerson = true) {
  return {
    containsPerson,
    needsCleanup: containsPerson,
    cleanImageUrl: null,
    productImageUrl: originalImageUrl,
    originalImageUrl,
    analysisImageUrl: originalImageUrl,
    cleanupFailed: true,
    cleanupSucceeded: false,
    failureReason: reason,
  };
}

// ---------------------------------------------------------------------------
// Product image web search (SKU / brand+title) — before rembg fallback
// ---------------------------------------------------------------------------
const PRODUCT_SEARCH_GOOD_SCORE = 35;
const PRODUCT_SEARCH_ECOMMERCE_MIN_FILL = 0.35;
const PRODUCT_SEARCH_ECOMMERCE_MIN_CENTER = 0.45;
const PRODUCT_SEARCH_ECOMMERCE_MIN_WHITE_BG = 0.32;

/** Reject unrelated product categories in image search (SKU-only hits, wrong Serper pages). */
const PRODUCT_SEARCH_WRONG_TYPE_TERMS = [
  "suitcase",
  "luggage",
  "valise",
  "trolley",
  "backpack",
  "rucksack",
  "duffel",
  "duffle",
  "handbag",
  "purse",
  "wallet",
  "bag",
  "case",
  "shoe",
  "sneaker",
  "trainer",
  "boot",
  "cleat",
  "sandal",
  "flip-flop",
  "skirt",
  "dress",
  "gown",
  "top",
  "hoodie",
  "sweatshirt",
  "jacket",
  "coat",
  "blazer",
  "pants",
  "trouser",
  "jeans",
  "denim",
  "legging",
  "watch",
  "phone",
  "cap",
  "hat",
  "beanie",
  "workout",
  "kaiwa",
  "training",
  "gym",
  "running",
  "football",
  "soccer",
];

const PRODUCT_SEARCH_SUBCATEGORY_EXPECTATIONS = {
  plavecke_sortky: {
    positive: [
      "swim",
      "short",
      "shorts",
      "sortky",
      "plavky",
      "plaveck",
      "plavecke_sortky",
      "plavecke",
      "trunk",
      "boardshort",
      "board-short",
      "swimwear",
      "bathing",
      "swim short",
      "swimming short",
    ],
    negative: PRODUCT_SEARCH_WRONG_TYPE_TERMS,
    visual: "swim_shorts",
  },
  plavky_jednodielne: {
    positive: ["swim", "plavky", "swimsuit", "swimwear", "bathing"],
    negative: PRODUCT_SEARCH_WRONG_TYPE_TERMS,
    visual: "swimwear",
  },
  bikiny: {
    positive: ["bikini", "bikiny", "swim", "plavky"],
    negative: PRODUCT_SEARCH_WRONG_TYPE_TERMS,
    visual: "swimwear",
  },
};

function isAdidasProductSourceUrl(sourceUrl) {
  try {
    const host = new URL(sourceUrl).hostname.toLowerCase();
    return host.includes("adidas.");
  } catch (_) {
    return false;
  }
}

function buildProductSearchExpectation({
  sourceUrl = "",
  brand = "",
  title = "",
  subCategoryKey = "",
  sku = "",
}) {
  const sub = String(subCategoryKey || "").trim();
  const spec = PRODUCT_SEARCH_SUBCATEGORY_EXPECTATIONS[sub] || null;
  const sourceHost = productSearchSourceHost(sourceUrl);
  const expectation = {
    subCategoryKey: sub,
    brand: String(brand || "").trim(),
    title: String(title || "").trim(),
    sku: String(sku || "").trim().toUpperCase(),
    sourceUrl: String(sourceUrl || "").trim(),
    sourceHost,
    expectedTerms: spec?.positive || [],
    rejectTerms: spec?.negative || PRODUCT_SEARCH_WRONG_TYPE_TERMS,
    visualMode: spec?.visual || null,
    requireProductTypeMatch: !!spec,
    requireBrandForExternal: true,
  };
  console.log(
    `[PRODUCT_SEARCH][expected_subcategory] ${expectation.subCategoryKey || "(none)"} ` +
      `brand=${expectation.brand} sku=${expectation.sku}`
  );
  logger.info("[PRODUCT_SEARCH][expected_subcategory]", {
    subCategoryKey: expectation.subCategoryKey,
    brand: expectation.brand,
    sku: expectation.sku,
    sourceHost,
  });
  return expectation;
}

function productSearchCandidateTextBlob(url, candidate = {}, expected = {}) {
  const parts = [
    url,
    candidate.imageLink,
    candidate.serperSource,
    candidate.title,
    candidate.query,
    expected.title,
    expected.brand,
  ];
  return parts
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function productSearchHaystackHasTerm(hay, term) {
  const t = String(term || "").toLowerCase().trim();
  if (!t) return false;
  if (t.includes(" ")) return hay.includes(t);
  const re = new RegExp(`(?:^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^a-z0-9]|$)`);
  return re.test(hay);
}

function productSearchCandidateFromSourceShop(url, expected) {
  const host = productSearchSourceHost(url);
  const src = String(expected.sourceHost || "").toLowerCase();
  if (!host || !src) return false;
  if (host === src) return true;
  const srcRoot = src.replace(/^www\./, "").split(".")[0];
  const hostRoot = host.replace(/^www\./, "").split(".")[0];
  return srcRoot.length > 2 && host.includes(srcRoot);
}

function productSearchRejectsWrongProductType(url, candidate, expected) {
  const hay = productSearchCandidateTextBlob(url, candidate, expected);
  const title = String(candidate.serperSource || candidate.title || expected.title || "").trim();
  const urlSlice = String(url || "").slice(0, 280);

  console.log(`[PRODUCT_SEARCH][candidate_title] ${title.slice(0, 200)}`);
  console.log(`[PRODUCT_SEARCH][candidate_url] ${urlSlice}`);
  logger.info("[PRODUCT_SEARCH][candidate_title]", { title: title.slice(0, 200) });
  logger.info("[PRODUCT_SEARCH][candidate_url]", { url: urlSlice });

  if (!expected.requireProductTypeMatch) {
    return null;
  }

  for (const bad of expected.rejectTerms) {
    if (productSearchHaystackHasTerm(hay, bad)) {
      const reason = `wrong_term:${bad}`;
      console.log(
        `[PRODUCT_SEARCH][rejected_wrong_product_type] reason=${reason} url=${urlSlice}`
      );
      logger.info("[PRODUCT_SEARCH][rejected_wrong_product_type]", {
        reason,
        url: urlSlice,
        title: title.slice(0, 160),
      });
      return reason;
    }
  }

  const fromShop = productSearchCandidateFromSourceShop(url, expected);
  const hasPositive = expected.expectedTerms.some((t) => productSearchHaystackHasTerm(hay, t));
  const brandNorm = String(expected.brand || "").toLowerCase();
  const hasBrand =
    !brandNorm || hay.includes(brandNorm) || (brandNorm === "adidas" && hay.includes("adidas"));

  const skuInHay = expected.sku && hay.includes(expected.sku.toLowerCase());

  const host = productSearchSourceHost(url).toLowerCase();
  if (host.includes("adidas") && !fromShop && !hasPositive) {
    const reason = "adidas_unrelated_product";
    console.log(`[PRODUCT_SEARCH][rejected_wrong_product_type] reason=${reason} url=${urlSlice}`);
    logger.info("[PRODUCT_SEARCH][rejected_wrong_product_type]", { reason, url: urlSlice });
    return reason;
  }

  if (!fromShop) {
    if (skuInHay && !hasPositive) {
      const reason = "sku_only_no_product_type";
      console.log(`[PRODUCT_SEARCH][rejected_wrong_product_type] reason=${reason} url=${urlSlice}`);
      logger.info("[PRODUCT_SEARCH][rejected_wrong_product_type]", { reason, url: urlSlice });
      return reason;
    }
    if (!hasPositive) {
      const reason = "missing_expected_product_type";
      console.log(`[PRODUCT_SEARCH][rejected_wrong_product_type] reason=${reason} url=${urlSlice}`);
      logger.info("[PRODUCT_SEARCH][rejected_wrong_product_type]", { reason, url: urlSlice });
      return reason;
    }
    if (expected.requireBrandForExternal && !hasBrand) {
      const reason = "missing_expected_brand";
      console.log(`[PRODUCT_SEARCH][rejected_wrong_product_type] reason=${reason} url=${urlSlice}`);
      logger.info("[PRODUCT_SEARCH][rejected_wrong_product_type]", { reason, url: urlSlice });
      return reason;
    }
  } else if (!hasPositive && !skuInHay) {
    const reason = "source_shop_missing_product_type";
    console.log(`[PRODUCT_SEARCH][rejected_wrong_product_type] reason=${reason} url=${urlSlice}`);
    logger.info("[PRODUCT_SEARCH][rejected_wrong_product_type]", { reason, url: urlSlice });
    return reason;
  }

  return null;
}

function productSearchVisualMatchesSubCategory(visual, dimensions, expected) {
  if (!expected?.visualMode) return true;
  const fill = Number(visual?.productFillRatio ?? 0);
  const w = Number(dimensions?.width ?? 1);
  const h = Number(dimensions?.height ?? 1);
  const ar = w / Math.max(h, 1);

  if (fill < 0.18) return false;

  if (expected.visualMode === "swim_shorts") {
    if (ar < 0.55 && fill < 0.32) return false;
    if (fill < 0.22 && ar > 1.8) return false;
    return true;
  }

  if (expected.visualMode === "swimwear") {
    return fill >= 0.2;
  }

  return true;
}

const SERPER_IMAGES_RESULT_COUNT = 20;

/** site: queries run first (ecommerce before open web). */
const SERPER_PRIORITY_SITE_DOMAINS = [
  "aboutyou.sk",
  "zalando.sk",
  "nike.com",
  "footshop.sk",
  "aboutyou.com",
  "zalando.com",
  "adidas.com",
  "puma.com",
  "reserved.com",
  "cropp.com",
  "housebrand.com",
  "mohito.com",
  "sinsay.com",
  "answear.sk",
  "sizeer.sk",
  "a3sport.sk",
  "queens.sk",
  "jdsports",
  "footlocker",
  "urbanstore",
  "sportisimo.sk",
];

const PRODUCT_SEARCH_DOMAIN_SCORE_RULES = [
  { match: "aboutyou", score: 40, preferred: true },
  { match: "zalando", score: 35, preferred: true },
  { match: "nike", score: 35, preferred: true },
  { match: "footshop", score: 30, preferred: true },
  { match: "reserved", score: 25, preferred: true },
  { match: "mohito", score: 25, preferred: true },
  { match: "adidas", score: 28, preferred: true },
  { match: "puma", score: 28, preferred: true },
  { match: "cropp", score: 22, preferred: true },
  { match: "housebrand", score: 22, preferred: true },
  { match: "sinsay", score: 22, preferred: true },
  { match: "answear", score: 22, preferred: true },
  { match: "sizeer", score: 22, preferred: true },
  { match: "a3sport", score: 22, preferred: true },
  { match: "queens", score: 22, preferred: true },
  { match: "jdsports", score: 22, preferred: true },
  { match: "footlocker", score: 22, preferred: true },
  { match: "urbanstore", score: 20, preferred: true },
  { match: "sportisimo", score: 22, preferred: true },
  { match: "static.nike.com", score: 35, preferred: true },
  { match: "ebay", score: -40, preferred: false },
  { match: "pinterest", score: -80, preferred: false },
  { match: "instagram", score: -100, preferred: false },
  { match: "tiktok", score: -100, preferred: false },
];

const PRODUCT_SEARCH_PORTRAIT_URL_HINTS = [
  "headshot",
  "portrait",
  "lifestyle",
  "lookbook",
  "editorial",
  "street-style",
  "street_style",
  "streetwear",
  "campaign",
  "runway",
  "selfie",
  "outdoor",
  "beauty-shot",
  "beauty_shot",
];

/** Normalize host + path for CDN URL equality (drops query/hash). */
function normalizeComparableProductImageUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    u.hash = "";
    let path = decodeURIComponent(u.pathname.replace(/\/+/g, "/"));
    if (path.endsWith("/") && path.length > 1) path = path.slice(0, -1);
    return `${u.hostname.toLowerCase()}${path.toLowerCase()}`;
  } catch (_) {
    const base = String(raw || "").trim().split("?")[0].split("#")[0];
    try {
      return decodeURIComponent(base).toLowerCase();
    } catch (__) {
      return base.toLowerCase();
    }
  }
}

function productSearchUrlsMatchSeed(seedUrl, candidateUrl) {
  const s = normalizeComparableProductImageUrl(seedUrl);
  const c = normalizeComparableProductImageUrl(candidateUrl);
  return s.length > 0 && c.length > 0 && s === c;
}

async function imageBuffersNearDuplicateRgb(
  seedBuf,
  candBuf,
  rmseThreshold = 12
) {
  if (!seedBuf || !candBuf) return { nearDup: false, rmse: null };

  async function downs(buf) {
    const { data } = await sharp(buf)
      .resize(48, 48, { fit: "cover", position: "centre" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return Buffer.from(data);
  }

  try {
    const [aBuf, bBuf] = await Promise.all([downs(seedBuf), downs(candBuf)]);
    if (aBuf.length !== bBuf.length || !aBuf.length)
      return { nearDup: false, rmse: null };

    let sse = 0;
    const n = aBuf.length;
    for (let i = 0; i < n; i++) {
      const d = aBuf[i] - bBuf[i];
      sse += d * d;
    }
    const rmse = Math.sqrt(sse / n);
    return { nearDup: rmse < rmseThreshold, rmse: Number(rmse.toFixed(2)) };
  } catch (_) {
    return { nearDup: false, rmse: null };
  }
}

function productSearchUrlSuggestsPortraitOrLifestyle(url) {
  const u = String(url || "").toLowerCase();
  if (!u) return false;
  if (PRODUCT_SEARCH_PORTRAIT_URL_HINTS.some((h) => u.includes(h))) return true;
  if (u.includes("/face/") || u.includes("-face-") || u.endsWith("/face")) return true;
  return false;
}

function productSearchSourceDomainScore(url, pageLink = "") {
  const blob = `${url} ${pageLink} ${productSearchSourceHost(url)} ${productSearchSourceHost(pageLink)}`.toLowerCase();
  let score = 0;
  let label = "";
  let preferred = false;

  for (const rule of PRODUCT_SEARCH_DOMAIN_SCORE_RULES) {
    if (blob.includes(rule.match)) {
      if (Math.abs(rule.score) > Math.abs(score)) {
        score = rule.score;
        label = rule.match;
        preferred = rule.preferred === true;
      }
    }
  }

  return { score, label, preferred };
}

function productSearchRetailerBonus(url, visual) {
  const domain = productSearchSourceDomainScore(url);
  const breakdown = {};
  let bonus = domain.score;
  if (domain.label) breakdown[`domain_${domain.label}`] = domain.score;

  // Adidas packshots often use grey/off-white — do not require high whiteBackgroundRatio.
  const u = String(url || "").toLowerCase();
  if (!u.includes("assets.adidas.com") && visual?.whiteBackgroundRatio >= 0.38) {
    bonus += 20;
    breakdown.ecommerce_white_bg = 20;
  }

  return { bonus, breakdown, preferred: domain.preferred, domainLabel: domain.label };
}

function productSearchUrlHasAdidasProductTypeTerm(url, expected) {
  const hay = String(url || "").toLowerCase();
  const terms = [
    ...(expected?.expectedTerms || []),
    "plavecke_sortky",
    "plavecke",
    "plavky",
    "swim",
    "shorts",
    "short",
    "sortky",
  ];
  return terms.some((term) => {
    const t = String(term || "").toLowerCase().trim();
    if (!t) return false;
    if (t.includes(" ")) return hay.includes(t);
    return hay.includes(t);
  });
}

function productSearchIsAdidasLaydownPackshotUrl(url) {
  const u = String(url || "").toLowerCase();
  return (
    u.includes("laydown") ||
    u.includes("01_laydown") ||
    u.includes("hover") ||
    (u.includes("product") && u.includes("assets.adidas.com"))
  );
}

/** Official Adidas CDN packshot — grey bg OK; no high whiteBackgroundRatio required. */
function productSearchIsAdidasOfficialPackshot(url, visual, dimensions, expected) {
  if (!visual) return false;
  const u = String(url || "").toLowerCase();
  if (!u.includes("assets.adidas.com")) return false;

  const sku = String(expected?.sku || "").trim().toUpperCase();
  if (!sku || !u.includes(sku.toLowerCase())) return false;

  if (!productSearchUrlHasAdidasProductTypeTerm(url, expected)) return false;

  const faceRatio = Number(visual.skinFaceRatio ?? 0);
  if (faceRatio > 0.01) return false;

  if (dimensions?.portraitLike === true) return false;

  if (Number(visual.productFillRatio ?? 0) < 0.35) return false;

  return true;
}

function logProductSearchAcceptedAdidasLaydownPackshot({
  phaseLabel,
  url,
  visual,
  dimensions,
  candidateScore,
}) {
  const candUrlSlice = String(url || "").slice(0, 280);
  const line =
    `[PRODUCT_SEARCH][accepted_adidas_laydown_packshot] phase=${phaseLabel} ` +
    `score=${candidateScore ?? "?"} fill=${visual?.productFillRatio ?? "?"} ` +
    `white=${visual?.whiteBackgroundRatio ?? "?"} url=${candUrlSlice}`;
  console.log(line);
  logger.info("[PRODUCT_SEARCH][accepted_adidas_laydown_packshot]", {
    phase: phaseLabel,
    candidateScore,
    productFillRatio: visual?.productFillRatio,
    whiteBackgroundRatio: visual?.whiteBackgroundRatio,
    skinFaceRatio: visual?.skinFaceRatio,
    portraitLike: dimensions?.portraitLike,
    url: candUrlSlice,
  });
}

function productSearchIsEcommerceProductShot(visual) {
  if (!visual) return false;
  return (
    visual.productFillRatio >= PRODUCT_SEARCH_ECOMMERCE_MIN_FILL &&
    visual.centeredProductRatio >= PRODUCT_SEARCH_ECOMMERCE_MIN_CENTER &&
    visual.whiteBackgroundRatio >= PRODUCT_SEARCH_ECOMMERCE_MIN_WHITE_BG
  );
}

function productSearchCandidateHasModel(visual) {
  if (!visual) return false;
  return (
    visual.skinToneRatio >= 0.012 ||
    visual.fullStandingModel === true ||
    visual.skinFaceRatio >= 0.03
  );
}

/** Reject portrait/lifestyle only — not standard ecommerce model shots. */
function productSearchRejectsPortraitOrLifestyle(url, visual, dimensions) {
  if (!visual) return "no_visual_analysis";
  if (productSearchUrlSuggestsPortraitOrLifestyle(url)) return "url_portrait_or_lifestyle";

  if (visual.productFillRatio < PRODUCT_SEARCH_ECOMMERCE_MIN_FILL) {
    return "clothing_too_small";
  }

  if (visual.skinFaceRatio >= 0.12) return "face_dominates";
  if (visual.skinFaceRatio >= 0.08 && visual.productFillRatio < 0.32) {
    return "face_dominates";
  }

  if (
    dimensions?.portraitLike &&
    dimensions?.substantial &&
    visual.skinFaceRatio >= 0.06 &&
    visual.productFillRatio < 0.38
  ) {
    return "portrait_headshot";
  }

  if (
    visual.whiteBackgroundRatio < 0.2 &&
    visual.colorVarianceHigh &&
    visual.skinToneRatio > 0.03
  ) {
    return "lifestyle_scene";
  }

  if (visual.skinToneRatio >= 0.09 && visual.productFillRatio < 0.3) {
    return "multiple_people_or_busy_scene";
  }

  return null;
}

/** Accept flat packshot OR standard ecommerce shot (model on clean background OK). */
function productSearchIsAcceptableProductImage(url, visual, dimensions, expected) {
  if (!visual) return false;
  if (productSearchRejectsPortraitOrLifestyle(url, visual, dimensions)) return false;

  if (expected && productSearchIsAdidasOfficialPackshot(url, visual, dimensions, expected)) {
    return true;
  }

  if (isLikelyFlatPackshot(visual)) return true;
  if (productSearchIsEcommerceProductShot(visual)) return true;
  if (visual.ecommerceProductShot === true) return true;

  return false;
}

/** Score — retailer bonuses; soft model penalties; hard reject portrait cues only. */
function scoreProductSearchCandidate(url, visual, dimensions) {
  const breakdown = {};
  let score = 0;
  const u = String(url || "").toLowerCase();
  const ecommerce = productSearchIsEcommerceProductShot(visual);

  const retailer = productSearchRetailerBonus(url, visual);
  score += retailer.bonus;
  Object.assign(breakdown, retailer.breakdown);

  if (productSearchUrlSuggestsPortraitOrLifestyle(url)) {
    score -= 100;
    breakdown.portrait_url = -100;
  }
  if (u.includes("headshot") || (u.includes("portrait") && !ecommerce)) {
    score -= 100;
    breakdown.portrait = -100;
  }

  if (visual) {
    if (u.includes("assets.adidas.com") && u.includes("laydown")) {
      score += 40;
      breakdown.adidas_laydown_packshot = 40;
    }
    if (visual.productFillRatio >= PRODUCT_SEARCH_ECOMMERCE_MIN_FILL) {
      score += 60;
      breakdown.product_fill = 60;
    }
    if (visual.centeredProductRatio >= PRODUCT_SEARCH_ECOMMERCE_MIN_CENTER) {
      score += 20;
      breakdown.centered_object = 20;
    }
    if (visual.whiteBackgroundRatio >= PRODUCT_SEARCH_ECOMMERCE_MIN_WHITE_BG) {
      score += 30;
      breakdown.white_background = 30;
    }
    if (visual.isolatedProduct || visual.ecommerceProductShot) {
      score += 15;
      breakdown.ecommerce_shot = 15;
    }

    if (visual.skinFaceRatio >= 0.12) {
      score -= 100;
      breakdown.face_dominates = -100;
    } else if (visual.skinFaceRatio >= 0.08 && visual.productFillRatio < 0.32) {
      score -= 60;
      breakdown.face_dominates = -60;
    } else if (visual.skinFaceRatio >= 0.05 && !ecommerce) {
      score -= 25;
      breakdown.face_soft = -25;
    }

    if (ecommerce && productSearchCandidateHasModel(visual)) {
      score += 25;
      breakdown.model_white_bg_ecommerce = 25;
    } else if (productSearchCandidateHasModel(visual)) {
      score -= 15;
      breakdown.model_soft = -15;
    }

    if (visual.productFillRatio < PRODUCT_SEARCH_ECOMMERCE_MIN_FILL) {
      score -= 80;
      breakdown.clothing_small = -80;
    }
  }

  return { score, breakdown };
}

function logProductSearchRejectedPortrait({
  phaseLabel,
  reason,
  url,
  visual,
  dimensions,
  candidateScore,
}) {
  const candUrlSlice = String(url || "").slice(0, 280);
  const line =
    `[PRODUCT_SEARCH][rejected_portrait] phase=${phaseLabel} reason=${reason} ` +
    `score=${candidateScore ?? "?"} fill=${visual?.productFillRatio ?? "?"} ` +
    `face=${visual?.skinFaceRatio ?? "?"} url=${candUrlSlice}`;
  console.log(line);
  logger.info("[PRODUCT_SEARCH][rejected_portrait]", {
    phase: phaseLabel,
    reason,
    candidateScore,
    productFillRatio: visual?.productFillRatio,
    skinFaceRatio: visual?.skinFaceRatio,
    whiteBackgroundRatio: visual?.whiteBackgroundRatio,
    portraitLike: dimensions?.portraitLike,
    url: candUrlSlice,
  });
}

function logProductSearchAcceptedModelProduct({
  phaseLabel,
  url,
  score,
  visual,
  source,
  sourceHost,
}) {
  const candUrlSlice = String(url || "").slice(0, 280);
  const line =
    `[PRODUCT_SEARCH][accepted_model_product] phase=${phaseLabel} score=${score} ` +
    `fill=${visual?.productFillRatio ?? "?"} white=${visual?.whiteBackgroundRatio ?? "?"} ` +
    `url=${candUrlSlice}`;
  console.log(line);
  logger.info("[PRODUCT_SEARCH][accepted_model_product]", {
    phase: phaseLabel,
    score,
    source,
    sourceHost,
    productFillRatio: visual?.productFillRatio,
    centeredProductRatio: visual?.centeredProductRatio,
    whiteBackgroundRatio: visual?.whiteBackgroundRatio,
    url: candUrlSlice,
  });
}

function logProductSearchCandidateScore({ phaseLabel, url, scoreResult, visual }) {
  const line =
    `[PRODUCT_SEARCH][candidate_score] phase=${phaseLabel} total=${scoreResult.score} ` +
    `breakdown=${JSON.stringify(scoreResult.breakdown)} url=${String(url || "").slice(0, 200)}`;
  console.log(line);
  logger.info("[PRODUCT_SEARCH][candidate_score]", {
    phase: phaseLabel,
    total: scoreResult.score,
    breakdown: scoreResult.breakdown,
    productFill: visual?.productFillRatio,
    centered: visual?.centeredProductRatio,
    whiteBg: visual?.whiteBackgroundRatio,
    url: String(url || "").slice(0, 200),
  });
}

const SERPER_IMAGES_ENDPOINT = "https://google.serper.dev/images";

function getSerperApiConfig() {
  let configKey = "";
  try {
    const serperCfg = functions.config()?.serper;
    configKey = String(serperCfg?.api_key || "").trim();
  } catch (e) {
    logger.warn("[PRODUCT_SEARCH][serper_config_read_error]", {
      message: e?.message || String(e),
    });
  }

  const apiKey = String(process.env.SERPER_API_KEY || configKey || "").trim();
  return { apiKey, configKey };
}

/** Logs before Serper image search (never logs API key value). */
function logProductSearchSerperStartup() {
  const { apiKey, configKey } = getSerperApiConfig();

  console.log("[PRODUCT_SEARCH][serper_key_exists]", !!apiKey);
  console.log("[PRODUCT_SEARCH][serper_key_length]", apiKey?.length || 0);

  const keyFromEnv = Boolean(String(process.env.SERPER_API_KEY || "").trim());
  console.log("[PRODUCT_SEARCH][serper_key_from_env]", keyFromEnv);
  console.log("[PRODUCT_SEARCH][serper_key_from_functions_config]", !!configKey);

  logger.info("[PRODUCT_SEARCH][serper_startup]", {
    keyExists: !!apiKey,
    keyLength: apiKey?.length || 0,
    keyFromEnv,
    keyFromFunctionsConfig: !!configKey,
  });

  if (!apiKey) {
    console.log("[PRODUCT_SEARCH][serper_disabled]");
    logger.warn("[PRODUCT_SEARCH][serper_disabled]");
  }
}

function extractProductSkuFromText(text, sourceUrl = "") {
  const blob = `${text} ${sourceUrl}`.toUpperCase();
  const patterns = [
    /\b([A-Z]{2}[A-Z0-9]{4}-\d{3})\b/,
    /\b([A-Z]{2,4}\d{4,8}-\d{2,4})\b/,
    /\b([A-Z]{2}\d{4,6})\b/,
  ];
  for (const re of patterns) {
    const m = blob.match(re);
    if (m && m[1]) return m[1];
  }
  try {
    const parts = new URL(sourceUrl).pathname.split("/").filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const seg = parts[i].toUpperCase().replace(/\.HTML$/i, "");
      const nike = seg.match(/^([A-Z]{2}[A-Z0-9]{4}-\d{3})$/);
      if (nike) return nike[1];
      const adidas = seg.match(/^([A-Z]{2}\d{4,6})$/);
      if (adidas) return adidas[1];
    }
  } catch (_) {}
  return "";
}

function productSearchSourceHost(url) {
  try {
    return new URL(String(url || "")).hostname.replace(/^www\./i, "");
  } catch (_) {
    return "";
  }
}

function shortenTitleForSkuSearchQuery(title) {
  const words = String(title || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return words.slice(0, 4).join(" ");
}

/** Ecommerce site: queries first, then open-web SKU fallbacks (never SKU-only). */
function buildSerperImageSearchQueries({ sku, brand, title, subCategoryKey = "" }) {
  const s = String(sku || "").trim().toUpperCase();
  const b = String(brand || "").trim();
  const productName = shortenTitleForSkuSearchQuery(title);
  const queries = [];
  if (!s) return queries;

  const sub = String(subCategoryKey || "").trim();
  const spec = PRODUCT_SEARCH_SUBCATEGORY_EXPECTATIONS[sub];
  const typePhrase =
    sub === "plavecke_sortky"
      ? "swim shorts"
      : spec
        ? "swimwear"
        : productName || "product";

  const brandSkuType = b ? `${b} ${typePhrase} ${s}` : `${typePhrase} ${s}`;
  queries.push(brandSkuType);

  for (const site of SERPER_PRIORITY_SITE_DOMAINS) {
    queries.push(`${brandSkuType} site:${site}`);
  }

  if (b && productName) {
    queries.push(`${b} ${productName} ${s}`.slice(0, 140));
  }

  return [...new Set(queries.map((q) => q.trim()).filter(Boolean))];
}

function buildProductSearchQueries({ sku, brand, title, colors }) {
  const skuFirst = buildSerperImageSearchQueries({ sku, brand, title });
  if (skuFirst.length) return skuFirst;

  const queries = [];
  const s = String(sku || "").trim().toUpperCase();
  const b = String(brand || "").trim();
  const t = String(title || "").trim();
  const colorWord = Array.isArray(colors) && colors.length ? String(colors[0]) : "";

  if (s) {
    queries.push(s);
    if (b) queries.push(`${b} ${s}`);
  }
  if (b && t) {
    let q = `${b} ${t}`;
    if (colorWord) q += ` ${colorWord}`;
    queries.push(q.slice(0, 140));
  } else if (t) {
    queries.push(t.slice(0, 140));
  }
  return [...new Set(queries.filter(Boolean))].slice(0, 6);
}

function scoreProductSearchCandidateUrl(url, pageLink = "") {
  const u = String(url || "").toLowerCase();
  if (!u || !isValidHttpUrl(url)) return -999;

  let score = productSearchSourceDomainScore(url, pageLink).score;
  if (u.includes("face") || u.includes("portrait") || u.includes("headshot")) score -= 100;
  if (u.includes("model") || u.includes("athlete")) score -= 40;
  if (u.includes("lifestyle") || u.includes("editorial") || u.includes("lookbook")) {
    score -= 50;
  }
  if (u.includes("onbody") || u.includes("on-body") || u.includes("worn")) score -= 50;
  if (urlHasStrongPersonHints(url)) score -= 30;

  if (u.includes("packshot") || u.includes("pack-shot") || u.includes("flat")) score += 20;
  if (u.includes("product") && !u.includes("model")) score += 15;
  if (u.endsWith(".png")) score += 30;
  if (u.includes("white") || u.includes("transparent")) score += 10;

  return score;
}


function parseSerperImageHits(json) {
  const images = Array.isArray(json?.images) ? json.images : [];
  const hits = [];

  for (const img of images) {
    const imageUrl = String(img?.imageUrl || "").trim();
    const imageLink = String(img?.imageLink || img?.link || "").trim();
    const source = String(img?.source || "").trim();
    const domain = String(img?.domain || "").trim();
    const url = imageUrl || imageLink;
    if (!url || !isValidHttpUrl(url)) continue;

    const sourceHost =
      domain.replace(/^www\./i, "") ||
      productSearchSourceHost(imageLink) ||
      productSearchSourceHost(url);

    hits.push({ imageUrl, imageLink, source, domain, url, sourceHost });
  }

  return hits;
}

async function fetchSerperImagesForQuery(query) {
  const { apiKey } = getSerperApiConfig();
  if (!apiKey || !query) {
    return [];
  }

  const rawQuery = String(query || "").trim();
  console.log("[PRODUCT_SEARCH][serper_query]", rawQuery);
  logger.info("[PRODUCT_SEARCH][serper_query]", { query: rawQuery.slice(0, 200) });

  try {
    const res = await fetch(SERPER_IMAGES_ENDPOINT, {
      method: "POST",
      headers: {
        "X-API-KEY": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ q: rawQuery, num: SERPER_IMAGES_RESULT_COUNT }),
    });

    const status = res.status;
    const statusText = res.statusText || "";
    let bodyText = "";
    try {
      bodyText = await res.text();
    } catch (readErr) {
      bodyText = `(failed to read response body: ${readErr?.message || readErr})`;
    }

    if (!res.ok) {
      console.log("[PRODUCT_SEARCH][serper_http_status]", status, statusText);
      console.log("[PRODUCT_SEARCH][serper_error_body]", bodyText.slice(0, 1000));
      logger.warn("[PRODUCT_SEARCH][serper_http_error]", {
        status,
        statusText,
        query: rawQuery.slice(0, 120),
        errorBody: bodyText.slice(0, 1000),
      });
      return [];
    }

    let json;
    try {
      json = JSON.parse(bodyText);
    } catch (parseErr) {
      console.log(
        "[PRODUCT_SEARCH][serper_parse_error]",
        parseErr?.message || String(parseErr)
      );
      return [];
    }

    const hits = parseSerperImageHits(json);
    if (!hits.length) {
      logger.info("[PRODUCT_SEARCH][serper_empty_results]", {
        query: rawQuery.slice(0, 120),
      });
    }
    return hits;
  } catch (e) {
    const msg = e?.message || String(e);
    console.log("[PRODUCT_SEARCH][serper_http_status] network_error");
    console.log("[PRODUCT_SEARCH][serper_error_body]", msg.slice(0, 1000));
    logger.warn("[PRODUCT_SEARCH][serper_error]", {
      message: msg,
      query: rawQuery.slice(0, 80),
    });
    return [];
  }
}

async function collectSerperImageCandidatesFirst({ sku, brand, title, subCategoryKey = "" }) {
  const seen = new Set();
  const candidates = [];
  const queries = buildSerperImageSearchQueries({ sku, brand, title, subCategoryKey });
  const { apiKey } = getSerperApiConfig();

  if (!apiKey) {
    console.log("[PRODUCT_SEARCH][serper_skipped] reason=no_api_key");
    return { candidates, queries };
  }

  console.log("[PRODUCT_SEARCH][using_serper_first]");
  logger.info("[PRODUCT_SEARCH][using_serper_first]", {
    sku,
    queryCount: queries.length,
    siteQueryCount: SERPER_PRIORITY_SITE_DOMAINS.length,
    resultCount: SERPER_IMAGES_RESULT_COUNT,
  });

  const siteQueries = queries.filter((q) => q.includes("site:"));
  const fallbackQueries = queries.filter((q) => !q.includes("site:"));

  const runQueryBatch = async (batch) => {
    for (const q of batch) {
      const hits = await fetchSerperImagesForQuery(q);
      for (const hit of hits) {
      const url = String(hit.url || "").trim();
      if (!url || !isValidHttpUrl(url) || seen.has(url)) continue;
      seen.add(url);

      const domainScore = productSearchSourceDomainScore(url, hit.imageLink);
      if (domainScore.preferred) {
        const pd =
          `[PRODUCT_SEARCH][preferred_domain_hit] domain=${domainScore.label} score=${domainScore.score} ` +
          `query=${q.slice(0, 100)} url=${url.slice(0, 200)}`;
        console.log(pd);
        logger.info("[PRODUCT_SEARCH][preferred_domain_hit]", {
          domain: domainScore.label,
          domainScore: domainScore.score,
          query: q.slice(0, 120),
          url: url.slice(0, 240),
          imageLink: String(hit.imageLink || "").slice(0, 240),
        });
      }

      const sr =
        `[PRODUCT_SEARCH][serper_result] imageUrl=${String(hit.imageUrl || "").slice(0, 200)} ` +
        `imageLink=${String(hit.imageLink || "").slice(0, 200)} ` +
        `source=${String(hit.source || "").slice(0, 80)} ` +
        `domain=${String(hit.domain || hit.sourceHost || "").slice(0, 80)} domainScore=${domainScore.score}`;
      console.log(sr);
      logger.info("[PRODUCT_SEARCH][serper_result]", {
        imageUrl: String(hit.imageUrl || "").slice(0, 240),
        imageLink: String(hit.imageLink || "").slice(0, 240),
        source: hit.source || "",
        domain: hit.domain || hit.sourceHost || "",
        domainScore: domainScore.score,
        domainLabel: domainScore.label,
        query: q.slice(0, 120),
      });

        candidates.push({
          url,
          source: "serper_images",
          sourceHost: hit.sourceHost || hit.domain || productSearchSourceHost(url),
          query: q,
          imageUrl: hit.imageUrl,
          imageLink: hit.imageLink,
          serperSource: hit.source,
          serperDomain: hit.domain,
          domainScore: domainScore.score,
          domainLabel: domainScore.label,
          preferredDomain: domainScore.preferred,
        });
      }
    }
  };

  await runQueryBatch(siteQueries);

  const preferredHits = candidates.filter((c) => c.preferredDomain).length;
  if (preferredHits === 0) {
    console.log("[PRODUCT_SEARCH][serper_open_web_fallback] reason=no_preferred_domain_hits");
    logger.info("[PRODUCT_SEARCH][serper_open_web_fallback]", {
      siteQueries: siteQueries.length,
      candidatesSoFar: candidates.length,
    });
    await runQueryBatch(fallbackQueries);
  }

  candidates.sort((a, b) => (b.domainScore ?? 0) - (a.domainScore ?? 0));

  const countLine = `[PRODUCT_SEARCH][serper_candidate_count] ${candidates.length}`;
  console.log(countLine);
  logger.info(countLine);

  return { candidates, queries };
}

async function collectPageGalleryCandidates(sourceUrl, context = {}) {
  const candidates = [];
  const seen = new Set();

  if (!sourceUrl || !sourceUrl.includes("://")) {
    return candidates;
  }

  const shopHost = productSearchSourceHost(sourceUrl);
  const isNike = shopHost.includes("nike");
  const isAdidas = shopHost.includes("adidas");
  if (isNike) {
    console.log("[PRODUCT_SEARCH][nike_gallery_fallback]");
    logger.info("[PRODUCT_SEARCH][nike_gallery_fallback]", { sourceUrl: sourceUrl.slice(0, 160) });
  }
  if (isAdidas) {
    console.log("[PRODUCT_SEARCH][adidas_page_gallery]");
    logger.info("[PRODUCT_SEARCH][adidas_page_gallery]", { sourceUrl: sourceUrl.slice(0, 160) });
  }

  console.log("[PRODUCT_SEARCH][page_gallery_start]");
  logger.info("[PRODUCT_SEARCH][page_gallery_start]", { shopHost });

  const expected = buildProductSearchExpectation({
    sourceUrl,
    brand: context.brand || "",
    title: context.title || "",
    subCategoryKey: context.subCategoryKey || "",
    sku: context.sku || "",
  });

  try {
    const pageHtml = await fetchProductPageHtml(sourceUrl);
    const meta = extractStrategy1Metadata(pageHtml);
    const jsonLd = extractStrategy2JsonLd(pageHtml);
    const signals = {
      slug: { hostname: shopHost },
      metadata: { ...meta, raw: meta.raw || meta },
      jsonLd,
    };
    const list = buildProductImageCandidatesList(sourceUrl, pageHtml, signals);
    for (const c of list) {
      const url = String(c.url || "").trim();
      if (!url || !isValidHttpUrl(url) || seen.has(url)) continue;
      if (expected.requireProductTypeMatch) {
        const typeReject = productSearchRejectsWrongProductType(url, { title: meta.title || "" }, expected);
        if (typeReject) continue;
      }
      seen.add(url);
      candidates.push({
        url,
        source: `page_${c.source}`,
        sourceHost: productSearchSourceHost(url) || shopHost,
        title: meta.title || "",
      });
    }
  } catch (e) {
    logger.warn("[PRODUCT_SEARCH][page_candidates_error]", {
      message: e?.message || String(e),
    });
  }

  logger.info("[PRODUCT_SEARCH][page_gallery_count]", { count: candidates.length });
  return candidates;
}

async function tryEvaluateProductSearchCandidates({
  uid,
  itemId,
  seed,
  seedBuf,
  candidates,
  phaseLabel,
  expected = null,
}) {
  const ranked = [...candidates]
    .map((c) => {
      const fromSourceShop =
        expected && productSearchCandidateFromSourceShop(c.url, expected) ? 40 : 0;
      const pageGalleryBoost =
        String(c.source || "").startsWith("page_") && fromSourceShop > 0 ? 25 : 0;
      return {
        ...c,
        urlScore:
          scoreProductSearchCandidateUrl(c.url, c.imageLink) +
          (c.domainScore ?? 0) +
          (c.preferredDomain ? 15 : 0) +
          (c.source === "serper_images" ? 8 : 0) +
          fromSourceShop +
          pageGalleryBoost,
      };
    })
    .sort((a, b) => b.urlScore - a.urlScore);

  let hadCandidateInspection = false;

  for (const c of ranked) {
    if ((c.urlScore ?? 0) < 5) {
      const rej = `[PRODUCT_SEARCH][candidate_rejected] phase=${phaseLabel} reason=low_url_score url=${String(c.url).slice(0, 200)}`;
      console.log(rej);
      logger.info(rej);
      continue;
    }

    const candUrlSlice = String(c.url || "").slice(0, 280);
    console.log(`[PRODUCT_SEARCH][candidate_url] ${candUrlSlice}`);
    logger.info("[PRODUCT_SEARCH][candidate_url]", {
      url: candUrlSlice,
      source: c.source,
      phase: phaseLabel,
    });

    if (seed && productSearchUrlsMatchSeed(seed, c.url)) {
      hadCandidateInspection = true;
      const rej =
        `[PRODUCT_SEARCH][candidate_rejected] phase=${phaseLabel} reason=same_url_as_seed url=${candUrlSlice}`;
      console.log(rej);
      logger.info(rej);
      continue;
    }

    if (expected) {
      const typeReject = productSearchRejectsWrongProductType(c.url, c, expected);
      if (typeReject) {
        const rej =
          `[PRODUCT_SEARCH][candidate_rejected] phase=${phaseLabel} reason=${typeReject} url=${candUrlSlice}`;
        console.log(rej);
        logger.info(rej);
        continue;
      }
    }

    try {
      const { buf: candBuf } = await downloadProductImageBuffer(c.url);
      hadCandidateInspection = true;

      let nearDup = false;
      let dupRmse = null;
      if (seedBuf) {
        ({ nearDup, rmse: dupRmse } = await imageBuffersNearDuplicateRgb(seedBuf, candBuf));
      }

      const dimensions = await analyzeImageDimensionsForPerson(candBuf);
      const visual = await analyzeVisualPersonHeuristics(candBuf);
      const scoreResult = scoreProductSearchCandidate(c.url, visual, dimensions);
      logProductSearchCandidateScore({
        phaseLabel,
        url: c.url,
        scoreResult,
        visual,
      });

      if (nearDup) {
        const rej =
          `[PRODUCT_SEARCH][candidate_rejected] phase=${phaseLabel} reason=near_duplicate_seed rmse=${dupRmse} url=${candUrlSlice}`;
        console.log(rej);
        logger.info(rej);
        continue;
      }

      const portraitReject = productSearchRejectsPortraitOrLifestyle(
        c.url,
        visual,
        dimensions
      );
      if (portraitReject) {
        logProductSearchRejectedPortrait({
          phaseLabel,
          reason: portraitReject,
          url: c.url,
          visual,
          dimensions,
          candidateScore: scoreResult.score,
        });
        const rej =
          `[PRODUCT_SEARCH][candidate_rejected] phase=${phaseLabel} reason=${portraitReject} sourceHost=${c.sourceHost || ""} url=${candUrlSlice}`;
        console.log(rej);
        logger.info(rej);
        continue;
      }

      const totalScore = scoreResult.score;
      const adidasPackshot =
        expected &&
        productSearchIsAdidasOfficialPackshot(c.url, visual, dimensions, expected);
      const acceptable =
        productSearchIsAcceptableProductImage(c.url, visual, dimensions, expected) ||
        adidasPackshot;

      if (adidasPackshot && productSearchIsAdidasLaydownPackshotUrl(c.url)) {
        logProductSearchAcceptedAdidasLaydownPackshot({
          phaseLabel,
          url: c.url,
          visual,
          dimensions,
          candidateScore: totalScore,
        });
      }

      if (!acceptable) {
        logProductSearchRejectedPortrait({
          phaseLabel,
          reason: "not_ecommerce_product_shot",
          url: c.url,
          visual,
          dimensions,
          candidateScore: totalScore,
        });
        const rej =
          `[PRODUCT_SEARCH][candidate_rejected] phase=${phaseLabel} reason=not_ecommerce_product_shot score=${totalScore} url=${candUrlSlice}`;
        console.log(rej);
        logger.info(rej);
        continue;
      }

      if (expected && !productSearchVisualMatchesSubCategory(visual, dimensions, expected)) {
        const rej =
          `[PRODUCT_SEARCH][candidate_rejected] phase=${phaseLabel} reason=visual_mismatch_subcategory url=${candUrlSlice}`;
        console.log(rej);
        logger.info(rej);
        continue;
      }

      if (scoreResult.breakdown.face_dominates === -100 || scoreResult.breakdown.portrait_url === -100) {
        logProductSearchRejectedPortrait({
          phaseLabel,
          reason: "portrait_score_penalty",
          url: c.url,
          visual,
          dimensions,
          candidateScore: totalScore,
        });
        continue;
      }

      if (totalScore < PRODUCT_SEARCH_GOOD_SCORE) {
        const rej =
          `[PRODUCT_SEARCH][candidate_rejected] phase=${phaseLabel} reason=score_below_threshold score=${totalScore} url=${candUrlSlice}`;
        console.log(rej);
        logger.info(rej);
        continue;
      }

      let productBuffer = candBuf;
      try {
        productBuffer = await buildProductPhotoBuffer(candBuf);
      } catch (_) {}

      let nearDupAfterProcess = false;
      let dupRmse2 = null;
      if (seedBuf && productBuffer) {
        ({ nearDup: nearDupAfterProcess, rmse: dupRmse2 } =
          await imageBuffersNearDuplicateRgb(seedBuf, productBuffer));
      }

      if (nearDupAfterProcess) {
        const rej =
          `[PRODUCT_SEARCH][candidate_rejected] phase=${phaseLabel} reason=near_duplicate_after_processing rmse=${dupRmse2} url=${candUrlSlice}`;
        console.log(rej);
        logger.info(rej);
        continue;
      }

      const postVisual = await analyzeVisualPersonHeuristics(productBuffer);
      const postDimensions = await analyzeImageDimensionsForPerson(productBuffer);
      const postScoreResult = scoreProductSearchCandidate(c.url, postVisual, postDimensions);
      logProductSearchCandidateScore({
        phaseLabel: `${phaseLabel}_post`,
        url: c.url,
        scoreResult: postScoreResult,
        visual: postVisual,
      });

      const postReject = productSearchRejectsPortraitOrLifestyle(
        c.url,
        postVisual,
        postDimensions
      );
      if (postReject) {
        logProductSearchRejectedPortrait({
          phaseLabel,
          reason: `after_processing_${postReject}`,
          url: c.url,
          visual: postVisual,
          dimensions: postDimensions,
          candidateScore: postScoreResult.score,
        });
        continue;
      }
      const postAcceptable =
        productSearchIsAcceptableProductImage(
          c.url,
          postVisual,
          postDimensions,
          expected
        ) ||
        (expected &&
          productSearchIsAdidasOfficialPackshot(
            c.url,
            postVisual,
            postDimensions,
            expected
          ));
      if (!postAcceptable) {
        logProductSearchRejectedPortrait({
          phaseLabel,
          reason: "after_processing_not_ecommerce_shot",
          url: c.url,
          visual: postVisual,
          dimensions: postDimensions,
          candidateScore: postScoreResult.score,
        });
        continue;
      }

      const preHadModel = productSearchCandidateHasModel(visual);
      let remnantPerson = false;
      try {
        remnantPerson = await cutoutContainsPersonRemnants(productBuffer);
      } catch (_) {}
      if (remnantPerson && !preHadModel) {
        logProductSearchRejectedPortrait({
          phaseLabel,
          reason: "after_processing_face_or_skin_remnants",
          url: c.url,
          visual: postVisual,
          dimensions: postDimensions,
          candidateScore: postScoreResult.score,
        });
        continue;
      }

      if (preHadModel && productSearchIsEcommerceProductShot(visual)) {
        logProductSearchAcceptedModelProduct({
          phaseLabel,
          url: c.url,
          score: totalScore,
          visual,
          source: c.source,
          sourceHost: c.sourceHost,
        });
      }

      const acceptLine =
        `[PRODUCT_SEARCH][selected_clean_packshot] phase=${phaseLabel} source=${c.source} sourceHost=${c.sourceHost || ""} score=${totalScore} url=${candUrlSlice}`;
      console.log(acceptLine);
      logger.info("[PRODUCT_SEARCH][selected_clean_packshot]", {
        phase: phaseLabel,
        source: c.source,
        sourceHost: c.sourceHost || "",
        score: totalScore,
        url: candUrlSlice,
      });

      const stagedUrl = await uploadProductLinkStagingImage(uid, productBuffer, { itemId });
      console.log("[PRODUCT_SEARCH][selected_image_url]", stagedUrl);
      logger.info("[PRODUCT_SEARCH][selected_image_url]", { url: stagedUrl.slice(0, 280) });
      return {
        found: true,
        productImageUrl: stagedUrl,
        cleanImageUrl: stagedUrl,
        sourceCandidateUrl: c.url,
        hadCandidateInspection,
        winner: {
          url: c.url,
          source: c.source,
          sourceHost: c.sourceHost,
          score: totalScore,
          phase: phaseLabel,
        },
      };
    } catch (e) {
      const rej =
        `[PRODUCT_SEARCH][candidate_rejected] phase=${phaseLabel} reason=download_failed message=${e?.message || String(e)} url=${candUrlSlice}`;
      console.log(rej);
      logger.info(rej);
    }
  }

  return { found: false, hadCandidateInspection };
}

async function runSourcePageOnlyImageSearch({
  uid,
  itemId,
  sourceUrl,
  seedImage,
  sku,
  brand,
  title,
  subCategoryKey,
}) {
  const expected = buildProductSearchExpectation({
    sourceUrl,
    brand,
    title,
    subCategoryKey,
    sku,
  });
  const pageCandidates = await collectPageGalleryCandidates(sourceUrl, {
    brand,
    title,
    subCategoryKey,
    sku,
  });
  let seedBuf = null;
  const seed = String(seedImage || "").trim();
  if (seed && isValidHttpUrl(seed)) {
    try {
      ({ buf: seedBuf } = await downloadProductImageBuffer(seed));
    } catch (_) {}
  }
  return tryEvaluateProductSearchCandidates({
    uid,
    itemId,
    seed,
    seedBuf,
    candidates: pageCandidates,
    phaseLabel: "source_page_only",
    expected,
  });
}

async function runProductImageWebSearch({
  uid,
  itemId,
  sourceUrl,
  seedImage,
  sku,
  brand,
  title,
  colors,
  subCategoryKey = "",
}) {
  logProductSearchSerperStartup();

  const resolvedSku =
    String(sku || "").trim() ||
    extractProductSkuFromText(`${title} ${brand}`, sourceUrl);

  const expected = buildProductSearchExpectation({
    sourceUrl,
    brand,
    title,
    subCategoryKey,
    sku: resolvedSku,
  });

  const skuLine = `[PRODUCT_SEARCH][sku] ${resolvedSku || "(empty)"}`;
  console.log(skuLine);
  logger.info(skuLine);

  logger.info("[PRODUCT_SEARCH][sku_meta]", { sku: resolvedSku || null });
  const searchStartMsg = `[PRODUCT_SEARCH][search_start] itemId=${itemId || "?"} sku=${
    resolvedSku || "(empty)"
  }`;
  console.log(searchStartMsg);
  logger.info(searchStartMsg);

  logger.info("[PRODUCT_SEARCH][status]", { phase: "searching" });

  const seed = String(seedImage || "").trim();
  const adidasFirst = isAdidasProductSourceUrl(sourceUrl);

  logger.info("[PRODUCT_SEARCH][seed_url]", { url: seed.slice(0, 280) });
  if (adidasFirst) {
    console.log("[PRODUCT_SEARCH][adidas_source_gallery_first]");
    logger.info("[PRODUCT_SEARCH][adidas_source_gallery_first]", {
      sourceUrl: sourceUrl.slice(0, 160),
    });
  }

  let seedBuf = null;
  if (seed && isValidHttpUrl(seed)) {
    try {
      ({ buf: seedBuf } = await downloadProductImageBuffer(seed));
    } catch (e) {
      logger.warn("[PRODUCT_SEARCH][seed_download_error]", {
        message: e?.message || String(e),
      });
    }
  }

  let hadCandidateInspection = false;

  const evaluatePageGallery = async () => {
    const pageCandidates = await collectPageGalleryCandidates(sourceUrl, {
      brand,
      title,
      subCategoryKey,
      sku: resolvedSku,
    });
    return tryEvaluateProductSearchCandidates({
      uid,
      itemId,
      seed,
      seedBuf,
      candidates: pageCandidates,
      phaseLabel: "page_gallery",
      expected,
    });
  };

  const evaluateSerper = async () => {
    if (!resolvedSku) return { found: false, hadCandidateInspection: false };
    const { candidates: serperCandidates } = await collectSerperImageCandidatesFirst({
      sku: resolvedSku,
      brand,
      title,
      subCategoryKey,
    });
    return tryEvaluateProductSearchCandidates({
      uid,
      itemId,
      seed,
      seedBuf,
      candidates: serperCandidates,
      phaseLabel: "serper_images",
      expected,
    });
  };

  if (adidasFirst) {
    const pageOutcome = await evaluatePageGallery();
    hadCandidateInspection =
      hadCandidateInspection || pageOutcome.hadCandidateInspection === true;
    if (pageOutcome.found) {
      logger.info("[PRODUCT_SEARCH][winner]", pageOutcome.winner || {});
      logger.info("[PRODUCT_SEARCH][status]", { phase: "found", via: "page_gallery" });
      return {
        found: true,
        productImageUrl: pageOutcome.productImageUrl,
        cleanImageUrl: pageOutcome.cleanImageUrl,
        sourceCandidateUrl: pageOutcome.sourceCandidateUrl,
        sku: resolvedSku,
        hadCandidateInspection,
      };
    }

    if (seed && isValidHttpUrl(seed)) {
      console.log("[PRODUCT_SEARCH][adidas_skip_serper_valid_seed]");
      logger.info("[PRODUCT_SEARCH][adidas_skip_serper_valid_seed]", {
        seed: seed.slice(0, 200),
      });
      return {
        found: false,
        sku: resolvedSku,
        hadCandidateInspection,
        skipSerperValidSeed: true,
      };
    }

    const serperOutcome = await evaluateSerper();
    hadCandidateInspection =
      hadCandidateInspection || serperOutcome.hadCandidateInspection === true;
    if (serperOutcome.found) {
      logger.info("[PRODUCT_SEARCH][winner]", serperOutcome.winner || {});
      logger.info("[PRODUCT_SEARCH][status]", { phase: "found", via: "serper_images" });
      return {
        found: true,
        productImageUrl: serperOutcome.productImageUrl,
        cleanImageUrl: serperOutcome.cleanImageUrl,
        sourceCandidateUrl: serperOutcome.sourceCandidateUrl,
        sku: resolvedSku,
        hadCandidateInspection,
      };
    }
    logger.info("[PRODUCT_SEARCH][serper_phase_complete]", {
      accepted: false,
      inspected: serperOutcome.hadCandidateInspection === true,
    });
  } else {
    if (resolvedSku) {
      const serperOutcome = await evaluateSerper();
      hadCandidateInspection =
        hadCandidateInspection || serperOutcome.hadCandidateInspection === true;
      if (serperOutcome.found) {
        logger.info("[PRODUCT_SEARCH][winner]", serperOutcome.winner || {});
        logger.info("[PRODUCT_SEARCH][status]", { phase: "found", via: "serper_images" });
        return {
          found: true,
          productImageUrl: serperOutcome.productImageUrl,
          cleanImageUrl: serperOutcome.cleanImageUrl,
          sourceCandidateUrl: serperOutcome.sourceCandidateUrl,
          sku: resolvedSku,
          hadCandidateInspection,
        };
      }
      logger.info("[PRODUCT_SEARCH][serper_phase_complete]", {
        accepted: false,
        inspected: serperOutcome.hadCandidateInspection === true,
      });
    }

    const pageOutcome = await evaluatePageGallery();
    hadCandidateInspection =
      hadCandidateInspection || pageOutcome.hadCandidateInspection === true;
    if (pageOutcome.found) {
      logger.info("[PRODUCT_SEARCH][winner]", pageOutcome.winner || {});
      logger.info("[PRODUCT_SEARCH][status]", { phase: "found", via: "page_gallery" });
      return {
        found: true,
        productImageUrl: pageOutcome.productImageUrl,
        cleanImageUrl: pageOutcome.cleanImageUrl,
        sourceCandidateUrl: pageOutcome.sourceCandidateUrl,
        sku: resolvedSku,
        hadCandidateInspection,
      };
    }
  }

  logger.info("[PRODUCT_SEARCH][true_packshot_found]", { value: false });
  logger.info("[PRODUCT_SEARCH][status]", { phase: "no_good_match" });
  return {
    found: false,
    sku: resolvedSku,
    hadCandidateInspection,
  };
}

// ---------------------------------------------------------------------------
// Product-link image: person detect + rembg + e-shop product photo (reuse)
// ---------------------------------------------------------------------------
const PERSON_IMAGE_KEYWORDS = [
  "model",
  "athlete",
  "worn",
  "look",
  "lookbook",
  "lifestyle",
  "onbody",
  "on-body",
  "editorial",
  "campaign",
  "styling",
  "outfit",
];

const PERSON_CONFIDENCE_THRESHOLD = 0.85;

const RETAILERS_LIKELY_ON_BODY = [
  "nike.com",
  "nike.",
  "zara.com",
  "zara.",
  "adidas.com",
  "adidas.",
  "hm.com",
  "asos.",
  "uniqlo.",
  "puma.com",
];

async function buildProductPhotoBuffer(
  cutoutBuffer,
  opts = {}
) {
  const ITEM_MAX = opts.itemMax ?? 880;
  const BG = opts.bg ?? "#FFFFFF";
  const SHADOW_DY = opts.shadowDy ?? 22;
  const SHADOW_BLUR = opts.shadowBlur ?? 16;
  const SHADOW_OPACITY = opts.shadowOpacity ?? 0.2;
  const PAD = opts.pad ?? 40;

  const trimmed = await sharp(cutoutBuffer)
    .ensureAlpha()
    .trim({ threshold: 12 })
    .png()
    .toBuffer();

  const resizedItem = await sharp(trimmed)
    .resize(ITEM_MAX, ITEM_MAX, { fit: "inside" })
    .png()
    .toBuffer({ resolveWithObject: true });

  const rw = resizedItem.info.width || 1;
  const rh = resizedItem.info.height || 1;
  const CANVAS = Math.min(1024, Math.max(rw, rh) + PAD * 2);
  const x = Math.floor((CANVAS - rw) / 2);
  const y = Math.floor((CANVAS - rh) / 2);

  const b64 = resizedItem.data.toString("base64");

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}">
  <defs>
    <filter id="ds" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="${SHADOW_DY}" stdDeviation="${SHADOW_BLUR}"
        flood-color="black" flood-opacity="${SHADOW_OPACITY}" />
    </filter>
  </defs>
  <rect width="100%" height="100%" fill="${BG}" />
  <image
    href="data:image/png;base64,${b64}"
    x="${x}"
    y="${y}"
    width="${rw}"
    height="${rh}"
    filter="url(#ds)"
  />
</svg>`.trim();

  return sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
}

/** Wardrobe tile pipeline after Serper picks a clean ecommerce image. */
async function finalizeSerperSelectedWardrobeImage({
  uid,
  itemId,
  imageUrl,
  title = "",
  brand = "",
}) {
  console.log("[PRODUCT_SEARCH][selected_clean_image_needs_cleanup]");
  logger.info("[PRODUCT_SEARCH][selected_clean_image_needs_cleanup]", {
    itemId,
    url: String(imageUrl || "").slice(0, 240),
  });

  const { buf } = await downloadProductImageBuffer(imageUrl);
  const garmentHint = inferGarmentRegionHint(`${title} ${brand}`);
  let productBuffer = buf;
  let cutoutBuffer = null;

  try {
    const visual = await analyzeVisualPersonHeuristics(buf);
    const hasModel = productSearchCandidateHasModel(visual);
    const whiteBg = visual.whiteBackgroundRatio >= 0.3;
    const { buf: rembgInput, contentType } = await resizeImageBufferForRembg(buf);

    if (hasModel || whiteBg) {
      try {
        cutoutBuffer = await removeBackgroundWithRetry({
          buf: rembgInput,
          contentType,
        });
        productBuffer = await buildProductPhotoBuffer(cutoutBuffer);
      } catch (rembgErr) {
        logger.warn("[PRODUCT_SEARCH][serper_rembg_fallback]", {
          message: rembgErr?.message || String(rembgErr),
        });
        productBuffer = await buildProductPhotoBuffer(rembgInput);
      }
    } else {
      productBuffer = await buildProductPhotoBuffer(rembgInput);
    }
  } catch (layoutErr) {
    logger.warn("[PRODUCT_SEARCH][serper_layout_fallback]", {
      message: layoutErr?.message || String(layoutErr),
      garmentHint,
    });
    try {
      productBuffer = await buildProductPhotoBuffer(buf);
    } catch (_) {
      productBuffer = buf;
    }
  }

  const productImageUrl = await uploadProductLinkStagingImage(uid, productBuffer, {
    itemId,
    suffix: "product",
  });

  let cleanImageUrl = productImageUrl;
  let cutoutImageUrl = productImageUrl;
  if (cutoutBuffer) {
    try {
      cleanImageUrl = await uploadProductLinkStagingImage(uid, cutoutBuffer, {
        itemId,
        suffix: "cutout",
      });
      cutoutImageUrl = cleanImageUrl;
    } catch (_) {}
  }

  console.log("[PRODUCT_SEARCH][cleanup_after_serper_done]");
  logger.info("[PRODUCT_SEARCH][cleanup_after_serper_done]", {
    itemId,
    productImageUrl: productImageUrl.slice(0, 240),
    cleanImageUrl: cleanImageUrl.slice(0, 240),
  });

  return { productImageUrl, cleanImageUrl, cutoutImageUrl };
}

function imageMetadataSuggestsPerson(imageUrl, extraText = "") {
  const blob = `${imageUrl} ${extraText}`.toLowerCase();
  return PERSON_IMAGE_KEYWORDS.some((k) => blob.includes(k));
}

function retailerLikelyUsesModelShots(hostname) {
  const h = String(hostname || "").toLowerCase();
  return RETAILERS_LIKELY_ON_BODY.some((r) => h.includes(r));
}

function shouldRunPersonDetection(imageUrl, hostname, extraText = "") {
  if (!imageUrl || !isValidHttpUrl(imageUrl)) return false;
  if (imageMetadataSuggestsPerson(imageUrl, extraText)) return true;
  if (retailerLikelyUsesModelShots(hostname)) return true;
  return false;
}

function isSkinTonePixel(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return (
    r > 95 &&
    g > 40 &&
    b > 20 &&
    max - min > 15 &&
    Math.abs(r - g) > 15 &&
    r > g &&
    r > b
  );
}

function parseVisionTrueFalse(text) {
  const raw = String(text || "").trim().toLowerCase();
  if (raw === "true" || raw === "yes") return true;
  if (raw === "false" || raw === "no") return false;
  const parsed = extractFirstJsonObjectGlobal(text);
  if (parsed && typeof parsed === "object") {
    if (parsed.person === true || parsed.contains_person === true) return true;
    if (parsed.person === false || parsed.contains_person === false) return false;
  }
  const wordTrue = /\btrue\b/.test(raw);
  const wordFalse = /\bfalse\b/.test(raw);
  if (wordTrue && !wordFalse) return true;
  if (wordFalse && !wordTrue) return false;
  return null;
}

async function analyzeImageDimensionsForPerson(buf) {
  const meta = await sharp(buf).metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (!width || !height) {
    return {
      portraitLike: false,
      substantial: false,
      notFlatPackshot: false,
    };
  }
  const portraitLike = height >= width * 1.05;
  const substantial = height >= 320 && width >= 200;
  const aspect = height / width;
  const notFlatPackshot = portraitLike || aspect > 0.75;
  return { portraitLike, substantial, notFlatPackshot, width, height };
}

async function analyzeVisualPersonHeuristics(buf) {
  const { data, info } = await sharp(buf)
    .resize(160, 160, { fit: "inside" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width || 1;
  const h = info.height || 1;
  const pixels = w * h;
  let skinPixels = 0;
  let skinUpper = 0;
  let upperPixels = 0;
  let skinFace = 0;
  let facePixels = 0;
  let skinCenter = 0;
  let centerPixels = 0;
  let skinMid = 0;
  let midPixels = 0;
  let skinLower = 0;
  let lowerPixels = 0;
  let skinBandUpper = 0;
  let bandUpperPx = 0;
  let skinBandMid = 0;
  let bandMidPx = 0;
  let skinBandLower = 0;
  let bandLowerPx = 0;
  let whitePixels = 0;
  let productPixels = 0;
  let centerProduct = 0;
  let centerZone = 0;
  let shoeDark = 0;
  let shoeZonePx = 0;
  let varianceSum = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      varianceSum += Math.abs(lum - 128);

      const isWhiteBg = r > 238 && g > 238 && b > 238;
      const isLightBg = lum > 225 && Math.max(r, g, b) - Math.min(r, g, b) < 28;
      if (isWhiteBg) whitePixels++;

      const inFace = y < h * 0.26;
      const inCenter =
        y >= h * 0.22 && y < h * 0.72 && x >= w * 0.18 && x < w * 0.82;
      const inMid = y >= h * 0.18 && y < h * 0.88;
      const inLower = y >= h * 0.62;
      const inShoeZone = y >= h * 0.76;
      const inCenterZone =
        y >= h * 0.2 && y < h * 0.8 && x >= w * 0.2 && x < w * 0.8;
      const inBandUpper = y < h * 0.33;
      const inBandMid = y >= h * 0.33 && y < h * 0.66;
      const inBandLower = y >= h * 0.66;

      if (inFace) facePixels++;
      if (inCenter) centerPixels++;
      if (inMid) midPixels++;
      if (inLower) lowerPixels++;
      if (y < h * 0.45) upperPixels++;
      if (inBandUpper) bandUpperPx++;
      if (inBandMid) bandMidPx++;
      if (inBandLower) bandLowerPx++;
      if (inShoeZone) shoeZonePx++;
      if (inCenterZone) centerZone++;

      if (!isWhiteBg && !isLightBg) productPixels++;
      if (inCenterZone && !isWhiteBg && !isLightBg) centerProduct++;

      const isSkin = isSkinTonePixel(r, g, b);
      if (isSkin) {
        skinPixels++;
        if (y < h * 0.45) skinUpper++;
        if (inFace) skinFace++;
        if (inCenter) skinCenter++;
        if (inMid) skinMid++;
        if (inLower) skinLower++;
        if (inBandUpper) skinBandUpper++;
        if (inBandMid) skinBandMid++;
        if (inBandLower) skinBandLower++;
      } else if (inShoeZone && lum < 95 && !isLightBg) {
        shoeDark++;
      }
    }
  }

  const skinToneRatio = skinPixels / pixels;
  const skinUpperRatio = skinUpper / Math.max(upperPixels, 1);
  const skinInUpperRegion = skinUpperRatio >= 0.05;
  const skinFaceRatio = skinFace / Math.max(facePixels, 1);
  const skinCenterRatio = skinCenter / Math.max(centerPixels, 1);
  const skinMidRatio = skinMid / Math.max(midPixels, 1);
  const skinLowerRatio = skinLower / Math.max(lowerPixels, 1);
  const skinBandUpperRatio = skinBandUpper / Math.max(bandUpperPx, 1);
  const skinBandMidRatio = skinBandMid / Math.max(bandMidPx, 1);
  const skinBandLowerRatio = skinBandLower / Math.max(bandLowerPx, 1);
  const shoeZoneSignal = shoeDark / Math.max(shoeZonePx, 1);
  const whiteBackgroundRatio = whitePixels / pixels;
  const productFillRatio = productPixels / pixels;
  const centeredProductRatio = centerProduct / Math.max(centerZone, 1);
  const colorVarianceHigh = varianceSum / pixels > 28;
  const limbLikeEdges = skinToneRatio >= 0.03 && colorVarianceHigh;

  let distributedSkinBands = 0;
  if (skinBandUpperRatio >= 0.02) distributedSkinBands++;
  if (skinBandMidRatio >= 0.02) distributedSkinBands++;
  if (skinBandLowerRatio >= 0.02) distributedSkinBands++;

  const fullStandingModel =
    distributedSkinBands >= 2 &&
    (skinLowerRatio >= 0.018 || shoeZoneSignal >= 0.07) &&
    skinToneRatio >= 0.012;

  const ecommerceProductShot =
    productFillRatio >= PRODUCT_SEARCH_ECOMMERCE_MIN_FILL &&
    centeredProductRatio >= PRODUCT_SEARCH_ECOMMERCE_MIN_CENTER &&
    whiteBackgroundRatio >= PRODUCT_SEARCH_ECOMMERCE_MIN_WHITE_BG;

  const isolatedProduct =
    productFillRatio >= 0.2 &&
    productFillRatio <= 0.82 &&
    centeredProductRatio >= 0.48 &&
    (skinToneRatio < 0.012 || ecommerceProductShot) &&
    skinFaceRatio < 0.08 &&
    !fullStandingModel;

  return {
    skinToneRatio,
    skinUpperRatio,
    skinInUpperRegion,
    skinFaceRatio,
    skinCenterRatio,
    skinMidRatio,
    skinLowerRatio,
    skinBandUpperRatio,
    skinBandMidRatio,
    skinBandLowerRatio,
    shoeZoneSignal,
    distributedSkinBands,
    fullStandingModel,
    ecommerceProductShot,
    productFillRatio,
    centeredProductRatio,
    isolatedProduct,
    whiteBackgroundRatio,
    colorVarianceHigh,
    limbLikeEdges,
  };
}

function isLikelyFlatPackshot(visual) {
  return (
    visual.skinToneRatio < 0.022 &&
    (visual.skinFaceRatio == null || visual.skinFaceRatio < 0.04) &&
    (visual.skinCenterRatio == null || visual.skinCenterRatio < 0.035) &&
    visual.whiteBackgroundRatio > 0.52 &&
    !visual.skinInUpperRegion
  );
}

/**
 * Multi-step person detection for product-link cleanup.
 * Returns confidence that a visible model/person is present (0–1).
 */
async function assessPersonInProductImage({
  imageUrl,
  apiKey,
  hostname = "",
  pageTitle = "",
  productUrl = "",
  skipVision = false,
  imageBuffer = null,
}) {
  const metadataText = `${pageTitle} ${productUrl}`.trim();
  const reasons = [];
  let personConfidence = 0;
  let visionAnswer = null;

  // 1) Lightweight vision prompt (skipped in fast cleanup — no OpenAI)
  if (!skipVision && apiKey && imageUrl && isValidHttpUrl(imageUrl)) {
    const prompt =
      "Does image contain a visible human/model wearing clothing?\n" +
      "Answer only true or false.";

    try {
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          temperature: 0,
          max_tokens: 8,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                {
                  type: "image_url",
                  image_url: { url: imageUrl, detail: "low" },
                },
              ],
            },
          ],
        }),
      });

      if (response.ok) {
        const aiJson = await response.json();
        const text = aiJson?.choices?.[0]?.message?.content || "";
        visionAnswer = parseVisionTrueFalse(text);
        if (visionAnswer === true) {
          personConfidence = Math.max(personConfidence, 0.93);
          reasons.push("vision_true");
        } else if (visionAnswer === false) {
          personConfidence = Math.max(personConfidence, 0.38);
          reasons.push("vision_false");
        } else {
          personConfidence = Math.max(personConfidence, 0.58);
          reasons.push("vision_uncertain");
        }
      } else {
        reasons.push("vision_http_error");
        personConfidence = Math.max(personConfidence, 0.58);
      }
    } catch (e) {
      reasons.push("vision_error");
      personConfidence = Math.max(personConfidence, 0.58);
      logger.warn("[PRODUCT_IMAGE][person_detect_error]", {
        message: e?.message || String(e),
      });
    }
  } else {
    reasons.push(skipVision ? "vision_skipped_fast" : "vision_skipped");
    personConfidence = Math.max(personConfidence, 0.58);
  }

  // 3) URL / metadata signals (independent of AI page metadata)
  if (imageMetadataSuggestsPerson(imageUrl, metadataText)) {
    personConfidence = Math.max(personConfidence, 0.78);
    reasons.push("url_metadata");
  }
  if (retailerLikelyUsesModelShots(hostname) || retailerLikelyUsesModelShots(productUrl)) {
    personConfidence = Math.max(personConfidence, 0.82);
    reasons.push("retailer_model_shot");
  }

  let visual = null;
  let dimensions = null;

  // 2) Image dimensions + 4) visual heuristics
  try {
    let buf = imageBuffer;
    if (!buf) {
      const downloaded = await downloadProductImageBuffer(imageUrl);
      buf = downloaded.buf;
    }
    dimensions = await analyzeImageDimensionsForPerson(buf);
    if (dimensions.portraitLike && dimensions.substantial) {
      personConfidence = Math.max(personConfidence, 0.76);
      reasons.push("portrait_dimensions");
    }
    if (dimensions.notFlatPackshot) {
      personConfidence = Math.max(personConfidence, 0.72);
      reasons.push("non_packshot_layout");
    }

    visual = await analyzeVisualPersonHeuristics(buf);
    if (visual.skinToneRatio >= 0.06) {
      personConfidence = Math.max(personConfidence, 0.87);
      reasons.push("skin_tones");
    }
    if (visual.skinInUpperRegion) {
      personConfidence = Math.max(personConfidence, 0.89);
      reasons.push("upper_body_skin");
    }
    if (visual.limbLikeEdges) {
      personConfidence = Math.max(personConfidence, 0.85);
      reasons.push("limb_heuristic");
    }
    if (visual.colorVarianceHigh && visual.skinToneRatio >= 0.04) {
      personConfidence = Math.max(personConfidence, 0.84);
      reasons.push("face_region_heuristic");
    }
  } catch (e) {
    reasons.push("image_heuristic_skipped");
    logger.warn("[PRODUCT_IMAGE][person_heuristic_error]", {
      message: e?.message || String(e),
    });
  }

  // 5) Decide + safety fallback — prefer rembg over skipping model shots
  const rawConfidence = personConfidence;
  let containsPerson = true;

  const retailerModelShop =
    retailerLikelyUsesModelShots(hostname) ||
    retailerLikelyUsesModelShots(productUrl);

  const packshotVisionFalse = skipVision ? false : visionAnswer === false;
  if (
    !retailerModelShop &&
    visual &&
    isLikelyFlatPackshot(visual) &&
    packshotVisionFalse &&
    rawConfidence < PERSON_CONFIDENCE_THRESHOLD
  ) {
    containsPerson = false;
    personConfidence = 0.2;
    reasons.push("flat_packshot_no_person");
  } else if (rawConfidence < PERSON_CONFIDENCE_THRESHOLD) {
    containsPerson = true;
    reasons.push("safety_fallback");
    personConfidence = PERSON_CONFIDENCE_THRESHOLD;
  } else {
    containsPerson = true;
  }

  const reason = reasons.join("+") || "unknown";
  logger.info("[PRODUCT_IMAGE][person_confidence]", {
    confidence: Number(personConfidence.toFixed(3)),
    visionAnswer,
    hostname: String(hostname || "").slice(0, 80),
  });
  logger.info("[PRODUCT_IMAGE][person_reason]", { reason });

  return {
    containsPerson,
    personConfidence,
    personReason: reason,
    visionAnswer,
  };
}

async function downloadProductImageBuffer(imageUrl) {
  const res = await fetch(imageUrl, {
    redirect: "follow",
    headers: {
      "User-Agent":
        "Mozilla/5.0 (compatible; OutfitOfTheDayBot/1.0; +https://outfitoftheday.app)",
      Accept: "image/*,*/*;q=0.8",
    },
  });
  if (!res.ok) {
    const err = new Error(`image download failed ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const contentType = String(res.headers.get("content-type") || "image/jpeg");
  return { buf, contentType };
}

const PREPARE_REMBG_MAX_WIDTH = 1200;

/** Resize/compress before rembg to cut latency and payload size. */
async function resizeImageBufferForRembg(buf) {
  const meta = await sharp(buf).metadata();
  const width = meta.width || 0;
  const pipeline = sharp(buf);
  const needsResize = width > PREPARE_REMBG_MAX_WIDTH;
  const out = needsResize
    ? pipeline.resize(PREPARE_REMBG_MAX_WIDTH, null, {
        fit: "inside",
        withoutEnlargement: true,
      })
    : pipeline;
  const resized = await out.jpeg({ quality: 85, mozjpeg: true }).toBuffer();
  return { buf: resized, contentType: "image/jpeg", width, outWidth: needsResize ? PREPARE_REMBG_MAX_WIDTH : width };
}

/**
 * Product-link cleanup: prefer packshot gallery image; else crop garment region
 * before rembg and validate person/face was removed.
 */
async function runPrepareProductLinkImagePipeline({
  uid,
  itemId,
  url,
  imageUrl,
  hostname = "",
  pageTitle = "",
  apiKey = null,
}) {
  const t0 = Date.now();
  const elapsed = () => Date.now() - t0;
  const logPrep = (step, extra = {}) =>
    logger.info(`[PREPARE_PRODUCT_IMAGE]${step}`, { ...extra, elapsedMs: elapsed() });

  const originalImageUrl = String(imageUrl || "").trim();
  const metadataText = `${pageTitle} ${url}`.trim();
  const host = String(hostname || url || "").toLowerCase();
  const garmentHint = inferGarmentRegionHint(`${pageTitle} ${url}`);

  try {
    logPrep("[start]", {
      imageUrl: originalImageUrl.slice(0, 160),
      hostname: host.slice(0, 80),
      garmentHint,
    });

    if (!originalImageUrl || !isValidHttpUrl(originalImageUrl)) {
      throw new Error("invalid imageUrl");
    }

    if (!shouldRunPersonDetection(originalImageUrl, host, metadataText)) {
      logPrep("[total_ms]", { ms: elapsed(), skipped: true });
      logPrep("[cleanup_succeeded]", { ok: true, path: "no_cleanup_needed" });
      return {
        containsPerson: false,
        needsCleanup: false,
        cleanImageUrl: null,
        productImageUrl: originalImageUrl,
        originalImageUrl,
        analysisImageUrl: originalImageUrl,
        cleanupSkipped: true,
        cleanupSucceeded: true,
        failureReason: null,
      };
    }

    let scoredCandidates = [
      {
        url: originalImageUrl,
        source: "client",
        index: 0,
        cleanupScore: scoreCleanupImageCandidate(originalImageUrl, {}),
      },
    ];

    if (url && url.includes("://")) {
      try {
        const pageHtml = await fetchProductPageHtml(url);
        const meta = extractStrategy1Metadata(pageHtml);
        const jsonLd = extractStrategy2JsonLd(pageHtml);
        if (!pageTitle) pageTitle = meta.title || jsonLd.name || "";
        const signals = {
          slug: { hostname: host },
          metadata: { ...meta, raw: meta.raw || meta },
          jsonLd,
        };
        scoredCandidates = buildProductImageCandidatesList(
          url,
          pageHtml,
          signals,
          [{ url: originalImageUrl, source: "client", index: 0 }]
        ).sort((a, b) => b.cleanupScore - a.cleanupScore);
      } catch (fetchErr) {
        logger.warn("[PREPARE_PRODUCT_IMAGE][page_fetch_failed]", {
          message: fetchErr?.message || String(fetchErr),
        });
      }
    }

    logPrep("[candidate_count]", { count: scoredCandidates.length });

    const packshot = await findPackshotFromCandidates(scoredCandidates);
    if (packshot) {
      logPrep("[selected_candidate_reason]", { reason: packshot.reason });
      logPrep("[person_detected]", { person: false, path: "packshot" });

      let packBuf = packshot.buf;
      if (!packBuf) {
        logPrep("[download_start]", { source: "packshot" });
        const dl = await downloadProductImageBuffer(packshot.url);
        packBuf = dl.buf;
        logPrep("[download_done]", { bytes: packBuf.length });
      }

      let productBuffer = packBuf;
      try {
        const { buf: resized } = await resizeImageBufferForRembg(packBuf);
        productBuffer = await buildProductPhotoBuffer(resized);
      } catch (_) {
        try {
          productBuffer = await buildProductPhotoBuffer(packBuf);
        } catch (__) {
          productBuffer = packBuf;
        }
      }

      logPrep("[upload_start]");
      const stagedUrl = await uploadProductLinkStagingImage(uid, productBuffer, { itemId });
      logPrep("[upload_done]", { url: stagedUrl.slice(0, 160) });
      logPrep("[cleanup_succeeded]", { ok: true, path: "packshot" });
      logPrep("[total_ms]", { ms: elapsed() });

      return {
        containsPerson: false,
        needsCleanup: true,
        cleanImageUrl: stagedUrl,
        productImageUrl: stagedUrl,
        originalImageUrl,
        analysisImageUrl: stagedUrl,
        cleanupFailed: false,
        cleanupSucceeded: true,
        failureReason: null,
      };
    }

    logPrep("[selected_candidate_reason]", {
      reason: "model_image_garment_crop",
      url: originalImageUrl.slice(0, 160),
    });

    logPrep("[download_start]");
    const { buf } = await downloadProductImageBuffer(originalImageUrl);
    logPrep("[download_done]", { bytes: buf.length });

    const personAssessment = await assessPersonInProductImage({
      imageUrl: originalImageUrl,
      apiKey: null,
      hostname: host,
      pageTitle,
      productUrl: url,
      skipVision: true,
      imageBuffer: buf,
    });

    logPrep("[person_detected]", {
      person: personAssessment.containsPerson === true,
      reason: personAssessment.personReason,
    });

    if (!personAssessment.containsPerson) {
      logPrep("[cleanup_succeeded]", { ok: true, path: "no_person_in_image" });
      logPrep("[total_ms]", { ms: elapsed() });
      return {
        containsPerson: false,
        needsCleanup: false,
        cleanImageUrl: null,
        productImageUrl: originalImageUrl,
        originalImageUrl,
        analysisImageUrl: originalImageUrl,
        cleanupSkipped: true,
        cleanupSucceeded: true,
        failureReason: null,
      };
    }

    logPrep("[garment_crop_start]", { garmentHint });
    let cropBox =
      (await requestGarmentCropBoxFromVision({
        imageUrl: originalImageUrl,
        apiKey,
        garmentHint,
        productTitle: pageTitle,
      })) || heuristicGarmentCropBox(garmentHint);
    logPrep("[garment_crop_box]", cropBox);

    const croppedBuf = await cropImageBufferNormalized(buf, cropBox);
    const { buf: rembgInput, contentType: rembgContentType } =
      await resizeImageBufferForRembg(croppedBuf);

    logPrep("[rembg_after_crop_start]", { inputBytes: rembgInput.length });
    const cleanBuffer = await removeBackgroundWithRetry({
      buf: rembgInput,
      contentType: rembgContentType,
    });
    logPrep("[rembg_done]", { bytes: cleanBuffer.length });

    const personRemnants = await cutoutContainsPersonRemnants(cleanBuffer);
    logPrep("[skin_or_face_removed]", { removed: !personRemnants });

    if (personRemnants) {
      logPrep("[failure_reason]", { reason: "person_not_removed" });
      logPrep("[cleanup_succeeded]", { ok: false });
      logPrep("[total_ms]", { ms: elapsed() });
      return buildCleanupFailureResult(originalImageUrl, "person_not_removed");
    }

    let productBuffer = cleanBuffer;
    try {
      productBuffer = await buildProductPhotoBuffer(cleanBuffer);
    } catch (cropErr) {
      logger.warn("[PREPARE_PRODUCT_IMAGE][crop_failed]", {
        message: cropErr?.message || String(cropErr),
      });
    }

    logPrep("[upload_start]");
    const stagedUrl = await uploadProductLinkStagingImage(uid, productBuffer, { itemId });
    logPrep("[upload_done]", { url: stagedUrl.slice(0, 160) });
    logPrep("[cleanup_succeeded]", { ok: true, path: "garment_crop_rembg" });
    logPrep("[total_ms]", { ms: elapsed() });

    return {
      containsPerson: true,
      needsCleanup: true,
      cleanImageUrl: stagedUrl,
      productImageUrl: stagedUrl,
      originalImageUrl,
      analysisImageUrl: stagedUrl,
      cleanupFailed: false,
      cleanupSucceeded: true,
      failureReason: null,
    };
  } catch (e) {
    logPrep("[error]", {
      message: e?.message || String(e),
      status: e?.status || null,
    });
    logPrep("[failure_reason]", { reason: "pipeline_error" });
    logPrep("[cleanup_succeeded]", { ok: false });
    logPrep("[total_ms]", { ms: elapsed() });
    return buildCleanupFailureResult(
      originalImageUrl,
      e?.message || "pipeline_error"
    );
  }
}

function buildStorageDownloadUrl(bucketName, path, token) {
  const encoded = encodeURIComponent(path);
  return `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encoded}?alt=media&token=${token}`;
}

/**
 * Upload product-link image to wardrobe_product/ with a Firebase download token
 * (same pattern as wardrobe_clean / wardrobe_product storage triggers).
 */
async function uploadProductLinkStagingImage(uid, buffer, opts = {}) {
  const bucket = storage.bucket();
  const bucketName = bucket.name;
  const id = crypto.randomUUID();
  const itemPart = opts.itemId ? `${String(opts.itemId)}_` : "";
  const suffixPart = opts.suffix ? `${String(opts.suffix)}_` : "";
  const path = `wardrobe_product/${uid}/product_link_${itemPart}${suffixPart}${id}.png`;
  const token = crypto.randomUUID();
  const file = bucket.file(path);

  await file.save(buffer, {
    contentType: "image/png",
    metadata: {
      metadata: {
        firebaseStorageDownloadTokens: token,
      },
    },
  });

  await file.setMetadata({
    metadata: {
      firebaseStorageDownloadTokens: token,
    },
  });

  const downloadUrl = buildStorageDownloadUrl(bucketName, path, token);
  if (!downloadUrl.includes("token=")) {
    throw new Error("uploadProductLinkStagingImage: missing download token in URL");
  }
  logger.info("[WARDROBE_IMAGE_PROCESS][download_url]", {
    url: downloadUrl.slice(0, 240),
    path,
  });
  return downloadUrl;
}

/**
 * Download product image, detect model/person shots, isolate clothing via rembg when needed.
 * Returns URLs for AI analysis and form display.
 */
async function prepareProductImageForAnalysis({
  uid,
  imageUrl,
  hostname,
  apiKey,
  pageTitle = "",
  productUrl = "",
}) {
  const originalImageUrl = String(imageUrl || "").trim();
  if (!originalImageUrl || !isValidHttpUrl(originalImageUrl)) {
    return {
      analysisImageUrl: "",
      productImageUrl: "",
      originalImageUrl: "",
      personDetected: false,
    };
  }

  const metadataText = `${pageTitle} ${productUrl}`.trim();
  const runDetect = shouldRunPersonDetection(
    originalImageUrl,
    hostname || productUrl,
    metadataText
  );
  if (!runDetect) {
    logger.info("[PRODUCT_IMAGE][analysis_image]", {
      source: "original",
      reason: "no_person_check_needed",
    });
    return {
      analysisImageUrl: originalImageUrl,
      productImageUrl: originalImageUrl,
      originalImageUrl,
      personDetected: false,
    };
  }

  const personAssessment = await assessPersonInProductImage({
    imageUrl: originalImageUrl,
    apiKey,
    hostname,
    pageTitle,
    productUrl,
  });
  const personDetected = personAssessment.containsPerson === true;

  logger.info("[PRODUCT_IMAGE][contains_person]", { person: personDetected });

  if (!personDetected) {
    logger.info("[PRODUCT_IMAGE][analysis_image]", {
      source: "original",
      reason: "no_person",
    });
    return {
      analysisImageUrl: originalImageUrl,
      productImageUrl: originalImageUrl,
      originalImageUrl,
      personDetected: false,
      personConfidence: personAssessment.personConfidence,
      personReason: personAssessment.personReason,
    };
  }

  try {
    logger.info("[PRODUCT_IMAGE][rembg_start]", {
      url: originalImageUrl.slice(0, 160),
    });
    const { buf } = await downloadProductImageBuffer(originalImageUrl);
    const { buf: rembgInput, contentType: rembgContentType } =
      await resizeImageBufferForRembg(buf);
    const cleanBuffer = await removeBackgroundWithRetry({
      buf: rembgInput,
      contentType: rembgContentType,
    });

    logger.info("[PRODUCT_IMAGE][crop_start]");
    let productBuffer = cleanBuffer;
    try {
      productBuffer = await buildProductPhotoBuffer(cleanBuffer);
      logger.info("[PRODUCT_IMAGE][clean_ready]");
    } catch (cropErr) {
      logger.warn("[PRODUCT_IMAGE][crop_failed]", {
        message: cropErr?.message || String(cropErr),
      });
    }

    const stagedUrl = await uploadProductLinkStagingImage(uid, productBuffer);
    logger.info("[PRODUCT_IMAGE][analysis_image]", {
      source: "cleaned",
      url: stagedUrl.slice(0, 200),
    });

    return {
      analysisImageUrl: stagedUrl,
      productImageUrl: stagedUrl,
      originalImageUrl,
      personDetected: true,
      personConfidence: personAssessment.personConfidence,
      personReason: personAssessment.personReason,
    };
  } catch (e) {
    logger.error("[PRODUCT_IMAGE][clean_failed]", {
      message: e?.message || String(e),
      status: e?.status || null,
    });
    return {
      analysisImageUrl: originalImageUrl,
      productImageUrl: originalImageUrl,
      originalImageUrl,
      personDetected: true,
      cleanFailed: true,
      personConfidence: personAssessment.personConfidence,
      personReason: personAssessment.personReason,
    };
  }
}

function extractJsonLdProductImages(product) {
  if (!product?.image) return [];
  const imgs = Array.isArray(product.image) ? product.image : [product.image];
  return imgs
    .map((img) =>
      typeof img === "string" ? img : String(img?.url || img?.contentUrl || "")
    )
    .filter((u) => u && isValidHttpUrl(u));
}

function extractAdidasAssetUrlsFromHtml(html) {
  const out = [];
  const seen = new Set();
  const blob = String(html || "");
  if (!blob) return out;

  const assetRe =
    /https?:\/\/assets\.adidas\.com\/[^"'\\\s<>]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\\\s<>]*)?/gi;
  let m;
  while ((m = assetRe.exec(blob))) {
    const u = String(m[0] || "").trim();
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
  }

  const nextMatch = blob.match(
    /<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (nextMatch && nextMatch[1]) {
    try {
      const json = JSON.parse(nextMatch[1]);
      const stack = [json];
      while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== "object") continue;
        if (Array.isArray(node)) {
          for (const item of node) stack.push(item);
          continue;
        }
        for (const [k, v] of Object.entries(node)) {
          if (typeof v === "string" && v.includes("assets.adidas.com")) {
            const hits = v.match(assetRe) || [];
            for (const hit of hits) {
              const u = String(hit).trim();
              if (u && !seen.has(u)) {
                seen.add(u);
                out.push(u);
              }
            }
          } else if (v && typeof v === "object") {
            stack.push(v);
          }
        }
      }
    } catch (_) {}
  }

  return out;
}

async function probeAdidasSkuImageUrls(sku) {
  const s = String(sku || "")
    .trim()
    .toUpperCase()
    .replace(/\.HTML$/i, "");
  if (!s || s.length < 4) return [];

  const templates = [
    `https://assets.adidas.com/images/h_600,f_auto,q_auto,fl_lossy,c_fill,g_auto/${s}_21_model.jpg`,
    `https://assets.adidas.com/images/w_600,f_auto,q_auto,fl_lossy,c_fill,g_auto/${s}_01_standard.jpg`,
    `https://assets.adidas.com/images/w_600,f_auto,q_auto,fl_lossy,c_fill,g_auto/${s}_010_21_model.jpg`,
    `https://assets.adidas.com/images/w_600,f_auto,q_auto/${s}_21_model.jpg`,
  ];

  const ok = [];
  for (const url of templates) {
    try {
      const res = await fetch(url, {
        method: "HEAD",
        redirect: "follow",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        },
      });
      const ct = String(res.headers.get("content-type") || "").toLowerCase();
      if (res.ok && ct.includes("image")) {
        ok.push(url);
      }
    } catch (_) {}
  }
  return ok;
}

function scoreAdidasSourceImageUrl(url, sku = "") {
  const u = String(url || "").toLowerCase();
  let score = scoreProductImageCandidate(url, { source: "gallery", isAdidas: true });
  if (u.includes("laydown_hover") || u.includes("01_laydown")) score += 60;
  else if (u.includes("laydown") || u.includes("hover")) score += 48;
  if (u.includes("plavecke_sortky")) score += 25;
  if (u.includes("_01_standard") || u.includes("standard")) score += 45;
  if (u.includes("packshot") || u.includes("flat")) score += 40;
  if (u.includes("_21_model") || u.includes("model")) score += 18;
  if (sku && u.includes(String(sku).toLowerCase())) score += 30;
  if (u.includes("lifestyle") || u.includes("lookbook")) score -= 40;
  return score;
}

function pickBestAdidasSourceSeedImage(candidates, sku = "") {
  const ranked = [...candidates]
    .filter((c) => c.url && isValidHttpUrl(c.url))
    .map((c) => ({
      ...c,
      score: scoreAdidasSourceImageUrl(c.url, sku) + (c.source === "og" ? 12 : 0),
    }))
    .sort((a, b) => b.score - a.score);
  return ranked[0] || null;
}

async function extractProductLinkSourcePage(url) {
  const sourceUrl = String(url || "").trim();
  const isAdidas = isAdidasProductSourceUrl(sourceUrl);
  const sku = extractProductSkuFromText("", sourceUrl);

  if (isAdidas) {
    console.log("[ADIDAS_SOURCE][fetch_start]", sourceUrl.slice(0, 200));
    logger.info("[ADIDAS_SOURCE][fetch_start]", { url: sourceUrl.slice(0, 200) });
  }

  const signals = await extractAllProductSignals(sourceUrl);
  let html = "";
  try {
    if (signals.fetchOk !== true) {
      html = await fetchProductPageHtml(sourceUrl);
    } else {
      html = await fetchProductPageHtml(sourceUrl).catch(() => "");
    }
  } catch (_) {
    html = "";
  }

  if (isAdidas) {
    const len = String(html || "").length;
    console.log("[ADIDAS_SOURCE][html_length]", len);
    logger.info("[ADIDAS_SOURCE][html_length]", { length: len });
  }

  const meta = signals.metadata?.raw || {};
  const ogImage = String(meta.ogImage || signals.metadata?.imageUrl || "").trim();
  const twitterImage = String(meta.twitterImage || "").trim();
  const jsonLdImages = extractJsonLdProductImages(signals.jsonLd?.product);

  if (isAdidas) {
    console.log("[ADIDAS_SOURCE][og_image]", ogImage.slice(0, 200));
    console.log("[ADIDAS_SOURCE][twitter_image]", twitterImage.slice(0, 200));
    console.log("[ADIDAS_SOURCE][jsonld_images_count]", jsonLdImages.length);
    logger.info("[ADIDAS_SOURCE][og_image]", { url: ogImage.slice(0, 200) });
    logger.info("[ADIDAS_SOURCE][twitter_image]", { url: twitterImage.slice(0, 200) });
    logger.info("[ADIDAS_SOURCE][jsonld_images_count]", { count: jsonLdImages.length });
  }

  const assetUrls = html ? extractAdidasAssetUrlsFromHtml(html) : [];
  if (isAdidas) {
    console.log("[ADIDAS_SOURCE][asset_images_count]", assetUrls.length);
    logger.info("[ADIDAS_SOURCE][asset_images_count]", { count: assetUrls.length });
  }

  const gallerySignals = {
    slug: signals.slug,
    metadata: { ...signals.metadata, raw: meta },
    jsonLd: signals.jsonLd,
  };
  const galleryList = html
    ? buildProductImageCandidatesList(sourceUrl, html, gallerySignals)
    : [];

  const candidates = [];
  const seen = new Set();
  const add = (imageUrl, source) => {
    const u = String(imageUrl || "").trim();
    if (!u || !isValidHttpUrl(u) || seen.has(u)) return;
    seen.add(u);
    candidates.push({ url: u, source });
  };

  if (ogImage) add(ogImage, "og");
  if (twitterImage) add(twitterImage, "twitter");
  for (const u of jsonLdImages) add(u, "jsonld");
  for (const c of galleryList) add(c.url, c.source || "gallery");
  for (const u of assetUrls) add(u, "adidas_asset");

  if (candidates.length === 0 && isAdidas && sku) {
    const probed = await probeAdidasSkuImageUrls(sku);
    for (const u of probed) add(u, "adidas_sku_probe");
  }

  const best = pickBestAdidasSourceSeedImage(candidates, sku);
  const seedImage = best?.url || "";

  if (seedImage) {
    console.log("[BACKEND_SOURCE_IMAGE][selected]", seedImage.slice(0, 280));
    logger.info("[BACKEND_SOURCE_IMAGE][selected]", { url: seedImage.slice(0, 280) });
  }

  if (isAdidas) {
    console.log("[ADIDAS_SOURCE][selected_seed_image]", seedImage.slice(0, 240));
    logger.info("[ADIDAS_SOURCE][selected_seed_image]", { url: seedImage.slice(0, 240) });
  }

  const heuristic = signals.heuristic || {};
  const slugBlob = [
    signals.slug?.joined || "",
    signals.slug?.path || "",
    signals.metadata?.title || "",
    signals.metadata?.description || "",
    signals.jsonLd?.name || "",
    signals.jsonLd?.description || "",
    seedImage,
  ].join(" ");
  const slugColors = matchSlugColors(slugBlob);
  const jdColors = Array.isArray(signals.jsonLd?.colors) ? signals.jsonLd.colors : [];
  const colors = [...new Set([...jdColors, ...slugColors])].filter(Boolean);

  return {
    sourceUrl,
    sku,
    seedImage,
    candidates,
    signals,
    heuristic,
    colors,
    fetchOk: signals.fetchOk === true || html.length > 1000,
  };
}

function extractGalleryImageUrls(html, pageUrl) {
  const out = [];
  const seen = new Set();

  function add(raw) {
    const u = String(raw || "").trim();
    if (!u || u.startsWith("data:")) return;
    try {
      const abs = u.startsWith("http") ? u : new URL(u, pageUrl).href;
      if (!isValidHttpUrl(abs)) return;
      if (seen.has(abs)) return;
      seen.add(abs);
      out.push(abs);
    } catch (_) {}
  }

  const imgRe =
    /<img[^>]+(?:src|data-src|data-original|data-lazy-src)=["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = imgRe.exec(html))) {
    add(m[1]);
  }

  const srcsetRe = /srcset=["']([^"']+)["']/gi;
  while ((m = srcsetRe.exec(html))) {
    const parts = m[1].split(",");
    for (const part of parts) {
      const url = part.trim().split(/\s+/)[0];
      add(url);
    }
  }

  return out.slice(0, 24);
}

function buildProductImageCandidatesList(pageUrl, html, signals, extra = []) {
  const host = String(signals?.slug?.hostname || "").toLowerCase();
  const isAboutYou = host.includes("aboutyou");
  const isAdidas = host.includes("adidas");
  const candidates = [...extra];

  const og = signals?.metadata?.raw?.ogImage || signals?.metadata?.imageUrl || "";
  if (og) candidates.push({ url: og, source: "og", index: 0 });

  const twitter = signals?.metadata?.raw?.twitterImage || "";
  if (twitter && twitter !== og) {
    candidates.push({ url: twitter, source: "twitter", index: 0 });
  }

  const jsonLdImages = extractJsonLdProductImages(signals?.jsonLd?.product);
  jsonLdImages.forEach((url, index) => {
    candidates.push({ url, source: "jsonld", index });
  });
  if (
    signals?.jsonLd?.imageUrl &&
    !jsonLdImages.includes(signals.jsonLd.imageUrl)
  ) {
    candidates.push({
      url: signals.jsonLd.imageUrl,
      source: "jsonld",
      index: 0,
    });
  }

  if (html) {
    const gallery = extractGalleryImageUrls(html, pageUrl);
    gallery.forEach((url, index) => {
      candidates.push({ url, source: "gallery", index });
    });
  }

  const deduped = [];
  const seen = new Set();
  for (const c of candidates) {
    const key = String(c.url || "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(c);
  }

  return deduped.map((c) => {
    const ctx = { ...c, isAboutYou, isAdidas };
    return {
      ...c,
      score: scoreProductImageCandidate(c.url, ctx),
      cleanupScore: scoreCleanupImageCandidate(c.url, ctx),
    };
  });
}

function pickBestProductImage(pageUrl, html, signals) {
  const host = String(signals?.slug?.hostname || "").toLowerCase();
  const isAboutYou = host.includes("aboutyou");
  const scored = buildProductImageCandidatesList(pageUrl, html, signals).sort(
    (a, b) => b.score - a.score
  );

  logger.info("[ADD_LINK_IMAGE_PICK][candidates]", {
    count: scored.length,
    top: scored.slice(0, 6).map((c) => ({
      source: c.source,
      index: c.index,
      score: c.score,
      url: String(c.url || "").slice(0, 160),
    })),
    isAboutYou,
  });

  const selected = scored[0]?.url || "";
  logger.info("[ADD_LINK_IMAGE_PICK][selected]", {
    url: selected ? String(selected).slice(0, 200) : "",
    source: scored[0]?.source || null,
    score: scored[0]?.score ?? null,
    isAboutYou,
  });

  return selected;
}

function extractStrategy2JsonLd(html) {
  const flat = flattenJsonLd(extractJsonLdBlocks(html));
  const product = pickProductJsonLd(flat);
  if (!product) {
    return { product: null, name: "", brand: "", description: "", imageUrl: "", category: "", colors: [], snippet: "" };
  }

  const colors = [];
  if (product.color) {
    const arr = Array.isArray(product.color) ? product.color : [product.color];
    for (const c of arr) colors.push(String(c));
  }
  if (Array.isArray(product.additionalProperty)) {
    for (const p of product.additionalProperty) {
      const n = String(p?.name || "").toLowerCase();
      if (n.includes("color") || n.includes("farba")) {
        colors.push(String(p?.value || ""));
      }
    }
  }

  const imageUrls = extractJsonLdProductImages(product);
  let imageUrl = imageUrls[0] || "";

  const brand =
    typeof product.brand === "string"
      ? product.brand
      : String(product.brand?.name || "");

  const category = String(product.category || product.productCategory || "");

  const fields = {
    product,
    name: String(product.name || ""),
    brand,
    description: String(product.description || "").slice(0, 1500),
    imageUrl,
    category,
    colors,
    snippet: JSON.stringify(product).slice(0, 3500),
  };
  return fields;
}

function tokenizeUrlSlug(url) {
  try {
    const u = new URL(url);
    const segments = u.pathname.split(/[\/\-_]+/).filter(Boolean);
    const tokens = [];
    const skip = new Set([
      "sk", "en", "de", "cs", "pl", "hu", "product", "p", "item", "dp",
      "shop", "catalog", "category", "html",
    ]);
    for (const seg of segments) {
      const lower = seg.toLowerCase();
      if (skip.has(lower)) continue;
      if (/^\d{4,}$/.test(lower)) continue;
      tokens.push(lower);
    }
    return {
      hostname: u.hostname.toLowerCase(),
      path: u.pathname,
      tokens,
      joined: tokens.join(" "),
    };
  } catch (_) {
    return { hostname: "", path: "", tokens: [], joined: "" };
  }
}

function extractStrategy3Slug(url) {
  const slug = tokenizeUrlSlug(url);
  return slug;
}

function extractStrategy4DomainBrand(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    for (const row of DOMAIN_BRAND_MAP) {
      if (row.hosts.some((h) => host.includes(h))) {
        return row.brand;
      }
    }
  } catch (_) {}
  return "";
}

const ABOUTYOU_BRAND_SLUGS = [
  ["tommy-hilfiger", "Tommy Hilfiger"],
  ["nike-sportswear", "Nike"],
  ["adidas-originals", "Adidas"],
  ["adidas-sportswear", "Adidas"],
  ["calvin-klein-jeans", "Calvin Klein"],
  ["calvin-klein", "Calvin Klein"],
  ["jack-jones", "Jack & Jones"],
  ["guess", "Guess"],
  ["puma-essentials", "Puma"],
  ["new-balance", "New Balance"],
  ["under-armour", "Under Armour"],
  ["hugo-boss", "Hugo Boss"],
  ["ralph-lauren", "Ralph Lauren"],
  ["levis", "Levi's"],
  ["nike", "Nike"],
  ["adidas", "Adidas"],
  ["puma", "Puma"],
  ["reebok", "Reebok"],
  ["zara", "Zara"],
  ["mango", "Mango"],
  ["reserved", "Reserved"],
];

function extractAboutYouBrandSlug(url) {
  try {
    const u = new URL(url);
    if (!u.hostname.toLowerCase().includes("aboutyou")) return "";
    const segments = u.pathname.toLowerCase().split("/").filter(Boolean);
    const pIdx = segments.indexOf("p");
    if (pIdx < 0 || pIdx + 1 >= segments.length) return "";
    const slug = segments[pIdx + 1];
    for (const [key, label] of ABOUTYOU_BRAND_SLUGS) {
      if (slug === key || slug.startsWith(`${key}-`)) return label;
    }
    return slug
      .split("-")
      .filter(Boolean)
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join(" ");
  } catch (_) {
    return "";
  }
}

function matchSlugClothingRule(searchBlob) {
  const blob = String(searchBlob || "").toLowerCase();
  if (!blob) return null;

  for (const rule of SLUG_CLOTHING_RULES) {
    for (const key of rule.keys) {
      const k = key.toLowerCase();
      if (blob.includes(k)) {
        return { ...rule };
      }
    }
  }
  return null;
}

function matchSlugColors(searchBlob) {
  const blob = String(searchBlob || "").toLowerCase();
  const out = [];
  for (const rule of SLUG_COLOR_RULES) {
    for (const key of rule.keys) {
      if (blob.includes(key.toLowerCase()) && !out.includes(rule.color)) {
        out.push(rule.color);
      }
    }
  }
  return out;
}

const WARDROBE_COLOR_NAME_HEX = {
  čierna: "#000000",
  biela: "#FFFFFF",
  sivá: "#808080",
  modrá: "#0000FF",
  tmavomodrá: "#000080",
  svetlomodrá: "#87CEEB",
  zelená: "#008000",
  olivová: "#808000",
  khaki: "#C3B091",
  hnedá: "#8B4513",
  béžová: "#F5F5DC",
  červená: "#FF0000",
  bordová: "#800020",
  žltá: "#FFFF00",
  oranžová: "#FFA500",
  ružová: "#FFC0CB",
  fialová: "#800080",
};

/** Color + display name from Adidas/asset winner URL (e.g. zelena in filename). */
function wardrobeColorFieldsFromWinnerUrl(imageUrl, opts = {}) {
  const hay = String(imageUrl || "").toLowerCase();
  const detected = matchSlugColors(hay);
  if (!detected.length) return null;

  const colorName = detected[0];
  const sub = String(opts.subCategoryKey || "").trim();
  const hex = WARDROBE_COLOR_NAME_HEX[colorName] || "#808080";

  let name = String(opts.title || "").trim();
  if (sub === "plavecke_sortky") {
    if (colorName === "zelená") name = "Zelené plavecké šortky";
    else if (colorName === "čierna") name = "Čierne plavecké šortky";
    else if (colorName === "modrá") name = "Modré plavecké šortky";
    else if (colorName === "biela") name = "Biele plavecké šortky";
    else if (colorName === "červená") name = "Červené plavecké šortky";
    else name = `${colorName.charAt(0).toUpperCase()}${colorName.slice(1)} plavecké šortky`;
  }

  return {
    colors: [colorName],
    baseColors: [colorName],
    colorHex: [hex],
    ...(name ? { name } : {}),
  };
}

function mergeWardrobeColorPatch(existing = {}, winnerUrl, opts = {}) {
  const fromUrl = wardrobeColorFieldsFromWinnerUrl(winnerUrl, opts);
  if (!fromUrl) return null;
  return fromUrl;
}

function inferHeuristicFromSignals(signals) {
  const blob = [
    signals.slug?.joined || "",
    signals.slug?.path || "",
    signals.metadata?.title || "",
    signals.metadata?.description || "",
    signals.jsonLd?.name || "",
    signals.jsonLd?.category || "",
    signals.metadata?.imageUrl || "",
    signals.domainBrand || "",
  ].join(" ");

  const tokens = signals.slug?.tokens || [];
  if (tokens.includes("mikina") && tokens.includes("ul")) {
    const hoodieRule = SLUG_CLOTHING_RULES.find(
      (r) => r.sub === "mikina_s_kapucnou"
    );
    if (hoodieRule) {
      const colors = matchSlugColors(blob);
      return {
        clothing: hoodieRule,
        colors,
        mainGroupKey: hoodieRule.main,
        categoryKey: hoodieRule.cat,
        subCategoryKey: hoodieRule.sub,
        canonical_type: hoodieRule.canon,
        name: hoodieRule.name,
      };
    }
  }

  const clothing = matchSlugClothingRule(blob);
  const colors = matchSlugColors(blob);

  if (!clothing) return { clothing: null, colors };

  return {
    clothing,
    colors,
    mainGroupKey: clothing.main,
    categoryKey: clothing.cat,
    subCategoryKey: clothing.sub,
    canonical_type: clothing.canon,
    name: clothing.name,
  };
}

async function fetchProductPageHtml(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 16000);
  let referer = "";
  try {
    const u = new URL(url);
    referer = `${u.protocol}//${u.host}/`;
  } catch (_) {}
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
        "Accept-Language": "fi-FI,fi;q=0.9,en-US;q=0.8,en;q=0.7,sk;q=0.9",
        "Cache-Control": "no-cache",
        Pragma: "no-cache",
        "Upgrade-Insecure-Requests": "1",
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "none",
        "Sec-Fetch-User": "?1",
        ...(referer ? { Referer: referer } : {}),
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    return String(text || "").slice(0, 600000);
  } finally {
    clearTimeout(timer);
  }
}

async function extractAllProductSignals(url) {
  const slug = extractStrategy3Slug(url);
  const domainBrand = extractStrategy4DomainBrand(url);

  const signals = {
    sourceUrl: url,
    slug,
    domainBrand,
    metadata: { title: "", description: "", imageUrl: "", raw: {} },
    jsonLd: {
      name: "",
      brand: "",
      description: "",
      imageUrl: "",
      category: "",
      colors: [],
      snippet: "",
    },
    fetchOk: false,
  };

  logger.info("[URL_AI][slug]", {
    tokens: slug.tokens,
    joined: slug.joined,
    hostname: slug.hostname,
  });
  if (domainBrand) {
    logger.info("[URL_AI][domain]", { brand: domainBrand });
  }

  let html = "";
  try {
    html = await fetchProductPageHtml(url);
    signals.fetchOk = true;
  } catch (e) {
    logger.warn("[URL_AI][fetch_failed]", {
      url,
      error: e?.message || String(e),
    });
  }

  if (html) {
    const s1 = extractStrategy1Metadata(html);
    signals.metadata = {
      title: s1.title,
      description: s1.description,
      imageUrl: s1.imageUrl,
      raw: s1.raw,
    };
    logger.info("[URL_AI][metadata]", {
      title: s1.title ? s1.title.slice(0, 120) : "",
      hasDescription: !!s1.description,
      hasImage: !!s1.imageUrl,
    });

    const s2 = extractStrategy2JsonLd(html);
    signals.jsonLd = s2;
    logger.info("[URL_AI][jsonld]", {
      hasProduct: !!s2.product,
      name: s2.name ? s2.name.slice(0, 120) : "",
      brand: s2.brand,
      category: s2.category,
      colors: s2.colors,
    });

    const pickedImage = pickBestProductImage(url, html, signals);
    if (pickedImage) {
      signals.selectedImageUrl = pickedImage;
      signals.metadata.imageUrl = pickedImage;
      if (!signals.jsonLd.imageUrl) {
        signals.jsonLd.imageUrl = pickedImage;
      }
    }
  }

  signals.heuristic = inferHeuristicFromSignals(signals);
  if (signals.heuristic?.clothing) {
    logger.info("[URL_AI][heuristic]", signals.heuristic);
  }

  return signals;
}

function mergeWithHeuristics(parsed, signals, pickAllowedKey) {
  const h = signals.heuristic || {};
  const meta = signals.metadata || {};
  const jd = signals.jsonLd || {};

  let mainGroupKey = pickAllowedKey(parsed.mainGroupKey, WARDROBE_MAIN_GROUP_KEYS);
  let categoryKey = pickAllowedKey(parsed.categoryKey, WARDROBE_CATEGORY_KEYS);
  let subCategoryKey = pickAllowedKey(parsed.subCategoryKey, WARDROBE_SUB_CATEGORY_KEYS);

  if (!subCategoryKey && h.subCategoryKey) subCategoryKey = h.subCategoryKey;
  if (!categoryKey && h.categoryKey) categoryKey = h.categoryKey;
  if (!mainGroupKey && h.mainGroupKey) mainGroupKey = h.mainGroupKey;

  let canonical_type = String(parsed.canonical_type || h.canonical_type || "").trim();

  let name =
    String(parsed.name || "").trim() ||
    String(jd.name || "").trim() ||
    String(meta.title || "").trim() ||
    String(h.name || "").trim();

  if (name.length > 80) {
    name = name.split(/[|\-–—]/)[0].trim();
  }
  if (!name) name = h.name || "Produkt z linku";

  const aboutYouBrand = extractAboutYouBrandSlug(signals.sourceUrl || "");
  let brand =
    String(parsed.brand || "").trim() ||
    aboutYouBrand ||
    String(jd.brand || "").trim() ||
    String(signals.domainBrand || "").trim();
  if (
    aboutYouBrand &&
    String(brand).toLowerCase() === "about you"
  ) {
    brand = aboutYouBrand;
  }

  const imageUrl =
    String(parsed.imageUrl || "").trim() ||
    String(signals.selectedImageUrl || "").trim() ||
    String(meta.imageUrl || "").trim() ||
    String(jd.imageUrl || "").trim();

  return {
    mainGroupKey,
    categoryKey,
    subCategoryKey,
    canonical_type,
    name,
    brand,
    imageUrl,
  };
}

// Deploy: firebase deploy --only functions:analyzeClothingProductUrl
exports.analyzeClothingProductUrl = functions
  .region("us-east1")
  .runWith({ timeoutSeconds: 300, memory: "1GB", secrets: [OPENAI_API_KEY_SECRET] })
  .https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.uid) {
      throw new functions.https.HttpsError(
        "unauthenticated",
        "Musíš byť prihlásený."
      );
    }

    let url = String(data?.url || "").trim();
    if (!url) {
      throw new functions.https.HttpsError("invalid-argument", "Chýba url.");
    }
    if (!url.includes("://")) url = `https://${url}`;
    if (!isValidHttpUrl(url)) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Zadaj platný link na produkt."
      );
    }

    const metadataOnly = data?.metadataOnly === true;
    const sourcePageOnly = data?.sourcePageOnly === true || metadataOnly;

    const apiKey = getOpenAiKey();
    if (!sourcePageOnly && !apiKey) {
      throw new functions.https.HttpsError(
        "failed-precondition",
        "Server nemá nastavený OPENAI_API_KEY."
      );
    }

    const ALLOWED_SEASONS = ["jar", "leto", "jeseň", "zima", "celoročne"];
    const ALLOWED_PATTERNS = [
      "jednofarebné",
      "pruhované",
      "kockované",
      "bodkované",
      "kvetované",
      "maskáčové",
      "animal print",
      "grafické",
      "iný vzor",
    ];
    const ALLOWED_STYLES = [
      "elegantný",
      "casual",
      "streetwear",
      "športový",
      "business",
      "outdoor",
      "basic",
      "party",
    ];
    const ALLOWED_COLORS = [
      "čierna",
      "biela",
      "sivá",
      "tmavomodrá",
      "modrá",
      "svetlomodrá",
      "zelená",
      "olivová",
      "khaki",
      "hnedá",
      "béžová",
      "červená",
      "bordová",
      "žltá",
      "oranžová",
      "ružová",
      "fialová",
    ];

    const COLOR_MAP = {
      navy: "tmavomodrá",
      "dark blue": "tmavomodrá",
      black: "čierna",
      white: "biela",
      grey: "sivá",
      gray: "sivá",
      beige: "béžová",
      brown: "hnedá",
      olive: "olivová",
      khaki: "khaki",
      green: "zelená",
      red: "červená",
      burgundy: "bordová",
      yellow: "žltá",
      orange: "oranžová",
      pink: "ružová",
      purple: "fialová",
      blue: "modrá",
    };

    const STYLE_MAP = {
      elegant: "elegantný",
      formal: "elegantný",
      business: "business",
      casual: "casual",
      street: "streetwear",
      streetwear: "streetwear",
      sport: "športový",
      sports: "športový",
      outdoor: "outdoor",
      basic: "basic",
      party: "party",
    };

    const PATTERN_MAP = {
      solid: "jednofarebné",
      plain: "jednofarebné",
      striped: "pruhované",
      checked: "kockované",
      plaid: "kockované",
      dots: "bodkované",
      floral: "kvetované",
      camo: "maskáčové",
      animal: "animal print",
      graphic: "grafické",
    };

    const SEASON_MAP = {
      spring: "jar",
      summer: "leto",
      autumn: "jeseň",
      fall: "jeseň",
      winter: "zima",
      all: "celoročne",
    };

    function toStringArray(x) {
      if (!x) return [];
      if (Array.isArray(x)) return x.map((v) => String(v).trim()).filter(Boolean);
      return [String(x).trim()].filter(Boolean);
    }

    function normalizeToAllowed(value, allowed, map) {
      const raw = String(value || "").toLowerCase().trim();
      if (!raw) return null;
      const exact = allowed.find((a) => a.toLowerCase() === raw);
      if (exact) return exact;
      if (map[raw] && allowed.includes(map[raw])) return map[raw];
      for (const k of Object.keys(map)) {
        if (raw.includes(k)) {
          const m = map[k];
          if (allowed.includes(m)) return m;
        }
      }
      return null;
    }

    function pickAllowedKey(value, allowed) {
      const raw = String(value || "").trim().toLowerCase();
      if (!raw) return null;
      return allowed.find((k) => k.toLowerCase() === raw) || null;
    }

    const imageCleanupOnly = data?.imageCleanupOnly === true;

    try {
      logger.info("[ANALYZE_PRODUCT_URL][start]", {
        uid: context.auth.uid,
        metadataOnly,
        sourcePageOnly,
        imageCleanupOnly,
      });
      logger.info("[ANALYZE_PRODUCT_URL][url]", { url });

      if (sourcePageOnly) {
        const source = await extractProductLinkSourcePage(url);
        const h = source.heuristic || {};
        const metaTitle =
          source.signals?.metadata?.title ||
          source.signals?.jsonLd?.name ||
          h.name ||
          "";
        let metaName = String(metaTitle || "").trim();
        if (metaName.length > 80) {
          metaName = metaName.split(/[|\-–—]/)[0].trim();
        }
        const metaBrand =
          extractAboutYouBrandSlug(url) ||
          String(source.signals?.jsonLd?.brand || "").trim() ||
          String(source.signals?.domainBrand || "").trim() ||
          (isAdidasProductSourceUrl(url) ? "Adidas" : "");
        const seed = String(source.seedImage || "").trim();
        const hasWardrobe =
          !!h.subCategoryKey && !!h.categoryKey && !!h.mainGroupKey;
        let colors = source.colors || [];
        let displayName = metaName || h.name || "Produkt z linku";
        const colorFromSeed = mergeWardrobeColorPatch(
          {},
          seed,
          { subCategoryKey: h.subCategoryKey, title: displayName }
        );
        if (colorFromSeed) {
          colors = colorFromSeed.colors;
          if (colorFromSeed.name) displayName = colorFromSeed.name;
        }
        return {
          sourceUrl: url,
          name: displayName,
          brand: metaBrand || null,
          imageUrl: seed,
          productImageUrl: seed || null,
          originalImageUrl: seed || null,
          mainGroupKey: h.mainGroupKey || null,
          categoryKey: h.categoryKey || null,
          subCategoryKey: h.subCategoryKey || null,
          colors,
          baseColors: colorFromSeed?.baseColors || colors,
          colorHex: colorFromSeed?.colorHex || [],
          seasons:
            h.subCategoryKey === "plavecke_sortky" ? ["leto"] : [],
          styles: ["casual", "športový"],
          patterns: ["jednofarebné"],
          partial: !hasWardrobe || !seed,
          sourceImageCandidates: (source.candidates || []).map((c) => c.url),
        };
      }

      const signals = await extractAllProductSignals(url);
      const heuristic = signals.heuristic || {};
      const aboutYouBrand = extractAboutYouBrandSlug(url);

      const metaTitle =
        signals.metadata?.title ||
        signals.jsonLd?.name ||
        heuristic.name ||
        "";
      let metaName = String(metaTitle || "").trim();
      if (metaName.length > 80) {
        metaName = metaName.split(/[|\-–—]/)[0].trim();
      }
      if (!metaName) metaName = heuristic.name || "Produkt z linku";

      const metaBrand =
        aboutYouBrand ||
        String(signals.jsonLd?.brand || "").trim() ||
        String(heuristic.brand || "").trim() ||
        "";

      const metaImageUrl =
        String(signals.selectedImageUrl || "").trim() ||
        String(signals.metadata?.imageUrl || "").trim() ||
        String(signals.jsonLd?.imageUrl || "").trim();

      logger.info("[ANALYZE_PRODUCT_URL][metadata]", {
        title: signals.metadata?.title ? String(signals.metadata.title).slice(0, 120) : "",
        brand: metaBrand,
        hasImage: !!metaImageUrl,
        fetchOk: signals.fetchOk,
      });
      logger.info("[ANALYZE_PRODUCT_URL][image]", {
        imageUrl: metaImageUrl ? String(metaImageUrl).slice(0, 200) : "",
      });

      if (metadataOnly) {
        const source = await extractProductLinkSourcePage(url);
        const h = source.heuristic || {};
        const seed = String(source.seedImage || "").trim();
        const metaTitle =
          source.signals?.metadata?.title ||
          source.signals?.jsonLd?.name ||
          h.name ||
          "";
        let metaNameOnly = String(metaTitle || "").trim();
        if (metaNameOnly.length > 80) {
          metaNameOnly = metaNameOnly.split(/[|\-–—]/)[0].trim();
        }
        const metaBrandOnly =
          extractAboutYouBrandSlug(url) ||
          String(source.signals?.jsonLd?.brand || "").trim() ||
          String(source.signals?.domainBrand || "").trim() ||
          (isAdidasProductSourceUrl(url) ? "Adidas" : "");
        const colors = source.colors || [];
        const hasWardrobe =
          !!h.subCategoryKey && !!h.categoryKey && !!h.mainGroupKey;
        return {
          sourceUrl: url,
          name: metaNameOnly || h.name || "Produkt z linku",
          brand: metaBrandOnly || null,
          imageUrl: seed,
          productImageUrl: seed || null,
          originalImageUrl: seed || null,
          mainGroupKey: h.mainGroupKey || null,
          categoryKey: h.categoryKey || null,
          subCategoryKey: h.subCategoryKey || null,
          colors,
          seasons: h.subCategoryKey === "plavecke_sortky" ? ["leto"] : [],
          styles: ["casual", "športový"],
          patterns: ["jednofarebné"],
          partial: !hasWardrobe || !seed,
          sourceImageCandidates: (source.candidates || []).map((c) => c.url),
        };
      }

      if (imageCleanupOnly) {
        const cleanupImageUrl =
          String(data?.imageUrl || "").trim() || metaImageUrl;
        if (!cleanupImageUrl || !isValidHttpUrl(cleanupImageUrl)) {
          throw new functions.https.HttpsError(
            "invalid-argument",
            "Chýba platný imageUrl pre cleanup."
          );
        }
        logger.info("[ANALYZE_PRODUCT_URL][image_cleanup_only]", {
          imageUrl: cleanupImageUrl.slice(0, 160),
        });
        return executeProductLinkImageCleanup({
          uid: context.auth.uid,
          url,
          imageUrl: cleanupImageUrl,
          apiKey,
          hostname: String(signals?.slug?.hostname || "").toLowerCase(),
          pageTitle: metaName,
          fastMode: true,
        });
      }

      const pageHost = String(signals?.slug?.hostname || "").toLowerCase();
      let preparedImage = {
        analysisImageUrl: metaImageUrl,
        productImageUrl: metaImageUrl,
        originalImageUrl: metaImageUrl,
        personDetected: false,
      };
      if (metaImageUrl && isValidHttpUrl(metaImageUrl)) {
        preparedImage = await prepareProductImageForAnalysis({
          uid: context.auth.uid,
          imageUrl: metaImageUrl,
          hostname: pageHost,
          apiKey,
          pageTitle: metaName,
        });
      }

      const imageUrlForVision = String(
        preparedImage.analysisImageUrl || metaImageUrl || ""
      ).trim();
      const productImageOut = String(
        preparedImage.productImageUrl || metaImageUrl || ""
      ).trim();
      const personInImage = preparedImage.personDetected === true;

      const clothingOnlyVisionRules = personInImage
        ? `
The product image was a model/lifestyle shot. Analyze ONLY the clothing item.
Ignore completely: face, body, hands, hair, background, environment, props.
Focus only on: garment type, shape, sleeves, hood, zipper, pockets, colors, pattern, fabric look.
`
        : "";

      const systemPrompt = `
You are an AI wardrobe assistant for the Outfit Of The Day app.
Analyze a fashion product from:
- product URL
- title
- brand
- description
- product image (when provided)
${clothingOnlyVisionRules}

Return JSON only.
Use exact existing wardrobe keys.
If text metadata and image disagree, trust the image for color/pattern and trust text/title/URL for brand/product name.
Do not include price.
Do not invent unsupported keys.
If unsure, use closest existing category but do not leave obvious clothing type empty.

Use ONLY these existing wardrobe keys (Slovak app schema):
mainGroupKey: ${JSON.stringify(WARDROBE_MAIN_GROUP_KEYS)}
categoryKey: ${JSON.stringify(WARDROBE_CATEGORY_KEYS)}
subCategoryKey: ${JSON.stringify(WARDROBE_SUB_CATEGORY_KEYS)}
colors: ${JSON.stringify(ALLOWED_COLORS)}
styles: ${JSON.stringify(ALLOWED_STYLES)}
patterns (max 1): ${JSON.stringify(ALLOWED_PATTERNS)}
seasons: ${JSON.stringify(ALLOWED_SEASONS)}

Return STRICT JSON ONLY. No markdown. No extra text.

Required JSON shape:
{
  "name": "short Slovak garment name",
  "brand": "brand or empty string",
  "mainGroupKey": "oblecenie|obuv|doplnky",
  "categoryKey": "valid categoryKey",
  "subCategoryKey": "valid subCategoryKey",
  "canonical_type": "english type key e.g. hoodie, jeans, t_shirt",
  "colors": [],
  "seasons": [],
  "styles": [],
  "patterns": [],
  "imageUrl": "",
  "confidence": 0.0
}
      `.trim();

      const userPrompt = `
URL: ${url}
About You brand hint: ${aboutYouBrand || ""}
Domain brand hint: ${signals.domainBrand || ""}
Slug tokens: ${JSON.stringify(signals.slug?.tokens || [])}
Slug joined: ${signals.slug?.joined || ""}

Page metadata:
title: ${signals.metadata?.title || ""}
description: ${signals.metadata?.description || ""}
image: ${signals.metadata?.imageUrl || ""}

JSON-LD:
name: ${signals.jsonLd?.name || ""}
brand: ${signals.jsonLd?.brand || ""}
category: ${signals.jsonLd?.category || ""}
colors: ${JSON.stringify(signals.jsonLd?.colors || [])}
description: ${(signals.jsonLd?.description || "").slice(0, 600)}

URL slug heuristic suggestion:
${JSON.stringify(heuristic.clothing ? {
  mainGroupKey: heuristic.mainGroupKey,
  categoryKey: heuristic.categoryKey,
  subCategoryKey: heuristic.subCategoryKey,
  canonical_type: heuristic.canonical_type,
  name: heuristic.name,
  colors: heuristic.colors,
} : null)}
      `.trim();

      const userContent = [{ type: "text", text: userPrompt }];
      if (imageUrlForVision && isValidHttpUrl(imageUrlForVision)) {
        userContent.push({
          type: "image_url",
          image_url: { url: imageUrlForVision, detail: "low" },
        });
      }

      const openAiBody = {
        model: "gpt-4o-mini",
        temperature: 0.15,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent },
        ],
      };

      logger.info("[ANALYZE_PRODUCT_URL][openai_start]", {
        hasVision: userContent.length > 1,
        personInImage,
        analysisImage: imageUrlForVision
          ? String(imageUrlForVision).slice(0, 200)
          : "",
        slugTokens: signals.slug?.tokens,
        heuristicSub: heuristic.subCategoryKey || null,
      });

      let parsed = {};
      try {
        const response = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(openAiBody),
        });

        if (!response.ok) {
          const errorText = await response.text();
          logger.error("[ANALYZE_PRODUCT_URL][error]", {
            stage: "openai_http",
            status: response.status,
            errorText: String(errorText).slice(0, 600),
          });
        } else {
          const aiJson = await response.json();
          const text = aiJson?.choices?.[0]?.message?.content;
          parsed = extractFirstJsonObjectGlobal(text) || {};
          logger.info("[ANALYZE_PRODUCT_URL][openai_result]", {
            name: parsed.name || "",
            subCategoryKey: parsed.subCategoryKey || "",
            colors: parsed.colors || [],
          });
        }
      } catch (openAiErr) {
        logger.error("[ANALYZE_PRODUCT_URL][error]", {
          stage: "openai_fetch",
          message: openAiErr?.message || String(openAiErr),
        });
        parsed = {};
      }

      const merged = mergeWithHeuristics(parsed, signals, pickAllowedKey);

      const colors = [];
      for (const c of [
        ...toStringArray(parsed.colors),
        ...(heuristic.colors || []),
        ...(signals.jsonLd?.colors || []),
      ]) {
        const mapped = normalizeToAllowed(c, ALLOWED_COLORS, COLOR_MAP);
        if (mapped && !colors.includes(mapped)) colors.push(mapped);
      }
      if (colors.length === 0) {
        for (const c of matchSlugColors(signals.slug?.joined || "")) {
          const mapped = normalizeToAllowed(c, ALLOWED_COLORS, COLOR_MAP);
          if (mapped && !colors.includes(mapped)) colors.push(mapped);
        }
      }

      const styles = [];
      for (const s of toStringArray(parsed.styles)) {
        const mapped = normalizeToAllowed(s, ALLOWED_STYLES, STYLE_MAP);
        if (mapped && !styles.includes(mapped)) styles.push(mapped);
      }
      if (styles.length === 0) styles.push("casual");

      let patterns = [];
      for (const p of toStringArray(parsed.patterns)) {
        const mapped = normalizeToAllowed(p, ALLOWED_PATTERNS, PATTERN_MAP);
        if (mapped) {
          patterns = [mapped];
          break;
        }
      }
      if (patterns.length === 0) patterns = ["jednofarebné"];

      let seasons = [];
      for (const sea of toStringArray(parsed.seasons)) {
        const mapped = normalizeToAllowed(sea, ALLOWED_SEASONS, SEASON_MAP);
        if (mapped && !seasons.includes(mapped)) seasons.push(mapped);
      }
      const hasAllFour = ["jar", "leto", "jeseň", "zima"].every((x) =>
        seasons.includes(x)
      );
      if (seasons.includes("celoročne") || hasAllFour) seasons = ["celoročne"];
      if (seasons.length === 0) seasons = ["celoročne"];

      const partial =
        !merged.subCategoryKey || !merged.categoryKey || !merged.mainGroupKey;

      const result = {
        name: merged.name,
        brand: merged.brand,
        mainGroupKey: merged.mainGroupKey,
        categoryKey: merged.categoryKey,
        subCategoryKey: merged.subCategoryKey,
        canonical_type: merged.canonical_type,
        colors,
        seasons,
        styles,
        patterns,
        imageUrl: productImageOut || merged.imageUrl,
        productImageUrl: productImageOut || merged.imageUrl || null,
        originalImageUrl: preparedImage.originalImageUrl || metaImageUrl || null,
        analysisImageUrl: imageUrlForVision || null,
        personDetected: personInImage,
        sourceUrl: url,
        partial,
      };

      logger.info("[ANALYZE_PRODUCT_URL][openai_result]", {
        uid: context.auth.uid,
        partial,
        subCategoryKey: result.subCategoryKey,
        categoryKey: result.categoryKey,
        name: result.name,
        brand: result.brand,
        colors: result.colors,
      });

      return result;
    } catch (e) {
      if (e instanceof functions.https.HttpsError) throw e;
      logger.error("[ANALYZE_PRODUCT_URL][error]", {
        message: e?.message || String(e),
        stack: e?.stack ? String(e.stack).slice(0, 500) : "",
      });
      throw new functions.https.HttpsError(
        "internal",
        "Produkt sa nepodarilo analyzovať: " + (e?.message || String(e))
      );
    }
  });

/**
 * Shared product-link image cleanup (rembg + e-shop product photo).
 * Used by prepareProductLinkImage and analyzeClothingProductUrl (imageCleanupOnly).
 */
async function executeProductLinkImageCleanup({
  uid,
  url,
  imageUrl,
  apiKey,
  hostname = "",
  pageTitle = "",
  fastMode = false,
}) {
  if (fastMode) {
    return runPrepareProductLinkImagePipeline({
      uid,
      url,
      imageUrl,
      hostname,
      pageTitle,
      apiKey,
    });
  }

  const needsCleanupHeuristic = shouldRunPersonDetection(
    imageUrl,
    hostname,
    pageTitle
  );

  logger.info("[PRODUCT_IMAGE][needs_cleanup]", {
    needsCleanup: needsCleanupHeuristic,
    imageUrl: String(imageUrl || "").slice(0, 160),
  });

  if (!needsCleanupHeuristic) {
    logger.info("[PRODUCT_IMAGE][contains_person]", { person: false });
    return {
      containsPerson: false,
      needsCleanup: false,
      cleanImageUrl: null,
      productImageUrl: imageUrl,
      originalImageUrl: imageUrl,
      analysisImageUrl: imageUrl,
      cleanupSkipped: true,
    };
  }

  logger.info("[PRODUCT_IMAGE][cleanup_start]", {
    url: String(imageUrl || "").slice(0, 160),
  });

  const prepared = await prepareProductImageForAnalysis({
    uid,
    imageUrl,
    hostname,
    apiKey,
    pageTitle,
    productUrl: url,
  });

  const containsPerson = prepared.personDetected === true;
  const cleaned =
    containsPerson &&
    prepared.productImageUrl &&
    prepared.productImageUrl !== prepared.originalImageUrl;

  if (prepared.personConfidence != null) {
    logger.info("[PRODUCT_IMAGE][person_confidence]", {
      confidence: prepared.personConfidence,
    });
  }
  if (prepared.personReason) {
    logger.info("[PRODUCT_IMAGE][person_reason]", { reason: prepared.personReason });
  }
  logger.info("[PRODUCT_IMAGE][contains_person]", { person: containsPerson });

  if (cleaned) {
    logger.info("[PRODUCT_IMAGE][cleanup_done]");
    logger.info("[PRODUCT_IMAGE][clean_image_url]", {
      url: String(prepared.productImageUrl || "").slice(0, 200),
    });
  } else if (containsPerson && prepared.cleanFailed) {
    logger.info("[PRODUCT_IMAGE][cleanup_failed]");
  }

  return {
    containsPerson,
    needsCleanup: containsPerson,
    cleanImageUrl: cleaned ? prepared.productImageUrl : null,
    productImageUrl: prepared.productImageUrl || imageUrl,
    originalImageUrl: prepared.originalImageUrl || imageUrl,
    analysisImageUrl: prepared.analysisImageUrl || imageUrl,
    cleanupFailed: prepared.cleanFailed === true,
  };
}

// Deploy: firebase deploy --only functions:prepareProductLinkImage
exports.prepareProductLinkImage = functions
  .region("us-east1")
  .runWith({ timeoutSeconds: 300, memory: "2GB", secrets: [OPENAI_API_KEY_SECRET] })
  .https.onCall(async (data, context) => {
    if (!context.auth || !context.auth.uid) {
      throw new functions.https.HttpsError(
        "unauthenticated",
        "Musíš byť prihlásený."
      );
    }

    let url = String(data?.url || "").trim();
    const imageUrl = String(data?.imageUrl || "").trim();
    if (!imageUrl || !isValidHttpUrl(imageUrl)) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Chýba platný imageUrl."
      );
    }
    if (!url.includes("://")) url = `https://${url}`;

    let hostname = "";
    try {
      hostname = new URL(url).hostname || "";
    } catch (_) {}

    return runPrepareProductLinkImagePipeline({
      uid: context.auth.uid,
      url,
      imageUrl,
      hostname,
      pageTitle: "",
      apiKey: getOpenAiKey() || null,
    });
  });

function wardrobeImageProcessSkuFromData(data) {
  if (!data) return "";
  const title = String(data.name || "").trim();
  const brand = String(data.brand || "").trim();
  const sourceUrl = String(data.sourceUrl || "").trim();
  return (
    String(data.productLinkSku || "").trim() ||
    extractProductSkuFromText(`${title} ${brand}`, sourceUrl) ||
    ""
  );
}

function logWardrobeImageProcessState(data, uid, itemId) {
  const queued = data?.imageProcessingJobQueued === true;
  const status = String(data?.imageProcessingStatus || "");
  const reason = String(data?.imageProcessingReason || "");
  const sku = wardrobeImageProcessSkuFromData(data);
  const sourceUrl = String(data?.sourceUrl || "").trim();
  const line =
    `[WARDROBE_IMAGE_PROCESS][state] uid=${uid} itemId=${itemId} ` +
    `queued=${queued} status=${status} sku=${sku} reason=${reason} sourceUrl=${sourceUrl}`;
  console.log(line);
  logger.info(line);
  return { queued, status };
}

// ---------------------------------------------------------------------------
// Firestore trigger: users/{uid}/wardrobe/{itemId} — product-link image job
// Deploy: firebase deploy --only functions:processWardrobeProductLinkImage
// ---------------------------------------------------------------------------
exports.processWardrobeProductLinkImage = functions
  .region("us-central1")
  .runWith({ timeoutSeconds: 300, memory: "2GB", secrets: [OPENAI_API_KEY_SECRET] })
  .firestore.document("users/{uid}/wardrobe/{itemId}")
  .onWrite(async (change, context) => {
    const uid = context.params.uid;
    const itemId = context.params.itemId;
    const data = change.after.exists ? change.after.data() : null;

    console.log("[WARDROBE_IMAGE_PROCESS][trigger_start]", { uid, itemId });
    logger.info("[WARDROBE_IMAGE_PROCESS][trigger_start]", { uid, itemId });

    const { queued, status } = logWardrobeImageProcessState(data, uid, itemId);

    if (!data) return null;
    if (!queued) {
      const skipLine = `[WARDROBE_IMAGE_PROCESS][skip_reason] queued_false status=${status}`;
      console.log(skipLine);
      logger.info(skipLine);
      return null;
    }

    const ref = change.after.ref;

    await ref.set({ imageProcessingJobQueued: false }, { merge: true });

    try {
      await runWardrobeProductLinkBackgroundJob(uid, itemId, data);
    } catch (e) {
      logger.error("[WARDROBE_IMAGE_PROCESS][error]", {
        itemId,
        message: e?.message || String(e),
      });
      await ref.set(
        {
          imageProcessingStatus: "failed",
          imageProcessingReason: "job_error",
          imageProcessingJobQueued: false,
          imageProcessingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
    return null;
  });

// =============================================================================
// M11.1 Phase 10B/10D.1 — Controlled wardrobe authority callable exports
// Default mode: disabled (WARDROBE_AUTHORITY_MODE).
// Callable names must match Flutter: wardrobeRevisionLifecycle,
// wardrobeQualificationAuthority.
//
// Deploy note (Windows PowerShell): quote --only filters. Unquoted commas are
// parsed as PowerShell arrays and yield "No function matches given --only
// filters" even when these exports exist. Prefer:
//   firebase deploy --only "functions:wardrobeRevisionLifecycle,functions:wardrobeQualificationAuthority" --project outfitoftheday-4d401
// =============================================================================
(function registerWardrobeAuthorityCallables() {
  const {
    isWardrobeAuthorityStaticExportAllowed,
    phase10bStaticExportState,
    buildWardrobeAuthorityCallables,
    CALLABLE_NAMES,
  } = require("./wardrobe_authority_callable_exports");
  const {
    resolveWardrobeAuthorityMode,
    DEFAULT_MODE,
  } = require("./wardrobe_authority_runtime_mode");

  const exportState = phase10bStaticExportState();
  if (!isWardrobeAuthorityStaticExportAllowed(exportState)) {
    throw new Error(
      "wardrobe_authority_static_export_gate_failed:" +
        "callables must remain registered for deploy discovery",
    );
  }

  if (exports[CALLABLE_NAMES.lifecycle] || exports[CALLABLE_NAMES.authority]) {
    throw new Error("wardrobe_authority_duplicate_export");
  }

  // Lazy production composition. Disabled mode returns before `.get()`, so
  // import and disabled calls perform no Firestore/Storage/OpenAI operation.
  const {createWardrobeAuthorityProductionDependencies} =
    require("./wardrobe_authority_production_dependencies");
  const {resolveOpenAISecret} = require("./openai_secret_binding");
  const {resolveControlledShadowPolicy} =
    require("./controlled_shadow_policy_config");
  const {resolveControlledWritePolicy} =
    require("./controlled_write_policy_config");
  const {createAdminShadowLeaseStore} =
    require("./wardrobe_admin_shadow_lease_store");
  const {createAdminFirestoreTransactionRunner} =
    require("./wardrobe_admin_firestore_transactional_store");
  const {createAdminControlledWriteLeaseStore} =
    require("./wardrobe_admin_controlled_write_lease_store");
  const authorityProjectId = process.env.GCLOUD_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT;
  const authorityBucketName = process.env.STORAGE_BUCKET;
  const authorityBucket = () => admin.storage().bucket(authorityBucketName);
  const dependencyFactory = createWardrobeAuthorityProductionDependencies({
    config: {
      environmentMode: "production",
      projectId: authorityProjectId || "unresolved-project",
      storageBucket: authorityBucketName,
      region: "us-east1",
      visionSchemaVersion: 9,
      modelIdentifier: "gpt-4o-mini",
      promptVersion: "vision-v2-schema-9",
      qualificationVersion: "qualification-v1",
      revisionContractVersion: "wardrobe-qualification-revision-context-v1",
      persistenceSchemaVersion: 1,
    },
    firestoreStoreOptions: {
      get: async (uid, itemId) => admin.firestore().collection("users")
        .doc(uid).collection("wardrobe").doc(itemId).get(),
      runTransaction: createAdminFirestoreTransactionRunner({
        firestore: admin.firestore(),
      }),
    },
    adminStorageGetMetadata: async (storagePath) => {
      try {
        const [metadata] = await authorityBucket().file(storagePath).getMetadata();
        return metadata;
      } catch (error) {
        if (error && Number(error.code) === 404) return null;
        throw error;
      }
    },
    readObjectBytes: async (storagePath) => {
      const file = authorityBucket().file(storagePath);
      const [buffer] = await file.download();
      const [metadata] = await file.getMetadata();
      return {buffer, contentType: metadata.contentType || "image/jpeg"};
    },
    fetchImpl: fetch,
    resolveOpenAISecret,
    resolveShadowPolicy: resolveControlledShadowPolicy,
    resolveControlledWritePolicy,
    createShadowLeaseStore: () => createAdminShadowLeaseStore({
      firestore: admin.firestore(),
    }),
    createControlledWriteLeaseStore: () =>
      createAdminControlledWriteLeaseStore({firestore: admin.firestore()}),
    serverClock: () => new Date().toISOString(),
    invocationIdFactory: () => crypto.randomUUID(),
    logger,
  });

  const built = buildWardrobeAuthorityCallables({
    dependencyFactory,
    resolveMode: () =>
      resolveWardrobeAuthorityMode(
        process.env.WARDROBE_AUTHORITY_MODE || DEFAULT_MODE,
      ),
    logger,
  });

  // Exact Gen1 callable export names (Firebase CLI --only filters).
  exports.wardrobeRevisionLifecycle = built.lifecycleCallable;
  exports.wardrobeQualificationAuthority = built.authorityCallable;

  const lifecycleExport = exports.wardrobeRevisionLifecycle;
  const authorityExport = exports.wardrobeQualificationAuthority;
  if (
    typeof lifecycleExport !== "function" ||
    typeof authorityExport !== "function" ||
    !lifecycleExport.__trigger ||
    !authorityExport.__trigger
  ) {
    throw new Error("wardrobe_authority_callable_export_metadata_missing");
  }

  logger.info(
    "wardrobe authority callables registered " +
      "(defaultMode=" + DEFAULT_MODE + " names=" +
      CALLABLE_NAMES.lifecycle + "," + CALLABLE_NAMES.authority + ")",
  );
})();

// Firebase CLI trigger discovery resolves this legacy entrypoint in some
// environments even though package.json names index_v2.js.  Re-export the
// catalog queue functions from the same module object so both discovery paths
// expose an identical, reviewed catalog surface.  index_v2 intentionally
// imports this module first, so the circular require shares these exports.
Object.assign(exports, require("./index_v2"));
