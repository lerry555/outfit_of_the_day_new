"use strict";

const crypto = require("crypto");
const {sha256, catalogPhotoPatch, catalogBestEffortPatch, isPublishable} = require("./catalog_photo_runtime_v1");
const {decideDispatch, queueAllowedByScope} = require("./catalog_photo_live_readiness_v1");
const {PRESENTATION_PROFILES, isGhostPresentationProfile, presentationProfileForItem, catalogAnalysisConstraintsForItem} = require("./catalog_photo_generation_prompt_v1");
const {wardrobeTypeSnapshot, normaliseWardrobeTypeSnapshot, isValidWardrobeTypeSnapshot} = require("./wardrobe_type_context_v1");
const {repairPlan} = require("./catalog_photo_repair_v1");
const {contractForJob} = require("./catalog_photo_validation_contract_v1");
const {selectBestCandidate} = require("./catalog_photo_best_candidate_v1");
const {KIND: CANDIDATE_AUDIT_REPAIR_CONTINUATION_KIND, createContinuationRepair2PreDispatchFence, createContinuationAwaitingManualReview} = require("./catalog_photo_candidate_audit_repair_continuation_v1");

// Stored on Candidate Reuse jobs and checked before routing. A partial or
// stale worker must stop rather than fall through to a paid normal workflow.
const CANDIDATE_REUSE_RUNTIME_MARKER = "catalog-candidate-reuse-runtime-v1";
const CANDIDATE_AUDIT_REVALIDATION_RUNTIME_MARKER = "catalog-candidate-audit-revalidation-runtime-v1";
const CANDIDATE_AUDIT_REPAIR_RESUME_RUNTIME_MARKER = "catalog-candidate-audit-repair-resume-runtime-v1";
const CANDIDATE_AUDIT_REPAIR_CONTINUATION_RUNTIME_MARKER = "catalog-candidate-audit-repair-continuation-runtime-v1";

function isOriginalStoragePath(path) {
  return /^wardrobe\/([^/]+)\/[^/]+$/.test(String(path || ""));
}

function processingReady(item) {
  const processing = item?.processing || {};
  return processing.cutout === "done" && processing.product === "done";
}

