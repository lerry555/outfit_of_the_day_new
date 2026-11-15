"use strict";

const crypto = require("crypto");
const {eligibleForQueue, recoveryQueueId, fallbackRetryQueueId, budgetDecision, concurrencyDecision, TERMINAL} = require("./catalog_photo_queue_v1");
const {normaliseWardrobeTypeSnapshot} = require("./wardrobe_type_context_v1");

const ACTIVE = new Set(["CLAIMED_NOT_DISPATCHED", "DISPATCH_INTENT_RECORDED"]);
const DISPATCH_PHASES = new Set(["GENERATION", "VALIDATION"]);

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

    async enqueue({item, sourceSha256, sourceGeneration = null, analysisConstraints = null, wardrobeTypeSnapshot = null, manifestRequirement = {}, providerConfig = {}}) {
      const eligible = eligibleForQueue({item, sourceSha256});
      if (!eligible.ok) return {kind: eligible.code};
      return db.runTransaction(async tx => {
        const ref = queues.doc(eligible.queueId);
        if ((await tx.get(ref)).exists) return {kind: "QUEUE_ALREADY_EXISTS", queueId: eligible.queueId};
        tx.create(ref, {
          queueId: eligible.queueId, uid: item.uid, itemId: item.id,
          sourceStoragePath: item.storagePath, sourceSha256,
          // New ingress may retain the immutable Storage generation.  Legacy
          // records intentionally remain readable without inventing one.
          ...(sourceGeneration ? {sourceGeneration: String(sourceGeneration)} : {}), ...(analysisConstraints ? {analysisConstraints} : {}), ...(normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot) ? {wardrobeTypeSnapshot: normaliseWardrobeTypeSnapshot(wardrobeTypeSnapshot)} : {}), manifestRequirement,
          generationModel: providerConfig.generationModel || null,
          validationModel: providerConfig.validationModel || null,
          imageSize: providerConfig.imageSize || null,
          generationThinkingLevel: providerConfig.generationThinkingLevel || null,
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

    // Normal Storage/Firestore ingress never calls this. It creates a new
    // identity only after the original record proves no provider HTTP request
    // could have occurred, so ambiguous or billed attempts remain terminal.
    async enqueueNoProviderDispatchRecovery({item, sourceSha256, recoveryRolloutId, manifestRequirement = {}, providerConfig = {}}) {
      const eligible = eligibleForQueue({item, sourceSha256});
      if (!eligible.ok) return {kind: eligible.code};
      let recoveryId;
      try {
        recoveryId = recoveryQueueId({uid: item.uid, itemId: item.id, sourceStoragePath: item.storagePath, sourceSha256, recoveryRolloutId});
      } catch (error) {
        return {kind: error.message};
      }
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
          sourceStoragePath: item.storagePath, sourceSha256, manifestRequirement,
          generationModel: providerConfig.generationModel || null,
          validationModel: providerConfig.validationModel || null,
          imageSize: providerConfig.imageSize || null,
          generationThinkingLevel: providerConfig.generationThinkingLevel || null,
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
    async enqueueExplicitCarbonFallbackRetry({item, sourceSha256, originalQueueId, retryRolloutId, sourceGenerationEvidence, analysisConstraints = null, manifestRequirement = {}, providerConfig = {}}) {
      const eligible = eligibleForQueue({item, sourceSha256});
      if (!eligible.ok) return {kind: eligible.code};
      let retryId;
      try { retryId = fallbackRetryQueueId({uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,retryRolloutId}); }
      catch (error) { return {kind:error.message}; }
      if (originalQueueId !== eligible.queueId) return {kind:"FALLBACK_RETRY_ORIGINAL_ID_MISMATCH"};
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
        const explicitlyCarbonRejected=original.state === "FALLBACK" && original.reason === "VALIDATION_NOT_ACCEPT_PASS" &&
          Number(original.generationCalls||0) === 1 && Number(original.validationCalls||0) === 1 &&
          original.uid === item.uid && original.itemId === item.id &&
          original.sourceSha256 === sourceSha256 && original.sourceStoragePath === item.storagePath;
        if (!explicitlyCarbonRejected) return {kind:"FALLBACK_RETRY_ORIGINAL_NOT_ELIGIBLE"};
        tx.create(retryRef,{queueId:retryId,uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256,
          sourceGeneration:evidence.currentGeneration,
          sourceGenerationEvidence:{historicalGenerationStatus:"HISTORICAL_GENERATION_NOT_RECORDED",currentGeneration:evidence.currentGeneration,currentSourceSha256:sourceSha256,verifiedAtMs:evidence.verifiedAtMs}, ...(analysisConstraints ? {analysisConstraints} : {}),
          manifestRequirement,generationModel:providerConfig.generationModel||null,validationModel:providerConfig.validationModel||null,
          imageSize:providerConfig.imageSize||null,generationThinkingLevel:providerConfig.generationThinkingLevel||null,
          correlationId:retryId,promptVersion:providerConfig.promptVersion||"NOT_RECORDED",workerRevision:providerConfig.workerRevision||"NOT_RECORDED",diagnosticsVersion:"catalog-forensic-v1",
          explicitRetryOfQueueId:originalQueueId,retryRolloutId,state:"PENDING",generationCalls:0,validationCalls:0,enqueuedAtMs:now(),
          audit:[{event:"EXPLICIT_CARBON_FALLBACK_RETRY_ENQUEUED",atMs:now()}]});
        return {kind:"FALLBACK_RETRY_ENQUEUED",queueId:retryId};
      });
    },

    async claim({queueId, leaseToken = crypto.randomUUID(), estimateEur, budgetId = "current", leaseMs = 120000, fairCursorUid = null}) {
      return db.runTransaction(async tx => {
        const queueRef = queues.doc(queueId), budgetRef = budgets.doc(budgetId);
        const [queueSnap, operationSnap, budgetSnap] = await Promise.all([tx.get(queueRef), tx.get(operations), tx.get(budgetRef)]);
        if (!queueSnap.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = queueSnap.data();
        if (queue.state !== "PENDING") return {kind: "QUEUE_NOT_PENDING", state: queue.state};
        const operation = operationSnap.exists ? operationSnap.data() : {};
        const budget = budgetSnap.exists ? budgetSnap.data() : {};
        const budgetCheck = budgetDecision({operations: operation, budget, estimateEur});
        if (!budgetCheck.ok) return {kind: budgetCheck.code};
        const concurrency = concurrencyDecision({operations: operation});
        if (!concurrency.ok) return {kind: concurrency.code};
        tx.update(queueRef, {
          state: "CLAIMED_NOT_DISPATCHED", leaseToken, leaseExpiresAtMs: now() + leaseMs,
          estimatedEur: estimateEur, budgetId, audit: audit(queue, "CLAIMED"),
        });
        tx.set(operations, {activeLeases: concurrency.nextActiveLeases, ...(fairCursorUid ? {fairCursorUid} : {}), updatedAtMs: now()}, {merge: true});
        tx.set(budgetRef, {reservedEstimatedEur: Number(budget.reservedEstimatedEur || 0) + estimateEur, updatedAtMs: now()}, {merge: true});
        return {kind: "CLAIMED", leaseToken};
      });
    },

    async recordDispatchIntent({queueId, leaseToken, phase}) {
      if (!DISPATCH_PHASES.has(phase)) throw new Error("QUEUE_DISPATCH_PHASE_INVALID");
      return db.runTransaction(async tx => {
        const ref = queues.doc(queueId), snapshot = await tx.get(ref);
        if (!snapshot.exists) return {kind: "QUEUE_NOT_FOUND"};
        const queue = snapshot.data();
        const alreadyAttempted = phase === "GENERATION" ? queue.generationCalls : queue.validationCalls;
        const validPhase = phase === "GENERATION"
          ? Number(queue.generationCalls || 0) === 0
          : Number(queue.generationCalls || 0) === 1 && !!queue.candidate;
        if (queue.state !== "CLAIMED_NOT_DISPATCHED" || queue.leaseToken !== leaseToken || alreadyAttempted || !validPhase) return {kind: "DISPATCH_INTENT_BLOCKED", state: queue.state};
        tx.update(ref, {
          state: "DISPATCH_INTENT_RECORDED", dispatchPhase: phase, dispatchIntentAtMs: now(),
          ...(phase === "GENERATION" ? {generationCalls: 1, generationRequestId: crypto.randomUUID()} : {validationCalls: 1}),
          audit: audit(queue, `DISPATCH_INTENT_${phase}`),
        });
        return {kind: "DISPATCH_INTENT_RECORDED", phase};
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
        tx.update(ref, {
          state: "CLAIMED_NOT_DISPATCHED", candidate, generationUsageMetadata: usageMetadata,
          generationResponseDiagnostics: responseDiagnostics,
          dispatchPhase: null, audit: audit(queue, "GENERATION_RESULT_RECORDED"),
        });
        return {kind: "GENERATION_RESULT_RECORDED"};
      });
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
        const hasObservedCharge = Number.isFinite(observedEur);
        const charge = hasObservedCharge ? observedEur : Number(queue.estimatedEur || 0);
        tx.update(queueRef, {state, leaseToken: null, leaseExpiresAtMs: null, usageMetadata, responseDiagnostics, validationDiagnostics, validationOutcome, validationObservation,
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
        const charge = Number.isFinite(observedEur) ? observedEur : Number(queue.estimatedEur || 0);
        tx.set(itemRef, itemPatch, {merge: true});
        tx.update(queueRef, {state: "APPROVED", leaseToken: null, leaseExpiresAtMs: null, usageMetadata, validationDiagnostics, validationOutcome, validationObservation, observedEur: charge, finalizedAtMs: now(), audit: audit(queue, "FINALIZED_APPROVED")});
        releaseReservation(tx, operationSnap, budgetSnap, queue);
        tx.set(budgets.doc(queue.budgetId || "current"), {committedEstimatedEur: Number(budgetSnap.data()?.committedEstimatedEur || 0) + charge, updatedAtMs: now()}, {merge: true});
        return {kind: "APPROVED"};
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

module.exports = {createFirestoreCatalogPhotoQueueStore, ACTIVE, DISPATCH_PHASES};
