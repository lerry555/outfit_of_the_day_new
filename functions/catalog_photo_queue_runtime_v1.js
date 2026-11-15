"use strict";

const crypto = require("crypto");
const {sha256, catalogPhotoPatch, isPublishable} = require("./catalog_photo_runtime_v1");
const {decideDispatch, queueAllowedByScope} = require("./catalog_photo_live_readiness_v1");
const {PRESENTATION_PROFILES, presentationProfileForItem, catalogAnalysisConstraintsForItem} = require("./catalog_photo_generation_prompt_v1");
const {wardrobeTypeSnapshot} = require("./wardrobe_type_context_v1");

function isOriginalStoragePath(path) {
  return /^wardrobe\/([^/]+)\/[^/]+$/.test(String(path || ""));
}

function processingReady(item) {
  const processing = item?.processing || {};
  return processing.cutout === "done" && processing.product === "done";
}

function manifestRequirement(item) {
  const profile = presentationProfileForItem(item);
  const productStudio = profile !== PRESENTATION_PROFILES.GHOST_MANNEQUIN_GARMENT;
  return {
    requireGhostMannequin: !productStudio,
    requestedPresentationType: productStudio ? "PRODUCT_STUDIO" : "GHOST_MANNEQUIN",
    presentationProfile: profile,
  };
}

// This ingress performs only server-side identity and readiness work. It never
// touches Gemini; dispatch is owned exclusively by the scheduled worker.
function createCatalogPhotoQueueIssuer({queueStore, sourceReader, findWardrobeItem, findWardrobeType = async () => "unspecified", configProvider, logger = console}) {
  if (!queueStore || !sourceReader || !findWardrobeItem || !configProvider) throw new Error("CATALOG_QUEUE_ISSUER_DEPENDENCY_MISSING");
  async function enqueueWhenReady({uid, item, sourceStoragePath}) {
    const config = await configProvider();
    if (config?.queueEnabled !== true) return {kind: "QUEUE_ISSUER_OFF"};
    if (!config.generationModel || !config.validationModel || config.imageSize !== "1K") return {kind: "QUEUE_ISSUER_CONFIGURATION_INVALID"};
    if (!item?.id || item.uid && item.uid !== uid || item.storagePath !== sourceStoragePath || !isOriginalStoragePath(sourceStoragePath) || !sourceStoragePath.startsWith(`wardrobe/${uid}/`)) {
      return {kind: "QUEUE_ISSUER_IDENTITY_INVALID"};
    }
    if (!processingReady(item)) return {kind: "QUEUE_ISSUER_WAITING_FOR_PROCESSING"};
    let source;
    try {
      source = await sourceReader.read(sourceStoragePath);
    } catch (error) {
      logger.warn?.("catalogPhotoQueue source unavailable", {sourceStoragePath, message: error?.message || String(error)});
      return {kind: "QUEUE_ISSUER_SOURCE_UNAVAILABLE"};
    }
    const sourceSha256 = sha256(source.bytes);
    // Freeze voluntary user context at enqueue. A later profile change must not
    // alter an already-audited job or cause any new work by itself.
    const wardrobeType = await findWardrobeType({uid});
    return queueStore.enqueue({
      item: {...item, uid}, sourceSha256, sourceGeneration: source.generation || null, analysisConstraints: catalogAnalysisConstraintsForItem(item), wardrobeTypeSnapshot: wardrobeTypeSnapshot(wardrobeType), manifestRequirement: manifestRequirement(item),
      providerConfig: {
        generationModel: config.generationModel,
        validationModel: config.validationModel,
        imageSize: config.imageSize,
        generationThinkingLevel: config.generationThinkingLevel,
      },
    });
  }
  return {
    async onStorageFinalize(object) {
      const sourceStoragePath = String(object?.name || "");
      const match = /^wardrobe\/([^/]+)\/[^/]+$/.exec(sourceStoragePath);
      if (!match) return {kind: "QUEUE_ISSUER_IGNORED_NON_ORIGINAL"};
      const uid = match[1];
      const item = await findWardrobeItem({uid, sourceStoragePath});
      const result = item ? await enqueueWhenReady({uid, item, sourceStoragePath}) : {kind: "QUEUE_ISSUER_ITEM_NOT_FOUND"};
      logger.info?.("catalogPhotoQueue issuer", {kind: result.kind});
      return result;
    },
    async onWardrobeWrite(snapshot, context) {
      const item = snapshot?.data?.() || null;
      const uid = context?.params?.uid;
      if (!item || !uid) return {kind: "QUEUE_ISSUER_ITEM_NOT_FOUND"};
      return enqueueWhenReady({uid, item: {...item, id: context.params.itemId}, sourceStoragePath: String(item.storagePath || "")});
    },
  };
}

