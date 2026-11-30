"use strict";

// Server-side integration contract for the catalog-photo pipeline.  This file
// deliberately contains no provider credentials and defaults to disabled.
// The Firebase adapter supplies transactions, object storage and an approved
// transport only during a separately reviewed rollout.
const crypto = require("crypto");

const RUNTIME_VERSION = "catalog-photo-runtime-v1";
const TERMINAL = new Set(["APPROVED", "FALLBACK", "AMBIGUOUS", "REJECTED"]);

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function stableJobId({uid, itemId, sourceStoragePath, sourceSha256}) {
  if (!uid || !itemId || !sourceStoragePath || !/^[a-f0-9]{64}$/.test(sourceSha256 || "")) {
    throw new Error("CATALOG_AI_SOURCE_IDENTITY_INVALID");
  }
  return sha256(`${RUNTIME_VERSION}|${uid}|${itemId}|${sourceStoragePath}|${sourceSha256}`);
}

function assertOwnedSource({uid, sourceStoragePath, sourceSha256}) {
  if (!new RegExp(`^wardrobe/${escapeRegExp(uid)}/[^/]+$`).test(String(sourceStoragePath || ""))) {
    throw new Error("CATALOG_AI_SOURCE_NOT_OWNED_BY_REQUESTING_USER");
  }
  if (!/^[a-f0-9]{64}$/.test(String(sourceSha256 || ""))) {
    throw new Error("CATALOG_AI_SOURCE_HASH_INVALID");
  }
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function defaultFeatureConfig() {
  return Object.freeze({
    enabled: false,
    // This is intentionally code-owned, never an environment toggle. It can
    // become true only when reviewed provider adapters are linked at release.
    providerReady: false,
    currentPricingVerified: false,
    maxGenerationCalls: 1,
    maxValidationCalls: 1,
    maxEstimatedCostEur: null,
    generationModel: null,
    validationModel: null,
    imageSize: null,
    generationThinkingLevel: null,
  });
}

function preflight(config) {
  const c = {...defaultFeatureConfig(), ...(config || {})};
  if (c.enabled !== true) return {ok: false, code: "CATALOG_AI_FEATURE_DISABLED"};
  if (c.providerReady !== true) return {ok: false, code: "CATALOG_AI_PROVIDER_NOT_RELEASED"};
  if (c.currentPricingVerified !== true) return {ok: false, code: "CATALOG_AI_PRICING_UNVERIFIED"};
  if (!Number.isFinite(c.maxEstimatedCostEur) || c.maxEstimatedCostEur <= 0) return {ok: false, code: "CATALOG_AI_BUDGET_UNSET"};
  if (!c.generationModel || !c.validationModel || c.imageSize !== "1K" || !["minimal", "medium", "high"].includes(c.generationThinkingLevel)) return {ok: false, code: "CATALOG_AI_MODEL_OR_IMAGE_CONFIGURATION_UNSET"};
  if (c.maxGenerationCalls !== 1 || c.maxValidationCalls !== 1) return {ok: false, code: "CATALOG_AI_SINGLE_ATTEMPT_POLICY_INVALID"};
  return {ok: true, config: c};
}

function newReservation(input) {
  assertOwnedSource(input);
  const jobId = stableJobId(input);
  return {
    jobId,
    runtimeVersion: RUNTIME_VERSION,
    uid: input.uid,
    itemId: input.itemId,
    sourceStoragePath: input.sourceStoragePath,
    sourceSha256: input.sourceSha256,
    manifestRequirement: input.manifestRequirement || {},
    canaryAuthorizationId: input.canaryAuthorizationId || null,
    state: "RESERVED",
    generationCalls: 0,
    validationCalls: 0,
    audit: [{event: "RESERVED"}],
  };
}

function assertSafeReplay(existing, expected) {
  if (!existing) return {kind: "NOT_FOUND"};
  const same = existing.uid === expected.uid && existing.itemId === expected.itemId &&
    existing.sourceStoragePath === expected.sourceStoragePath && existing.sourceSha256 === expected.sourceSha256;
  if (!same) return {kind: "IDENTITY_MISMATCH"};
  if (existing.state === "APPROVED") return {kind: "APPROVED_REPLAY", job: existing};
  return {kind: "BLOCKED", state: existing.state || "UNKNOWN"};
}

function isPublishable(evaluation) {
  return evaluation && evaluation.practicalRecognizabilityVerdict === "ACCEPT" &&
    evaluation.catalogQualityVerdict === "PASS" && evaluation.overallVerdict === "PASS";
}

function catalogPhotoPatch({job, candidate, validation, downloadUrl}) {
  if (!isPublishable(validation)) throw new Error("CATALOG_AI_VALIDATION_NOT_PUBLISHABLE");
  if (!candidate || !/^[a-f0-9]{64}$/.test(candidate.sha256 || "")) throw new Error("CATALOG_AI_CANDIDATE_HASH_INVALID");
  if (!String(candidate.storagePath || "").startsWith(`wardrobe_ai_candidates/${job.uid}/${job.itemId}/`)) {
    throw new Error("CATALOG_AI_CANDIDATE_PATH_INVALID");
  }
  return {
    catalogPhoto: {
      version: RUNTIME_VERSION,
      state: "APPROVED",
      displayEligible: true,
      sourceOwnerId: job.uid,
      sourceStoragePath: job.sourceStoragePath,
      sourceSha256: job.sourceSha256,
      generationModel: job.generationModel,
      validationModel: job.validationModel,
      ...(typeof job.generationRequestId === "string" && job.generationRequestId ? {generationRequestId: job.generationRequestId} : {}),
      candidateStoragePath: candidate.storagePath,
      candidateSha256: candidate.sha256,
      ...(Number.isInteger(candidate.candidateWidth) && Number.isInteger(candidate.candidateHeight) && candidate.candidateWidth > 0 && candidate.candidateHeight > 0
        ? {candidateWidth: candidate.candidateWidth, candidateHeight: candidate.candidateHeight, candidateAspectRatio: candidate.candidateWidth / candidate.candidateHeight}
        : {}),
      candidateImageUrl: downloadUrl,
      validation: {
        practicalRecognizabilityVerdict: validation.practicalRecognizabilityVerdict,
        catalogQualityVerdict: validation.catalogQualityVerdict,
        overallVerdict: validation.overallVerdict,
      },
      selectedCandidateId: candidate.id,
    },
    processing: {catalogAi: "approved"},
  };
}

// A separate publication state preserves the real non-PASS Carbon outcome.
// Callers must first prove `best` eligibility through the V3.2 selector; this
// helper intentionally never changes a validation verdict to PASS.
function catalogBestEffortPatch({job, candidate, validation, downloadUrl}) {
  if (!candidate || !/^[a-f0-9]{64}$/.test(candidate.sha256 || "")) throw new Error("CATALOG_AI_CANDIDATE_HASH_INVALID");
  if (!String(candidate.storagePath || "").startsWith(`wardrobe_ai_candidates/${job.uid}/${job.itemId}/`)) throw new Error("CATALOG_AI_CANDIDATE_PATH_INVALID");
  return {
    catalogPhoto: {
      version: RUNTIME_VERSION, state:"BEST_EFFORT_APPROVED", bestEffort:true, displayEligible:true,
      sourceOwnerId:job.uid, sourceStoragePath:job.sourceStoragePath, sourceSha256:job.sourceSha256,
      generationModel:job.generationModel, validationModel:job.validationModel,
      ...(typeof job.generationRequestId === "string" && job.generationRequestId ? {generationRequestId:job.generationRequestId} : {}),
      candidateStoragePath:candidate.storagePath, candidateSha256:candidate.sha256,
      ...(Number.isInteger(candidate.candidateWidth) && Number.isInteger(candidate.candidateHeight) && candidate.candidateWidth>0 && candidate.candidateHeight>0 ? {candidateWidth:candidate.candidateWidth,candidateHeight:candidate.candidateHeight,candidateAspectRatio:candidate.candidateWidth/candidate.candidateHeight} : {}),
      candidateImageUrl:downloadUrl,
      validation:{practicalRecognizabilityVerdict:validation.practicalRecognizabilityVerdict,catalogQualityVerdict:validation.catalogQualityVerdict,overallVerdict:validation.overallVerdict},
      selectedCandidateId:candidate.id,
    }, processing:{catalogAi:"best_effort_approved"},
  };
}

// Dependencies are intentionally injected. The live adapter must implement
// one atomic reserve and must never retry transport calls.
function createCatalogPhotoRuntime({store, sourceReader, candidateWriter, generator, validator, canaryGate = null, clock = () => new Date().toISOString()}) {
  for (const [name, value] of Object.entries({store, sourceReader, candidateWriter, generator, validator})) {
    if (!value) throw new Error(`CATALOG_AI_DEPENDENCY_MISSING:${name}`);
  }

  return {
    async run(input, featureConfig) {
      const gate = preflight(featureConfig);
      if (!gate.ok) return {status: "DISABLED_OR_BLOCKED", code: gate.code};
      assertOwnedSource(input);
      // Bind authorization checks to the exact server-owned request settings
      // before the control-plane transaction is allowed to consume anything.
      input = {...input, generationModel: gate.config.generationModel, validationModel: gate.config.validationModel, imageSize: gate.config.imageSize};
      if (canaryGate) {
        const canary = canaryGate({config: featureConfig.canaryConfig, input});
        if (!canary?.ok) return {status: "DISABLED_OR_BLOCKED", code: canary?.code || "CANARY_GATE_BLOCKED"};
        input = {...input, canaryAuthorizationId: canary.authorizationId};
      }
      // The control plane validates the exact provider configuration inside
      // its atomic transaction, so model identity must already be present on
      // the reservation rather than added afterwards.
      const reservation = {...newReservation(input), generationModel: gate.config.generationModel, validationModel: gate.config.validationModel, imageSize: gate.config.imageSize, generationThinkingLevel: gate.config.generationThinkingLevel};
      const reserved = await store.reserve(reservation.jobId, reservation, featureConfig);
      if (reserved.kind !== "RESERVED") return reserved;
      let job = reservation;
      try {
        const source = await sourceReader.read(job.sourceStoragePath);
        if (sha256(source.bytes) !== job.sourceSha256) {
          await store.finalize(job.jobId, {state: "REJECTED", reason: "SOURCE_HASH_CHANGED"});
          return {status: "FALLBACK", code: "SOURCE_HASH_CHANGED"};
        }
        job = {...job, state: "GENERATION_ATTEMPTED", generationCalls: 1, generationRequestId: crypto.randomUUID(), audit: [...job.audit, {event: "GENERATION_ATTEMPTED", at: clock()}]};
        await store.update(job.jobId, job);
        const generated = await generator.generate({job, source, maxCalls: 1, retry: false});
        if (!generated || !Buffer.isBuffer(generated.bytes) || generated.bytes.length === 0) throw new Error("GENERATION_OUTPUT_INVALID");
        const candidate = await candidateWriter.write({job, bytes: generated.bytes, contentType: generated.contentType || "image/jpeg"});
        // The provider validator receives the generated binary, while the
        // persisted candidate descriptor deliberately contains only lineage.
        const candidateForValidation = {...candidate, bytes: generated.bytes, contentType: generated.contentType || "image/jpeg"};
        candidate.sha256 = sha256(generated.bytes);
        job = {...job, state: "VALIDATION_ATTEMPTED", validationCalls: 1, audit: [...job.audit, {event: "VALIDATION_ATTEMPTED", at: clock()}]};
        await store.update(job.jobId, job);
        const validation = await validator.validate({job, source, candidate: candidateForValidation, maxCalls: 1, retry: false});
        if (!isPublishable(validation)) {
          await store.finalize(job.jobId, {state: "FALLBACK", candidate, validation, reason: "VALIDATION_NOT_ACCEPT_PASS"});
          return {status: "FALLBACK", code: "VALIDATION_NOT_ACCEPT_PASS"};
        }
        const patch = catalogPhotoPatch({job, candidate, validation, downloadUrl: candidate.downloadUrl});
        await store.approve(job.jobId, {job, candidate, validation, patch});
        return {status: "APPROVED", patch, candidate, validation};
      } catch (error) {
        // A transport error can be ambiguous after a request reached a provider.
        // It is deliberately terminal and requires human review; never retry.
        await store.finalize(job.jobId, {state: "AMBIGUOUS", reason: error?.message || String(error)});
        return {status: "FALLBACK", code: "CATALOG_AI_AMBIGUOUS", error: error?.message || String(error)};
      }
    },
  };
}

module.exports = {RUNTIME_VERSION, TERMINAL, sha256, stableJobId, assertOwnedSource, defaultFeatureConfig, preflight, newReservation, assertSafeReplay, isPublishable, catalogPhotoPatch, catalogBestEffortPatch, createCatalogPhotoRuntime};
