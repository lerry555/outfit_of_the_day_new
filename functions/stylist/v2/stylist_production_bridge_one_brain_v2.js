"use strict";
const {trustedPlainAdviceHistoryV2,appendPlainAdviceHistoryV2,safeAdviceHistoryTextV2}=require("./stylist_plain_advice_history_v2");

const {
  clientCapabilities,
  createShoppingToolV2,
  currentLocationObservation,
  failClosedResponse,
  legacyCompatibleResponse,
  localConversationReplyV2,
  standaloneThanksReplyV2,
  migrateProvisionalSession,
} = require("./stylist_production_bridge_v2");
const {createFirestoreStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {createFirestoreWardrobeToolV2, wardrobeIdV2} = require("./firestore_wardrobe_tool_v2");
const {wardrobeReadPlanV2} = require("./stylist_deterministic_shell_v2");
const {
  createOpenMeteoLocationResolverV2,
  createOpenMeteoWeatherToolV2,
  locationIsTooBroadForWeatherV2,
} = require("./open_meteo_ports_v2");
const {createOpenAiOneBrainModelPortV2} = require("./openai_one_brain_model_port_v2");
const {createPlannerQaV2, createSelectorQaV2} = require("./stylist_planner_qa_v2");
const {createOpenAiOutfitSelectorV2} = require("./openai_outfit_selector_v2");
const {createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");
const {createOpenAiStylistLanguageV2} = require("./openai_stylist_language_v2");
const {createStylistClarificationLanguageV2} = require("./stylist_clarification_language_v2");
const {createStylistOneBrainEngineV2} = require("./stylist_one_brain_engine_v2");
const {createStylistSelectionPipelineV2} = require("./stylist_selection_pipeline_v2");
const {deterministicRemoteOutfitClarificationV2} = require("./stylist_turn_coordinator_v2");
const {createOpenAiSimpleAgentExecutorV1} = require("../simple_stylist_agent_v1");
const {guardedStylistModelFetchV2, createStylistModelRecoveryV2, isStylistModelDeadlineV2,
  STYLIST_MODEL_DEADLINE_CODE_V2} = require("./stylist_model_deadline_v2");
const {createFirestoreCatalogSearchRepository} = require("../../shopping/catalog_search_repository");
const {createFirestoreShoppingSessionStore} = require("../../shopping/shopping_session_store");
const {createShoppingOrchestrator} = require("../../shopping/shopping_orchestration_service");
const {handleStylistShoppingTurn} = require("../../shopping/stylist_shopping_runtime");
const {KIND: PARTNER_PREVIEW} = require("./stylist_partner_preview_v2");
const {createPartnerWebSearchV2,isPartnerWebPilotV2} = require("./stylist_partner_web_v2");
const {createAiUsageRecorderV1, hashValue} = require("../../costs/ai_usage_v1");
const {validStreamFinalV2, streamFailureTextV2} = require("./stylist_semantic_stream_v2");

function clean(value, max = 3000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function safeId(value) {
  const text = clean(value, 160).replace(/[^A-Za-z0-9_-]/g, "_");
  return text || null;
}

function safeMap(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function uniqueIds(value, max = 20) {
  return [...new Set((Array.isArray(value) ? value : [])
    .map(wardrobeIdV2).filter(Boolean))].slice(0, max);
}

function reasonsMap(raw) {
  const out = {};
  for (const entry of Array.isArray(raw) ? raw : []) {
    const id = clean(entry?.itemId, 180);
    const reason = clean(entry?.reason, 300);
    if (id && reason) out[id] = reason;
  }
  return out;
}

function specificWeatherLocationFieldV2(session) {
  const context = session?.context || {};
  if (!context.date || !context.timeWindow || context.weather) return null;
  for (const field of ["eventLocation", "destination"]) {
    const location = context[field];
    if (!location || locationIsTooBroadForWeatherV2(location)) continue;
    if (Number.isFinite(Number(location.lat)) && Number.isFinite(Number(location.lng))) return field;
  }
  return null;
}

function createDeterministicShellBrainV2(stylistBrain) {
  if (!stylistBrain || typeof stylistBrain.brainTurn !== "function") return stylistBrain;
  return Object.freeze({
    async brainTurn(input) {
      const session = input?.session || null;
      const canOwnMissingDestination = input?.stage === "tools" && session &&
        !session.context?.destination && !session.context?.eventLocation;
      if (canOwnMissingDestination) {
        const fastClarification = deterministicRemoteOutfitClarificationV2(input.request || {}, session);
        if (fastClarification) {
          const fastState = fastClarification.state;
          return {
            kind: "final",
            pendingReplyDisposition: "none",
            result: {
              ...fastClarification.decision,
              clarification: {
                ...fastClarification.decision.clarification,
                resumeAction: "generate_outfit",
              },
            },
            statePatch: {
              context: {
                activity: fastState.context.activity,
                date: fastState.context.date,
                timeWindow: fastState.context.timeWindow,
                groundingRequirements: fastState.context.groundingRequirements,
              },
            },
          };
        }
      }

      const result = await stylistBrain.brainTurn(input);
      const weatherLocationField = input?.stage === "tools" ? specificWeatherLocationFieldV2(session) : null;
      const finalAction = result?.kind === "final" ? result.result?.action : null;
      if (weatherLocationField && ["generate_outfit", "edit_outfit"].includes(finalAction)) {
        return {
          kind: "tool_request",
          pendingReplyDisposition: result.pendingReplyDisposition ?? "none",
          statePatch: result.statePatch || {},
          requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}],
          selectionHandoffIntent: finalAction,
          selectionAction: finalAction,
          selectionIntentSummary: clean(input?.request?.latestUserInput, 800) || null,
          selectionConstraints: [],
        };
      }
      return result;
    },
  });
}

// Bound only the delivery tail. The canonical commit, wardrobe access and
// independent review must finish successfully before a result can be used.
const COMPLETION_BUDGET_MS = 5000;
function completionWaitV2(logger) {
  let deadline;
  return async (stage, run, fallback) => {
    deadline ??= Date.now() + COMPLETION_BUDGET_MS;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return fallback;
    let timer;
    try {
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => {
          try {logger?.warn?.("STYLIST_V2_COMPLETION_DEADLINE", {stage, budgetMs: COMPLETION_BUDGET_MS});} catch (_) {}
          resolve(fallback);
        }, remaining);
      });
      return await Promise.race([run(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
}

function deadlineReply() {
  return failClosedResponse("Stylista nestihol dokončiť výber. Tvoj outfit zostal nezmenený. Skús to o chvíľu znova.");
}

async function writeJobResult({db, admin, uid, notifyJobId, result, recordTimeout}) {
  if (!notifyJobId || !db?.collection) return false;
  try {
    const job = db.collection("users").doc(uid).collection("stylistJobs").doc(notifyJobId);
    const value = {
      status: "done",
      ...(result.sessionId ? {chatId: result.sessionId} : {}),
      updatedAt: admin?.firestore?.FieldValue?.serverTimestamp ?
        admin.firestore.FieldValue.serverTimestamp() : new Date(),
      result,
    };
    // Another instance may have delivered the same turn while this one failed.
    if (result.failClosed && result.retryableOutfitTimeout && recordTimeout) {
      return await recordTimeout(job, value);
    }
    if (result.failClosed) await job.create(value);
    else await job.set(value, {merge: true});
    return true;
  } catch (_) {return false;}
}

async function notificationTokens({db, admin, uid, notifyJobId}) {
  if (!notifyJobId || !admin?.messaging || !db?.collection) return [];
  try {
    const user = await db.collection("users").doc(uid).get();
    const raw = user.data()?.fcmTokens;
    return [...new Set((Array.isArray(raw) ? raw : []).filter((token) =>
      typeof token === "string" && token.trim() && token.length <= 4096))].slice(0, 50);
  } catch (_) {return [];}
}

async function sendPushBestEffort({admin, tokens, notifyJobId, chatId}) {
  if (!tokens.length) return;
  try {
    await admin.messaging().sendEachForMulticast({
      tokens,
      notification: {
        title: "Tvoj stylista odpovedal 👗",
        body: "Odpoveď je pripravená v chate.",
      },
      data: {
        type: "stylist_reply",
        jobId: notifyJobId,
        chatId: chatId || "",
      },
      android: {priority: "high", notification: {tag: `stylist_reply_${notifyJobId}`}},
      apns: {headers: {"apns-collapse-id": hashValue([chatId, notifyJobId]).slice(0, 64)}},
    });
  } catch (_) {}
}

function createStylistChatV2Handler({
  db,
  admin,
  logger = console,
  fetchImpl = fetch,
  resolveOpenAISecret,
  clock = () => Date.now(),
  sessionRepository: repositoryOverride = null,
  locationResolver: locationOverride = null,
  weatherTool: weatherOverride = null,
  brainFactory = null,
  selectorFactory = null,
  judgeFactory = null,
  languageFactory = null,
  modelDeadlineOptions = {},
  plannerQaGrant = null,
  selectorQaGrant = null,
  selectorPrefixQaGrant = null,
  judgeQaGrant = null,
  newTerraEnabled = false, newDirectPlannerEnabled = false, newScheduledPlannerEnabled = false, explicitEventQuestionFastPathEnabled = false,
  semanticStreamEnabled = false,
  weatherFactStreamEnabled = false,
  plainAdviceStreamEnabled = false,
  wardrobeToolFactory = null,
  shoppingToolFactory = null,
  // This is a server-side rollout decision. A client flag only enables the dry run.
  livePartnerSearchEnabled = false,
  partnerWebPilotEnabled = false, partnerWebPilotOwnerUid = null,
  partnerWebSearchFactory = null,
} = {}) {
  if (!db || typeof resolveOpenAISecret !== "function") {
    throw new TypeError("stylist_v2_one_brain_production_dependencies_required");
  }

  const repository = repositoryOverride || createFirestoreStylistSessionRepositoryV2(db, {now: clock});
  const recordUsage = brainFactory ? null : createAiUsageRecorderV1({db, logger});
  const plannerQa = createPlannerQaV2(plannerQaGrant, {db, clock, logger});
  const judgeQa = !plannerQaGrant && !selectorQaGrant && !selectorPrefixQaGrant ? createPlannerQaV2(judgeQaGrant, {db, clock, logger, kind: "judge"}) : null;
  const selectorQa = !plannerQaGrant ? createSelectorQaV2(selectorQaGrant,
    {db, clock, logger, prefixGrant: selectorPrefixQaGrant}) : null;
  const catalogOrchestrator = livePartnerSearchEnabled !== true || shoppingToolFactory ? null :
    createShoppingOrchestrator({
    repository: createFirestoreCatalogSearchRepository(db),
    sessionStore: createFirestoreShoppingSessionStore(db),
  });

  return async function stylistChatV2OneBrain(data, context, initial = null, originalMessage = null) {
    const uid = context?.auth?.uid;
    if (!uid) {
      const error = new Error("auth_required");
      error.code = "unauthenticated";
      throw error;
    }

    const supportsPartnerWebResults = data?.supportsPartnerWebResults===true;
    const partnerWebPilotActive = isPartnerWebPilotV2({enabled:partnerWebPilotEnabled,ownerUid:partnerWebPilotOwnerUid,uid}) &&
      data?.shoppingEnabled===true && supportsPartnerWebResults;
    const notifyJobId = safeId(data?.notifyJobId);
    const sessionId = safeId(data?.v2SessionId || data?.chatId);
    const previousSessionId = safeId(data?.previousV2SessionId);
    const turnId = safeId(data?.turnId || notifyJobId || data?.requestId);
    const referencedWardrobeItemIds = uniqueIds(data?.referencedWardrobeItemIds, 6);
    let message = clean(data?.message, 3000) || (referencedWardrobeItemIds.length ? "Ako môžem skombinovať priložené kúsky?" : "");
    if (!sessionId || !turnId || !message) {
      return failClosedResponse("Tomu úplne nerozumiem 😄 Skús mi napísať, čo riešiš s outfitom.");
    }

    const turnStartedAt = Date.now();
    const usageWrites = [];
    const complete = completionWaitV2(logger);
    let expectedRevision = 0;
    const recordTimeout = repository.recordOutfitTimeout && ((job, value) =>
      repository.recordOutfitTimeout({uid, chatId: sessionId, turnId, expectedRevision, job, value}));
    const saveJob = (result) => complete("save", () =>
      writeJobResult({db, admin, uid, notifyJobId, result, recordTimeout}), false);
    let alreadyCommitted = false;
    let activeStream = null;
    let streamClaiming = null;
    let streamPublicationAttempted = false;
    let plainAdviceCandidate = null;
    function materializedStreamResult(result) {
      const labels = (result.quickReplies || []).map(entry => String(entry.label || "").toLocaleLowerCase("sk-SK"));
      const yesNo = labels.includes("\u00e1no") && labels.includes("nie");
      return {...activeStream.preview, reply: result.assistantText, stylistComment: result.assistantText,
        quickReplyMode: yesNo ? "yes_no" : "none", quickReplyPrompt: yesNo ? clean(result.quickReplyPrompt, 240) || null : null};
    }
    let timing;
    try {
      if (data?.semanticStreamRecoveryV1 === true) {
        const pending = {...failClosedResponse("Stylista e\u0161te dokon\u010duje odpove\u010f."), offline: true, streamPending: true};
        if (notifyJobId !== turnId || data?.chatId !== sessionId || previousSessionId ||
            typeof repository.recoverStreamPrefix !== "function") return pending;
        const recovered = await repository.recoverStreamPrefix({uid, chatId: sessionId, turnId});
        if (!recovered || recovered.status === "streaming") return pending;
        if (recovered.status === "failed") {
          const response = {...failClosedResponse(recovered.text),sessionId};
          await saveJob(response); return response;
        }
        const wardrobeTool = wardrobeToolFactory ? wardrobeToolFactory({uid}) : createFirestoreWardrobeToolV2({db, uid});
        const response = await legacyCompatibleResponse({result: recovered.result, sessionId, wardrobeTool,
          supportsIndependentDisplayItems: data?.supportsIndependentDisplayItems === true,
          supportsPartnerWebResults,partnerWebPilotActive});
        await saveJob(response); return response;
      }
      await migrateProvisionalSession({repository, uid, previousSessionId, sessionId});
      const existing = !previousSessionId && initial?.uid === uid && initial.chatId === sessionId ?
        initial.record : await repository.get({uid, chatId: sessionId, turnId});
      alreadyCommitted = existing?.state?.replay?.turns?.some((entry) => entry.turnId === turnId) === true;
      expectedRevision = existing?.state?.revision ?? 0;
      if (!alreadyCommitted && existing?.streamAborted) {
        return failClosedResponse(typeof existing.streamAborted === "string" ? existing.streamAborted : undefined);
      }
      if (!alreadyCommitted && existing?.semanticStream?.expiresAt > Date.now()) {
        const pending = existing.semanticStream.turnId === turnId;
        return {...failClosedResponse("Stylista e\u0161te dokon\u010duje odpove\u010f."), ...(pending ? {offline: true, streamPending: true} : {})};
      }
      if (!alreadyCommitted && existing?.outfitTimeout) {
        const {revision, until} = existing.outfitTimeout;
        if (revision !== expectedRevision || until <= Date.now()) {
          return failClosedResponse("Tento pokyn už vypršal. Aktuálny outfit nemením.");
        }
        return {...deadlineReply(), retryableOutfitTimeout: true, outfitRetryExpiresAtMs: until};
      }

      // Shopping execution remains a typed tool workflow. It does not decide
      // stylist conversation or inject clarification questions above the Brain.
      const clientShoppingContext = safeMap(data?.shoppingContext);
      const shoppingActive = livePartnerSearchEnabled === true && data?.shoppingEnabled === true && Boolean(
        clientShoppingContext.sessionId ||
        clientShoppingContext.activeClarification ||
        clientShoppingContext.pendingSourceText ||
        clientShoppingContext.pendingNeedText ||
        clientShoppingContext.pendingWishlistOfferVariantId,
      );
      const partnerPreviewPending = existing?.state?.conversationMemory?.pendingAction?.kind === PARTNER_PREVIEW;
      if (catalogOrchestrator && shoppingActive && !partnerPreviewPending) {
        const shoppingTurn = await handleStylistShoppingTurn({
          auth: {uid},
          message,
          shoppingContext: clientShoppingContext,
          orchestrator: catalogOrchestrator,
        });
        if (shoppingTurn.handled) {
          const shoppingResponse = {
            ...shoppingTurn.response,
            v2: true,
            sessionId,
            sessionRevision: existing?.state?.revision ?? 0,
          };
          await saveJob(shoppingResponse);
          return shoppingResponse;
        }
        if (shoppingTurn.passThroughMessage) {
          message = clean(shoppingTurn.passThroughMessage, 3000) || message;
        }
      }

      // A deterministic greeting is a zero-intelligence latency shortcut, not
      // a competing conversational brain. Every substantive stylist turn below
      // is owned by the One-Brain model except product-shell clarifications that
      // deterministically protect date/location/session grounding.
      const courtesy = !existing?.state?.conversationMemory?.pendingQuestion &&
        !existing?.state?.conversationMemory?.pendingAction ? standaloneThanksReplyV2(message) : null;
      const localReply = !shoppingActive && !partnerPreviewPending && !referencedWardrobeItemIds.length ? localConversationReplyV2(message) || courtesy : null;
      if (localReply) {
        const response = {
          ok: true,
          simpleAgent: true,
          v2: true,
          failClosed: false,
          contractVersion: 2,
          modelPath: "stylist_v2_local_chat",
          sessionId,
          sessionRevision: existing?.state?.revision ?? 0,
          reply: localReply,
          stylistComment: localReply,
          resultingOutfitItemIds: [],
          displayItemIds: [],
          resultingOutfitItems: [],
          displayItems: [],
          outfitChanged: false,
          quickReplyMode: "none",
          quickReplyPrompt: null,
          action: "chat",
        };
        timing = {path: "local_chat"};
        await saveJob(response);
        return response;
      }

      const modelFetch = guardedStylistModelFetchV2(fetchImpl);
      let terraDowngraded = false;
      const wrapStage = createStylistModelRecoveryV2({...modelDeadlineOptions, logger, turnStartedAt,
        onProductionTerraDowngrade: () => {terraDowngraded = true;}});
      const executeForStage = (feature) => wrapStage(createOpenAiSimpleAgentExecutorV1({
        fetchImpl: modelFetch,
        resolveOpenAISecret,
        logger,
        feature,
        cacheScope: `${uid}:${feature}`,
        recordUsage: (event) => {
          // Start each receipt before parsing/repair. Finish every write before
          // returning from the callable, without serializing later model steps.
          if (recordUsage) usageWrites.push(recordUsage({
            ...event, userKey: hashValue(uid), requestKey: hashValue([uid, turnId, feature]),
          }).catch(() => logger?.warn?.("STYLIST_V2_USAGE_WRITE_FAILED")));
        },
      }), {...modelDeadlineOptions, feature, logger, turnStartedAt});
      const executeStructured = brainFactory ? null : executeForStage("stylist_v2_one_brain");
      // A stale initial read cannot establish freshness. Only the winner of
      // the canonical session creation transaction may take a planner slot.
      let createdHere = false;
      let selectorCreatedHere = false;
      let judgeCreatedHere = false;
      const plannerQaInScope = plannerQa?.matchesTurn(context.auth, message) === true;
      const selectorQaInScope = selectorQa?.matchesTurn(context.auth, message) === true;
      const judgeQaInScope = judgeQa?.matchesTurn(context.auth, message) === true;
      const checkJudgeQa = judgeQaInScope && !existing && !previousSessionId && !selectorFactory && !judgeFactory && !brainFactory;
      // A valid grant for another account or unrelated request must not change
      // their real production model/cache. Malformed grants remain fail-closed.
      const plannerQaBlocksRollout = Boolean(plannerQaGrant && (!plannerQa || plannerQaInScope));
      const selectorQaBlocksRollout = Boolean((selectorQaGrant || selectorPrefixQaGrant) && (!selectorQa || selectorQaInScope));
      const judgeQaBlocksRollout = Boolean(judgeQaGrant && (!judgeQa || judgeQaInScope));
      const allTerra = newTerraEnabled === true && !plannerQaBlocksRollout && !selectorQaBlocksRollout && !judgeQaBlocksRollout ?
        () => !terraDowngraded : false;
      const checkSelectorQa = selectorQaInScope && !existing && !previousSessionId && !selectorFactory && !brainFactory;
      const checkQa = plannerQaInScope && !existing && !previousSessionId && !brainFactory;
      // A separate default-off rollout for actual provider streamed sentences.
      // Limit it to a new, empty, non-shopping thread; the model port also
      // requires its narrowly routed general-advice classifier and answer outcome.
      const mayStreamAdvice = plainAdviceStreamEnabled === true && semanticStreamEnabled === true &&
        data?.supportsSemanticStreamV1 === true && data?.supportsPlainAdviceStreamV1 === true && notifyJobId === turnId && data?.chatId === sessionId &&
        !previousSessionId && !alreadyCommitted && (expectedRevision === 0 || trustedPlainAdviceHistoryV2(existing?.state)) && !uniqueIds(data?.currentOutfitItemIds,12).length &&
        !referencedWardrobeItemIds.length && !shoppingActive && !partnerPreviewPending &&
        !plannerQaBlocksRollout && !selectorQaBlocksRollout && !judgeQaBlocksRollout &&
        typeof repository.reserveStreamPrefix === "function" && typeof repository.appendStreamPrefix === "function";
      const plainAdviceStream = mayStreamAdvice ? {
        hasPublished: () => Boolean(activeStream || streamClaiming || streamPublicationAttempted),
        recordCandidate: (candidate) => {plainAdviceCandidate=candidate;},
        async publish(prefix) {
          streamPublicationAttempted = true;
          streamClaiming = (async()=>{
            if (activeStream) {
              const appended = await repository.appendStreamPrefix({uid,chatId:sessionId,turnId,token:activeStream.token,prefix});
              if(!appended) throw new Error("advice_stream_append_conflict");
              activeStream.prefix=prefix; return true;
            }
            const claim = await repository.reserveStreamPrefix({uid,chatId:sessionId,turnId,expectedRevision,prefix,kind:"plain_advice"});
            if (!claim) return false;
            const preview = {ok:true,simpleAgent:true,v2:true,failClosed:false,contractVersion:2,modelPath:"stylist_v2",sessionId,
              sessionRevision:expectedRevision+1,reply:prefix,stylistComment:prefix,resultingOutfitItemIds:[],displayItemIds:[],
              outfitChanged:false,quickReplyMode:"none",quickReplyPrompt:null,resultingOutfitItems:[],displayItems:[],action:"chat"};
            activeStream={...claim,preview,itemIds:[],committed:false};
            logger?.info?.("STYLIST_V2_SEMANTIC_PREFIX_COMMITTED",{latencyMs:Date.now()-turnStartedAt,mode:"plain_advice_sse"});
            return true;
          })();
          try {return await streamClaiming;} finally {streamClaiming=null;}
        },
      } : null;
      const rawStylistBrain = brainFactory ? brainFactory({uid, turnId, data}) :
        createOpenAiOneBrainModelPortV2({
          userStylePreferences: safeMap(data?.userStylePreferences),
          executeStructured,
          plainAdviceStream,
          // Any configured experiment takes precedence, including malformed grants.
          newTerraEnabled: allTerra,
          newDirectPlannerEnabled: newDirectPlannerEnabled === true && !plannerQaBlocksRollout,
          newScheduledPlannerEnabled: newScheduledPlannerEnabled === true && !plannerQaBlocksRollout,
          takePlannerQa: checkQa ? () => {
            if (!createdHere) return false;
            createdHere = false;
            return plannerQa({auth: context.auth, data, sessionId, turnId, message});
          } : null,
        });
      const stylistBrain = createDeterministicShellBrainV2(rawStylistBrain);
      const useSelectionArchitecture = !brainFactory ||
        Boolean(selectorFactory && judgeFactory && languageFactory);
      const selector = useSelectionArchitecture ? (selectorFactory ?
        selectorFactory({uid, turnId, data}) : createOpenAiOutfitSelectorV2({
          executeStructured: executeForStage("stylist_v2_selector"), logger, observationScope:hashValue(uid), newTerraEnabled: allTerra,
          productionPrefixEnabled: process.env.STYLIST_V2_SELECTOR_PREFIX_CACHE_V1 === "true" &&
            !selectorQaBlocksRollout && !checkJudgeQa,
          takeSelectorQa: checkSelectorQa ? (getInputDigest, getPrefixDigest) => {
            if (!selectorCreatedHere) return false;
            selectorCreatedHere = false;
            return selectorQa({auth: context.auth, data, sessionId, turnId, message,
              selectorInputDigest: selectorPrefixQaGrant ? getInputDigest() : null,
              selectorPrefixDigest: selectorPrefixQaGrant ? getPrefixDigest() : null});
          } : null,
        })) : null;
      const judge = useSelectionArchitecture ? (judgeFactory ?
        judgeFactory({uid, turnId, data}) : createOpenAiOutfitQualityJudgeV2({
          executeStructured: executeForStage("stylist_v2_quality_judge"), logger, newTerraEnabled: allTerra,
          takeJudgeQa: checkJudgeQa ? (evidenceDigest) => {
            if (!judgeCreatedHere) return false;
            judgeCreatedHere = false;
            return judgeQa({auth: context.auth, data, sessionId, turnId, message, selectorInputDigest: evidenceDigest});
          } : null,
        })) : null;
      const languageGenerator = useSelectionArchitecture ? (languageFactory ?
        languageFactory({uid, turnId, data}) : createOpenAiStylistLanguageV2({
          executeStructured: executeForStage("stylist_v2_language"), logger,
        })) : null;
      const selectionPipeline = useSelectionArchitecture ? createStylistSelectionPipelineV2({
        selector, judge, logger,
      }) : null;

      const wardrobeTool = wardrobeToolFactory ?
        wardrobeToolFactory({uid}) : createFirestoreWardrobeToolV2({db, uid});
      const currentIds = uniqueIds(data?.currentOutfitItemIds, 12);
      const persistedReasonsByItemId = reasonsMap(data?.currentSelectionReasons);
      const canonicalCurrentIds = uniqueIds(existing?.state?.currentOutfit?.itemIds, 12);
      let knownWardrobeItems = null;
      const activeIds = existing ? canonicalCurrentIds : currentIds;
      const readPlan = typeof data?.explicitUiActionId === "string" && data.explicitUiActionId.startsWith("swap_item:") ?
        {scope: "current_outfit", category: null} : wardrobeReadPlanV2(message, existing?.state?.conversationMemory?.pendingQuestion);
      if (!alreadyCommitted && activeIds.length) {
        knownWardrobeItems = await wardrobeTool.retrieve({...readPlan, itemIds: activeIds});
      }
      const locationResolver = locationOverride || createOpenMeteoLocationResolverV2({fetchImpl});
      const weatherTool = weatherOverride || createOpenMeteoWeatherToolV2({fetchImpl, clock});
      const shoppingTool = livePartnerSearchEnabled === true && data?.shoppingEnabled === true ?
        shoppingToolFactory ? shoppingToolFactory({uid}) : createShoppingToolV2({uid, orchestrator: catalogOrchestrator}) :
        {async search() {return {candidateIds: [], appliedHardConstraints: [],
          reply: "Vyhľadávanie v partnerských obchodoch je zatiaľ vypnuté.", legacyResponse: null};}};
      const partnerWebSearch = partnerWebPilotActive ?
        partnerWebSearchFactory?partnerWebSearchFactory({uid}):createPartnerWebSearchV2({
          uid,db,logger,fetchImpl,resolveOpenAISecret,clock,
          recordUsage:event=>{if(recordUsage)usageWrites.push(recordUsage(event).catch(()=>logger?.warn?.("STYLIST_V2_USAGE_WRITE_FAILED")));},
          audienceReader:async()=>{
            const snap=await db.collection("users").doc(uid).collection("stylePreferences").doc("main").get();
            const type=snap.data()?.wardrobeType;
            return {male:"men",female:"women",unisex:"unisex",men:"men",women:"women"}[type]||null;
          },
        }):null;
      // Only the request that won the atomic turn commit emits completion side
      // effects. An identical retry can still get the receipt and outfit cards.
      let committedHere = false;
      let finalState = existing?.state || null;
      const mayStage = semanticStreamEnabled === true && data?.supportsSemanticStreamV1 === true &&
        notifyJobId === turnId && data?.chatId === sessionId && !previousSessionId && !alreadyCommitted && !plannerQaBlocksRollout && !selectorQaBlocksRollout && !judgeQaBlocksRollout &&
        typeof repository.reserveStreamPrefix === "function" && typeof repository.abortStreamPrefix === "function";
      const engine = createStylistOneBrainEngineV2({
        explicitEventQuestionFastPathEnabled: explicitEventQuestionFastPathEnabled === true && !plannerQaBlocksRollout &&
          !(selectorQaGrant && selectorQaBlocksRollout),
        sessionRepository: {
          ...repository,
          ...((checkQa || checkSelectorQa || checkJudgeQa) ? {async ensureFromLegacy(input) {
            const record = await repository.ensureFromLegacy(input);
            createdHere = record.created === true;
            selectorCreatedHere = record.created === true;
            judgeCreatedHere = record.created === true;
            return record;
          }} : {}),
          async commitTurn(input) {
            if (activeStream) {
              // A weather fact has no proposed outcome or item IDs. Materialize
              // only the final authoritative decision, after independent review,
              // before the fenced commit. This does not mutate canonical state.
              if (activeStream.kind === "weather_fact") {
                const result=input.result;
                if (!["generate_outfit","chat","show_items"].includes(result.action) ||
                    !validStreamFinalV2(activeStream.prefix,result.assistantText)) {
                  throw Object.assign(new Error("stream_authoritative_weather_mismatch"),{code:"SESSION_CONFLICT"});
                }
                const preview=await legacyCompatibleResponse({result,sessionId,wardrobeTool,
                  supportsIndependentDisplayItems:data?.supportsIndependentDisplayItems===true});
                const exactIds=(items,expected)=>items.length===expected.length&&
                  JSON.stringify(items.map(x=>x.id).sort())===JSON.stringify([...expected].sort());
                if(!exactIds(preview.resultingOutfitItems,result.resultingOutfit?.itemIds||[])||
                   !exactIds(preview.displayItems,result.display?.itemIds||[]))throw Object.assign(new Error("stream_weather_materialization_mismatch"),{code:"SESSION_CONFLICT"});
                activeStream.preview=preview;
              }
              const equalIds = (left,right) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
              if (input.result.action !== activeStream.preview.action ||
                  !validStreamFinalV2(activeStream.prefix,input.result.assistantText) ||
                  !equalIds(activeStream.preview.resultingOutfitItemIds,input.result.resultingOutfit?.itemIds || []) ||
                  !equalIds(activeStream.preview.displayItemIds,input.result.display?.itemIds || [])) {
                throw Object.assign(new Error("stream_authoritative_result_mismatch"),{code:"SESSION_CONFLICT"});
              }
            }
            // The marker is produced by the actual narrow model route, never
            // accepted from client history. Persist only an exact accepted chat
            // and keep the bounded chain anchored to the canonical revision.
            if (plainAdviceCandidate && input.result.action === "chat" && safeAdviceHistoryTextV2(input.result.assistantText) &&
                input.result.assistantText === plainAdviceCandidate.assistantText.replace(/\s+/gu," ").trim() &&
                !input.result.resultingOutfit?.itemIds?.length && !input.result.display?.itemIds?.length &&
                !input.result.quickReplies?.length && !input.nextState.conversationMemory.pendingAction &&
                !input.nextState.conversationMemory.pendingQuestion) {
              input = {...input,nextState:appendPlainAdviceHistoryV2(input.nextState,{
                priorState:existing?.state,turnId,userText:plainAdviceCandidate.userText})};
            } else if (input.nextState.conversationMemory.plainAdviceHistoryV2) {
              const memory={...input.nextState.conversationMemory};delete memory.plainAdviceHistoryV2;
              input={...input,nextState:{...input.nextState,conversationMemory:memory}};
            }
            const outcome = await repository.commitTurn({...input, ...(activeStream ? {streamToken: activeStream.token} : {})});
            committedHere = outcome?.replayed === false;
            alreadyCommitted = outcome?.replayed === true;
            if (activeStream && committedHere) {
              activeStream.committed = true;
              activeStream.finalResponse = materializedStreamResult(input.result);
            }
            finalState = committedHere ? input.nextState : (await repository.get({uid, chatId: sessionId}))?.state;
            return outcome;
          },
        },
        reserveWeatherFact: mayStage && weatherFactStreamEnabled === true ? async ({prefix}) => {
          if (activeStream) return false;
          const claimed=await repository.reserveStreamPrefix({uid,chatId:sessionId,turnId,expectedRevision,prefix,kind:"weather_fact"});
          if(!claimed)return false;
          activeStream={...claimed,preview:null,itemIds:[],committed:false};
          logger?.info?.("STYLIST_V2_SEMANTIC_PREFIX_COMMITTED",{latencyMs:Date.now()-turnStartedAt,mode:"weather_fact"});
          return true;
        } : null,
        reserveSemanticPrefix: mayStage ? async ({result}) => {
          if (activeStream) return false;
          // Materialize the exact approved IDs before publishing their text.
          let preview;
          try {
            preview = await legacyCompatibleResponse({result, sessionId, wardrobeTool,
              supportsIndependentDisplayItems: data?.supportsIndependentDisplayItems === true});
            const exactIds = (items, expected) => items.length === expected.length &&
              [...items.map(x=>x.id)].sort().join("\0") === [...expected].sort().join("\0");
            if (!exactIds(preview.resultingOutfitItems, result.resultingOutfit.itemIds) ||
                !exactIds(preview.displayItems, result.display.itemIds)) return false;
          } catch (_) {return false;}
          const claimed = await repository.reserveStreamPrefix({uid, chatId: sessionId, turnId, expectedRevision,
            prefix: result.assistantText});
          if (!claimed) return false;
          logger?.info?.("STYLIST_V2_SEMANTIC_PREFIX_COMMITTED", {latencyMs: Date.now() - turnStartedAt});
          activeStream = {...claimed, preview, itemIds: [...result.resultingOutfit.itemIds], committed: false};
          return true;
        } : null,
        wardrobeTool,
        locationResolver,
        weatherTool,
        shoppingTool,
        partnerWebSearch,
        stylistBrain,
        selectionPipeline,
        languageGenerator,
        clarificationLanguage: brainFactory ? null : createStylistClarificationLanguageV2({
          executeStructured: executeForStage("stylist_v2_clarification_language"), logger,
        }),
        userStylePreferences: safeMap(data?.userStylePreferences),
        clock,
        logger,
      });

      const clientContext = safeMap(data?.clientContext);
      const observation = currentLocationObservation(clientContext, clock);
      const request = {
        chatId: sessionId,
        turnId,
        expectedSessionRevision: expectedRevision,
        latestUserInput: message,
        referencedWardrobeItemIds,
        explicitUiActionId: clean(data?.explicitUiActionId, 160) || null,
        freshClientObservations: observation ? {currentLocationObservation: observation} : {},
        clientCapabilities: clientCapabilities(data),
      };

      const engineStartedAt = Date.now();
      const result = await engine.resolveTurn({
        uid,
        request,
        originalMessage,
        knownCanonicalState: existing?.state || null,
        knownWardrobeItems,
        knownWardrobeScope: readPlan.scope,
        bootstrapInput: existing ? null : {
          currentOutfitItemIds: currentIds.filter((id) => knownWardrobeItems?.some((item) => item.id === id)),
          persistedSelectionReasonsByItemId: persistedReasonsByItemId,
          knownExplicitDurableChoices: {},
        },
      });
      const engineMs = Date.now() - engineStartedAt;
      const materializeStartedAt = Date.now();
      const pendingTokens = committedHere ? notificationTokens({db, admin, uid, notifyJobId}) : null;
      const materialized = activeStream?.committed && validStreamFinalV2(activeStream.prefix, result.assistantText) ?
        activeStream.finalResponse : await legacyCompatibleResponse({
        result, sessionId, wardrobeTool,
        supportsIndependentDisplayItems: data?.supportsIndependentDisplayItems === true,
        supportsPartnerWebResults,partnerWebPilotActive,
      });
      const weather = finalState?.context?.weather || null;
      const weatherField = finalState?.context?.groundingRequirements?.weatherLocationField || null;
      const weatherLocation = weatherField ? finalState?.context?.[weatherField] : null;
      const resolvedContext = {
        targetDateKey: finalState?.context?.date?.dateKey || null,
        dateSource: finalState?.context?.date?.source || null,
        weatherAvailable: Boolean(weather),
        weatherDateKey: weather?.dateKey || null,
        weatherSource: weather?.source || null,
        weatherLocationLabel: weatherLocation?.label || null,
        weatherSummary: weather?.snapshot ? {
          representativeTempC: weather.snapshot.representativeTempC ?? null,
          minTempC: weather.snapshot.minTempC ?? null,
          maxTempC: weather.snapshot.maxTempC ?? null,
          willRain: weather.snapshot.willRain ?? null,
          willSnow: weather.snapshot.willSnow ?? null,
          isWindy: weather.snapshot.isWindy ?? null,
          maxWindKph: weather.snapshot.maxWindKph ?? null,
        } : null,
      };
      const response = {...materialized, modelPath: "stylist_v2_one_brain", resolvedContext};

      logger?.info?.("STYLIST_V2_RESOLVED_CONTEXT", {
        action: result.action,
        weatherAvailable: resolvedContext.weatherAvailable,
      });
      timing = {
        path: "one_brain",
        engineMs,
        materializeMs: Date.now() - materializeStartedAt,
        action: result.action,
      };
      if (committedHere) {
        // Persist before waiting for FCM. A late read/write must never start a
        // notification after the request has already finished.
        const saved = await saveJob(response);
        const tokens = saved ? await complete("tokens", () => pendingTokens, []) : [];
        if (tokens.length) await complete("push", () =>
          sendPushBestEffort({admin, tokens, notifyJobId, chatId: sessionId}));
      }
      return response;
    } catch (error) {
      logger?.warn?.("STYLIST_V2_ONE_BRAIN_FAIL_CLOSED", {
        code: ["selector_validation_failed", "SESSION_CONFLICT", "SAFETY_CRITICAL",
          "simple_agent_provider_failed", "STALE_SESSION_REVISION", STYLIST_MODEL_DEADLINE_CODE_V2]
          .includes(error?.code) ? error.code : "turn_failed",
        totalMs: Date.now() - turnStartedAt,
      });
      const modelUnavailable = error?.code === "simple_agent_provider_failed" && error.providerStatus === 429;
      if (streamClaiming) await streamClaiming.catch(()=>{});
      if (activeStream?.committed && activeStream.finalResponse) {
        await saveJob(activeStream.finalResponse);
        return activeStream.finalResponse;
      }
      if (activeStream) {
        try { await repository.abortStreamPrefix({uid, chatId: sessionId, turnId, token: activeStream.token}); }
        catch (_) {} // The lease prevents a later conflicting commit.
      } else if (semanticStreamEnabled === true) {
        const latest = await repository.get({uid, chatId: sessionId, turnId}).catch(() => null);
        if (latest?.semanticStream?.turnId === turnId && latest.semanticStream.expiresAt > Date.now()) {
          return {...failClosedResponse("Stylista e\u0161te dokon\u010duje odpove\u010f."), offline: true, streamPending: true};
        }
      }
      const response = activeStream ? failClosedResponse(streamFailureTextV2(activeStream)) :
        isStylistModelDeadlineV2(error) ? deadlineReply() :
        modelUnavailable ?
        failClosedResponse("Stylista teraz nevie odpovedať. Tvoj outfit zostal nezmenený.") :
        error?.code === "selector_validation_failed" ?
        failClosedResponse("Nepodarilo sa mi vybrať kombináciu zo šatníka, za ktorou by som si stál. Nechcem ti poslať náhodný outfit.") : failClosedResponse();
      if (!activeStream && !alreadyCommitted && isStylistModelDeadlineV2(error) &&
          ["stylist_v2_selector", "stylist_v2_quality_judge"].includes(error.feature)) {
        response.retryableOutfitTimeout = true;
        response.outfitRetryExpiresAtMs = Date.now() + 5 * 60 * 1000;
      }
      if (!alreadyCommitted) {
        const saved = await saveJob({...response, sessionId});
        // With a job ID, another execution may have delivered the answer.
        // Do not invite a second paid turn if terminal failure was not stored.
        if (notifyJobId && !saved) {
          delete response.retryableOutfitTimeout;
          delete response.outfitRetryExpiresAtMs;
        }
      }
      return response;
    } finally {
      // Only the residual wait is serial. These writes started during the model stages.
      const drainStartedAt = Date.now();
      await Promise.allSettled(usageWrites);
      if (timing) {
        const finishedAt = Date.now();
        try {
          logger?.info?.("STYLIST_V2_TURN_LATENCY", {...timing, totalMs: finishedAt - turnStartedAt,
            usageDrainMs: usageWrites.length ? Math.max(0, finishedAt - drainStartedAt) : 0});
        } catch (_) {}
      }
    }
  };
}

module.exports = {
  createDeterministicShellBrainV2,
  createStylistChatV2Handler,
  reasonsMap,
  safeId,
  safeMap,
  specificWeatherLocationFieldV2,
  uniqueIds,
};