function fairOrder(items, cursorUid) {
  const groups = new Map();
  for (const item of items.sort((a, b) => Number(a.enqueuedAtMs || 0) - Number(b.enqueuedAtMs || 0))) {
    const group = groups.get(item.uid) || [];
    group.push(item);
    groups.set(item.uid, group);
  }
  const uids = [...groups.keys()].sort();
  if (!uids.length) return [];
  const start = cursorUid ? Math.max(0, uids.findIndex(uid => uid > cursorUid)) : 0;
  const rotated = [...uids.slice(start), ...uids.slice(0, start)];
  const result = [];
  while (result.length < items.length) {
    let added = false;
    for (const uid of rotated) {
      const next = groups.get(uid).shift();
      if (next) { result.push(next); added = true; }
    }
    if (!added) break;
  }
  return result;
}

function ambiguousTransportError(error) {
  return /(?:AMBIGUOUS|TIMEOUT|AbortError|network)/i.test(String(error?.message || error));
}

// These errors are raised before createNoRetryGeminiTransport can construct
// an HTTP request. Do not infer this from arbitrary provider error text.
function establishedPreDispatchError(error) {
  return /^(?:gemini_secret_unavailable|gemini_api_key_missing|CATALOG_AI_PROVIDER_NOT_RELEASED)$/.test(String(error?.message || error));
}

function usageOf(value) {
  return value?.usageMetadata || value?.usage || null;
}

function diagnosticsOf(value) {
  return value?.diagnostics || value?.responseDiagnostics || null;
}

