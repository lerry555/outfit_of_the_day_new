"use strict";

const crypto = require("crypto");
const {eligibleForQueue, recoveryQueueId, fallbackRetryQueueId, presentationCanaryQueueId, auditedReplayQueueId, candidateReuseResumeQueueId, candidateValidationRecoveryQueueId, candidateAuditRevalidationQueueId, candidateAuditRepairResumeQueueId, freshRegenerationQueueId, budgetDecision, concurrencyDecision, TERMINAL} = require("./catalog_photo_queue_v1");
const {decideDispatch,queueAllowedByScope}=require("./catalog_photo_live_readiness_v1");
const {normaliseWardrobeTypeSnapshot, isValidWardrobeTypeSnapshot} = require("./wardrobe_type_context_v1");

const ACTIVE = new Set(["CLAIMED_NOT_DISPATCHED", "DISPATCH_INTENT_RECORDED"]);
const DISPATCH_PHASES = new Set(["GENERATION", "VALIDATION"]);

// Policy evaluators are pure JavaScript and may use `undefined` for an
// in-memory optional branch. Firestore rejects undefined values, so every
// audit transition projects its own data before persistence rather than
// relying on a global Admin setting that could mask a malformed job payload.
function firestoreValue(value) {
  if (Array.isArray(value)) return value.map(firestoreValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined).map(([key, entry]) => [key, firestoreValue(entry)]));
  return value;
}

// A catalog photo is server published state.  The revision/token pair is a
// compare-and-swap fence, not a client supplied quality signal.  A random
// token prevents ABA (A -> B -> A) from looking like an unchanged catalog
// photo to a long-running fresh-regeneration job.
function catalogFence(item) {
  const revision = Number(item?.catalogPhotoRevision);
  return {
    revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
    token: typeof item?.catalogPhotoRevisionToken === "string" && item.catalogPhotoRevisionToken.length >= 16
      ? item.catalogPhotoRevisionToken : null,
  };
}
function nextCatalogFence(item, queueId) {
  const current = catalogFence(item);
  return {catalogPhotoRevision: current.revision + 1, catalogPhotoRevisionToken: crypto.randomUUID(), publishedByQueueId: queueId};
}
function catalogPhotoDigest(catalogPhoto) {
  return crypto.createHash("sha256").update(JSON.stringify(catalogPhoto || null)).digest("hex");
}
function sameWardrobeTypeSnapshot(left, right) {
  const a=isValidWardrobeTypeSnapshot(left)&&normaliseWardrobeTypeSnapshot(left), b=isValidWardrobeTypeSnapshot(right)&&normaliseWardrobeTypeSnapshot(right);
  return !!a && !!b && a.version===b.version && a.wardrobeType===b.wardrobeType && a.provenance===b.provenance;
}