function manifestRequirement(item) {
  const profile = presentationProfileForItem(item);
  if (!profile) return null;
  const productStudio = !isGhostPresentationProfile(profile);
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
    if (!config.generationModel || !config.validationModel || config.imageSize !== "1K" || !["carbon-v2.9", "carbon-v3.0", "carbon-v3.1", "carbon-v3.2"].includes(config.validationPolicyVersion || "carbon-v2.9")) return {kind: "QUEUE_ISSUER_CONFIGURATION_INVALID"};
    if (!item?.id || item.uid && item.uid !== uid || item.storagePath !== sourceStoragePath || !isOriginalStoragePath(sourceStoragePath) || !sourceStoragePath.startsWith(`wardrobe/${uid}/`)) {
      return {kind: "QUEUE_ISSUER_IDENTITY_INVALID"};
    }
    const direct = config.activation?.mode === "APP_UPLOADS";
    if (direct) {
      const ready=decideDispatch({activation:config.activation,budget:config.budget});
      if(!ready.ok || item.catalogUploadMode!=="confirmed-catalog-v2" ||
        item.catalogUploadConfirmed!==true || item.processing?.catalogAi!=="queued")
        return {kind:"QUEUE_ISSUER_WAITING_FOR_CONFIRMATION"};
    } else if (!processingReady(item)) return {kind: "QUEUE_ISSUER_WAITING_FOR_PROCESSING"};
    let source;
    try {
      source = await sourceReader.read(sourceStoragePath);
    } catch (error) {
      logger.warn?.("catalogPhotoQueue source unavailable", {sourceStoragePath, message: error?.message || String(error)});
      return {kind: "QUEUE_ISSUER_SOURCE_UNAVAILABLE"};
    }
    if(direct&&(!/^\d+$/.test(String(source.generation))||source.contentType!=="image/jpeg"||source.catalogUploadMode!=="confirmed-catalog-v2"||!Buffer.isBuffer(source.bytes)||source.bytes.length>8*1024*1024)) return {kind:"QUEUE_ISSUER_SOURCE_CONTRACT_INVALID"};
    const sourceSha256 = sha256(source.bytes);
    // Freeze voluntary user context at enqueue. A later profile change must not
    // alter an already-audited job or cause any new work by itself.
    const wardrobeType = await findWardrobeType({uid});
    const requirement = manifestRequirement(item);
    if (!requirement) return {kind: "QUEUE_ISSUER_PRESENTATION_PROFILE_UNRESOLVED"};
    return queueStore.enqueue({
      item: {...item, uid}, sourceSha256, sourceGeneration: source.generation || null, analysisConstraints: catalogAnalysisConstraintsForItem(item), wardrobeTypeSnapshot: wardrobeTypeSnapshot(wardrobeType), manifestRequirement: requirement,
      providerConfig: {
        ...(direct&&{inputContract:"confirmed-catalog-v2",appUploadRolloutId:config.activation.rolloutId}),
        generationModel: config.generationModel,
        validationModel: config.validationModel,
        validationPolicyVersion: config.validationPolicyVersion || "carbon-v2.9",
        imageSize: config.imageSize,
        generationThinkingLevel: config.generationThinkingLevel,
        repairEnabled: config.repairEnabled === true,
        maxRepairAttempts: config.repairEnabled === true ? (Number.isInteger(config.maxRepairAttempts) ? config.maxRepairAttempts : 1) : 0,
        bestEffortEnabled: config.bestEffortEnabled === true,
        promptAuditEnabled: config?.activation?.promptAuditEnabled === true,
        promptAuditAllowedQueueIds: config?.activation?.promptAuditAllowedQueueIds,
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

// Reservation follows the immutable job kind, never a mutable caller hint.
// Audit-only candidate revalidation makes one Carbon call and must not reserve
// the cost envelope of a generation-plus-validation workflow.
function reservationEstimateForQueue(queue, {estimateEur, repairEstimateEur, candidateAuditEstimateEur}) {
  if (queue?.candidateAuditRevalidation?.kind === "CANDIDATE_AUDIT_REVALIDATION_V1") return candidateAuditEstimateEur;
  // A Repair-2 continuation is already at its immutable parent Repair-1
  // baseline.  It can make exactly one image repair and one validation, so it
  // must reserve one generation-plus-validation envelope, not the ordinary
  // workflow's initial-generation plus all repairs envelope.
  if (queue?.candidateAuditRepairContinuation?.kind === "CANDIDATE_AUDIT_REPAIR_CONTINUATION_V1") return estimateEur;
  return queue?.repairEnabled === true ? repairEstimateEur : estimateEur;
}

// These errors are raised before createNoRetryGeminiTransport can construct
// an HTTP request. Do not infer this from arbitrary provider error text.
function establishedPreDispatchError(error) {
  return /^(?:gemini_secret_unavailable|gemini_api_key_missing|V32_API_KEY_MISSING|CATALOG_AI_PROVIDER_NOT_RELEASED)$/.test(String(error?.message || error));
}

function usageOf(value) {
  return value?.usageMetadata || value?.usage || null;
}

function diagnosticsOf(value) {
  return value?.diagnostics || value?.responseDiagnostics || value?.v32Diagnostics || null;
}

// Provider settings are part of the immutable, billed queue contract. Do not
// substitute a missing value at dispatch time: Gemini rejects null
// generation_config.thinking_level, and a substitution would break auditability.
function validPersistedProviderConfig(queue) {
  const policyVersion = queue?.validationPolicyVersion == null || queue.validationPolicyVersion === "" ? "carbon-v2.9" : queue.validationPolicyVersion;
  const repairCount = queue?.repairEnabled === true ? (queue.maxRepairAttempts == null ? 1 : Number(queue.maxRepairAttempts)) : 0;
  return typeof queue?.generationModel === "string" && queue.generationModel &&
    typeof queue?.validationModel === "string" && queue.validationModel &&
    ["carbon-v2.9", "carbon-v3.0", "carbon-v3.1", "carbon-v3.2"].includes(policyVersion) &&
    queue.imageSize === "1K" && Number.isInteger(repairCount) && repairCount >= 0 && repairCount <= 3 &&
    ["minimal", "medium", "high"].includes(queue.generationThinkingLevel);
}

function maxRepairAttempts(queue) {
  // Old immutable jobs retain their stored ceiling. New V3.2 jobs may opt in
  // to a bounded three-repair contract; no job can exceed it.
  if (queue?.repairEnabled !== true) return 0;
  const configured = queue.maxRepairAttempts == null ? 1 : Number(queue.maxRepairAttempts);
  return Number.isInteger(configured) && configured >= 0 && configured <= 3 ? configured : 0;
}

function createCatalogPhotoQueueWorker({db, queueStore, sourceReader, candidateReader = sourceReader, candidateWriter, generator, validator, configProvider, finalCatalogCutout, requireFinalCatalogCutout = false, estimateEur, repairEstimateEur = estimateEur, candidateAuditEstimateEur = estimateEur, logger = console, leaseMs = 120000, clock = () => Date.now()}) {
  for (const value of [db, queueStore, sourceReader, candidateWriter, generator, validator, configProvider]) if (!value) throw new Error("CATALOG_QUEUE_WORKER_DEPENDENCY_MISSING");
  if (!Number.isFinite(estimateEur) || estimateEur <= 0) throw new Error("CATALOG_QUEUE_ESTIMATE_INVALID");
  const continuationFence=createContinuationRepair2PreDispatchFence({db,now:clock});
  const continuationAwaitManualReview=createContinuationAwaitingManualReview({db,now:clock});

  async function outputCandidate(queue, leaseToken, candidate, bytes) {
    if (!requireFinalCatalogCutout) return candidate;
    if (typeof finalCatalogCutout !== "function") return null;
    const canPersist = async () => {
      const current = await queueStore.get(queue.queueId);
      return current?.leaseToken === leaseToken && current.sourceStoragePath === queue.sourceStoragePath;
    };
    if (!await canPersist()) return null;
    const result = await withLeaseHeartbeat({queueId:queue.queueId,leaseToken,phase:"CUTOUT",invoke:()=>
      finalCatalogCutout({job:queue,candidate,bytes,sourceReader,canPersist})});
    return result.ok && result.value?.verdict === "PASS" && result.value.candidate?.cutoutVersion
      ? result.value.candidate : null;
  }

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
      // Fail before dispatch intent and provider I/O for malformed persisted
      // records. This consumes no additional paid attempt.
      if (!validPersistedProviderConfig(queue)) {
        return finalize(queue, leaseToken, "FALLBACK", {reason: "QUEUE_PROVIDER_CONFIG_INVALID"});
      }
      const source = await sourceReader.read(queue.sourceStoragePath);
      if (queue.sourceGeneration && String(source.generation || "") !== String(queue.sourceGeneration)) {
        return finalize(queue, leaseToken, "REJECTED", {reason: "SOURCE_GENERATION_CHANGED"});
      }
      if (sha256(source.bytes) !== queue.sourceSha256) return finalize(queue, leaseToken, "REJECTED", {reason: "SOURCE_HASH_CHANGED"});

      // Candidate reuse is a server-authorized continuation, never a normal
      // ingress shortcut. Re-read and hash the persisted candidate immediately
      // before its policy replay to close the Storage TOCTOU window. The
      // original model observation remains immutable; only the current policy
      // evaluation is new and receives its own audit event.
      if (queue.candidateReuse?.kind === "CANDIDATE_REUSE_RESUME_V1" && queue.candidateReuse?.runtimeMarker !== CANDIDATE_REUSE_RUNTIME_MARKER) {
        return finalize(queue, leaseToken, "FALLBACK", {reason:"CANDIDATE_REUSE_RUNTIME_UNAVAILABLE"});
      }
      if (queue.candidateReuse?.kind === "CANDIDATE_REUSE_RESUME_V1" && queue.candidateReuseEnabled !== true) {
        return finalize(queue, leaseToken, "FALLBACK", {reason:"CANDIDATE_REUSE_DISABLED"});
      }
      if (queue.candidateReuse?.kind === "CANDIDATE_REUSE_RESUME_V1" && queue.candidateReuse.policyReplayRecorded !== true) {
        let reused;
        try { reused = await candidateReader.read(queue.candidate?.storagePath); }
        catch (error) { return finalize(queue, leaseToken, "REJECTED", {reason:"CANDIDATE_REUSE_CANDIDATE_UNAVAILABLE", responseDiagnostics:diagnosticsOf(error)}); }
        if (String(reused?.generation || "") !== String(queue.candidateReuse.candidateGeneration || "") || sha256(reused?.bytes || Buffer.alloc(0)) !== queue.candidate?.sha256) {
          return finalize(queue, leaseToken, "REJECTED", {reason:"CANDIDATE_REUSE_CANDIDATE_CHANGED"});
        }
        let replay;
        try { replay = contractForJob(queue).evaluate(queue.candidateReuse.observation, queue.manifestRequirement || {}); }
        catch (error) { return finalize(queue, leaseToken, "FALLBACK", {reason:"CANDIDATE_REUSE_OBSERVATION_INCOMPATIBLE"}); }
        const recorded=await queueStore.recordCandidateReusePolicyReplay({queueId,leaseToken,validationOutcome:replay,validationObservation:queue.candidateReuse.observation});
        if(recorded.kind!=="CANDIDATE_REUSE_POLICY_REPLAY_RECORDED")return recorded;
        queue=await queueStore.get(queueId);
        if(isPublishable(replay)) {
          if(queue.publishDisabled===true)return finalize(queue,leaseToken,"APPROVED",{reason:"CANDIDATE_REUSE_PASS_NOT_PUBLISHED",observedEur:0,validationOutcome:replay,validationObservation:queue.candidateReuse.observation});
          if(requireFinalCatalogCutout)return finalize(queue,leaseToken,"FALLBACK",{reason:"CANDIDATE_REUSE_REQUIRES_CUTOUT",observedEur:0});
          let patch;
          try { patch=catalogPhotoPatch({job:queue,candidate:queue.candidate,validation:replay,downloadUrl:queue.candidate.downloadUrl}); }
          catch (_) { return finalize(queue,leaseToken,"FALLBACK",{reason:"CANDIDATE_REUSE_PUBLICATION_PATCH_INVALID",observedEur:0,validationOutcome:replay,validationObservation:queue.candidateReuse.observation}); }
          const approved=await queueStore.approveCandidateReuse({queueId,leaseToken,itemPatch:patch,validationOutcome:replay,validationObservation:queue.candidateReuse.observation});
          return approved.kind === "APPROVED" || approved.kind === "APPROVE_IDEMPOTENT" ? approved : finalize(queue,leaseToken,"FALLBACK",{reason:"CANDIDATE_REUSE_PUBLICATION_BLOCKED",observedEur:0,validationOutcome:replay,validationObservation:queue.candidateReuse.observation});
        }
        const repairsAllowed=maxRepairAttempts(queue), plan=replay.practicalRecognizabilityVerdict!=="REVIEW"&&queue.repairEnabled===true&&repairsAllowed>0
          ?repairPlan(queue.candidateReuse.observation,{priorPlans:[],attempt:1,requirement:queue.manifestRequirement||null}):null;
        if(plan) {
          const prepared=await queueStore.prepareRepair({queueId,leaseToken,repairPlan:plan,maxRepairAttempts:repairsAllowed,validationOutcome:replay,validationObservation:queue.candidateReuse.observation,validationDiagnostics:null,usageMetadata:null});
          if(prepared.kind==="REPAIR_PREPARED")return processClaim(queueId,leaseToken);
          return prepared;
        }
        return finalize(queue,leaseToken,"FALLBACK",{reason:replay.practicalRecognizabilityVerdict==="REVIEW"?"CANDIDATE_REUSE_REVIEW_NO_AUTOREPAIR":"CANDIDATE_REUSE_NOT_REPAIRABLE",observedEur:0,validationOutcome:replay,validationObservation:queue.candidateReuse.observation});
      }

      // An ambiguous validation has no trustworthy observation to replay. A
      // recovery job is separately authorised and is restricted to its
      // persisted candidate; it cannot initiate a replacement generation.
      if (queue.candidateValidationRecovery?.kind === "CANDIDATE_VALIDATION_RECOVERY_V1") {
        if (queue.candidateValidationRecovery.runtimeMarker !== "catalog-candidate-validation-recovery-runtime-v1" || queue.candidateValidationRecoveryEnabled !== true) {
          return finalize(queue, leaseToken, "FALLBACK", {reason:"CANDIDATE_VALIDATION_RECOVERY_UNAVAILABLE"});
        }
        let recovered;
        try { recovered=await candidateReader.read(queue.candidate?.storagePath); }
        catch (error) { return finalize(queue, leaseToken, "REJECTED", {reason:"CANDIDATE_VALIDATION_RECOVERY_CANDIDATE_UNAVAILABLE",responseDiagnostics:diagnosticsOf(error)}); }
        if (String(recovered?.generation||"")!==String(queue.candidateValidationRecovery.candidateGeneration||"") || sha256(recovered?.bytes||Buffer.alloc(0))!==queue.candidate?.sha256) {
          return finalize(queue, leaseToken, "REJECTED", {reason:"CANDIDATE_VALIDATION_RECOVERY_CANDIDATE_CHANGED"});
        }
        inMemoryCandidate=recovered.bytes;
      }

      // A published candidate can be vision-revalidated only in this narrow
      // audit mode. It enters directly at Carbon, has exactly one validation
      // attempt, and is terminally recorded without calling any item mutation
      // or repair/generation/best-effort path.
      if (queue.candidateAuditRevalidation?.kind === "CANDIDATE_AUDIT_REVALIDATION_V1") {
        const audit=queue.candidateAuditRevalidation;
        const auditWardrobeTypeSnapshot=isValidWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot)&&normaliseWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot);
        if (audit.runtimeMarker !== CANDIDATE_AUDIT_REVALIDATION_RUNTIME_MARKER || queue.candidateAuditRevalidationEnabled !== true || queue.auditOnly !== true || queue.publishDisabled !== true || queue.repairEnabled !== false || queue.bestEffortEnabled !== false || Number(queue.generationCalls||0)!==1 || Number(queue.validationCalls||0)!==0 || !auditWardrobeTypeSnapshot) return finalize(queue,leaseToken,"FALLBACK",{reason:"CANDIDATE_AUDIT_REVALIDATION_UNAVAILABLE"});
        // Only the canonical, immutable three-field context reaches Carbon.
        queue={...queue,wardrobeTypeSnapshot:auditWardrobeTypeSnapshot};
        let persisted;
        try { persisted=await candidateReader.read(queue.candidate?.storagePath); }
        catch(error) { return finalize(queue,leaseToken,"REJECTED",{reason:"CANDIDATE_AUDIT_REVALIDATION_CANDIDATE_UNAVAILABLE",responseDiagnostics:diagnosticsOf(error)}); }
        if(String(persisted?.generation||"")!==String(audit.candidateGeneration||"") || sha256(persisted?.bytes||Buffer.alloc(0))!==queue.candidate?.sha256) return finalize(queue,leaseToken,"REJECTED",{reason:"CANDIDATE_AUDIT_REVALIDATION_CANDIDATE_CHANGED"});
        inMemoryCandidate=persisted.bytes;
      }

      // This bounded continuation is reachable only after an immutable,
      // terminal audit produced the stored Repair 1 plan.  It starts with a
      // repair generation (not an initial generation and not a second audit).
      if (queue.candidateAuditRepairResume?.kind === "CANDIDATE_AUDIT_REPAIR_RESUME_V1") {
        const resume=queue.candidateAuditRepairResume;
        const validResume=resume.runtimeMarker===CANDIDATE_AUDIT_REPAIR_RESUME_RUNTIME_MARKER&&queue.candidateAuditRepairResumeEnabled===true&&queue.auditOnly!==true&&queue.publishDisabled===false&&queue.bestEffortEnabled===false&&queue.repairEnabled===true&&Number(queue.maxRepairAttempts)===3&&Number(queue.generationCalls)>=1&&Number(queue.generationCalls)<=4&&Number(queue.validationCalls)>=1&&Number(queue.validationCalls)<=3&&queue.repairPlan&&Array.isArray(queue.repairHistory)&&queue.repairHistory.length>=1&&isValidWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot);
        if(!validResume)return finalize(queue,leaseToken,"FALLBACK",{reason:"CANDIDATE_AUDIT_REPAIR_RESUME_UNAVAILABLE"});
      }
      if (queue.candidateAuditRepairContinuation?.kind === CANDIDATE_AUDIT_REPAIR_CONTINUATION_KIND) {
        const continuation=queue.candidateAuditRepairContinuation;
        // A continuation is entered twice by the durable worker: first at
        // 2/2 to dispatch its sole Repair-2 generation, then at 3/2 to
        // dispatch its sole Carbon validation.  Requiring 2/2 on the second
        // scheduler invocation incorrectly converted a provider-confirmed
        // Repair 2 into FALLBACK before Carbon could run.
        const continuationPhaseOk=(Number(queue.generationCalls)===2&&Number(queue.validationCalls)===2)||(Number(queue.generationCalls)===3&&Number(queue.validationCalls)===2);
        const validContinuation=continuation.runtimeMarker===CANDIDATE_AUDIT_REPAIR_CONTINUATION_RUNTIME_MARKER&&queue.auditOnly!==true&&queue.publishDisabled===false&&queue.bestEffortEnabled!==true&&queue.repairEnabled===true&&Number(queue.maxRepairAttempts)===2&&continuationPhaseOk&&queue.repairPlan&&isValidWardrobeTypeSnapshot(queue.wardrobeTypeSnapshot);
        if(!validContinuation)return finalize(queue,leaseToken,"FALLBACK",{reason:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_UNAVAILABLE"});
      }

      const maximumGenerations = 1 + maxRepairAttempts(queue);
      if (Number(queue.generationCalls || 0) < maximumGenerations && Number(queue.generationCalls || 0) > Number(queue.validationCalls || 0)) {
        // An existing generation still needs validation before any repair.
      } else if (Number(queue.generationCalls || 0) < maximumGenerations) {
        const promptAuditRequested = queue.promptAuditEnabled === true;
        let exactGenerationPrompt = null;
        if (promptAuditRequested) {
          if (typeof generator.preparePrompt !== "function") return finalize(queue, leaseToken, "FALLBACK", {reason:"PROMPT_AUDIT_GENERATOR_UNAVAILABLE"});
          exactGenerationPrompt = generator.preparePrompt({job: queue});
          if (typeof exactGenerationPrompt !== "string" || !exactGenerationPrompt.length) return finalize(queue, leaseToken, "FALLBACK", {reason:"PROMPT_AUDIT_PROMPT_INVALID"});
          if (queue.candidateAuditRepairContinuation?.kind === CANDIDATE_AUDIT_REPAIR_CONTINUATION_KIND) exactGenerationPrompt += " CONTINUATION REPAIR 2: the first image is the authoritative original for colour, brand/label, armholes, hem, material and proportions. The second image is Repair 1 and may be used only to retain its improved silhouette. Do not copy or invent readable label text, brands, logos, or colour changes from the second image.";
        }
        let generationIntent;
        if (queue.candidateAuditRepairContinuation?.kind === CANDIDATE_AUDIT_REPAIR_CONTINUATION_KIND) {
          let persisted;
          try { persisted=await candidateReader.read(queue.candidate?.storagePath); }
          catch(error) { return finalize(queue,leaseToken,"REJECTED",{reason:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_PARENT_CANDIDATE_UNAVAILABLE",responseDiagnostics:diagnosticsOf(error)}); }
          if(String(persisted?.generation||"")!==String(queue.candidate?.generation||"")||sha256(persisted?.bytes||Buffer.alloc(0))!==queue.candidate?.sha256)return finalize(queue,leaseToken,"REJECTED",{reason:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_PARENT_CANDIDATE_CHANGED"});
          generationIntent=await continuationFence({queueId,leaseToken,leaseOwner:queue.leaseOwner||leaseToken,sourceEvidence:{generation:source.generation,sha256:sha256(source.bytes)},candidateEvidence:{generation:persisted.generation,sha256:sha256(persisted.bytes)},generationPromptAudit:exactGenerationPrompt,phase:"GENERATION"});
          if(generationIntent.kind!=="DISPATCH_INTENT_RECORDED")return finalize(queue,leaseToken,"FALLBACK",{reason:`CANDIDATE_AUDIT_REPAIR_CONTINUATION_${generationIntent.kind}`});
        } else if (queue.candidateAuditRepairResume?.kind === "CANDIDATE_AUDIT_REPAIR_RESUME_V1") {
          let persisted;
          try { persisted=await candidateReader.read(queue.candidate?.storagePath); }
          catch(error) { return finalize(queue,leaseToken,"REJECTED",{reason:"CANDIDATE_AUDIT_REPAIR_CANDIDATE_UNAVAILABLE",responseDiagnostics:diagnosticsOf(error)}); }
          if(String(persisted?.generation||"")!==String(queue.candidate?.generation||"")||sha256(persisted?.bytes||Buffer.alloc(0))!==queue.candidate?.sha256)return finalize(queue,leaseToken,"REJECTED",{reason:"CANDIDATE_AUDIT_REPAIR_CANDIDATE_CHANGED"});
          generationIntent=await queueStore.recordCandidateAuditRepairResumeGenerationIntent({queueId,leaseToken,sourceEvidence:{generation:source.generation,sha256:sha256(source.bytes)},candidateEvidence:{generation:persisted.generation,sha256:sha256(persisted.bytes)},generationPromptAudit:exactGenerationPrompt});
          if(generationIntent.kind!=="DISPATCH_INTENT_RECORDED")return finalize(queue,leaseToken,"FALLBACK",{reason:`CANDIDATE_AUDIT_REPAIR_${generationIntent.kind}`});
        } else generationIntent = await queueStore.recordDispatchIntent({queueId, leaseToken, phase: "GENERATION", generationPromptAudit: exactGenerationPrompt});
        if (generationIntent.kind !== "DISPATCH_INTENT_RECORDED") return generationIntent;
        if (promptAuditRequested) {
          const attempted = await queueStore.recordPromptDispatchAttempted({queueId, leaseToken, requestId:generationIntent.requestId});
          if (attempted.kind !== "PROMPT_DISPATCH_ATTEMPTED") return attempted;
        }
        let generated;
        try {
          const reference=queue.candidateAuditRepairContinuation?.kind===CANDIDATE_AUDIT_REPAIR_CONTINUATION_KIND ? await candidateReader.read(queue.candidate.storagePath) : null;
          const dispatched = await withLeaseHeartbeat({queueId, leaseToken, phase: "GENERATION", invoke: () => generator.generate({job: queue, source, candidateReference: reference, prompt: exactGenerationPrompt, maxCalls: 1, retry: false})});
          if (!dispatched.ok) return finalize(queue, leaseToken, "AMBIGUOUS", {reason: dispatched.reason});
          generated = dispatched.value;
        } catch (error) {
          if (establishedPreDispatchError(error)) {
            return queueStore.finalizePreDispatchFailure({queueId, leaseToken, reason: error.message});
          }
          return finalize(queue, leaseToken, ambiguousTransportError(error) ? "AMBIGUOUS" : "FALLBACK", {reason: error.message, responseDiagnostics: diagnosticsOf(error)});
        }
        if (promptAuditRequested) {
          const confirmed = await queueStore.recordPromptProviderConfirmed({queueId, leaseToken, requestId:generationIntent.requestId});
          if (confirmed.kind !== "PROMPT_PROVIDER_CONFIRMED") return finalize(queue, leaseToken, "AMBIGUOUS", {reason:"PROMPT_AUDIT_CONFIRMATION_BLOCKED", usageMetadata:usageOf(generated)});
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

      if (Number(queue.validationCalls || 0) >= Number(queue.generationCalls || 0) || !queue.candidate) return {kind: "WORKER_VALIDATION_NOT_ELIGIBLE"};
      const validationIntent = queue.candidateAuditRepairContinuation?.kind === CANDIDATE_AUDIT_REPAIR_CONTINUATION_KIND
        ? await continuationFence({queueId,leaseToken,leaseOwner:queue.leaseOwner||leaseToken,sourceEvidence:{generation:source.generation,sha256:sha256(source.bytes)},candidateEvidence:{generation:queue.candidate.generation,sha256:queue.candidate.sha256},phase:"VALIDATION"})
        : queue.candidateAuditRevalidation?.kind === "CANDIDATE_AUDIT_REVALIDATION_V1"
        ? await queueStore.recordCandidateAuditRevalidationValidationIntent({queueId,leaseToken,sourceEvidence:{generation:source.generation,sha256:sha256(source.bytes)},candidateEvidence:{generation:queue.candidate.generation,sha256:queue.candidate.sha256}})
        : await queueStore.recordDispatchIntent({queueId, leaseToken, phase: "VALIDATION"});
      if (validationIntent.kind !== "DISPATCH_INTENT_RECORDED") {
        if (queue.candidateAuditRevalidation?.kind === "CANDIDATE_AUDIT_REVALIDATION_V1") {
          return queueStore.finalizeCandidateAuditPreDispatchFailure({queueId,leaseToken,reason:`CANDIDATE_AUDIT_REVALIDATION_${validationIntent.kind}`});
        }
        return validationIntent;
      }
      let validation;
      try {
        const candidateBytes = inMemoryCandidate ? {bytes: inMemoryCandidate, contentType: queue.candidate.contentType} : await candidateReader.read(queue.candidate.storagePath);
        // The continuation fence owns its counters separately from the generic
        // queue-store intent.  It needs the persisted third-validation count;
        // ordinary jobs intentionally retain the historical pre-intent view
        // expected by their contract and bounded-repair state machine.
        const validationJob={
          ...queue,
          // The request ID is newly persisted for every validation mode. Only
          // the continuation's custom fence needs the post-intent count; other
          // established job types deliberately consume the pre-intent count.
          ...(queue.candidateAuditRepairContinuation?.kind===CANDIDATE_AUDIT_REPAIR_CONTINUATION_KIND
            ? {validationCalls:Number(queue.validationCalls||0)+1}
            : {}),
          validationRequestId:validationIntent.requestId,
        };
        const dispatched = await withLeaseHeartbeat({queueId, leaseToken, phase: "VALIDATION", invoke: () => validator.validate({job: validationJob, source, candidate: {...queue.candidate, bytes: candidateBytes.bytes, contentType: candidateBytes.contentType || queue.candidate.contentType || "image/jpeg"}, maxCalls: 1, retry: false})});
        if (!dispatched.ok) return finalize(queue, leaseToken, "AMBIGUOUS", {reason: dispatched.reason});
        validation = dispatched.value;
      } catch (error) {
        return finalize(queue, leaseToken, ambiguousTransportError(error) ? "AMBIGUOUS" : "FALLBACK", {reason: error.message, responseDiagnostics: diagnosticsOf(error), validationDiagnostics: diagnosticsOf(error)});
      }
      const combinedUsage = {
        generation: queue.generationUsageMetadata || null,
        validation: usageOf(validation),
        generationAttempts: Array.isArray(queue.generationUsageHistory) ? queue.generationUsageHistory : [],
        validationAttempts: [...(Array.isArray(queue.validationUsageHistory) ? queue.validationUsageHistory : []), usageOf(validation)],
      };
      if (queue.candidateAuditRevalidation?.kind === "CANDIDATE_AUDIT_REVALIDATION_V1") {
        // This must remain before all policy-driven repair, selector, and
        // approval branches. The revalidation result belongs only to this
        // immutable audit job; it never changes the live catalog state.
        return finalize(queue, leaseToken, "AUDIT_COMPLETED", {reason:"CANDIDATE_AUDIT_REVALIDATION_COMPLETED_NO_PUBLICATION",usageMetadata:combinedUsage,validationDiagnostics:diagnosticsOf(validation),validationOutcome:validation.validationOutcome||validation,validationObservation:validation.validationObservation||null});
      }
      if (queue.candidateAuditRepairContinuation?.kind === CANDIDATE_AUDIT_REPAIR_CONTINUATION_KIND) {
        const outcome=validation.validationOutcome||validation,accepted=isPublishable(validation);
        if(!accepted)return finalize(queue,leaseToken,"FALLBACK",{reason:outcome?.overallVerdict==="REVIEW"?"CANDIDATE_AUDIT_REPAIR_CONTINUATION_REVIEW":"CANDIDATE_AUDIT_REPAIR_CONTINUATION_REJECT",usageMetadata:combinedUsage,validationDiagnostics:diagnosticsOf(validation),validationOutcome:outcome,validationObservation:validation.validationObservation||null});
        // Carbon ACCEPT is evidence for a human reviewer, never an automatic
        // publication for this narrowly scoped Repair-2 continuation.  The
        // next transition requires a separate single-use manual decision and
        // its own CAS fence; no further provider call can be made from this
        // terminal worker state.
        return continuationAwaitManualReview({queueId,leaseToken,leaseOwner:queue.leaseOwner||leaseToken,sourceEvidence:{generation:source.generation,sha256:sha256(source.bytes)},candidateEvidence:{generation:queue.candidate.generation,sha256:queue.candidate.sha256},validationOutcome:outcome,validationObservation:validation.validationObservation||null,usageMetadata:combinedUsage,validationDiagnostics:diagnosticsOf(validation)});
      }
      if (!isPublishable(validation)) {
        // recordDispatchIntent persisted validationCalls before Carbon was
        // invoked. Refresh it here: the in-memory queue is intentionally
        // stale, and using it would suppress a legitimate first repair.
        queue = await queueStore.get(queueId);
        if (!queue || queue.leaseToken !== leaseToken) return {kind: "WORKER_LEASE_LOST_AFTER_VALIDATION"};
        // V3 REVIEW is never a repair instruction: we do not spend another
        // generation trying to guess at an uncertain identity detail.  It
        // may, however, be considered by the bounded best-effort selector
        // below, which accepts only a fully evaluated, materially safe
        // candidate.  This keeps REVIEW fail-closed while allowing a prior
        // stronger candidate to win after later repairs regress it.
        const validationPolicyVersion = queue.validationPolicyVersion == null || queue.validationPolicyVersion === "" ? "carbon-v2.9" : queue.validationPolicyVersion;
        const reviewWithoutRepair = ["carbon-v3.0", "carbon-v3.1", "carbon-v3.2"].includes(validationPolicyVersion) && validation?.overallVerdict === "REVIEW";
        // REVIEW is never a repair instruction. A V3.2 REJECT may use the
        // explicitly persisted bounded repair contract; all repair feedback is
        // derived from the latest full Carbon observation, not stale prose.
        const repairsAllowed=maxRepairAttempts(queue);
        const repairsUsed=Math.max(0,Number(queue.generationCalls||0)-1);
        const plan=!reviewWithoutRepair&&queue.repairEnabled===true&&validation?.practicalRecognizabilityVerdict!=="REVIEW"&&repairsUsed<repairsAllowed
          ?repairPlan(validation.validationObservation,{priorPlans:queue.repairHistory||[],attempt:repairsUsed+1,requirement:queue.manifestRequirement||null}):null;
        if(plan){const prepared=await queueStore.prepareRepair({queueId,leaseToken,repairPlan:plan,maxRepairAttempts:repairsAllowed,validationOutcome:validation.validationOutcome||null,validationObservation:validation.validationObservation||null,validationDiagnostics:diagnosticsOf(validation),usageMetadata:usageOf(validation)});if(prepared.kind==="REPAIR_PREPARED")return processClaim(queueId,leaseToken);}
        const best=queue.bestEffortEnabled===true?selectBestCandidate([...(queue.bestCandidateHistory||[]),{attempt:Number(queue.validationCalls||0),candidate:queue.candidate,outcome:validation.validationOutcome||validation,observation:validation.validationObservation||null}]):null;
        if(best) {
          if(queue.publishDisabled===true)return finalize(queue,leaseToken,"APPROVED",{reason:"BEST_EFFORT_PASS_NOT_PUBLISHED",usageMetadata:combinedUsage,validationDiagnostics:diagnosticsOf(validation),validationOutcome:best.outcome,validationObservation:best.observation});
          let patch;
          let final;
          try { final=await outputCandidate(queue,leaseToken,best.candidate); }
          catch (_) { return finalize(queue,leaseToken,"FALLBACK",{reason:"FINAL_CUTOUT_SERVICE_FAILED",usageMetadata:combinedUsage}); }
          if(!final)return finalize(queue,leaseToken,"FALLBACK",{reason:"FINAL_CUTOUT_NOT_APPROVED",usageMetadata:combinedUsage});
          if(queue.inputContract==="confirmed-catalog-v2")
            return finalize(queue,leaseToken,"FALLBACK",{reason:"BEST_CUTOUT_AVAILABLE_WITHOUT_CARBON_PASS",usageMetadata:combinedUsage,validationOutcome:best.outcome,validationObservation:best.observation});
          try { patch=catalogBestEffortPatch({job:queue,candidate:final,validation:best.outcome,downloadUrl:final.downloadUrl}); }
          catch (_) { return finalize(queue,leaseToken,"FALLBACK",{reason:"BEST_EFFORT_PUBLICATION_PATCH_INVALID",usageMetadata:combinedUsage,validationDiagnostics:diagnosticsOf(validation),validationOutcome:validation.validationOutcome||null,validationObservation:validation.validationObservation||null}); }
          const approved=await queueStore.approveBestEffort({queueId,leaseToken,itemPatch:patch,usageMetadata:combinedUsage,validationDiagnostics:diagnosticsOf(validation),validationOutcome:best.outcome,validationObservation:best.observation,selectedCandidate:best.candidate});
          if(approved.kind==="BEST_EFFORT_APPROVED"||approved.kind==="APPROVE_IDEMPOTENT")return approved;
        }
        return finalize(queue, leaseToken, "FALLBACK", {reason: reviewWithoutRepair ? "VALIDATION_REVIEW_NO_AUTOREPAIR" : "VALIDATION_NOT_ACCEPT_PASS", usageMetadata: combinedUsage, responseDiagnostics: diagnosticsOf(validation), validationDiagnostics: diagnosticsOf(validation), validationOutcome: validation.validationOutcome || null, validationObservation: validation.validationObservation || null});
      }
      // Server-created canaries may exercise the identical generation and
      // validation path, but must never call approve(), the sole wardrobe
      // mutation in this worker.
      if (queue.publishDisabled === true) return finalize(queue, leaseToken, "APPROVED", {reason:"CANARY_PASS_NOT_PUBLISHED", usageMetadata:combinedUsage, validationDiagnostics:diagnosticsOf(validation), validationOutcome:validation.validationOutcome||null, validationObservation:validation.validationObservation||null});
      // Fresh generation is fenced against a source object change both before
      // work starts and again immediately before the single Firestore CAS.
      // Storage and Firestore cannot share a transaction; the companion
      // create-only Storage rule makes a successful generation/SHA check a
      // stable source identity after deployment.
      if (queue.freshRegeneration?.kind === "FRESH_REGENERATION_V1") {
        let currentSource;
        try { currentSource=await sourceReader.read(queue.sourceStoragePath); }
        catch (error) { return finalize(queue,leaseToken,"REJECTED",{reason:"FRESH_REGENERATION_SOURCE_UNAVAILABLE",usageMetadata:combinedUsage,responseDiagnostics:diagnosticsOf(error)}); }
        if(String(currentSource?.generation||"")!==String(queue.sourceGeneration||"") || sha256(currentSource?.bytes||Buffer.alloc(0))!==queue.sourceSha256) {
          return finalize(queue,leaseToken,"REJECTED",{reason:"FRESH_REGENERATION_SOURCE_CHANGED_BEFORE_PUBLISH",usageMetadata:combinedUsage});
        }
      }
      let final;
      try { final=await outputCandidate(queue,leaseToken,queue.candidate,inMemoryCandidate); }
      catch (_) { return finalize(queue,leaseToken,"FALLBACK",{reason:"FINAL_CUTOUT_SERVICE_FAILED",usageMetadata:combinedUsage}); }
      if(!final)return finalize(queue,leaseToken,"FALLBACK",{reason:"FINAL_CUTOUT_NOT_APPROVED",usageMetadata:combinedUsage});
      const patch = catalogPhotoPatch({job: queue, candidate:final, validation, downloadUrl:final.downloadUrl});
      if(final.cutoutVersion)Object.assign(patch.catalogPhoto,{cutoutVersion:final.cutoutVersion,catalogInputSha256:final.catalogInputSha256});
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
      if(requireFinalCatalogCutout&&typeof finalCatalogCutout!=="function")return {kind:"CATALOG_CUTOUT_SERVICE_UNCONFIGURED",processed:0};
      const config = await configProvider();
      if (config?.queueEnabled !== true || config?.providerReady !== true) return {kind: "QUEUE_WORKER_OFF", processed: 0};
      const readiness = decideDispatch({activation: config.activation || {}, budget: config.budget || {}});
      if (!readiness.ok) return {kind: readiness.code, processed: 0};
      if(readiness.mode==="APP_UPLOADS" && (!requireFinalCatalogCutout || typeof finalCatalogCutout!=="function"))return {kind:"CATALOG_CUTOUT_SERVICE_UNCONFIGURED",processed:0};
      const expired = await queueStore.listExpired({limit: batchSize});
      await Promise.all(expired.map(queue => queueStore.reconcileExpiredLease({queueId: queue.queueId})));
      const [pendingSnap, operationsSnap] = await Promise.all([
        // Avoid a production composite-index dependency. Fair scheduling sorts
        // the PENDING records locally before it selects this bounded batch.
        db.collection("catalogPhotoQueue").where("state", "==", "PENDING").get(),
        db.collection("catalogPhotoOperations").doc("global").get(),
      ]);
      const ordered = fairOrder(pendingSnap.docs.map(doc => doc.data()).filter(queue => queueAllowedByScope({readiness,queueId:queue.queueId,queue})), operationsSnap.data()?.fairCursorUid || null).slice(0,batchSize);
      const claimed = [];
      for (const queue of ordered) {
        const claim = await queueStore.claim({queueId: queue.queueId, estimateEur:reservationEstimateForQueue(queue,{estimateEur,repairEstimateEur,candidateAuditEstimateEur}), leaseMs, fairCursorUid: queue.uid});
        if (claim.kind === "CLAIMED") claimed.push({queueId: queue.queueId, leaseToken: claim.leaseToken});
        if (["QUEUE_CAPACITY_PAUSED", "QUEUE_GLOBAL_BUDGET_EXHAUSTED", "QUEUE_KILL_SWITCH", "QUEUE_OFF"].includes(claim.kind)) break;
      }
      const results = await Promise.all(claimed.map(claim => processClaim(claim.queueId, claim.leaseToken)));
      return {kind: "QUEUE_WORKER_COMPLETED", claimed: claimed.length, processed: results.length, results};
    },
    processClaim,
  };
}

module.exports = {isOriginalStoragePath, processingReady, manifestRequirement, establishedPreDispatchError, reservationEstimateForQueue, validPersistedProviderConfig, createCatalogPhotoQueueIssuer, fairOrder, createCatalogPhotoQueueWorker, CANDIDATE_REUSE_RUNTIME_MARKER, CANDIDATE_AUDIT_REVALIDATION_RUNTIME_MARKER, CANDIDATE_AUDIT_REPAIR_CONTINUATION_RUNTIME_MARKER};