function createCatalogPhotoQueueWorker({db, queueStore, sourceReader, candidateReader = sourceReader, candidateWriter, generator, validator, configProvider, estimateEur, logger = console, leaseMs = 120000, clock = () => Date.now()}) {
  for (const value of [db, queueStore, sourceReader, candidateWriter, generator, validator, configProvider]) if (!value) throw new Error("CATALOG_QUEUE_WORKER_DEPENDENCY_MISSING");
  if (!Number.isFinite(estimateEur) || estimateEur <= 0) throw new Error("CATALOG_QUEUE_ESTIMATE_INVALID");

  async function finalize(queue, leaseToken, state, details = {}) {
    return queueStore.finalize({queueId: queue.queueId, leaseToken, state, usageMetadata: details.usageMetadata || null, responseDiagnostics: details.responseDiagnostics || null, validationDiagnostics: details.validationDiagnostics || null, validationOutcome: details.validationOutcome || null, validationObservation: details.validationObservation || null, observedEur: details.observedEur, reason: details.reason || null});
  }

  // Provider calls can outlive the original claim TTL. Renewing preserves the
  // same fencing token and never modifies persisted dispatch intent/counters;
  // if ownership cannot be maintained, the result is terminal AMBIGUOUS rather
  // than a second attempt.
  async function withLeaseHeartbeat({queueId, leaseToken, phase, invoke}) {
    if (typeof queueStore.renewLease !== "function") return {ok: true, value: await invoke()};
    const initial = await queueStore.renewLease({queueId, leaseToken, leaseMs});
    if (initial.kind !== "LEASE_RENEWED") return {ok: false, reason: `LEASE_RENEWAL_${phase}_BLOCKED`};
    let renewalFailed = false;
    let renewing = false;
    const intervalMs = Math.max(1000, Math.floor(leaseMs / 3));
    const heartbeat = setInterval(async () => {
      if (renewing || renewalFailed) return;
      renewing = true;
      try {
        const renewed = await queueStore.renewLease({queueId, leaseToken, leaseMs});
        if (renewed.kind !== "LEASE_RENEWED") renewalFailed = true;
      } catch (_) {
        renewalFailed = true;
      } finally {
        renewing = false;
      }
    }, intervalMs);
    try {
      const value = await invoke();
      return renewalFailed ? {ok: false, reason: `LEASE_RENEWAL_${phase}_LOST`} : {ok: true, value};
    } finally {
      clearInterval(heartbeat);
    }
  }

  async function processClaim(queueId, leaseToken) {
    let queue = await queueStore.get(queueId);
    // A just-generated candidate is already in memory. Reuse it for this
    // invocation's validation instead of downloading the same object again.
    // After a crash this remains null and the persisted candidate is read
    // normally, preserving recovery semantics and lineage.
    let inMemoryCandidate = null;
    if (!queue || queue.leaseToken !== leaseToken) return {kind: "WORKER_LEASE_LOST"};
    try {
      const source = await sourceReader.read(queue.sourceStoragePath);
      if (queue.sourceGeneration && String(source.generation || "") !== String(queue.sourceGeneration)) {
        return finalize(queue, leaseToken, "REJECTED", {reason: "SOURCE_GENERATION_CHANGED"});
      }
      if (sha256(source.bytes) !== queue.sourceSha256) return finalize(queue, leaseToken, "REJECTED", {reason: "SOURCE_HASH_CHANGED"});

      if (Number(queue.generationCalls || 0) === 0) {
        const generationIntent = await queueStore.recordDispatchIntent({queueId, leaseToken, phase: "GENERATION"});
        if (generationIntent.kind !== "DISPATCH_INTENT_RECORDED") return generationIntent;
        let generated;
        try {
          const dispatched = await withLeaseHeartbeat({queueId, leaseToken, phase: "GENERATION", invoke: () => generator.generate({job: queue, source, maxCalls: 1, retry: false})});
          if (!dispatched.ok) return finalize(queue, leaseToken, "AMBIGUOUS", {reason: dispatched.reason});
          generated = dispatched.value;
        } catch (error) {
          if (establishedPreDispatchError(error)) {
            return queueStore.finalizePreDispatchFailure({queueId, leaseToken, reason: error.message});
          }
          return finalize(queue, leaseToken, ambiguousTransportError(error) ? "AMBIGUOUS" : "FALLBACK", {reason: error.message, responseDiagnostics: diagnosticsOf(error)});
        }
        if (!generated?.bytes || !Buffer.isBuffer(generated.bytes) || !generated.bytes.length) return finalize(queue, leaseToken, "FALLBACK", {reason: "GENERATION_OUTPUT_INVALID", usageMetadata: usageOf(generated), responseDiagnostics: diagnosticsOf(generated)});
        let candidate;
        try {
          candidate = await candidateWriter.write({job: queue, bytes: generated.bytes, contentType: generated.contentType || "image/jpeg"});
        } catch (error) {
          return finalize(queue, leaseToken, "AMBIGUOUS", {reason: `CANDIDATE_PERSISTENCE:${error.message}`, usageMetadata: usageOf(generated), responseDiagnostics: diagnosticsOf(generated)});
        }
        candidate = {...candidate, sha256: sha256(generated.bytes), contentType: generated.contentType || "image/jpeg"};
        inMemoryCandidate = generated.bytes;
        const candidateRecord = candidate;
        const recorded = await queueStore.recordGenerationResult({queueId, leaseToken, candidate: candidateRecord, usageMetadata: usageOf(generated), responseDiagnostics: diagnosticsOf(generated)});
        if (recorded.kind !== "GENERATION_RESULT_RECORDED") return recorded;
        queue = await queueStore.get(queueId);
      }

      if (Number(queue.validationCalls || 0) !== 0 || !queue.candidate) return {kind: "WORKER_VALIDATION_NOT_ELIGIBLE"};
      const validationIntent = await queueStore.recordDispatchIntent({queueId, leaseToken, phase: "VALIDATION"});
      if (validationIntent.kind !== "DISPATCH_INTENT_RECORDED") return validationIntent;
      let validation;
      try {
        const candidateBytes = inMemoryCandidate ? {bytes: inMemoryCandidate, contentType: queue.candidate.contentType} : await candidateReader.read(queue.candidate.storagePath);
        const dispatched = await withLeaseHeartbeat({queueId, leaseToken, phase: "VALIDATION", invoke: () => validator.validate({job: queue, source, candidate: {...queue.candidate, bytes: candidateBytes.bytes, contentType: candidateBytes.contentType || queue.candidate.contentType || "image/jpeg"}, maxCalls: 1, retry: false})});
        if (!dispatched.ok) return finalize(queue, leaseToken, "AMBIGUOUS", {reason: dispatched.reason});
        validation = dispatched.value;
      } catch (error) {
        return finalize(queue, leaseToken, ambiguousTransportError(error) ? "AMBIGUOUS" : "FALLBACK", {reason: error.message, responseDiagnostics: diagnosticsOf(error), validationDiagnostics: diagnosticsOf(error)});
      }
      const combinedUsage = {generation: queue.generationUsageMetadata || null, validation: usageOf(validation)};
      if (!isPublishable(validation)) return finalize(queue, leaseToken, "FALLBACK", {reason: "VALIDATION_NOT_ACCEPT_PASS", usageMetadata: combinedUsage, responseDiagnostics: diagnosticsOf(validation), validationDiagnostics: diagnosticsOf(validation), validationOutcome: validation.validationOutcome || null, validationObservation: validation.validationObservation || null});
      const patch = catalogPhotoPatch({job: queue, candidate: queue.candidate, validation, downloadUrl: queue.candidate.downloadUrl});
      return queueStore.approve({queueId, leaseToken, itemPatch: patch, usageMetadata: combinedUsage, validationDiagnostics: diagnosticsOf(validation), validationOutcome: validation.validationOutcome || null, validationObservation: validation.validationObservation || null});
    } catch (error) {
      // Any unknown exception after a claim is fail-safe. If no dispatch intent
      // exists release is intentionally not automatic; lease reconciliation
      // decides PENDING vs AMBIGUOUS using persisted state.
      logger.error?.("catalogPhotoQueue worker failed", {queueId, message: error?.message || String(error)});
      return {kind: "WORKER_EXCEPTION", error: error?.message || String(error)};
    }
  }

  return {
    async runOnce({batchSize = 20} = {}) {
      const config = await configProvider();
      if (config?.queueEnabled !== true || config?.providerReady !== true) return {kind: "QUEUE_WORKER_OFF", processed: 0};
      const readiness = decideDispatch({activation: config.activation || {}, budget: config.budget || {}});
      if (!readiness.ok) return {kind: readiness.code, processed: 0};
      const expired = await queueStore.listExpired({limit: batchSize});
      await Promise.all(expired.map(queue => queueStore.reconcileExpiredLease({queueId: queue.queueId})));
      const [pendingSnap, operationsSnap] = await Promise.all([
        // Avoid a production composite-index dependency. Fair scheduling sorts
        // the PENDING records locally before it selects this bounded batch.
        db.collection("catalogPhotoQueue").where("state", "==", "PENDING").get(),
        db.collection("catalogPhotoOperations").doc("global").get(),
      ]);
      const ordered = fairOrder(pendingSnap.docs.map(doc => doc.data()), operationsSnap.data()?.fairCursorUid || null).slice(0, batchSize)
        .filter(queue => queueAllowedByScope({readiness, queueId: queue.queueId}));
      const claimed = [];
      for (const queue of ordered) {
        const claim = await queueStore.claim({queueId: queue.queueId, estimateEur, leaseMs, fairCursorUid: queue.uid});
        if (claim.kind === "CLAIMED") claimed.push({queueId: queue.queueId, leaseToken: claim.leaseToken});
        if (["QUEUE_CAPACITY_PAUSED", "QUEUE_GLOBAL_BUDGET_EXHAUSTED", "QUEUE_KILL_SWITCH", "QUEUE_OFF"].includes(claim.kind)) break;
      }
      const results = await Promise.all(claimed.map(claim => processClaim(claim.queueId, claim.leaseToken)));
      return {kind: "QUEUE_WORKER_COMPLETED", claimed: claimed.length, processed: results.length, results};
    },
    processClaim,
  };
}

module.exports = {isOriginalStoragePath, processingReady, manifestRequirement, establishedPreDispatchError, createCatalogPhotoQueueIssuer, fairOrder, createCatalogPhotoQueueWorker};