// Server-only Firestore control plane. Every mutation is one transaction;
// provider/network calls deliberately live outside this adapter.
function createFirestoreCatalogPhotoQueueStore({db, clock = () => Date.now()}) {
  const queues = db.collection("catalogPhotoQueue");
  const operations = db.collection("catalogPhotoOperations").doc("global");
  const budgets = db.collection("catalogPhotoBudgets");
  const now = () => clock();
  const audit = (queue, event) => [...(queue.audit || []), {event, atMs: now()}];
  const decrement = value => Math.max(0, Number(value || 0) - 1);

  function releaseReservation(tx, operationSnap, budgetSnap, queue) {
    tx.set(operations, {activeLeases: decrement(operationSnap.data()?.activeLeases), updatedAtMs: now()}, {merge: true});
    tx.set(budgets.doc(queue.budgetId || "current"), {
      reservedEstimatedEur: Math.max(0, Number(budgetSnap.data()?.reservedEstimatedEur || 0) - Number(queue.estimatedEur || 0)),
      updatedAtMs: now(),
    }, {merge: true});
  }

  return {
    async get(queueId) {
      const snapshot = await queues.doc(queueId).get();
      return snapshot.exists ? snapshot.data() : null;
    },

    // Legacy wardrobe records predate catalog fencing.  Initialisation is an
    // explicit server-only operation performed before a fresh rollout; it is
    // idempotent and never changes a catalog photo.  It gives later snapshots
    // an ABA-safe token without fabricating a publication event.
    async initializeCatalogPhotoFence({uid, itemId, expectedStoragePath}) {
      return db.runTransaction(async tx => {
        const itemRef = db.collection("users").doc(uid).collection("wardrobe").doc(itemId);
        const snap = await tx.get(itemRef);
        if (!snap.exists || snap.data().storagePath !== expectedStoragePath) return {kind:"CATALOG_FENCE_ITEM_CHANGED"};
        const existing = catalogFence(snap.data());
        if (existing.token) return {kind:"CATALOG_FENCE_ALREADY_INITIALIZED", ...existing};
        const initialized = {catalogPhotoRevision: existing.revision, catalogPhotoRevisionToken: crypto.randomUUID(), publishedByQueueId: snap.data().publishedByQueueId || null};
        tx.set(itemRef, initialized, {merge:true});
        return {kind:"CATALOG_FENCE_INITIALIZED", revision:initialized.catalogPhotoRevision, token:initialized.catalogPhotoRevisionToken};
      });
    },

    async enqueue({item, sourceSha256, sourceGeneration = null, analysisConstraints = null, wardrobeTypeSnapshot = null, manifestRequirement = {}, providerConfig = {}}) {
      const direct=providerConfig.inputContract==="confirmed-catalog-v2";
      if(direct&&(item.catalogUploadMode!==providerConfig.inputContract||item.catalogUploadConfirmed!==true||!providerConfig.appUploadRolloutId))return {kind:"QUEUE_CONFIRMATION_REQUIRED"};
      const eligible = eligibleForQueue({item:direct?{...item,processing:{}}:item,sourceSha256});
      if (!eligible.ok) return {kind: eligible.code};
      const promptAuditEnabled = providerConfig.promptAuditEnabled === true && Array.isArray(providerConfig.promptAuditAllowedQueueIds) && providerConfig.promptAuditAllowedQueueIds.includes(eligible.queueId);
      return db.runTransaction(async tx => {
        const ref = queues.doc(eligible.queueId);
        if ((await tx.get(ref)).exists) return {kind: "QUEUE_ALREADY_EXISTS", queueId: eligible.queueId};
        tx.create(ref, {
          queueId: eligible.queueId, uid: item.uid, itemId: item.id,
          ...(direct&&{inputContract:providerConfig.inputContract,appUploadRolloutId:providerConfig.appUploadRolloutId}),
          sourceStoragePath: item.storagePath, sourceSha256,
          // New ingress may retain the immutable Storage generation.  Legacy
          // records intentionally remain readable without inventing one.
          ...(sourceGeneration ? {sourceGeneration: String(sourceGeneration)} : {}), ...(analysisConstraints ? {analysisConstraints} : {}), ...(normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot) ? {wardrobeTypeSnapshot: normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)} : {}), manifestRequirement,
          generationModel: providerConfig.generationModel || null,
          validationModel: providerConfig.validationModel || null,
          validationPolicyVersion: providerConfig.validationPolicyVersion || "carbon-v2.9",
          imageSize: providerConfig.imageSize || null,
          generationThinkingLevel: providerConfig.generationThinkingLevel || null,
          repairEnabled: providerConfig.repairEnabled === true,
          maxRepairAttempts: providerConfig.repairEnabled === true && [1, 2, 3].includes(Number(providerConfig.maxRepairAttempts)) ? Number(providerConfig.maxRepairAttempts) : 0,
          bestEffortEnabled: providerConfig.bestEffortEnabled === true,
          promptAuditEnabled,
          publishDisabled: providerConfig.publishDisabled === true,
          // Safe forensic correlation fields: never include request payloads,
          // URLs, credentials, image bytes, or arbitrary provider text.
          correlationId: eligible.queueId,
          promptVersion: providerConfig.promptVersion || "NOT_RECORDED",
          workerRevision: providerConfig.workerRevision || "NOT_RECORDED",
          diagnosticsVersion: "catalog-forensic-v1",
          state: "PENDING",
          generationCalls: 0, validationCalls: 0, enqueuedAtMs: now(),
          audit: [{event: "ENQUEUED", atMs: now()}],
        });
        return {kind: "ENQUEUED", queueId: eligible.queueId};
      });
    },

    // Explicit owner rollout only. This path intentionally permits a current
    // APPROVED catalog photo, but snapshots it in the new immutable queue row
    // and never reads historical candidates, observations or repair plans.
    async enqueueFreshRegeneration({item, sourceSha256, sourceGeneration, freshRolloutId, priorCatalogPhoto, analysisConstraints = null, wardrobeTypeSnapshot = null, manifestRequirement = {}, providerConfig = {}}) {
      if (!item?.id || !item?.uid || !/^wardrobe\/[^/]+\/[^/]+$/.test(item.storagePath || "") || !/^[a-f0-9]{64}$/.test(sourceSha256 || "") || typeof sourceGeneration !== "string" || !sourceGeneration) return {kind:"FRESH_REGENERATION_IDENTITY_INVALID"};
      let queueId; try { queueId=freshRegenerationQueueId({uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,freshRolloutId}); } catch(error) { return {kind:error.message}; }
      const promptAuditEnabled=providerConfig.promptAuditEnabled===true&&Array.isArray(providerConfig.promptAuditAllowedQueueIds)&&providerConfig.promptAuditAllowedQueueIds.includes(queueId);
      return db.runTransaction(async tx=>{
        const ref=queues.doc(queueId); if((await tx.get(ref)).exists)return {kind:"FRESH_REGENERATION_ALREADY_EXISTS",queueId};
        const prior = priorCatalogPhoto || null;
        const fence = catalogFence(item);
        // Fresh jobs require an initialized server fence.  This is deliberately
        // fail-closed: an operator must initialize legacy documents in its own
        // audited transaction before a rollout can snapshot them.
        if (!fence.token) return {kind:"FRESH_REGENERATION_CATALOG_FENCE_MISSING"};
        tx.create(ref,firestoreValue({queueId,uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,sourceGeneration,freshRegeneration:{kind:"FRESH_REGENERATION_V1",freshRolloutId,priorCatalogPhoto:prior,priorCatalogPhotoDigest:catalogPhotoDigest(prior),priorCatalogPhotoRevision:fence.revision,priorCatalogPhotoRevisionToken:fence.token,createdAtMs:now()},...(analysisConstraints?{analysisConstraints}:{}),...(normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)?{wardrobeTypeSnapshot:normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)}:{}),manifestRequirement,generationModel:providerConfig.generationModel||null,validationModel:providerConfig.validationModel||null,validationPolicyVersion:providerConfig.validationPolicyVersion||"carbon-v3.2",imageSize:providerConfig.imageSize||null,generationThinkingLevel:providerConfig.generationThinkingLevel||null,repairEnabled:providerConfig.repairEnabled===true,maxRepairAttempts:providerConfig.repairEnabled===true&&[1,2,3].includes(Number(providerConfig.maxRepairAttempts))?Number(providerConfig.maxRepairAttempts):0,bestEffortEnabled:providerConfig.bestEffortEnabled===true,promptAuditEnabled,publishDisabled:providerConfig.publishDisabled===true,correlationId:queueId,promptVersion:providerConfig.promptVersion||"NOT_RECORDED",workerRevision:providerConfig.workerRevision||"NOT_RECORDED",diagnosticsVersion:"fresh-regeneration-v1",state:"PENDING",generationCalls:0,validationCalls:0,enqueuedAtMs:now(),audit:[{event:"FRESH_REGENERATION_ENQUEUED",atMs:now()}]}));
        return {kind:"FRESH_REGENERATION_ENQUEUED",queueId};
      });
    },

    // Normal Storage/Firestore ingress never calls this. It creates a new
    // identity only after the original record proves no provider HTTP request
    // could have occurred, so ambiguous or billed attempts remain terminal.
    async enqueueNoProviderDispatchRecovery({item, sourceSha256, recoveryRolloutId, wardrobeTypeSnapshot = null, manifestRequirement = {}, providerConfig = {}}) {
      const eligible = eligibleForQueue({item, sourceSha256});
      if (!eligible.ok) return {kind: eligible.code};
      let recoveryId;
      try {
        recoveryId = recoveryQueueId({uid: item.uid, itemId: item.id, sourceStoragePath: item.storagePath, sourceSha256, recoveryRolloutId});
      } catch (error) {
        return {kind: error.message};
      }
      const promptAuditEnabled = providerConfig.promptAuditEnabled === true && Array.isArray(providerConfig.promptAuditAllowedQueueIds) && providerConfig.promptAuditAllowedQueueIds.includes(recoveryId);
      return db.runTransaction(async tx => {
        const originalRef = queues.doc(eligible.queueId), recoveryRef = queues.doc(recoveryId);
        const [originalSnap, recoverySnap] = await Promise.all([tx.get(originalRef), tx.get(recoveryRef)]);
        if (recoverySnap.exists) return {kind: "RECOVERY_QUEUE_ALREADY_EXISTS", queueId: recoveryId};
        if (!originalSnap.exists) return {kind: "RECOVERY_ORIGINAL_QUEUE_NOT_FOUND"};
        const original = originalSnap.data();
        const commonNoDispatchEvidence = original.state === "FALLBACK" &&
          Number(original.generationCalls || 0) === 1 &&
          Number(original.validationCalls || 0) === 0 &&
          !original.candidate && !original.generationUsageMetadata && !original.usageMetadata &&
          /^gemini_(?:secret_unavailable|api_key_missing)$/.test(String(original.reason || ""));
        // Legacy records created before billingBasis existed are accepted only
        // with the same narrow, server-generated evidence. Their legacy
        // committed estimate remains untouched; a separate audit correction
        // is still required before a new production budget is approved.
        const provenNoProviderDispatch = commonNoDispatchEvidence &&
          ((original.billingBasis === "NO_PROVIDER_DISPATCH" && Number(original.chargedEur || 0) === 0) ||
           (original.billingBasis == null && original.chargedEur == null));
        if (!provenNoProviderDispatch) return {kind: "RECOVERY_ORIGINAL_NOT_PROVEN_NO_PROVIDER_DISPATCH"};
        tx.create(recoveryRef, {
          queueId: recoveryId, uid: item.uid, itemId: item.id,
          sourceStoragePath: item.storagePath, sourceSha256, ...(normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot) ? {wardrobeTypeSnapshot: normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)} : {}), manifestRequirement,
          generationModel: providerConfig.generationModel || null,
          validationModel: providerConfig.validationModel || null,
          validationPolicyVersion: providerConfig.validationPolicyVersion || "carbon-v2.9",
          imageSize: providerConfig.imageSize || null,
          generationThinkingLevel: providerConfig.generationThinkingLevel || null,
          repairEnabled: providerConfig.repairEnabled === true,
          maxRepairAttempts: providerConfig.repairEnabled === true && [1,2,3].includes(Number(providerConfig.maxRepairAttempts)) ? Number(providerConfig.maxRepairAttempts) : 0,
          promptAuditEnabled,
          publishDisabled: providerConfig.publishDisabled === true,
          recoveryOfQueueId: eligible.queueId, recoveryRolloutId,
          state: "PENDING", generationCalls: 0, validationCalls: 0,
          enqueuedAtMs: now(), audit: [{event: "RECOVERY_ENQUEUED_NO_PROVIDER_DISPATCH", atMs: now()}],
        });
        return {kind: "RECOVERY_ENQUEUED", queueId: recoveryId};
      });
    },

    // This is intentionally distinct from recovery: it is available only to a
    // server-side, explicitly confirmed rollout after a Carbon terminal
    // FALLBACK.  Ambiguous attempts, approved items, changed sources and any
    // non-Carbon fallback are rejected fail-closed.  No scheduler/issuer calls
    // this method, so a fallback can never retry automatically.
    async enqueueExplicitCarbonFallbackRetry({item, sourceSha256, originalQueueId, retryRolloutId, sourceGenerationEvidence, analysisConstraints = null, wardrobeTypeSnapshot = null, manifestRequirement = {}, providerConfig = {}}) {
      const eligible = eligibleForQueue({item, sourceSha256});
      if (!eligible.ok) return {kind: eligible.code};
      let retryId;
      try { retryId = fallbackRetryQueueId({uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,retryRolloutId}); }
      catch (error) { return {kind:error.message}; }
      // Historical records did not always persist the object generation.  An
      // operator may bridge that omission only with an explicitly labelled
      // SHA-proven current source and a current-generation precondition.
      // This is not a claim that the historical generation is known.
      const evidence = sourceGenerationEvidence || {};
      if (evidence.historicalGenerationStatus !== "HISTORICAL_GENERATION_NOT_RECORDED" ||
          typeof evidence.currentGeneration !== "string" || !evidence.currentGeneration ||
          evidence.currentSourceSha256 !== sourceSha256 || !Number.isFinite(evidence.verifiedAtMs)) {
        return {kind:"FALLBACK_RETRY_HISTORICAL_SOURCE_EVIDENCE_INVALID"};
      }
      return db.runTransaction(async tx => {
        const originalRef=queues.doc(originalQueueId), retryRef=queues.doc(retryId);
        const [originalSnap,retrySnap]=await Promise.all([tx.get(originalRef),tx.get(retryRef)]);
        if (retrySnap.exists) return {kind:"FALLBACK_RETRY_ALREADY_EXISTS",queueId:retryId};
        if (!originalSnap.exists) return {kind:"FALLBACK_RETRY_ORIGINAL_NOT_FOUND"};
        const original=originalSnap.data()||{};
        const originalIdentityMatches = original.uid === item.uid && original.itemId === item.id &&
          original.sourceSha256 === sourceSha256 && original.sourceStoragePath === item.storagePath;
        if (!originalIdentityMatches) return {kind:"FALLBACK_RETRY_ORIGINAL_ID_MISMATCH"};
        const explicitlyCarbonRejected=original.state === "FALLBACK" && original.reason === "VALIDATION_NOT_ACCEPT_PASS" &&
          Number(original.generationCalls||0) === 1 && Number(original.validationCalls||0) === 1 &&
          originalIdentityMatches;
        if (!explicitlyCarbonRejected) return {kind:"FALLBACK_RETRY_ORIGINAL_NOT_ELIGIBLE"};
        tx.create(retryRef,{queueId:retryId,uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,
          sourceGeneration:evidence.currentGeneration,
          sourceGenerationEvidence:{historicalGenerationStatus:"HISTORICAL_GENERATION_NOT_RECORDED",currentGeneration:evidence.currentGeneration,currentSourceSha256:sourceSha256,verifiedAtMs:evidence.verifiedAtMs}, ...(analysisConstraints ? {analysisConstraints} : {}), ...(normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot) ? {wardrobeTypeSnapshot: normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)} : {}),
          manifestRequirement,generationModel:providerConfig.generationModel||null,validationModel:providerConfig.validationModel||null,validationPolicyVersion:providerConfig.validationPolicyVersion||"carbon-v2.9",
          imageSize:providerConfig.imageSize||null,generationThinkingLevel:providerConfig.generationThinkingLevel||null,
          repairEnabled:providerConfig.repairEnabled===true,maxRepairAttempts:providerConfig.repairEnabled===true&&[1,2,3].includes(Number(providerConfig.maxRepairAttempts))?Number(providerConfig.maxRepairAttempts):0,
          promptAuditEnabled:providerConfig.promptAuditEnabled===true&&Array.isArray(providerConfig.promptAuditAllowedQueueIds)&&providerConfig.promptAuditAllowedQueueIds.includes(retryId),publishDisabled:providerConfig.publishDisabled===true,
          correlationId:retryId,promptVersion:providerConfig.promptVersion||"NOT_RECORDED",workerRevision:providerConfig.workerRevision||"NOT_RECORDED",diagnosticsVersion:"catalog-forensic-v1",
          explicitRetryOfQueueId:originalQueueId,retryRolloutId,state:"PENDING",generationCalls:0,validationCalls:0,enqueuedAtMs:now(),
          audit:[{event:"EXPLICIT_CARBON_FALLBACK_RETRY_ENQUEUED",atMs:now()}]});
        return {kind:"FALLBACK_RETRY_ENQUEUED",queueId:retryId};
      });
    },

    // This server-only path is the sole exception for a source that already
    // has an approved catalog candidate: an explicitly named presentation
    // canary. It remains a new, single-attempt record and never replaces the
    // historic approval until normal validation succeeds.
    async enqueuePresentationCanary({item, sourceSha256, priorQueueId, canaryRolloutId, sourceGenerationEvidence, analysisConstraints = null, wardrobeTypeSnapshot = null, manifestRequirement = {}, providerConfig = {}}) {
      if (!item?.id || !item?.uid || !item?.storagePath || !/^[a-f0-9]{64}$/.test(sourceSha256 || "")) return {kind:"PRESENTATION_CANARY_ITEM_IDENTITY_INVALID"};
      let canaryId;
      try {
        canaryId = presentationCanaryQueueId({uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,canaryRolloutId});
      } catch (error) { return {kind:error.message}; }
      const evidence=sourceGenerationEvidence||{};
      if (evidence.historicalGenerationStatus!=="HISTORICAL_GENERATION_NOT_RECORDED" || typeof evidence.currentGeneration!=="string" || !evidence.currentGeneration || evidence.currentSourceSha256!==sourceSha256 || !Number.isFinite(evidence.verifiedAtMs)) return {kind:"PRESENTATION_CANARY_SOURCE_EVIDENCE_INVALID"};
      return db.runTransaction(async tx=>{
        const [priorSnap,canarySnap]=await Promise.all([tx.get(queues.doc(priorQueueId)),tx.get(queues.doc(canaryId))]);
        if (canarySnap.exists) return {kind:"PRESENTATION_CANARY_ALREADY_EXISTS",queueId:canaryId};
        if (!priorSnap.exists) return {kind:"PRESENTATION_CANARY_ORIGINAL_NOT_FOUND"};
        const prior=priorSnap.data()||{};
        const eligiblePrior=prior.state==="APPROVED" && prior.uid===item.uid && prior.itemId===item.id && prior.sourceStoragePath===item.storagePath && prior.sourceSha256===sourceSha256 && Number(prior.generationCalls||0)===1 && Number(prior.validationCalls||0)===1;
        if (!eligiblePrior) return {kind:"PRESENTATION_CANARY_ORIGINAL_NOT_ELIGIBLE"};
        tx.create(queues.doc(canaryId),{queueId:canaryId,uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,sourceGeneration:evidence.currentGeneration,sourceGenerationEvidence:{historicalGenerationStatus:"HISTORICAL_GENERATION_NOT_RECORDED",currentGeneration:evidence.currentGeneration,currentSourceSha256:sourceSha256,verifiedAtMs:evidence.verifiedAtMs},...(analysisConstraints?{analysisConstraints}:{}),...(normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)?{wardrobeTypeSnapshot:normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)}:{}),manifestRequirement,generationModel:providerConfig.generationModel||null,validationModel:providerConfig.validationModel||null,validationPolicyVersion:providerConfig.validationPolicyVersion||"carbon-v2.9",imageSize:providerConfig.imageSize||null,generationThinkingLevel:providerConfig.generationThinkingLevel||null,correlationId:canaryId,promptVersion:providerConfig.promptVersion||"NOT_RECORDED",workerRevision:providerConfig.workerRevision||"NOT_RECORDED",diagnosticsVersion:"catalog-forensic-v1",presentationCanaryOfQueueId:priorQueueId,presentationCanaryRolloutId:canaryRolloutId,state:"PENDING",generationCalls:0,validationCalls:0,enqueuedAtMs:now(),audit:[{event:"EXPLICIT_PRESENTATION_CANARY_ENQUEUED",atMs:now()}]});
        return {kind:"PRESENTATION_CANARY_ENQUEUED",queueId:canaryId};
      });
    },
    // Server-only and single-use.  Its authorization is the source of truth
    // for the immutable replay identity; the historic queue record is read
    // only for verification and is never updated.
    async enqueueAuditedReplay({item, sourceSha256, sourceGenerationEvidence, analysisConstraints = null, wardrobeTypeSnapshot = null, originalQueueId, replayAuthorizationId, authorizationRef, experiment = null, manifestRequirement = {}, providerConfig = {}}) {
      if (!authorizationRef) return {kind: "REPLAY_AUTH_REQUIRED"};
      let replayId;
      try { replayId = auditedReplayQueueId({uid: item.uid, itemId: item.id, sourceSha256, originalQueueId, replayAuthorizationId}); }
      catch (error) { return {kind: error.message}; }

      // The caller must obtain this evidence from Storage immediately before
      // invoking this server-only method.  The authorization pins exactly the
      // same generation, and the worker checks it again before provider I/O.
      const evidence = sourceGenerationEvidence || {};
      const policyVersion = providerConfig.validationPolicyVersion || "carbon-v2.9";
      const validProviderConfig = ((policyVersion === "carbon-v3.2" && providerConfig.repairEnabled === false) || (policyVersion !== "carbon-v3.2" && providerConfig.repairEnabled === true)) &&
        typeof providerConfig.generationModel === "string" && providerConfig.generationModel &&
        typeof providerConfig.validationModel === "string" && providerConfig.validationModel &&
        ["carbon-v2.9", "carbon-v3.0", "carbon-v3.1", "carbon-v3.2"].includes(policyVersion) &&
        providerConfig.imageSize === "1K" &&
        ["minimal", "medium", "high"].includes(providerConfig.generationThinkingLevel);
      const validExperiment = experiment == null || experiment?.kind === "HOOD_DOWN_PRESENTATION_V1";
      if (typeof evidence.currentGeneration !== "string" || !evidence.currentGeneration ||
          evidence.currentSourceSha256 !== sourceSha256 || !Number.isFinite(evidence.verifiedAtMs) ||
          !validProviderConfig || !validExperiment) return {kind: "REPLAY_INPUT_INVALID"};

      return db.runTransaction(async tx => {
        const [authSnap, originalSnap, replaySnap] = await Promise.all([
          tx.get(authorizationRef), tx.get(queues.doc(originalQueueId)), tx.get(queues.doc(replayId)),
        ]);
        if (replaySnap.exists) return {kind: "REPLAY_ALREADY_EXISTS", queueId: replayId};
        const auth = authSnap.data() || {}, original = originalSnap.data() || {};
        const authorized = authSnap.exists && auth.used !== true &&
          auth.uid === item.uid && auth.itemId === item.id &&
          auth.sourceSha256 === sourceSha256 && auth.originalQueueId === originalQueueId &&
          auth.sourceStoragePath === item.storagePath && auth.sourceGeneration === evidence.currentGeneration &&
          (auth.experimentKind || null) === (experiment?.kind || null);
        if (!authorized) return {kind: "REPLAY_AUTH_INVALID"};
        const originalMatches = originalSnap.exists && original.uid === item.uid && original.itemId === item.id &&
          original.sourceSha256 === sourceSha256 && original.sourceStoragePath === item.storagePath;
        if (!originalMatches) return {kind: "REPLAY_ORIGINAL_INVALID"};

        const normalizedWardrobeType = normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot);
        // Authorization consumption and replay creation share one transaction:
        // a concurrent caller can observe only the created job or used auth.
        tx.update(authorizationRef, {used: true, usedAtMs: now(), replayQueueId: replayId});
        tx.create(queues.doc(replayId), {
          queueId: replayId, uid: item.uid, itemId: item.id,
          sourceStoragePath: item.storagePath, sourceSha256,
          sourceGeneration: evidence.currentGeneration,
          sourceGenerationEvidence: {
            currentGeneration: evidence.currentGeneration,
            currentSourceSha256: sourceSha256,
            verifiedAtMs: evidence.verifiedAtMs,
            historicalGenerationStatus: evidence.historicalGenerationStatus || "AUTHORIZATION_PINNED_GENERATION",
          },
          ...(analysisConstraints ? {analysisConstraints} : {}),
          ...(normalizedWardrobeType ? {wardrobeTypeSnapshot: normalizedWardrobeType} : {}),
          manifestRequirement,
          generationModel: providerConfig.generationModel,
          validationModel: providerConfig.validationModel,
          validationPolicyVersion: providerConfig.validationPolicyVersion || "carbon-v2.9",
          imageSize: "1K",
          generationThinkingLevel: providerConfig.generationThinkingLevel || null,
          repairEnabled: providerConfig.repairEnabled === true,
          // This is deliberately hard coded.  Neither authorization nor
          // providerConfig can request a publish-capable replay.
          publishDisabled: true,
          correlationId: replayId,
          promptVersion: providerConfig.promptVersion || "NOT_RECORDED",
          workerRevision: providerConfig.workerRevision || "NOT_RECORDED",
          diagnosticsVersion: "catalog-forensic-v1",
          replayOfQueueId: originalQueueId,
          replayAuthorizationId,
          lineage: {kind: "AUDITED_REPLAY", originalQueueId, replayAuthorizationId, sourceGeneration: evidence.currentGeneration},
          ...(experiment ? {experiment: {kind: experiment.kind}} : {}),
          state: "PENDING", generationCalls: 0, validationCalls: 0, attempts: [], enqueuedAtMs: now(),
          audit: [{event: "AUDITED_REPLAY_ENQUEUED", atMs: now()}],
        });
        return {kind: "REPLAY_ENQUEUED", queueId: replayId};
      });
    },

    // Server-only, single-use continuation after an ambiguous *validation*.
    // The original attempt is never retried: this creates a distinct paid
    // validation identity and consumes its own operator authorization.
    async enqueueCandidateValidationRecovery({item, sourceSha256, originalQueueId, recoveryAuthorizationId, authorizationRef, sourceGenerationEvidence, candidateGenerationEvidence, analysisConstraints = null, wardrobeTypeSnapshot = null, manifestRequirement = {}, providerConfig = {}}) {
      if (!authorizationRef) return {kind:"CANDIDATE_VALIDATION_RECOVERY_AUTH_REQUIRED"};
      let recoveryId;
      try { recoveryId=candidateValidationRecoveryQueueId({uid:item?.uid,itemId:item?.id,sourceSha256,originalQueueId,recoveryAuthorizationId}); }
      catch (error) { return {kind:error.message}; }
      const source=sourceGenerationEvidence||{}, candidate=candidateGenerationEvidence||{};
      const enabled=providerConfig.candidateValidationRecoveryEnabled===true && Array.isArray(providerConfig.candidateValidationRecoveryAllowedQueueIds) && providerConfig.candidateValidationRecoveryAllowedQueueIds.includes(recoveryId);
      // Candidate-only recovery may be validation-only. This is required for
      // a narrowly authorised timeout replay: a confirmed REJECT is recorded
      // first and cannot silently escalate into paid Repair generations.
      const repairConfigurationValid = providerConfig.repairEnabled === true
        ? [1,2,3].includes(Number(providerConfig.maxRepairAttempts))
        : providerConfig.repairEnabled === false && Number(providerConfig.maxRepairAttempts || 0) === 0;
      const validConfig=enabled && providerConfig.validationPolicyVersion==="carbon-v3.2" && typeof providerConfig.generationModel==="string" && typeof providerConfig.validationModel==="string" && providerConfig.imageSize==="1K" && ["minimal","medium","high"].includes(providerConfig.generationThinkingLevel) && repairConfigurationValid;
      if (!item?.id || !item?.uid || !item?.storagePath || !/^[a-f0-9]{64}$/.test(sourceSha256||"") || !validConfig || source.currentSourceSha256!==sourceSha256 || typeof source.currentGeneration!=="string" || !source.currentGeneration || !Number.isFinite(source.verifiedAtMs) || typeof candidate.storagePath!=="string" || !candidate.storagePath.startsWith(`wardrobe_ai_candidates/${item.uid}/${item.id}/`) || !/^[a-f0-9]{64}$/.test(candidate.sha256||"") || typeof candidate.generation!=="string" || !candidate.generation || !Number.isFinite(candidate.verifiedAtMs)) return {kind:"CANDIDATE_VALIDATION_RECOVERY_INPUT_INVALID"};
      return db.runTransaction(async tx=>{
        const originalRef=queues.doc(originalQueueId), recoveryRef=queues.doc(recoveryId), itemRef=db.collection("users").doc(item.uid).collection("wardrobe").doc(item.id);
        const [authSnap,originalSnap,recoverySnap,itemSnap]=await Promise.all([tx.get(authorizationRef),tx.get(originalRef),tx.get(recoveryRef),tx.get(itemRef)]);
        if(recoverySnap.exists)return {kind:"CANDIDATE_VALIDATION_RECOVERY_ALREADY_EXISTS",queueId:recoveryId};
        const auth=authSnap.data()||{}, original=originalSnap.data()||{}, current=itemSnap.data()||{};
        const originalMatches=originalSnap.exists && original.uid===item.uid && original.itemId===item.id && original.sourceStoragePath===item.storagePath && original.sourceSha256===sourceSha256 && original.state==="AMBIGUOUS" && original.dispatchPhase==="VALIDATION" && Number(original.generationCalls||0)===1 && Number(original.validationCalls||0)===1 && original.validationPolicyVersion==="carbon-v3.2" && original.candidate?.storagePath===candidate.storagePath && original.candidate?.sha256===candidate.sha256;
        const authorized=authSnap.exists && auth.used!==true && auth.kind==="CANDIDATE_VALIDATION_RECOVERY_V1" && auth.uid===item.uid && auth.itemId===item.id && auth.sourceStoragePath===item.storagePath && auth.sourceSha256===sourceSha256 && auth.sourceGeneration===source.currentGeneration && auth.originalQueueId===originalQueueId && auth.candidateStoragePath===candidate.storagePath && auth.candidateSha256===candidate.sha256 && auth.candidateGeneration===candidate.generation && auth.recoveryAuthorizationId===recoveryAuthorizationId && auth.validationPolicyVersion==="carbon-v3.2";
        const originalFresh=original.freshRegeneration;
        const freshSnapshotMatches=originalFresh?.kind==="FRESH_REGENERATION_V1" && catalogFence(current).revision===Number(originalFresh.priorCatalogPhotoRevision) && catalogFence(current).token===originalFresh.priorCatalogPhotoRevisionToken && catalogPhotoDigest(current.catalogPhoto||null)===originalFresh.priorCatalogPhotoDigest;
        if(!itemSnap.exists || current.storagePath!==item.storagePath || (current.catalogPhoto?.state==="APPROVED" && !freshSnapshotMatches)) return {kind:"CANDIDATE_VALIDATION_RECOVERY_ITEM_CHANGED_OR_APPROVED"};
        if(!originalMatches)return {kind:"CANDIDATE_VALIDATION_RECOVERY_ORIGINAL_INCOMPATIBLE"};
        if(!authorized)return {kind:"CANDIDATE_VALIDATION_RECOVERY_AUTH_INVALID"};
        tx.update(authorizationRef,{used:true,usedAtMs:now(),recoveryQueueId:recoveryId});
        tx.create(recoveryRef,firestoreValue({queueId:recoveryId,uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,sourceGeneration:source.currentGeneration,sourceGenerationEvidence:{currentGeneration:source.currentGeneration,currentSourceSha256:sourceSha256,verifiedAtMs:source.verifiedAtMs},candidate:{...original.candidate,generation:candidate.generation,contentType:candidate.contentType||original.candidate.contentType||"image/jpeg"},candidateValidationRecovery:{kind:"CANDIDATE_VALIDATION_RECOVERY_V1",runtimeMarker:"catalog-candidate-validation-recovery-runtime-v1",originalQueueId,recoveryAuthorizationId,candidateGeneration:candidate.generation,candidateVerifiedAtMs:candidate.verifiedAtMs},...(originalFresh?{freshRegeneration:{...originalFresh,recoveredFromQueueId:originalQueueId}}:{}),...(analysisConstraints?{analysisConstraints}:{}),...(normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)?{wardrobeTypeSnapshot:normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)}:{}),manifestRequirement,generationModel:providerConfig.generationModel,validationModel:providerConfig.validationModel,validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:providerConfig.generationThinkingLevel,repairEnabled:providerConfig.repairEnabled===true,maxRepairAttempts:providerConfig.repairEnabled===true?Number(providerConfig.maxRepairAttempts):0,bestEffortEnabled:providerConfig.bestEffortEnabled===true,candidateValidationRecoveryEnabled:true,publishDisabled:providerConfig.publishDisabled===true,correlationId:recoveryId,promptVersion:providerConfig.promptVersion||"NOT_RECORDED",workerRevision:providerConfig.workerRevision||"NOT_RECORDED",diagnosticsVersion:"catalog-candidate-validation-recovery-v1",state:"PENDING",generationCalls:1,validationCalls:0,enqueuedAtMs:now(),audit:[{event:"CANDIDATE_VALIDATION_RECOVERY_ENQUEUED",atMs:now(),originalQueueId}]}));
        return {kind:"CANDIDATE_VALIDATION_RECOVERY_ENQUEUED",queueId:recoveryId};
      });
    },

    // Audit-only V3.2 vision revalidation for a current APPROVED catalog
    // photo. This has no route to generation, repair, selection, or approval:
    // the item is read solely to fence the evidence that the audit observed.
    async enqueueCandidateAuditRevalidation({item, sourceSha256, originalQueueId, auditAuthorizationId, authorizationRef, sourceGenerationEvidence, candidateGenerationEvidence, catalogSnapshot, wardrobeTypeSnapshot = null, manifestRequirement = {}, providerConfig = {}}) {
      if (!authorizationRef) return {kind:"CANDIDATE_AUDIT_REVALIDATION_AUTH_REQUIRED"};
      const source=sourceGenerationEvidence||{}, candidate=candidateGenerationEvidence||{}, snapshot=catalogSnapshot||{};
      let auditId;
      try { auditId=candidateAuditRevalidationQueueId({uid:item?.uid,itemId:item?.id,sourceSha256,originalQueueId,candidateSha256:candidate.sha256,auditAuthorizationId}); }
      catch (error) { return {kind:error.message}; }
      const enabled=providerConfig.candidateAuditRevalidationEnabled===true && Array.isArray(providerConfig.candidateAuditRevalidationAllowedQueueIds) && providerConfig.candidateAuditRevalidationAllowedQueueIds.includes(auditId);
      const validConfig=enabled && providerConfig.validationPolicyVersion==="carbon-v3.2" && typeof providerConfig.generationModel==="string" && providerConfig.generationModel && typeof providerConfig.validationModel==="string" && providerConfig.validationModel && providerConfig.imageSize==="1K" && ["minimal","medium","high"].includes(providerConfig.generationThinkingLevel) && providerConfig.repairEnabled===false && Number(providerConfig.maxRepairAttempts||0)===0 && providerConfig.bestEffortEnabled===false && providerConfig.publishDisabled===true;
      if (!item?.id || !item?.uid || !item?.storagePath || !/^[a-f0-9]{64}$/.test(sourceSha256||"") || !validConfig || source.currentSourceSha256!==sourceSha256 || typeof source.currentGeneration!=="string" || !source.currentGeneration || !Number.isFinite(source.verifiedAtMs) || typeof candidate.storagePath!=="string" || !candidate.storagePath.startsWith(`wardrobe_ai_candidates/${item.uid}/${item.id}/`) || !/^[a-f0-9]{64}$/.test(candidate.sha256||"") || typeof candidate.generation!=="string" || !candidate.generation || !Number.isFinite(candidate.verifiedAtMs) || !Number.isSafeInteger(Number(snapshot.catalogPhotoRevision)) || typeof snapshot.catalogPhotoRevisionToken!=="string" || snapshot.catalogPhotoRevisionToken.length<16 || snapshot.publishedByQueueId!==originalQueueId) return {kind:"CANDIDATE_AUDIT_REVALIDATION_INPUT_INVALID"};
      const normalizedSnapshot=isValidWardrobeTypeSnapshot(wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot);
      if (!normalizedSnapshot) return {kind:"CANDIDATE_AUDIT_REVALIDATION_WARDROBE_TYPE_INVALID"};
      return db.runTransaction(async tx=>{
        const originalRef=queues.doc(originalQueueId), auditRef=queues.doc(auditId), itemRef=db.collection("users").doc(item.uid).collection("wardrobe").doc(item.id);
        const [authSnap,originalSnap,auditSnap,itemSnap]=await Promise.all([tx.get(authorizationRef),tx.get(originalRef),tx.get(auditRef),tx.get(itemRef)]);
        if(auditSnap.exists)return {kind:"CANDIDATE_AUDIT_REVALIDATION_ALREADY_EXISTS",queueId:auditId};
        if(!authSnap.exists||!originalSnap.exists||!itemSnap.exists)return {kind:"CANDIDATE_AUDIT_REVALIDATION_EVIDENCE_MISSING"};
        const auth=authSnap.data()||{}, original=originalSnap.data()||{}, current=itemSnap.data()||{}, currentCatalog=current.catalogPhoto||{}, fence=catalogFence(current);
        const originalMatches=original.uid===item.uid&&original.itemId===item.id&&original.sourceStoragePath===item.storagePath&&original.sourceSha256===sourceSha256&&original.state==="APPROVED"&&original.validationPolicyVersion==="carbon-v3.2";
        const currentMatches=current.storagePath===item.storagePath&&currentCatalog.state==="APPROVED"&&currentCatalog.sourceStoragePath===item.storagePath&&currentCatalog.sourceSha256===sourceSha256&&currentCatalog.candidateStoragePath===candidate.storagePath&&currentCatalog.candidateSha256===candidate.sha256&&current.publishedByQueueId===originalQueueId&&fence.revision===Number(snapshot.catalogPhotoRevision)&&fence.token===snapshot.catalogPhotoRevisionToken;
        const authorized=auth.used!==true&&auth.kind==="CANDIDATE_AUDIT_REVALIDATION_V1"&&auth.uid===item.uid&&auth.itemId===item.id&&auth.sourceStoragePath===item.storagePath&&auth.sourceSha256===sourceSha256&&auth.sourceGeneration===source.currentGeneration&&auth.originalQueueId===originalQueueId&&auth.candidateStoragePath===candidate.storagePath&&auth.candidateSha256===candidate.sha256&&auth.candidateGeneration===candidate.generation&&auth.catalogPhotoRevision===Number(snapshot.catalogPhotoRevision)&&auth.catalogPhotoRevisionToken===snapshot.catalogPhotoRevisionToken&&sameWardrobeTypeSnapshot(auth.wardrobeTypeSnapshot,normalizedSnapshot)&&auth.auditAuthorizationId===auditAuthorizationId&&auth.validationPolicyVersion==="carbon-v3.2";
        if(!originalMatches)return {kind:"CANDIDATE_AUDIT_REVALIDATION_ORIGINAL_INCOMPATIBLE"};
        if(!currentMatches)return {kind:"CANDIDATE_AUDIT_REVALIDATION_CATALOG_STALE"};
        if(!authorized)return {kind:"CANDIDATE_AUDIT_REVALIDATION_AUTH_INVALID"};
        tx.update(authorizationRef,{used:true,usedAtMs:now(),auditQueueId:auditId});
        tx.create(auditRef,firestoreValue({queueId:auditId,uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,sourceGeneration:source.currentGeneration,sourceGenerationEvidence:{currentGeneration:source.currentGeneration,currentSourceSha256:sourceSha256,verifiedAtMs:source.verifiedAtMs},candidate:{id:original.candidate?.id||null,storagePath:candidate.storagePath,sha256:candidate.sha256,generation:candidate.generation,contentType:candidate.contentType||"image/jpeg",downloadUrl:currentCatalog.downloadUrl||null},candidateAuditRevalidation:{kind:"CANDIDATE_AUDIT_REVALIDATION_V1",runtimeMarker:"catalog-candidate-audit-revalidation-runtime-v1",originalQueueId,auditAuthorizationId,candidateGeneration:candidate.generation,candidateVerifiedAtMs:candidate.verifiedAtMs,catalogPhotoRevision:Number(snapshot.catalogPhotoRevision),catalogPhotoRevisionToken:snapshot.catalogPhotoRevisionToken,publishedByQueueId:originalQueueId},wardrobeTypeSnapshot:normalizedSnapshot,manifestRequirement,generationModel:providerConfig.generationModel,validationModel:providerConfig.validationModel,validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:providerConfig.generationThinkingLevel,repairEnabled:false,maxRepairAttempts:0,bestEffortEnabled:false,publishDisabled:true,candidateAuditRevalidationEnabled:true,auditOnly:true,correlationId:auditId,promptVersion:providerConfig.promptVersion||"NOT_RECORDED",workerRevision:providerConfig.workerRevision||"NOT_RECORDED",diagnosticsVersion:"catalog-candidate-audit-revalidation-v1",state:"PENDING",generationCalls:1,validationCalls:0,enqueuedAtMs:now(),audit:[{event:"CANDIDATE_AUDIT_REVALIDATION_ENQUEUED",atMs:now(),originalQueueId}]}));
        return {kind:"CANDIDATE_AUDIT_REVALIDATION_ENQUEUED",queueId:auditId};
      });
    },

    // A new paid Repair may follow only a completed, separately authorised
    // audit that confirms a repairable silhouette defect.  The historical
    // APPROVED job and catalog document stay immutable evidence; this creates
    // a fresh queue identity beginning at Repair 1 (generationCalls 1/1).
    async enqueueCandidateAuditRepairResume({item, sourceSha256, originalQueueId, auditQueueId, repairAuthorizationId, authorizationRef, sourceGenerationEvidence, candidateGenerationEvidence, catalogSnapshot, wardrobeTypeSnapshot, repairPlan, providerConfig = {}}) {
      if (!authorizationRef) return {kind:"CANDIDATE_AUDIT_REPAIR_AUTH_REQUIRED"};
      const source=sourceGenerationEvidence||{},candidate=candidateGenerationEvidence||{},snapshot=catalogSnapshot||{},normalizedSnapshot=isValidWardrobeTypeSnapshot(wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot);
      const repairPlanSha256=repairPlan&&typeof repairPlan==="object"?crypto.createHash("sha256").update(JSON.stringify(repairPlan)).digest("hex"):null;
      let queueId;try{queueId=candidateAuditRepairResumeQueueId({uid:item?.uid,itemId:item?.id,sourceSha256,originalQueueId,auditQueueId,candidateSha256:candidate.sha256,repairAuthorizationId});}catch(error){return {kind:error.message};}
      const enabled=providerConfig.candidateAuditRepairResumeEnabled===true&&Array.isArray(providerConfig.candidateAuditRepairResumeAllowedQueueIds)&&providerConfig.candidateAuditRepairResumeAllowedQueueIds.includes(queueId);
      // A resumed paid repair is diagnosable only when its exact dispatched
      // prompt is durably auditable. The allowlist is tied to this new queue
      // identity, not the preceding read-only audit identity.
      const promptAuditEnabled=providerConfig.promptAuditEnabled===true&&Array.isArray(providerConfig.promptAuditAllowedQueueIds)&&providerConfig.promptAuditAllowedQueueIds.includes(queueId);
      const validConfig=enabled&&promptAuditEnabled&&providerConfig.validationPolicyVersion==="carbon-v3.2"&&typeof providerConfig.generationModel==="string"&&typeof providerConfig.validationModel==="string"&&providerConfig.imageSize==="1K"&&["minimal","medium","high"].includes(providerConfig.generationThinkingLevel)&&providerConfig.repairEnabled===true&&Number(providerConfig.maxRepairAttempts)===3&&providerConfig.publishDisabled===false&&providerConfig.bestEffortEnabled===false;
      const contourIssue=Array.isArray(repairPlan?.issues)&&repairPlan.issues.some(x=>x?.featureType==="CUT"&&x?.differenceType==="UNSUPPORTED_BODY_CONTOUR");
      if(!item?.uid||!item?.id||!item?.storagePath||!validConfig||!normalizedSnapshot||!repairPlanSha256||!contourIssue||source.currentSourceSha256!==sourceSha256||!source.currentGeneration||!Number.isFinite(source.verifiedAtMs)||!candidate.storagePath||!candidate.sha256||!candidate.generation||!Number.isFinite(candidate.verifiedAtMs)||!Number.isSafeInteger(Number(snapshot.catalogPhotoRevision))||typeof snapshot.catalogPhotoRevisionToken!=="string")return {kind:"CANDIDATE_AUDIT_REPAIR_INPUT_INVALID"};
      return db.runTransaction(async tx=>{
        const originalRef=queues.doc(originalQueueId),auditRef=queues.doc(auditQueueId),resumeRef=queues.doc(queueId),itemRef=db.collection("users").doc(item.uid).collection("wardrobe").doc(item.id);
        const [authSnap,originalSnap,auditSnap,resumeSnap,itemSnap]=await Promise.all([tx.get(authorizationRef),tx.get(originalRef),tx.get(auditRef),tx.get(resumeRef),tx.get(itemRef)]);
        if(resumeSnap.exists)return {kind:"CANDIDATE_AUDIT_REPAIR_ALREADY_EXISTS",queueId};
        if(!authSnap.exists||!originalSnap.exists||!auditSnap.exists||!itemSnap.exists)return {kind:"CANDIDATE_AUDIT_REPAIR_EVIDENCE_MISSING"};
        const auth=authSnap.data()||{},original=originalSnap.data()||{},auditJob=auditSnap.data()||{},current=itemSnap.data()||{},photo=current.catalogPhoto||{},fence=catalogFence(current),observation=auditJob.validationObservation||null,observationSha256=observation&&typeof observation==="object"?crypto.createHash("sha256").update(JSON.stringify(observation)).digest("hex"):null;
        const originalOk=original.state==="APPROVED"&&original.uid===item.uid&&original.itemId===item.id&&original.sourceStoragePath===item.storagePath&&original.sourceSha256===sourceSha256&&original.validationPolicyVersion==="carbon-v3.2";
        const confirmedContour=Array.isArray(auditJob.validationObservation?.differences)&&auditJob.validationObservation.differences.some(d=>d?.featureType==="CUT"&&d?.differenceType==="UNSUPPORTED_BODY_CONTOUR"&&d?.evidenceStrength==="CONFIRMED"&&["MATERIAL","IDENTITY_BREAKING"].includes(d?.practicalImpact));
        const auditOk=auditJob.state==="AUDIT_COMPLETED"&&auditJob.auditOnly===true&&auditJob.candidateAuditRevalidation?.originalQueueId===originalQueueId&&auditJob.sourceStoragePath===item.storagePath&&auditJob.sourceSha256===sourceSha256&&auditJob.candidate?.storagePath===candidate.storagePath&&auditJob.candidate?.sha256===candidate.sha256&&auditJob.validationPolicyVersion==="carbon-v3.2"&&confirmedContour&&observationSha256===auth.auditObservationSha256;
        const catalogOk=current.storagePath===item.storagePath&&photo.state==="APPROVED"&&photo.sourceStoragePath===item.storagePath&&photo.sourceSha256===sourceSha256&&photo.candidateStoragePath===candidate.storagePath&&photo.candidateSha256===candidate.sha256&&current.publishedByQueueId===originalQueueId&&fence.revision===Number(snapshot.catalogPhotoRevision)&&fence.token===snapshot.catalogPhotoRevisionToken;
        const authOk=auth.used!==true&&auth.kind==="CANDIDATE_AUDIT_REPAIR_RESUME_V1"&&auth.uid===item.uid&&auth.itemId===item.id&&auth.sourceStoragePath===item.storagePath&&auth.sourceSha256===sourceSha256&&auth.sourceGeneration===source.currentGeneration&&auth.originalQueueId===originalQueueId&&auth.auditQueueId===auditQueueId&&auth.candidateStoragePath===candidate.storagePath&&auth.candidateSha256===candidate.sha256&&auth.candidateGeneration===candidate.generation&&auth.catalogPhotoRevision===Number(snapshot.catalogPhotoRevision)&&auth.catalogPhotoRevisionToken===snapshot.catalogPhotoRevisionToken&&sameWardrobeTypeSnapshot(auth.wardrobeTypeSnapshot,normalizedSnapshot)&&auth.auditObservationSha256===observationSha256&&auth.repairPlanSha256===repairPlanSha256&&auth.repairAuthorizationId===repairAuthorizationId;
        if(!originalOk||!auditOk)return {kind:"CANDIDATE_AUDIT_REPAIR_AUDIT_INCOMPATIBLE"};if(!catalogOk)return {kind:"CANDIDATE_AUDIT_REPAIR_CATALOG_STALE"};if(!authOk)return {kind:"CANDIDATE_AUDIT_REPAIR_AUTH_INVALID"};
        tx.update(authorizationRef,{used:true,usedAtMs:now(),repairQueueId:queueId});
        tx.create(resumeRef,firestoreValue({queueId,uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,sourceGeneration:source.currentGeneration,sourceGenerationEvidence:{currentGeneration:source.currentGeneration,currentSourceSha256:sourceSha256,verifiedAtMs:source.verifiedAtMs},candidate:{storagePath:candidate.storagePath,sha256:candidate.sha256,generation:candidate.generation,contentType:candidate.contentType||"image/jpeg"},candidateAuditRepairResume:{kind:"CANDIDATE_AUDIT_REPAIR_RESUME_V1",runtimeMarker:"catalog-candidate-audit-repair-resume-runtime-v1",originalQueueId,auditQueueId,repairAuthorizationId,candidateGeneration:candidate.generation,catalogPhotoRevision:Number(snapshot.catalogPhotoRevision),catalogPhotoRevisionToken:snapshot.catalogPhotoRevisionToken,publishedByQueueId:originalQueueId,auditObservationSha256:observationSha256,repairPlanSha256},wardrobeTypeSnapshot:normalizedSnapshot,generationModel:providerConfig.generationModel,validationModel:providerConfig.validationModel,validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:providerConfig.generationThinkingLevel,repairEnabled:true,maxRepairAttempts:3,bestEffortEnabled:false,publishDisabled:false,candidateAuditRepairResumeEnabled:true,promptAuditEnabled:true,correlationId:queueId,diagnosticsVersion:"catalog-candidate-audit-repair-resume-v1",state:"PENDING",generationCalls:1,validationCalls:1,repairPlan,repairHistory:[repairPlan],bestCandidateHistory:[{attempt:1,candidate:{storagePath:candidate.storagePath,sha256:candidate.sha256,generation:candidate.generation},outcome:auditJob.validationOutcome,observation}],enqueuedAtMs:now(),audit:[{event:"CANDIDATE_AUDIT_REPAIR_RESUME_ENQUEUED",atMs:now(),originalQueueId,auditQueueId}]}));
        return {kind:"CANDIDATE_AUDIT_REPAIR_ENQUEUED",queueId};
      });
    },

    // Server-only, single-use continuation for a terminal V3.2 fallback.
    // This is intentionally not general replay: it binds the original source,
    // persisted candidate, current Storage generations and stored observation
    // to an operator-created authorization before it creates a distinct job.
    // The original queue is only read and is never mutated.
    async enqueueCandidateReuseResume({item, sourceSha256, originalQueueId, resumeAuthorizationId, authorizationRef, sourceGenerationEvidence, candidateGenerationEvidence, analysisConstraints = null, wardrobeTypeSnapshot = null, manifestRequirement = {}, providerConfig = {}}) {
      if (!authorizationRef) return {kind:"CANDIDATE_REUSE_AUTH_REQUIRED"};
      let resumeId;
      try { resumeId=candidateReuseResumeQueueId({uid:item?.uid,itemId:item?.id,sourceSha256,originalQueueId,resumeAuthorizationId}); }
      catch (error) { return {kind:error.message}; }
      const source=sourceGenerationEvidence||{}, candidate=candidateGenerationEvidence||{};
      const policyVersion=providerConfig.validationPolicyVersion;
      const candidateReuseEnabled=providerConfig.candidateReuseEnabled===true && Array.isArray(providerConfig.candidateReuseAllowedQueueIds) && providerConfig.candidateReuseAllowedQueueIds.includes(resumeId);
      const validConfig=candidateReuseEnabled && policyVersion==="carbon-v3.2" && typeof providerConfig.generationModel==="string" && !!providerConfig.generationModel &&
        typeof providerConfig.validationModel==="string" && !!providerConfig.validationModel && providerConfig.imageSize==="1K" &&
        ["minimal","medium","high"].includes(providerConfig.generationThinkingLevel) && providerConfig.repairEnabled===true && [1,2,3].includes(Number(providerConfig.maxRepairAttempts));
      if (!item?.id || !item?.uid || !item?.storagePath || !/^[a-f0-9]{64}$/.test(sourceSha256||"") || !validConfig ||
        source.currentSourceSha256!==sourceSha256 || typeof source.currentGeneration!=="string" || !source.currentGeneration || !Number.isFinite(source.verifiedAtMs) ||
        typeof candidate.storagePath!=="string" || !candidate.storagePath.startsWith(`wardrobe_ai_candidates/${item.uid}/${item.id}/`) ||
        !/^[a-f0-9]{64}$/.test(candidate.sha256||"") || typeof candidate.generation!=="string" || !candidate.generation || !Number.isFinite(candidate.verifiedAtMs)) return {kind:"CANDIDATE_REUSE_INPUT_INVALID"};
      const promptAuditEnabled=providerConfig.promptAuditEnabled===true && Array.isArray(providerConfig.promptAuditAllowedQueueIds) && providerConfig.promptAuditAllowedQueueIds.includes(resumeId);
      return db.runTransaction(async tx=>{
        const originalRef=queues.doc(originalQueueId), resumeRef=queues.doc(resumeId), itemRef=db.collection("users").doc(item.uid).collection("wardrobe").doc(item.id);
        const [authSnap,originalSnap,resumeSnap,itemSnap]=await Promise.all([tx.get(authorizationRef),tx.get(originalRef),tx.get(resumeRef),tx.get(itemRef)]);
        if(resumeSnap.exists)return {kind:"CANDIDATE_REUSE_ALREADY_EXISTS",queueId:resumeId};
        if(!authSnap.exists)return {kind:"CANDIDATE_REUSE_AUTH_INVALID"};
        if(!originalSnap.exists)return {kind:"CANDIDATE_REUSE_ORIGINAL_NOT_FOUND"};
        const auth=authSnap.data()||{}, original=originalSnap.data()||{}, currentItem=itemSnap.data()||{};
        const observation=original.validationObservation;
        const observationSha256=observation&&typeof observation==="object"?crypto.createHash("sha256").update(JSON.stringify(observation)).digest("hex"):null;
        const originalMatches=original.uid===item.uid&&original.itemId===item.id&&original.sourceStoragePath===item.storagePath&&original.sourceSha256===sourceSha256&&
          original.state==="FALLBACK"&&Number(original.generationCalls||0)===1&&Number(original.validationCalls||0)===1&&original.validationPolicyVersion==="carbon-v3.2"&&
          original.validationObservation?.schemaVersion==="catalog-identity-observation-v3.2"&&original.candidate?.storagePath===candidate.storagePath&&original.candidate?.sha256===candidate.sha256;
        const authorized=auth.used!==true&&auth.kind==="CANDIDATE_REUSE_RESUME_V1"&&auth.uid===item.uid&&auth.itemId===item.id&&auth.sourceStoragePath===item.storagePath&&auth.sourceSha256===sourceSha256&&
          auth.sourceGeneration===source.currentGeneration&&auth.originalQueueId===originalQueueId&&auth.candidateStoragePath===candidate.storagePath&&auth.candidateSha256===candidate.sha256&&auth.candidateGeneration===candidate.generation&&
          auth.observationSha256===observationSha256&&auth.validationPolicyVersion==="carbon-v3.2"&&auth.resumeAuthorizationId===resumeAuthorizationId;
        if(!itemSnap.exists||currentItem.storagePath!==item.storagePath||!eligibleForQueue({item:{...item,...currentItem},sourceSha256}).ok)return {kind:"CANDIDATE_REUSE_ITEM_CHANGED_OR_APPROVED"};
        if(!originalMatches)return {kind:"CANDIDATE_REUSE_ORIGINAL_INCOMPATIBLE"};
        if(!authorized)return {kind:"CANDIDATE_REUSE_AUTH_INVALID"};
        tx.update(authorizationRef,{used:true,usedAtMs:now(),resumeQueueId:resumeId});
        tx.create(resumeRef,{queueId:resumeId,uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,sourceGeneration:source.currentGeneration,
          sourceGenerationEvidence:{currentGeneration:source.currentGeneration,currentSourceSha256:sourceSha256,verifiedAtMs:source.verifiedAtMs},
          candidate:{...original.candidate,generation:candidate.generation,contentType:candidate.contentType||original.candidate.contentType||"image/jpeg"},
          candidateReuse:{kind:"CANDIDATE_REUSE_RESUME_V1",runtimeMarker:"catalog-candidate-reuse-runtime-v1",originalQueueId,resumeAuthorizationId,observation,observationSha256,candidateGeneration:candidate.generation,candidateVerifiedAtMs:candidate.verifiedAtMs},
          ...(analysisConstraints?{analysisConstraints}:{}),...(normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)?{wardrobeTypeSnapshot:normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)}:{}),manifestRequirement,
          generationModel:providerConfig.generationModel,validationModel:providerConfig.validationModel,validationPolicyVersion:"carbon-v3.2",imageSize:"1K",generationThinkingLevel:providerConfig.generationThinkingLevel,
          repairEnabled:true,maxRepairAttempts:Number(providerConfig.maxRepairAttempts),promptAuditEnabled,publishDisabled:providerConfig.publishDisabled===true,
          candidateReuseEnabled:true,
          correlationId:resumeId,promptVersion:providerConfig.promptVersion||"NOT_RECORDED",workerRevision:providerConfig.workerRevision||"NOT_RECORDED",diagnosticsVersion:"catalog-candidate-reuse-v1",
          state:"PENDING",generationCalls:1,validationCalls:0,enqueuedAtMs:now(),audit:[{event:"CANDIDATE_REUSE_RESUME_ENQUEUED",atMs:now(),originalQueueId}]});
        return {kind:"CANDIDATE_REUSE_ENQUEUED",queueId:resumeId};
      });
    },

    async claim({queueId, leaseToken = crypto.randomUUID(), leaseOwner = null, estimateEur, budgetId = "current", leaseMs = 120000, fairCursorUid = null}) {
      return db.runTransaction(async tx => {
        const queueRef = queues.doc(queueId), budgetRef = budgets.doc(budgetId);
        const [queueSnap, operationSnap, budgetSnap] = await tx.getAll(queueRef, operations, budgetRef);
        if (!queueSnap.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = queueSnap.data();
        if (queue.state !== "PENDING") return {kind: "QUEUE_NOT_PENDING", state: queue.state};
        const operation = operationSnap.exists ? operationSnap.data() : {};
        const budget = budgetSnap.exists ? budgetSnap.data() : {};
        const budgetCheck = budgetDecision({operations: operation, budget, estimateEur});
        if (!budgetCheck.ok) return {kind: budgetCheck.code};
        const concurrency = concurrencyDecision({operations: operation});
        if (!concurrency.ok) return {kind: concurrency.code};
        if(queue.inputContract==="confirmed-catalog-v2"){
          const control=await tx.get(db.doc("catalogPhotoCanaryControl/current"));
          const account=await tx.get(queues.where("uid","==",queue.uid));
          const readiness=decideDispatch({activation:control.data(),budget,nowMs:now()});
          if(readiness.mode!=="APP_UPLOADS"||!queueAllowedByScope({readiness,queueId,queue}))return {kind:"QUEUE_APP_UPLOAD_SCOPE_CHANGED"};
          if(account.docs.some(d=>{const x=d.data();return d.id!==queueId&&(ACTIVE.has(x.state)||(x.state==="PENDING"&&x.appUploadRolloutId===queue.appUploadRolloutId&&(x.enqueuedAtMs<queue.enqueuedAtMs||(x.enqueuedAtMs===queue.enqueuedAtMs&&d.id<queueId))));}))return {kind:"QUEUE_ACCOUNT_BUSY_OR_EARLIER_ITEM"};
        }
        tx.update(queueRef, {
          state: "CLAIMED_NOT_DISPATCHED", leaseToken, leaseOwner: typeof leaseOwner === "string" && leaseOwner ? leaseOwner : leaseToken, leaseExpiresAtMs: now() + leaseMs,
          estimatedEur: estimateEur, budgetId, audit: audit(queue, "CLAIMED"),
        });
        tx.set(operations, {activeLeases: concurrency.nextActiveLeases, ...(fairCursorUid ? {fairCursorUid} : {}), updatedAtMs: now()}, {merge: true});
        tx.set(budgetRef, {reservedEstimatedEur: Number(budget.reservedEstimatedEur || 0) + estimateEur, updatedAtMs: now()}, {merge: true});
        return {kind: "CLAIMED", leaseToken};
      });
    },

    async recordDispatchIntent({queueId, leaseToken, phase, generationPromptAudit = null}) {
      if (!DISPATCH_PHASES.has(phase)) throw new Error("QUEUE_DISPATCH_PHASE_INVALID");
      return db.runTransaction(async tx => {
        const ref = queues.doc(queueId), snapshot = await tx.get(ref);
        if (!snapshot.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = snapshot.data();
        const maxRepairAttempts = queue.repairEnabled === true
          ? (queue.maxRepairAttempts == null ? 1 : Number(queue.maxRepairAttempts)) : 0;
        const maxGenerations = 1 + (Number.isInteger(maxRepairAttempts) && maxRepairAttempts >= 0 && maxRepairAttempts <= 3 ? maxRepairAttempts : 0);
        const alreadyAttempted = phase === "GENERATION" ? Number(queue.generationCalls || 0) >= maxGenerations : Number(queue.validationCalls || 0) >= maxGenerations;
        const validPhase = phase === "GENERATION"
          ? Number(queue.generationCalls || 0) < maxGenerations && Number(queue.generationCalls || 0) === Number(queue.validationCalls || 0)
          : Number(queue.validationCalls || 0) < maxGenerations && Number(queue.validationCalls || 0) < Number(queue.generationCalls || 0) && !!queue.candidate;
        if (queue.state !== "CLAIMED_NOT_DISPATCHED" || queue.leaseToken !== leaseToken || alreadyAttempted || !validPhase) return {kind: "DISPATCH_INTENT_BLOCKED", state: queue.state};
        const generationAttempt = Number(queue.generationCalls || 0) + 1;
        const requestId = crypto.randomUUID();
        let promptDispatchAudit = queue.promptDispatchAudit || [];
        if (phase === "GENERATION" && queue.promptAuditEnabled === true) {
          if (typeof generationPromptAudit !== "string" || !generationPromptAudit.length || generationPromptAudit.length > 24000) return {kind:"PROMPT_AUDIT_INVALID"};
          promptDispatchAudit = [...promptDispatchAudit, {
            attempt:generationAttempt, kind:generationAttempt === 1 ? "INITIAL" : "REPAIR",
            state:"PROMPT_PREPARED", promptText:generationPromptAudit,
            promptSha256:crypto.createHash("sha256").update(generationPromptAudit).digest("hex"),
            model:queue.generationModel, requestId, correlationId:queue.correlationId || queueId,
            preparedAtMs:now(),
          }];
        } else if (phase === "GENERATION" && generationPromptAudit != null) return {kind:"PROMPT_AUDIT_UNAUTHORIZED"};
        tx.update(ref, {
          state: "DISPATCH_INTENT_RECORDED", dispatchPhase: phase, dispatchIntentAtMs: now(),
          // Calls are immutable, monotonic attempt counters.  A repair runs
          // the same two phases a second time, so assigning a literal `1`
          // here would make a repair candidate ineligible for its next
          // validation and leave the claimed job stranded. The phase guards
          // above cap new jobs at initial generation plus two repairs.
          ...(phase === "GENERATION"
            ? {generationCalls: generationAttempt, generationRequestId: requestId, promptDispatchAudit}
            : {validationCalls: Number(queue.validationCalls || 0) + 1, validationRequestId: requestId}),
          audit: audit(queue, `DISPATCH_INTENT_${phase}`),
        });
        return {kind: "DISPATCH_INTENT_RECORDED", phase, requestId};
      });
    },

    // This is deliberately separate from the generic dispatch transition. It
    // atomically re-fences the published catalog tuple and creates the sole
    // Carbon intent for an audit-only job. Storage bytes are verified by the
    // runtime immediately before this call; Storage generation is immutable
    // after the create-only origin/candidate rules, while this transaction
    // closes the Firestore catalog CAS window.
    async recordCandidateAuditRevalidationValidationIntent({queueId, leaseToken, sourceEvidence, candidateEvidence}) {
      return db.runTransaction(async tx => {
        const queueRef=queues.doc(queueId);
        const queueSnap=await tx.get(queueRef);
        if(!queueSnap.exists)return {kind:"QUEUE_NOT_FOUND"};
        const queue=queueSnap.data()||{}, auditRevalidation=queue.candidateAuditRevalidation||{};
        const snapshot=isValidWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot);
        if(auditRevalidation.kind!=="CANDIDATE_AUDIT_REVALIDATION_V1"||auditRevalidation.runtimeMarker!=="catalog-candidate-audit-revalidation-runtime-v1"||queue.auditOnly!==true||queue.candidateAuditRevalidationEnabled!==true||queue.publishDisabled!==true||queue.repairEnabled!==false||queue.bestEffortEnabled!==false||!snapshot) return {kind:"CANDIDATE_AUDIT_REVALIDATION_FENCE_INVALID"};
        if(queue.state!=="CLAIMED_NOT_DISPATCHED"||queue.leaseToken!==leaseToken||Number(queue.generationCalls||0)!==1||Number(queue.validationCalls||0)!==0||!queue.candidate) return {kind:"CANDIDATE_AUDIT_REVALIDATION_DISPATCH_BLOCKED",state:queue.state};
        if(String(sourceEvidence?.generation||"")!==String(queue.sourceGeneration||"")||sourceEvidence?.sha256!==queue.sourceSha256||String(candidateEvidence?.generation||"")!==String(queue.candidate.generation||"")||candidateEvidence?.sha256!==queue.candidate.sha256) return {kind:"CANDIDATE_AUDIT_REVALIDATION_STORAGE_EVIDENCE_STALE"};
        const itemRef=db.collection("users").doc(queue.uid).collection("wardrobe").doc(queue.itemId), originalRef=queues.doc(auditRevalidation.originalQueueId), authRef=db.collection("catalogPhotoCandidateAuditRevalidationAuthorizations").doc(auditRevalidation.auditAuthorizationId||"");
        const [itemSnap,originalSnap,authSnap]=await Promise.all([tx.get(itemRef),tx.get(originalRef),tx.get(authRef)]);
        if(!itemSnap.exists||!originalSnap.exists||!authSnap.exists)return {kind:"CANDIDATE_AUDIT_REVALIDATION_EVIDENCE_MISSING"};
        const item=itemSnap.data()||{}, catalog=item.catalogPhoto||{}, original=originalSnap.data()||{}, auth=authSnap.data()||{}, fence=catalogFence(item);
        // Owner identity is the immutable Firestore path used to read
        // itemRef; wardrobe documents do not carry a trusted duplicate uid.
        // `itemRef` already binds owner and wardrobe ID through its immutable
        // Firestore path.  Production wardrobe documents need not duplicate
        // that identity in an editable `id` field.
        const currentMatches=item.storagePath===queue.sourceStoragePath&&catalog.state==="APPROVED"&&catalog.sourceStoragePath===queue.sourceStoragePath&&catalog.sourceSha256===queue.sourceSha256&&catalog.candidateStoragePath===queue.candidate.storagePath&&catalog.candidateSha256===queue.candidate.sha256&&item.publishedByQueueId===auditRevalidation.publishedByQueueId&&item.publishedByQueueId===auditRevalidation.originalQueueId&&fence.revision===Number(auditRevalidation.catalogPhotoRevision)&&fence.token===auditRevalidation.catalogPhotoRevisionToken;
        const originalMatches=original.uid===queue.uid&&original.itemId===queue.itemId&&original.queueId===auditRevalidation.originalQueueId&&original.state==="APPROVED"&&original.validationPolicyVersion==="carbon-v3.2"&&original.sourceStoragePath===queue.sourceStoragePath&&original.sourceSha256===queue.sourceSha256;
        const authorizationMatches=auth.used===true&&auth.auditQueueId===queueId&&auth.kind==="CANDIDATE_AUDIT_REVALIDATION_V1"&&auth.uid===queue.uid&&auth.itemId===queue.itemId&&auth.sourceStoragePath===queue.sourceStoragePath&&auth.sourceSha256===queue.sourceSha256&&auth.sourceGeneration===queue.sourceGeneration&&auth.originalQueueId===auditRevalidation.originalQueueId&&auth.candidateStoragePath===queue.candidate.storagePath&&auth.candidateSha256===queue.candidate.sha256&&auth.candidateGeneration===queue.candidate.generation&&auth.catalogPhotoRevision===Number(auditRevalidation.catalogPhotoRevision)&&auth.catalogPhotoRevisionToken===auditRevalidation.catalogPhotoRevisionToken&&sameWardrobeTypeSnapshot(auth.wardrobeTypeSnapshot,snapshot)&&auth.validationPolicyVersion==="carbon-v3.2";
        if(!currentMatches||!originalMatches)return {kind:"CANDIDATE_AUDIT_REVALIDATION_CATALOG_STALE"};
        if(!authorizationMatches)return {kind:"CANDIDATE_AUDIT_REVALIDATION_AUTH_STALE"};
        const requestId=crypto.randomUUID();
        tx.update(queueRef,{state:"DISPATCH_INTENT_RECORDED",dispatchPhase:"VALIDATION",validationCalls:1,validationRequestId:requestId,audit:audit(queue,"DISPATCH_INTENT_VALIDATION")});
        return {kind:"DISPATCH_INTENT_RECORDED",phase:"VALIDATION",requestId};
      });
    },

    // A paid Repair that starts from an already-published candidate needs the
    // same fence as its preceding audit.  The read of the current catalog
    // tuple and the transition to a durable dispatch intent share one
    // transaction, so a concurrent publication cannot create a paid TOCTOU
    // repair against stale evidence.
    async recordCandidateAuditRepairResumeGenerationIntent({queueId, leaseToken, sourceEvidence, candidateEvidence, generationPromptAudit}) {
      return db.runTransaction(async tx => {
        const queueRef=queues.doc(queueId),queueSnap=await tx.get(queueRef);
        if(!queueSnap.exists)return {kind:"QUEUE_NOT_FOUND"};
        const queue=queueSnap.data()||{},resume=queue.candidateAuditRepairResume||{};
        const snapshot=isValidWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot);
        if(resume.kind!=="CANDIDATE_AUDIT_REPAIR_RESUME_V1"||resume.runtimeMarker!=="catalog-candidate-audit-repair-resume-runtime-v1"||queue.candidateAuditRepairResumeEnabled!==true||queue.auditOnly===true||queue.publishDisabled!==false||queue.bestEffortEnabled!==false||queue.repairEnabled!==true||Number(queue.maxRepairAttempts)!==3||queue.promptAuditEnabled!==true||!snapshot||!queue.repairPlan||!Array.isArray(queue.repairHistory)||queue.repairHistory.length<1)return {kind:"CANDIDATE_AUDIT_REPAIR_FENCE_INVALID"};
        if(queue.state!=="CLAIMED_NOT_DISPATCHED"||queue.leaseToken!==leaseToken||Number(queue.generationCalls||0)!==1||Number(queue.validationCalls||0)!==1||!queue.candidate)return {kind:"CANDIDATE_AUDIT_REPAIR_DISPATCH_BLOCKED",state:queue.state};
        if(String(sourceEvidence?.generation||"")!==String(queue.sourceGeneration||"")||sourceEvidence?.sha256!==queue.sourceSha256||String(candidateEvidence?.generation||"")!==String(queue.candidate.generation||"")||candidateEvidence?.sha256!==queue.candidate.sha256)return {kind:"CANDIDATE_AUDIT_REPAIR_STORAGE_EVIDENCE_STALE"};
        if(typeof generationPromptAudit!=="string"||!generationPromptAudit.length||generationPromptAudit.length>24000)return {kind:"PROMPT_AUDIT_INVALID"};
        const itemRef=db.collection("users").doc(queue.uid).collection("wardrobe").doc(queue.itemId),originalRef=queues.doc(resume.originalQueueId),auditRef=queues.doc(resume.auditQueueId),authRef=db.collection("catalogPhotoCandidateAuditRepairAuthorizations").doc(resume.repairAuthorizationId||"");
        const [itemSnap,originalSnap,auditSnap,authSnap]=await Promise.all([tx.get(itemRef),tx.get(originalRef),tx.get(auditRef),tx.get(authRef)]);
        if(!itemSnap.exists||!originalSnap.exists||!auditSnap.exists||!authSnap.exists)return {kind:"CANDIDATE_AUDIT_REPAIR_EVIDENCE_MISSING"};
        const item=itemSnap.data()||{},catalog=item.catalogPhoto||{},original=originalSnap.data()||{},auditJob=auditSnap.data()||{},auth=authSnap.data()||{},fence=catalogFence(item),observation=auditJob.validationObservation||null,observationSha256=observation&&typeof observation==="object"?crypto.createHash("sha256").update(JSON.stringify(observation)).digest("hex"):null,planSha256=crypto.createHash("sha256").update(JSON.stringify(queue.repairPlan)).digest("hex");
        // The item was loaded from users/{queue.uid}/wardrobe/{queue.itemId};
        // that path is the ownership fence. Do not require an optional uid
        // payload field which normal wardrobe documents do not persist.
        const catalogMatches=item.storagePath===queue.sourceStoragePath&&catalog.state==="APPROVED"&&catalog.sourceStoragePath===queue.sourceStoragePath&&catalog.sourceSha256===queue.sourceSha256&&catalog.candidateStoragePath===queue.candidate.storagePath&&catalog.candidateSha256===queue.candidate.sha256&&item.publishedByQueueId===resume.publishedByQueueId&&item.publishedByQueueId===resume.originalQueueId&&fence.revision===Number(resume.catalogPhotoRevision)&&fence.token===resume.catalogPhotoRevisionToken;
        const originalMatches=original.queueId===resume.originalQueueId&&original.state==="APPROVED"&&original.validationPolicyVersion==="carbon-v3.2"&&original.uid===queue.uid&&original.itemId===queue.itemId&&original.sourceStoragePath===queue.sourceStoragePath&&original.sourceSha256===queue.sourceSha256;
        const confirmedContour=Array.isArray(observation?.differences)&&observation.differences.some(d=>d?.featureType==="CUT"&&d?.differenceType==="UNSUPPORTED_BODY_CONTOUR"&&d?.evidenceStrength==="CONFIRMED"&&["MATERIAL","IDENTITY_BREAKING"].includes(d?.practicalImpact));
        const auditMatches=auditJob.queueId===resume.auditQueueId&&auditJob.state==="AUDIT_COMPLETED"&&auditJob.auditOnly===true&&auditJob.candidateAuditRevalidation?.originalQueueId===resume.originalQueueId&&confirmedContour&&observationSha256===resume.auditObservationSha256;
        const authorizationMatches=auth.used===true&&auth.repairQueueId===queueId&&auth.kind==="CANDIDATE_AUDIT_REPAIR_RESUME_V1"&&auth.uid===queue.uid&&auth.itemId===queue.itemId&&auth.sourceStoragePath===queue.sourceStoragePath&&auth.sourceSha256===queue.sourceSha256&&auth.sourceGeneration===queue.sourceGeneration&&auth.originalQueueId===resume.originalQueueId&&auth.auditQueueId===resume.auditQueueId&&auth.candidateStoragePath===queue.candidate.storagePath&&auth.candidateSha256===queue.candidate.sha256&&auth.candidateGeneration===queue.candidate.generation&&auth.catalogPhotoRevision===Number(resume.catalogPhotoRevision)&&auth.catalogPhotoRevisionToken===resume.catalogPhotoRevisionToken&&sameWardrobeTypeSnapshot(auth.wardrobeTypeSnapshot,snapshot)&&auth.auditObservationSha256===observationSha256&&auth.repairPlanSha256===planSha256&&auth.repairAuthorizationId===resume.repairAuthorizationId;
        if(!catalogMatches||!originalMatches||!auditMatches)return {kind:"CANDIDATE_AUDIT_REPAIR_CATALOG_STALE"};
        if(!authorizationMatches)return {kind:"CANDIDATE_AUDIT_REPAIR_AUTH_STALE"};
        const requestId=crypto.randomUUID(),entries=Array.isArray(queue.promptDispatchAudit)?queue.promptDispatchAudit:[],promptDispatchAudit=[...entries,{attempt:2,kind:"REPAIR",state:"PROMPT_PREPARED",promptText:generationPromptAudit,promptSha256:crypto.createHash("sha256").update(generationPromptAudit).digest("hex"),model:queue.generationModel,requestId,correlationId:queue.correlationId||queueId,preparedAtMs:now()}];
        tx.update(queueRef,{state:"DISPATCH_INTENT_RECORDED",dispatchPhase:"GENERATION",dispatchIntentAtMs:now(),generationCalls:2,generationRequestId:requestId,promptDispatchAudit,audit:audit(queue,"DISPATCH_INTENT_GENERATION")});
        return {kind:"DISPATCH_INTENT_RECORDED",phase:"GENERATION",requestId};
      });
    },

    // The stored text is immutable application audit evidence: this method
    // only moves one appended record forward and cannot replace its prompt.
    async recordPromptDispatchAttempted({queueId, leaseToken, requestId}) {
      return db.runTransaction(async tx => {
        const ref=queues.doc(queueId),snap=await tx.get(ref); if(!snap.exists)return {kind:"QUEUE_NOT_FOUND"};
        const queue=snap.data();
        if(queue.promptAuditEnabled!==true||queue.state!=="DISPATCH_INTENT_RECORDED"||queue.dispatchPhase!=="GENERATION"||queue.leaseToken!==leaseToken)return {kind:"PROMPT_DISPATCH_BLOCKED",state:queue.state};
        const entries=Array.isArray(queue.promptDispatchAudit)?queue.promptDispatchAudit:[];
        const index=entries.findIndex(x=>x?.requestId===requestId&&x?.state==="PROMPT_PREPARED"); if(index<0)return {kind:"PROMPT_DISPATCH_BLOCKED",state:queue.state};
        const next=[...entries]; next[index]={...next[index],state:"DISPATCH_ATTEMPTED",dispatchAttemptedAtMs:now()};
        tx.update(ref,{promptDispatchAudit:next,audit:audit(queue,"PROMPT_DISPATCH_ATTEMPTED")}); return {kind:"PROMPT_DISPATCH_ATTEMPTED"};
      });
    },

    async recordPromptProviderConfirmed({queueId, leaseToken, requestId}) {
      return db.runTransaction(async tx => {
        const ref=queues.doc(queueId),snap=await tx.get(ref); if(!snap.exists)return {kind:"QUEUE_NOT_FOUND"};
        const queue=snap.data();
        if(queue.promptAuditEnabled!==true||queue.state!=="DISPATCH_INTENT_RECORDED"||queue.dispatchPhase!=="GENERATION"||queue.leaseToken!==leaseToken)return {kind:"PROMPT_CONFIRMATION_BLOCKED",state:queue.state};
        const entries=Array.isArray(queue.promptDispatchAudit)?queue.promptDispatchAudit:[];
        const index=entries.findIndex(x=>x?.requestId===requestId&&x?.state==="DISPATCH_ATTEMPTED"); if(index<0)return {kind:"PROMPT_CONFIRMATION_BLOCKED",state:queue.state};
        const next=[...entries]; next[index]={...next[index],state:"PROVIDER_CONFIRMED",providerConfirmedAtMs:now()};
        tx.update(ref,{promptDispatchAudit:next,audit:audit(queue,"PROMPT_PROVIDER_CONFIRMED")}); return {kind:"PROMPT_PROVIDER_CONFIRMED"};
      });
    },

    // The worker renews only its own active lease. This never changes the
    // dispatch state, call counters, budget reservation or fencing token, so
    // it cannot authorize a second provider attempt.
    async renewLease({queueId, leaseToken, leaseMs = 120000}) {
      if (!Number.isFinite(leaseMs) || leaseMs <= 0) throw new Error("QUEUE_LEASE_MS_INVALID");
      return db.runTransaction(async tx => {
        const ref = queues.doc(queueId), snapshot = await tx.get(ref);
        if (!snapshot.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = snapshot.data();
        if (!ACTIVE.has(queue.state) || queue.leaseToken !== leaseToken) return {kind: "LEASE_RENEWAL_BLOCKED", state: queue.state};
        tx.update(ref, {leaseExpiresAtMs: now() + leaseMs, audit: audit(queue, "LEASE_RENEWED")});
        return {kind: "LEASE_RENEWED", leaseExpiresAtMs: now() + leaseMs};
      });
    },

    // Written after a known successful generation response and candidate save.
    // generationCalls remains 1 so a subsequent worker can only validate.
    async recordGenerationResult({queueId, leaseToken, candidate, usageMetadata = null, responseDiagnostics = null}) {
      return db.runTransaction(async tx => {
        const ref = queues.doc(queueId), snapshot = await tx.get(ref);
        if (!snapshot.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = snapshot.data();
        if (queue.state !== "DISPATCH_INTENT_RECORDED" || queue.dispatchPhase !== "GENERATION" || queue.leaseToken !== leaseToken) return {kind: "GENERATION_RESULT_BLOCKED", state: queue.state};
        const attempt=Number(queue.generationCalls||0);
        tx.update(ref, {
          state: "CLAIMED_NOT_DISPATCHED", candidate, generationUsageMetadata: usageMetadata,
          candidateHistory:[...(queue.candidateHistory||[]),{attempt,candidate:firestoreValue(candidate),candidateId:candidate?.id||null,storagePath:candidate?.storagePath||null,sha256:candidate?.sha256||null,contentType:candidate?.contentType||null,usageMetadata}],
          generationUsageHistory:[...(queue.generationUsageHistory||[]),usageMetadata],
          attempts:[...(queue.attempts||[]),{attempt,phase:"GENERATION",candidateId:candidate?.id||null,usageMetadata}],
          generationResponseDiagnostics: responseDiagnostics,
          dispatchPhase: null, audit: audit(queue, "GENERATION_RESULT_RECORDED"),
        });
        return {kind: "GENERATION_RESULT_RECORDED"};
      });
    },

    async prepareRepair({queueId,leaseToken,repairPlan,maxRepairAttempts,validationOutcome,validationObservation,validationDiagnostics,usageMetadata=null}) {
      return db.runTransaction(async tx=>{const ref=queues.doc(queueId),snap=await tx.get(ref);if(!snap.exists)return {kind:"QUEUE_NOT_FOUND"};const q=snap.data();const configured=q.repairEnabled===true?(q.maxRepairAttempts==null?1:Number(q.maxRepairAttempts)):0;const allowed=Number.isInteger(configured)&&configured>=0&&configured<=3?configured:0;const requested=Number(maxRepairAttempts);const repairsUsed=Math.max(0,Number(q.generationCalls||0)-1);const providerValidation=q.state==="DISPATCH_INTENT_RECORDED"&&q.dispatchPhase==="VALIDATION";const trustedReuseReplay=q.state==="CLAIMED_NOT_DISPATCHED"&&q.candidateReuse?.kind==="CANDIDATE_REUSE_RESUME_V1"&&q.candidateReuse?.policyReplayRecorded===true;if((!providerValidation&&!trustedReuseReplay)||q.leaseToken!==leaseToken||Number(q.generationCalls)!==Number(q.validationCalls)||!repairPlan||requested!==allowed||repairsUsed>=allowed)return {kind:"REPAIR_BLOCKED",state:q.state};const outcome=firestoreValue(validationOutcome),observation=firestoreValue(validationObservation),diagnostics=firestoreValue(validationDiagnostics),usage=firestoreValue(usageMetadata);tx.update(ref,{state:"CLAIMED_NOT_DISPATCHED",dispatchPhase:null,repairPlan,repairHistory:[...(q.repairHistory||[]),repairPlan],bestCandidateHistory:[...(q.bestCandidateHistory||[]),{attempt:Number(q.validationCalls||0),candidate:firestoreValue(q.candidate),outcome,observation}],validationUsageHistory:[...(q.validationUsageHistory||[]),usage],attempts:[...(q.attempts||[]),{attempt:Number(q.validationCalls||0),phase:trustedReuseReplay?"CANDIDATE_REUSE_POLICY_REJECTED_REPAIRABLE":"VALIDATION_REJECTED_REPAIRABLE",validationOutcome:outcome,validationObservation:observation,validationDiagnostics:diagnostics,usageMetadata:usage,repairPlan}],audit:audit(q,"REPAIR_PREPARED")});return {kind:"REPAIR_PREPARED"};});
    },

    async recordCandidateReusePolicyReplay({queueId, leaseToken, validationOutcome, validationObservation}) {
      return db.runTransaction(async tx=>{const ref=queues.doc(queueId),snap=await tx.get(ref);if(!snap.exists)return {kind:"QUEUE_NOT_FOUND"};const q=snap.data();if(q.state!=="CLAIMED_NOT_DISPATCHED"||q.leaseToken!==leaseToken||q.candidateReuse?.kind!=="CANDIDATE_REUSE_RESUME_V1"||q.candidateReuse?.policyReplayRecorded===true||Number(q.generationCalls)!==1||Number(q.validationCalls)!==0)return {kind:"CANDIDATE_REUSE_REPLAY_BLOCKED",state:q.state};const outcome=firestoreValue(validationOutcome),observation=firestoreValue(validationObservation);tx.update(ref,{validationCalls:1,validationOutcome:outcome,validationObservation:observation,candidateReuse:{...q.candidateReuse,policyReplayRecorded:true,policyReplayAtMs:now()},attempts:[...(q.attempts||[]),{attempt:1,phase:"CANDIDATE_REUSE_POLICY_REPLAY",validationOutcome:outcome,validationObservation:observation}],audit:audit(q,"CANDIDATE_REUSE_POLICY_REPLAY_RECORDED")});return {kind:"CANDIDATE_REUSE_POLICY_REPLAY_RECORDED"};});
    },

    async approveCandidateReuse({queueId, leaseToken, itemPatch, validationOutcome, validationObservation, budgetId="current"}) {
      return db.runTransaction(async tx=>{const queueRef=queues.doc(queueId),[queueSnap,operationSnap,budgetSnap]=await Promise.all([tx.get(queueRef),tx.get(operations),tx.get(budgets.doc(budgetId))]);if(!queueSnap.exists)return {kind:"QUEUE_NOT_FOUND"};const q=queueSnap.data();if(q.state==="APPROVED")return {kind:"APPROVE_IDEMPOTENT"};if(q.state!=="CLAIMED_NOT_DISPATCHED"||q.leaseToken!==leaseToken||q.candidateReuse?.kind!=="CANDIDATE_REUSE_RESUME_V1"||q.candidateReuse?.policyReplayRecorded!==true||Number(q.generationCalls)!==1||Number(q.validationCalls)!==1)return {kind:"CANDIDATE_REUSE_APPROVE_BLOCKED",state:q.state};const itemRef=db.collection("users").doc(q.uid).collection("wardrobe").doc(q.itemId);const itemSnap=await tx.get(itemRef);if(!itemSnap.exists||itemSnap.data().storagePath!==q.sourceStoragePath||itemSnap.data()?.catalogPhoto?.state==="APPROVED")return {kind:"CANDIDATE_REUSE_APPROVE_ITEM_CHANGED"};tx.set(itemRef,{...itemPatch,...nextCatalogFence(itemSnap.data(),queueId)},{merge:true});tx.update(queueRef,{state:"APPROVED",leaseToken:null,leaseExpiresAtMs:null,validationOutcome:firestoreValue(validationOutcome),validationObservation:firestoreValue(validationObservation),observedEur:0,chargedEur:0,billingBasis:"POLICY_REPLAY_NO_PROVIDER",finalizedAtMs:now(),audit:audit(q,"FINALIZED_CANDIDATE_REUSE_APPROVED")});releaseReservation(tx,operationSnap,budgetSnap,q);return {kind:"APPROVED"};});
    },

    async releaseBeforeDispatch({queueId, leaseToken, budgetId = "current"}) {
      return db.runTransaction(async tx => {
        const queueRef = queues.doc(queueId);
        const [queueSnap, operationSnap, budgetSnap] = await Promise.all([tx.get(queueRef), tx.get(operations), tx.get(budgets.doc(budgetId))]);
        if (!queueSnap.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = queueSnap.data();
        if (queue.state !== "CLAIMED_NOT_DISPATCHED" || queue.leaseToken !== leaseToken || Number(queue.generationCalls || 0) !== 0) return {kind: "RELEASE_BLOCKED", state: queue.state};
        tx.update(queueRef, {state: "PENDING", leaseToken: null, leaseExpiresAtMs: null, audit: audit(queue, "RELEASED_BEFORE_DISPATCH")});
        releaseReservation(tx, operationSnap, budgetSnap, queue);
        return {kind: "RELEASED"};
      });
    },

    async finalize({queueId, leaseToken, state, usageMetadata = null, observedEur = null, budgetId = "current", reason = null, responseDiagnostics = null, validationDiagnostics = null, validationOutcome = null, validationObservation = null}) {
      if (!TERMINAL.has(state)) throw new Error("QUEUE_TERMINAL_STATE_INVALID");
      return db.runTransaction(async tx => {
        const queueRef = queues.doc(queueId);
        const [queueSnap, operationSnap, budgetSnap] = await Promise.all([tx.get(queueRef), tx.get(operations), tx.get(budgets.doc(budgetId))]);
        if (!queueSnap.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = queueSnap.data();
        if (TERMINAL.has(queue.state)) return {kind: "FINALIZE_IDEMPOTENT", state: queue.state};
        if (!ACTIVE.has(queue.state) || queue.leaseToken !== leaseToken) return {kind: "FINALIZE_BLOCKED", state: queue.state};
        const itemRef=queue.inputContract==="confirmed-catalog-v2" ? db.collection("users").doc(queue.uid).collection("wardrobe").doc(queue.itemId) : null;
        const itemSnap=itemRef ? await tx.get(itemRef) : null;
        if(itemSnap?.exists&&itemSnap.data().storagePath===queue.sourceStoragePath&&
            state!=="APPROVED"&&itemSnap.data().processing?.catalogAi!=="approved")
          tx.update(itemRef,{"processing.catalogAi":"error"});
        const hasObservedCharge = Number.isFinite(observedEur);
        const charge = hasObservedCharge ? observedEur : Number(queue.estimatedEur || 0);
        const safeUsage=firestoreValue(usageMetadata),safeResponse=firestoreValue(responseDiagnostics),safeValidationDiagnostics=firestoreValue(validationDiagnostics),safeOutcome=firestoreValue(validationOutcome),safeObservation=firestoreValue(validationObservation);
        tx.update(queueRef, {state, leaseToken: null, leaseExpiresAtMs: null, usageMetadata:safeUsage, responseDiagnostics:safeResponse, validationDiagnostics:safeValidationDiagnostics, validationOutcome:safeOutcome, validationObservation:safeObservation, attempts:[...(queue.attempts||[]),{attempt:Number(queue.validationCalls||0),phase:"VALIDATION_TERMINAL",validationOutcome:safeOutcome,validationObservation:safeObservation,usageMetadata:safeUsage}],
          // Keep provider-observed usage/cost distinct from the conservative
          // application estimate used when the provider does not expose cost.
          observedEur: hasObservedCharge ? observedEur : null, chargedEur: charge,
          billingBasis: hasObservedCharge ? "OBSERVED" : "ESTIMATED", reason,
          finalizedAtMs: now(), audit: audit(queue, `FINALIZED_${state}`)});
        releaseReservation(tx, operationSnap, budgetSnap, queue);
        tx.set(budgets.doc(queue.budgetId || budgetId), {committedEstimatedEur: Number(budgetSnap.data()?.committedEstimatedEur || 0) + charge, updatedAtMs: now()}, {merge: true});
        return {kind: "FINALIZED", state};
      });
    },

    // A locally established failure before any provider HTTP dispatch (for
    // example a missing bound secret) is terminal under no-retry policy, but
    // must not be recorded as provider spend. The dispatch intent remains in
    // the audit trail, while its reservation and lease are released exactly
    // once. This method intentionally cannot be used after validation, where
    // a successful generation may already have been billable.
    async finalizePreDispatchFailure({queueId, leaseToken, reason, budgetId = "current"}) {
      return db.runTransaction(async tx => {
        const queueRef = queues.doc(queueId);
        const [queueSnap, operationSnap, budgetSnap] = await Promise.all([tx.get(queueRef), tx.get(operations), tx.get(budgets.doc(budgetId))]);
        if (!queueSnap.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = queueSnap.data();
        if (TERMINAL.has(queue.state)) return {kind: "FINALIZE_IDEMPOTENT", state: queue.state};
        if (queue.state !== "DISPATCH_INTENT_RECORDED" || queue.dispatchPhase !== "GENERATION" || queue.leaseToken !== leaseToken) {
          return {kind: "PRE_DISPATCH_FINALIZE_BLOCKED", state: queue.state};
        }
        tx.update(queueRef, {state: "FALLBACK", leaseToken: null, leaseExpiresAtMs: null,
          usageMetadata: null, observedEur: null, chargedEur: 0,
          billingBasis: "NO_PROVIDER_DISPATCH", reason, finalizedAtMs: now(),
          audit: audit(queue, "FINALIZED_PRE_DISPATCH_FAILURE")});
        releaseReservation(tx, operationSnap, budgetSnap, queue);
        return {kind: "FINALIZED_PRE_DISPATCH_FAILURE", state: "FALLBACK"};
      });
    },

    // Candidate-audit fences run before a validation HTTP intent exists. They
    // must therefore release the claim without turning a local stale-record
    // rejection into an estimated provider charge.
    async finalizeCandidateAuditPreDispatchFailure({queueId, leaseToken, reason, budgetId = "current"}) {
      return db.runTransaction(async tx => {
        const queueRef=queues.doc(queueId),[queueSnap,operationSnap,budgetSnap]=await Promise.all([tx.get(queueRef),tx.get(operations),tx.get(budgets.doc(budgetId))]);
        if(!queueSnap.exists)return {kind:"QUEUE_NOT_FOUND"};
        const queue=queueSnap.data()||{};
        if(TERMINAL.has(queue.state))return {kind:"FINALIZE_IDEMPOTENT",state:queue.state};
        if(queue.state!=="CLAIMED_NOT_DISPATCHED"||queue.leaseToken!==leaseToken||queue.candidateAuditRevalidation?.kind!=="CANDIDATE_AUDIT_REVALIDATION_V1"||Number(queue.generationCalls||0)!==1||Number(queue.validationCalls||0)!==0)return {kind:"CANDIDATE_AUDIT_PRE_DISPATCH_FINALIZE_BLOCKED",state:queue.state};
        tx.update(queueRef,{state:"FALLBACK",leaseToken:null,leaseExpiresAtMs:null,usageMetadata:null,observedEur:null,chargedEur:0,billingBasis:"NO_PROVIDER_DISPATCH",reason,finalizedAtMs:now(),audit:audit(queue,"FINALIZED_CANDIDATE_AUDIT_PRE_DISPATCH_FAILURE")});
        releaseReservation(tx,operationSnap,budgetSnap,queue);return {kind:"FINALIZED_CANDIDATE_AUDIT_PRE_DISPATCH_FAILURE",state:"FALLBACK"};
      });
    },

    // One-time, auditable correction for an older worker that routed an audit
    // fence failure through generic finalize(). No HTTP request occurred; the
    // historical queue remains terminal and is merely reclassified as zero
    // provider spend while committed internal reservation is corrected once.
    async correctCandidateAuditNoProviderCharge({queueId,budgetId="current"}) {
      return db.runTransaction(async tx=>{
        const queueRef=queues.doc(queueId),[queueSnap,budgetSnap]=await Promise.all([tx.get(queueRef),tx.get(budgets.doc(budgetId))]);if(!queueSnap.exists)return {kind:"QUEUE_NOT_FOUND"};const q=queueSnap.data()||{};
        if(q.billingBasis==="NO_PROVIDER_DISPATCH")return {kind:"CANDIDATE_AUDIT_CHARGE_ALREADY_CORRECTED"};
        const noProvider=q.candidateAuditRevalidation?.kind==="CANDIDATE_AUDIT_REVALIDATION_V1"&&q.state==="FALLBACK"&&Number(q.generationCalls||0)===1&&Number(q.validationCalls||0)===0&&q.usageMetadata==null&&q.validationOutcome==null&&typeof q.reason==="string"&&q.reason.includes("CANDIDATE_AUDIT_REVALIDATION_");
        const charge=Number(q.chargedEur||0);if(!noProvider||!Number.isFinite(charge)||charge<0)return {kind:"CANDIDATE_AUDIT_CHARGE_CORRECTION_BLOCKED"};
        tx.update(queueRef,{chargedEur:0,observedEur:null,billingBasis:"NO_PROVIDER_DISPATCH",audit:audit(q,"CORRECTED_CANDIDATE_AUDIT_NO_PROVIDER_CHARGE")});
        tx.set(budgets.doc(budgetId),{committedEstimatedEur:Math.max(0,Number(budgetSnap.data()?.committedEstimatedEur||0)-charge),updatedAtMs:now()},{merge:true});return {kind:"CANDIDATE_AUDIT_CHARGE_CORRECTED",charge};
      });
    },

    async approve({queueId, leaseToken, itemPatch, usageMetadata = null, observedEur = null, validationDiagnostics = null, validationOutcome = null, validationObservation = null}) {
      return db.runTransaction(async tx => {
        const queueRef = queues.doc(queueId), queueSnap = await tx.get(queueRef);
        if (!queueSnap.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = queueSnap.data();
        if (queue.state === "APPROVED") return {kind: "APPROVE_IDEMPOTENT"};
        if (queue.state !== "DISPATCH_INTENT_RECORDED" || queue.dispatchPhase !== "VALIDATION" || queue.leaseToken !== leaseToken) return {kind: "APPROVE_BLOCKED", state: queue.state};
        const itemRef = db.collection("users").doc(queue.uid).collection("wardrobe").doc(queue.itemId);
        const [operationSnap, budgetSnap, itemSnap] = await Promise.all([tx.get(operations), tx.get(budgets.doc(queue.budgetId || "current")), tx.get(itemRef)]);
        if (!itemSnap.exists || itemSnap.data().storagePath !== queue.sourceStoragePath) return {kind: "APPROVE_SOURCE_CHANGED"};
        if(queue.inputContract==="confirmed-catalog-v2" && (operationSnap.data()?.killSwitch===true ||
          operationSnap.data()?.enabled!==true || operationSnap.data()?.providerReady!==true ||
          itemPatch.catalogPhoto?.cutoutVersion!=="contrast-v2"))return {kind:"APPROVE_DIRECT_CUTOUT_BLOCKED"};
        if (queue.freshRegeneration?.kind === "FRESH_REGENERATION_V1") {
          const fresh = queue.freshRegeneration;
          const itemFence = catalogFence(itemSnap.data());
          if (itemFence.revision !== Number(fresh.priorCatalogPhotoRevision) || itemFence.token !== fresh.priorCatalogPhotoRevisionToken || catalogPhotoDigest(itemSnap.data().catalogPhoto || null) !== fresh.priorCatalogPhotoDigest) {
            return {kind:"FRESH_REGENERATION_PUBLISH_STALE"};
          }
        }
        // A direct Repair of a currently published candidate must not replace
        // a catalog photo that changed after the audit fenced it.  This is a
        // Firestore CAS fence; source identity is separately frozen by the
        // source evidence checked before dispatch.
        if (queue.candidateAuditRepairResume?.kind === "CANDIDATE_AUDIT_REPAIR_RESUME_V1") {
          const resume=queue.candidateAuditRepairResume, itemFence=catalogFence(itemSnap.data()), currentPhoto=itemSnap.data().catalogPhoto||{};
          if (itemFence.revision!==Number(resume.catalogPhotoRevision)||itemFence.token!==resume.catalogPhotoRevisionToken||itemSnap.data().publishedByQueueId!==resume.publishedByQueueId||currentPhoto.candidateStoragePath!==queue.bestCandidateHistory?.[0]?.candidate?.storagePath||currentPhoto.candidateSha256!==queue.bestCandidateHistory?.[0]?.candidate?.sha256) return {kind:"CANDIDATE_AUDIT_REPAIR_PUBLISH_STALE"};
        }
        // An internal reservation is a conservative control-plane estimate,
        // not provider billing.  Keep the two facts separate so historical
        // and future reporting never presents an estimate as observed cost.
        const hasObservedCharge = Number.isFinite(observedEur);
        const charge = hasObservedCharge ? observedEur : Number(queue.estimatedEur || 0);
        const fence = nextCatalogFence(itemSnap.data(), queueId);
        tx.set(itemRef, {...itemPatch, ...fence}, {merge: true});
        tx.update(queueRef, {state: "APPROVED", leaseToken: null, leaseExpiresAtMs: null, usageMetadata, validationDiagnostics, validationOutcome, validationObservation, ...(queue.freshRegeneration ? {freshRegeneration:{...queue.freshRegeneration,publishedCatalogPhotoRevision:fence.catalogPhotoRevision,publishedCatalogPhotoRevisionToken:fence.catalogPhotoRevisionToken,publishedByQueueId:queueId}} : {}), attempts:[...(queue.attempts||[]),{attempt:Number(queue.validationCalls||0),phase:"VALIDATION_APPROVED",validationOutcome,validationObservation,usageMetadata}], observedEur: hasObservedCharge ? observedEur : null, chargedEur: charge, billingBasis: hasObservedCharge ? "OBSERVED" : "ESTIMATED", finalizedAtMs: now(), audit: audit(queue, "FINALIZED_APPROVED")});
        releaseReservation(tx, operationSnap, budgetSnap, queue);
        tx.set(budgets.doc(queue.budgetId || "current"), {committedEstimatedEur: Number(budgetSnap.data()?.committedEstimatedEur || 0) + charge, updatedAtMs: now()}, {merge: true});
        return {kind: "APPROVED"};
      });
    },

    // Best-effort publication is deliberately separate from approve(): its
    // catalogPhoto preserves the non-PASS Carbon verdict and is auditable as
    // BEST_EFFORT_APPROVED rather than being relabelled APPROVED.
    async approveBestEffort({queueId, leaseToken, itemPatch, usageMetadata = null, validationDiagnostics = null, validationOutcome = null, validationObservation = null, selectedCandidate = null}) {
      return db.runTransaction(async tx => {
        const queueRef=queues.doc(queueId), queueSnap=await tx.get(queueRef);
        if(!queueSnap.exists)return {kind:"QUEUE_NOT_FOUND"};
        const queue=queueSnap.data();
        if(queue.state==="BEST_EFFORT_APPROVED")return {kind:"APPROVE_IDEMPOTENT"};
        if(queue.state!=="DISPATCH_INTENT_RECORDED"||queue.dispatchPhase!=="VALIDATION"||queue.leaseToken!==leaseToken||queue.bestEffortEnabled!==true)return {kind:"BEST_EFFORT_APPROVE_BLOCKED",state:queue.state};
        const itemRef=db.collection("users").doc(queue.uid).collection("wardrobe").doc(queue.itemId);
        const [operationSnap,budgetSnap,itemSnap]=await Promise.all([tx.get(operations),tx.get(budgets.doc(queue.budgetId||"current")),tx.get(itemRef)]);
        if(!itemSnap.exists||itemSnap.data().storagePath!==queue.sourceStoragePath)return {kind:"BEST_EFFORT_APPROVE_SOURCE_CHANGED"};
        if(queue.freshRegeneration?.kind==="FRESH_REGENERATION_V1") {
          const fresh=queue.freshRegeneration,itemFence=catalogFence(itemSnap.data());
          if(itemFence.revision!==Number(fresh.priorCatalogPhotoRevision)||itemFence.token!==fresh.priorCatalogPhotoRevisionToken||catalogPhotoDigest(itemSnap.data().catalogPhoto||null)!==fresh.priorCatalogPhotoDigest)return {kind:"FRESH_REGENERATION_PUBLISH_STALE"};
        }
        const charge=Number(queue.estimatedEur||0), fence=nextCatalogFence(itemSnap.data(),queueId);
        tx.set(itemRef,{...itemPatch,...fence},{merge:true});
        tx.update(queueRef,{state:"BEST_EFFORT_APPROVED",leaseToken:null,leaseExpiresAtMs:null,usageMetadata:firestoreValue(usageMetadata),validationDiagnostics:firestoreValue(validationDiagnostics),validationOutcome:firestoreValue(validationOutcome),validationObservation:firestoreValue(validationObservation),bestEffortSelection:{selectedCandidate:firestoreValue(selectedCandidate),atMs:now()},attempts:[...(queue.attempts||[]),{attempt:Number(queue.validationCalls||0),phase:"VALIDATION_BEST_EFFORT_APPROVED",validationOutcome:firestoreValue(validationOutcome),validationObservation:firestoreValue(validationObservation)}],observedEur:null,chargedEur:charge,billingBasis:"ESTIMATED",finalizedAtMs:now(),audit:audit(queue,"FINALIZED_BEST_EFFORT_APPROVED")});
        releaseReservation(tx,operationSnap,budgetSnap,queue);
        tx.set(budgets.doc(queue.budgetId||"current"),{committedEstimatedEur:Number(budgetSnap.data()?.committedEstimatedEur||0)+charge,updatedAtMs:now()},{merge:true});
        return {kind:"BEST_EFFORT_APPROVED"};
      });
    },

    // No automatic rollback is ever permitted.  The caller must name the
    // exact fresh queue/revision it wants to undo; a later publication (even
    // one with identical content) makes this fail closed.
    async rollbackFreshRegeneration({queueId, uid, itemId, restoreCatalogPhoto}) {
      return db.runTransaction(async tx => {
        const queueRef=queues.doc(queueId), itemRef=db.collection("users").doc(uid).collection("wardrobe").doc(itemId);
        const [queueSnap,itemSnap]=await Promise.all([tx.get(queueRef),tx.get(itemRef)]);
        if(!queueSnap.exists||!itemSnap.exists)return {kind:"FRESH_ROLLBACK_NOT_FOUND"};
        const q=queueSnap.data(), item=itemSnap.data(), fresh=q.freshRegeneration;
        if(q.state!=="APPROVED"||fresh?.kind!=="FRESH_REGENERATION_V1"||q.uid!==uid||q.itemId!==itemId)return {kind:"FRESH_ROLLBACK_NOT_ELIGIBLE"};
        const fence=catalogFence(item);
        if(item.publishedByQueueId!==queueId||fence.revision!==Number(fresh.publishedCatalogPhotoRevision)||fence.token!==fresh.publishedCatalogPhotoRevisionToken)return {kind:"FRESH_ROLLBACK_STALE"};
        const next=nextCatalogFence(item,`rollback:${queueId}`);
        tx.set(itemRef,{catalogPhoto:restoreCatalogPhoto||fresh.priorCatalogPhoto||null,...next},{merge:true});
        tx.update(queueRef,{freshRegeneration:{...fresh,rollbackAtMs:now(),rollbackCatalogPhotoRevision:next.catalogPhotoRevision,rollbackCatalogPhotoRevisionToken:next.catalogPhotoRevisionToken},audit:audit(q,"FRESH_REGENERATION_ROLLED_BACK")});
        return {kind:"FRESH_ROLLBACK_APPLIED",revision:next.catalogPhotoRevision};
      });
    },

    async reconcileExpiredLease({queueId, budgetId = "current"}) {
      return db.runTransaction(async tx => {
        const queueRef = queues.doc(queueId);
        const [queueSnap, operationSnap, budgetSnap] = await Promise.all([tx.get(queueRef), tx.get(operations), tx.get(budgets.doc(budgetId))]);
        if (!queueSnap.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = queueSnap.data();
        if (!ACTIVE.has(queue.state) || Number(queue.leaseExpiresAtMs || 0) > now()) return {kind: "LEASE_NOT_EXPIRED", state: queue.state};
        if (queue.state === "CLAIMED_NOT_DISPATCHED") {
          tx.update(queueRef, {state: "PENDING", leaseToken: null, leaseExpiresAtMs: null, audit: audit(queue, "LEASE_EXPIRED_BEFORE_DISPATCH")});
          releaseReservation(tx, operationSnap, budgetSnap, queue);
          return {kind: "EXPIRED_RELEASED_BEFORE_DISPATCH"};
        }
        const charge = Number(queue.estimatedEur || 0);
        tx.update(queueRef, {state: "AMBIGUOUS", leaseToken: null, leaseExpiresAtMs: null, finalizedAtMs: now(), reason: `LEASE_EXPIRED_AFTER_${queue.dispatchPhase || "DISPATCH"}`, audit: audit(queue, "LEASE_EXPIRED_AFTER_DISPATCH")});
        releaseReservation(tx, operationSnap, budgetSnap, queue);
        tx.set(budgets.doc(queue.budgetId || budgetId), {committedEstimatedEur: Number(budgetSnap.data()?.committedEstimatedEur || 0) + charge, updatedAtMs: now()}, {merge: true});
        return {kind: "EXPIRED_AMBIGUOUS"};
      });
    },

    async listExpired({limit = 100}) {
      const [claimed, dispatched] = await Promise.all([
        queues.where("state", "==", "CLAIMED_NOT_DISPATCHED").limit(limit).get(),
        queues.where("state", "==", "DISPATCH_INTENT_RECORDED").limit(limit).get(),
      ]);
      return [...claimed.docs, ...dispatched.docs].map(doc => doc.data()).filter(queue => Number(queue.leaseExpiresAtMs || 0) <= now());
    },

    async pause() {
      return db.runTransaction(async tx => {
        const snapshot = await tx.get(operations);
        tx.set(operations, {...(snapshot.exists ? snapshot.data() : {}), enabled: false, killSwitch: true, updatedAtMs: now()}, {merge: true});
        return {kind: "PAUSED"};
      });
    },
    async resume() {
      return db.runTransaction(async tx => {
        const snapshot = await tx.get(operations);
        tx.set(operations, {...(snapshot.exists ? snapshot.data() : {}), enabled: true, killSwitch: false, updatedAtMs: now()}, {merge: true});
        return {kind: "RESUMED"};
      });
    },
  };
}

module.exports = {createFirestoreCatalogPhotoQueueStore, ACTIVE, DISPATCH_PHASES, catalogFence, catalogPhotoDigest};
