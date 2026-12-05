"use strict";

// Live-capable ports for the catalog runtime. They perform no work on import.
// The caller must supply a code-owned providerReady=true release binding.
const crypto = require("crypto");
const sharp = require("sharp");
const {FieldValue}=require("firebase-admin/firestore");
const {assertSafeReplay} = require("./catalog_photo_runtime_v1");

const ALLOWED_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

class CatalogProviderResponseError extends Error {
  constructor(message, diagnostics) {
    super(message);
    this.name = "CatalogProviderResponseError";
    // This is deliberately structural only: it must remain safe to persist in
    // the job audit and never contains raw provider output or image data.
    this.diagnostics = diagnostics || null;
  }
}

function usageMetadataOf(response) {
  return response?.usage_metadata || response?.usageMetadata || response?.usage || null;
}

function generateContentParts(response) {
  return (Array.isArray(response?.candidates) ? response.candidates : []).flatMap(candidate =>
    Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []);
}

function modelOutputBlocks(response) {
  const steps = Array.isArray(response?.steps) ? response.steps : [];
  return steps.flatMap(step => step?.type === "model_output" && Array.isArray(step.content) ? step.content : []);
}

function safeResponseDiagnostics(response, transportMeta = null) {
  const blocks = modelOutputBlocks(response);
  const generateParts = generateContentParts(response);
  const images = [...blocks.filter(block => block?.type === "image"), ...generateParts.filter(part => part?.inlineData || part?.inline_data)];
  const texts = blocks.filter(block => block?.type === "text");
  const direct = response?.output_image && typeof response.output_image === "object" ? response.output_image : null;
  return {
    httpStatus: Number.isInteger(transportMeta?.httpStatus) ? transportMeta.httpStatus : null,
    providerInteractionIdPresent: typeof (response?.id || response?.interaction_id) === "string",
    responseStatus: typeof (response?.status || response?.state) === "string" ? (response.status || response.state) : null,
    outputImagePresent: !!direct,
    outputImageDataPresent: typeof direct?.data === "string" && direct.data.length > 0,
    modelOutputBlockCount: blocks.length,
    generateContentPartCount: generateParts.length,
    imageBlockCount: images.length,
    textBlockCount: texts.length,
    imageMimeTypePresent: !!(direct?.mime_type || direct?.mimeType || images.some(block => block?.mime_type || block?.mimeType || block?.inlineData?.mimeType || block?.inline_data?.mime_type)),
    imageReferencePresent: !!(direct?.uri || direct?.image_uri || direct?.file_uri || images.some(block => block?.uri || block?.image_uri || block?.file_uri)),
    usageMetadataPresent: !!usageMetadataOf(response),
  };
}

function strictBase64ToBuffer(value, diagnostics) {
  if (typeof value !== "string" || !value.length || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new CatalogProviderResponseError("CATALOG_AI_IMAGE_BASE64_INVALID", diagnostics);
  }
  const bytes = Buffer.from(value, "base64");
  // The strict alphabet, padding and multiple-of-four checks above establish
  // canonical Base64 before decoding. Avoid re-encoding a full 1K image only
  // to compare it: that transient second string was a needless peak-memory
  // copy in the worker.
  if (!bytes.length) {
    throw new CatalogProviderResponseError("CATALOG_AI_IMAGE_BASE64_INVALID", diagnostics);
  }
  return bytes;
}

async function parseGeneratedImage(response) {
  const diagnostics = safeResponseDiagnostics(response, response?.__catalogTransportMeta || null);
  const direct = response?.output_image;
  // `output_image` is documented as the final image convenience property.
  // A REST response can instead require the documented model-output steps
  // traversal, particularly when the result contains interleaved content.
  const blocks = [
    direct,
    ...modelOutputBlocks(response).filter(block => block?.type === "image"),
    ...generateContentParts(response).map(part => part?.inlineData || part?.inline_data).filter(Boolean),
  ];
  const block = blocks.find(value => typeof value?.data === "string" && value.data.length > 0);
  if (!block) {
    diagnostics.parserReason = diagnostics.imageReferencePresent ? "IMAGE_REFERENCE_UNSUPPORTED" : "IMAGE_BLOCK_MISSING";
    throw new CatalogProviderResponseError("CATALOG_AI_IMAGE_OUTPUT_MISSING", diagnostics);
  }
  const bytes = strictBase64ToBuffer(block.data, diagnostics);
  let metadata;
  try {
    metadata = await sharp(bytes).metadata();
  } catch (_) {
    diagnostics.parserReason = "IMAGE_DECODE_FAILED";
    throw new CatalogProviderResponseError("CATALOG_AI_IMAGE_MALFORMED", diagnostics);
  }
  const actualMimeType = metadata.format === "jpeg" ? "image/jpeg" : metadata.format === "png" ? "image/png" : metadata.format === "webp" ? "image/webp" : null;
  const declaredMimeType = block.mime_type || block.mimeType || null;
  // The response format is a request, not an integrity assertion.  The image
  // bytes are authoritative when the provider omits MIME metadata; when it
  // does declare MIME it must agree with the decoded image.
  if (!actualMimeType || (declaredMimeType && (!ALLOWED_IMAGE_MIME_TYPES.has(declaredMimeType) || declaredMimeType !== actualMimeType)) || !metadata.width || !metadata.height) {
    diagnostics.parserReason = "IMAGE_MIME_OR_METADATA_INVALID";
    throw new CatalogProviderResponseError("CATALOG_AI_IMAGE_MALFORMED", diagnostics);
  }
  diagnostics.parserReason = "IMAGE_EXTRACTED";
  return {bytes, contentType: actualMimeType, usageMetadata: usageMetadataOf(response), diagnostics};
}

function outputTextOf(response) {
  return outputTextResult(response).text;
}

// Interactions returns the final convenience field for ordinary structured
// responses and model_output content for interleaved execution. Keep the
// branch as a safe enum so a terminal queue record can distinguish a provider
// response shape from a policy decision without retaining model text.
function outputTextResult(response) {
  if (typeof response?.output_text === "string") return {text: response.output_text, branch: "OUTPUT_TEXT"};
  const text = modelOutputBlocks(response).find(block => block?.type === "text" && typeof block.text === "string")?.text;
  if (typeof text === "string") return {text, branch: "MODEL_OUTPUT_TEXT"};
  const generateText = generateContentParts(response).find(part => typeof part?.text === "string")?.text;
  return typeof generateText === "string" ? {text: generateText, branch: "GENERATE_CONTENT_TEXT"} : {text: null, branch: "TEXT_MISSING"};
}

const VERDICTS = new Set(["ACCEPT", "REJECT", "REVIEW", "PASS", "FAIL"]);
const CATALOG_FLAGS = ["background", "shapeNaturalness", "garmentVisibility", "composition", "artifacts", "ghostMannequin", "presentationTypeObserved"];
const SAFE_CONTRACT_CODES = new Set(["V29_ROOT_INVALID", "V29_DIFFERENCE_INVALID", "V29_CONFIRMED_NOT_ASSESSABLE", "V29_CATALOG_INVALID"]);
const SAFE_PRESENTATION = new Set(["GHOST_MANNEQUIN", "PRODUCT_STUDIO", "FLAT_LAY", "HANGER", "MODEL", "PRODUCT_CUTOUT", "OTHER", "UNCERTAIN"]);
const SAFE_CATALOG_STATES = new Set(["PASS", "FAIL", "REVIEW", "NOT_REQUIRED"]);

function safeVerdict(value) { return VERDICTS.has(value) ? value : null; }
function safeQualityFlag(flag, value) {
  if (flag === "presentationTypeObserved") return SAFE_PRESENTATION.has(value) ? value : null;
  return SAFE_CATALOG_STATES.has(value) ? value : null;
}

function rejectionReasonCodes(observation, evaluation) {
  const reasons = new Set();
  const catalog = observation?.catalog || {};
  const differences = Array.isArray(observation?.differences) ? observation.differences : [];
  if (evaluation?.practicalRecognizabilityVerdict === "REJECT") reasons.add("IDENTITY_REJECT");
  if (evaluation?.practicalRecognizabilityVerdict === "REVIEW") reasons.add("IDENTITY_REVIEW");
  if (evaluation?.catalogQualityVerdict === "FAIL") reasons.add("CATALOG_QUALITY_FAIL");
  if (evaluation?.catalogQualityVerdict === "REVIEW") reasons.add("CATALOG_QUALITY_REVIEW");
  if (catalog.ghostMannequin === "FAIL") reasons.add("GHOST_MANNEQUIN_FAIL");
  if (catalog.presentationTypeObserved && catalog.presentationTypeObserved !== "GHOST_MANNEQUIN" && catalog.presentationTypeObserved !== "PRODUCT_STUDIO") reasons.add("PRESENTATION_NOT_ELIGIBLE");
  for (const flag of ["background", "shapeNaturalness", "garmentVisibility", "composition", "artifacts"]) {
    if (catalog[flag] === "FAIL") reasons.add(`CATALOG_${flag.replace(/[A-Z]/g, letter => `_${letter}`).toUpperCase()}_FAIL`);
  }
  for (const detail of differences) {
    if (detail?.practicalImpact === "IDENTITY_BREAKING") reasons.add("IDENTITY_BREAKING_DIFFERENCE");
    if (detail?.practicalImpact === "UNKNOWN") reasons.add("IDENTITY_UNCERTAIN");
    if (detail?.practicalImpact === "MATERIAL" && ["HIGH", "DEFINING"].includes(detail?.identitySalience) && detail?.evidenceStrength === "CONFIRMED") reasons.add("MATERIAL_HIGH_SALIENCE_DIFFERENCE");
  }
  return [...reasons].sort();
}

function validationDiagnostics({response, parserBranch, disposition, evaluation = null, observation = null, contractCode = null}) {
  const diagnostics = safeResponseDiagnostics(response, response?.__catalogTransportMeta || null);
  diagnostics.responseParserBranch = parserBranch;
  diagnostics.validationDisposition = disposition;
  diagnostics.normalizedVerdict = evaluation ? {
    practicalRecognizabilityVerdict: safeVerdict(evaluation.practicalRecognizabilityVerdict),
    catalogQualityVerdict: safeVerdict(evaluation.catalogQualityVerdict),
    overallVerdict: safeVerdict(evaluation.overallVerdict),
  } : null;
  diagnostics.rejectionReasonCodes = rejectionReasonCodes(observation, evaluation);
  diagnostics.qualityFlags = observation?.catalog ? Object.fromEntries(CATALOG_FLAGS.map(flag => [flag, safeQualityFlag(flag, observation.catalog[flag])])) : null;
  diagnostics.contractCode = SAFE_CONTRACT_CODES.has(contractCode) ? contractCode : null;
  return diagnostics;
}

// The provider's raw JSON is intentionally never persisted.  This bounded
// projection retains the V2.9 evidence fields needed for a later audit while
// excluding transport payloads, image data and unknown provider fields.
function validationObservationForAudit(observation) {
  if (!observation || typeof observation !== "object") return null;
  const text = value => typeof value === "string" ? value.slice(0, 280) : "";
  const v3 = observation.schemaVersion === "catalog-identity-observation-v3.0" || observation.schemaVersion === "catalog-identity-observation-v3.1" || observation.schemaVersion === "catalog-identity-observation-v3.2";
  const detail = value => ({
    id:text(value?.id), featureType:text(value?.featureType),
    originalAppearance:text(value?.originalAppearance), candidateAppearance:text(value?.candidateAppearance),
    differenceType:text(value?.differenceType), visibility:{original:text(value?.visibility?.original),candidate:text(value?.visibility?.candidate)},
    evidenceStrength:text(value?.evidenceStrength), identitySalience:text(value?.identitySalience),
    practicalImpact:text(value?.practicalImpact), impactReason:text(value?.impactReason), uncertaintyReason:text(value?.uncertaintyReason),
    ...(v3 ? {
      identityCritical:text(value?.identityCritical), visualSalience:text(value?.visualSalience),
      mobileVisibility:text(value?.mobileVisibility), readability:text(value?.readability),
      confidence:Number.isFinite(value?.confidence) ? value.confidence : null,
      brandAnchorPreserved:value?.brandAnchorPreserved === true,
      candidateRepresentsDifferentKnownIdentity:value?.candidateRepresentsDifferentKnownIdentity === true,
      decisionRationale:text(value?.decisionRationale),
      ...(observation.schemaVersion === "catalog-identity-observation-v3.2" ? {colourDifferenceCause: value?.colourDifferenceCause && typeof value.colourDifferenceCause === "object" ? {
        kind:text(value.colourDifferenceCause.kind), confidence:Number.isFinite(value.colourDifferenceCause.confidence) ? value.colourDifferenceCause.confidence : null,
        rationale:text(value.colourDifferenceCause.rationale),
      } : null} : {}),
    } : {}),
  });
  return {
    schemaVersion:text(observation.schemaVersion),
    differences:Array.isArray(observation.differences) ? observation.differences.slice(0,32).map(detail) : [],
    catalog:observation.catalog && typeof observation.catalog === "object" ? {
      presentationTypeObserved:text(observation.catalog.presentationTypeObserved), background:text(observation.catalog.background),
      shapeNaturalness:text(observation.catalog.shapeNaturalness), garmentVisibility:text(observation.catalog.garmentVisibility),
      composition:text(observation.catalog.composition), artifacts:text(observation.catalog.artifacts), ghostMannequin:text(observation.catalog.ghostMannequin),
      ...(v3 ? {artifactSeverity:text(observation.catalog.artifactSeverity), artifactRationale:text(observation.catalog.artifactRationale)} : {}),
    } : null,
    unresolvedQuestions:Array.isArray(observation.unresolvedQuestions) ? observation.unresolvedQuestions.slice(0,16).map(text) : [],
    ...(["catalog-identity-observation-v3.1", "catalog-identity-observation-v3.2"].includes(observation.schemaVersion) ? {identityAnchors: observation.identityAnchors && typeof observation.identityAnchors === "object" ? {
      confidence:Number.isFinite(observation.identityAnchors.confidence) ? observation.identityAnchors.confidence : null,
      brandPreserved:observation.identityAnchors.brandPreserved === true,
      categoryPreserved:observation.identityAnchors.categoryPreserved === true,
      silhouettePreserved:observation.identityAnchors.silhouettePreserved === true,
      dominantGraphicPreserved:observation.identityAnchors.dominantGraphicPreserved === true,
      rationale:text(observation.identityAnchors.rationale),
    } : null} : {}),
    ...(observation.schemaVersion === "catalog-identity-observation-v3.2" ? {colourIdentityAnchor: observation.colourIdentityAnchor && typeof observation.colourIdentityAnchor === "object" ? {
      confidence:Number.isFinite(observation.colourIdentityAnchor.confidence) ? observation.colourIdentityAnchor.confidence : null,
      colourFamilyPreserved:observation.colourIdentityAnchor.colourFamilyPreserved === true,
      colourLayoutPreserved:observation.colourIdentityAnchor.colourLayoutPreserved === true,
      materialWashPreserved:observation.colourIdentityAnchor.materialWashPreserved === true,
      rationale:text(observation.colourIdentityAnchor.rationale),
    } : null} : {}),
  };
}

function createFirestoreCatalogJobStore({db, admin}) {
  const jobs = db.collection("catalogPhotoJobs");
  return {
    async reserve(jobId, reservation) {
      return db.runTransaction(async tx => {
        const ref = jobs.doc(jobId), snap = await tx.get(ref);
        const replay = assertSafeReplay(snap.exists ? snap.data() : null, reservation);
        if (replay.kind !== "NOT_FOUND") return replay;
        tx.create(ref, {...reservation, createdAt: FieldValue.serverTimestamp()});
        return {kind: "RESERVED"};
      });
    },
    async update(jobId, patch) { await jobs.doc(jobId).set({...patch, updatedAt: FieldValue.serverTimestamp()}, {merge: true}); },
    async finalize(jobId, patch) { await jobs.doc(jobId).set({...patch, finalizedAt: FieldValue.serverTimestamp()}, {merge: true}); },
    async approve(jobId, {job, candidate, validation, patch}) {
      await db.runTransaction(async tx => {
        const jobRef = jobs.doc(jobId), jobSnap = await tx.get(jobRef);
        if (!jobSnap.exists || jobSnap.data().state === "APPROVED") throw new Error("CATALOG_AI_APPROVAL_REPLAY_OR_MISSING");
        const itemRef = db.collection("users").doc(job.uid).collection("wardrobe").doc(job.itemId);
        const itemSnap = await tx.get(itemRef);
        if (!itemSnap.exists || itemSnap.data().storagePath !== job.sourceStoragePath) throw new Error("CATALOG_AI_ITEM_LINEAGE_CHANGED");
        const currentRevision=Number.isSafeInteger(Number(itemSnap.data().catalogPhotoRevision)) && Number(itemSnap.data().catalogPhotoRevision)>=0 ? Number(itemSnap.data().catalogPhotoRevision) : 0;
        tx.set(itemRef, {...patch, catalogPhoto: {...patch.catalogPhoto, approvedAt: FieldValue.serverTimestamp()}, catalogPhotoRevision:currentRevision+1, catalogPhotoRevisionToken:crypto.randomUUID(), publishedByQueueId:job.queueId || jobId}, {merge: true});
        tx.set(jobRef, {state: "APPROVED", candidate, validation, finalizedAt: FieldValue.serverTimestamp()}, {merge: true});
      });
    },
  };
}

function createFirebaseStorageCatalogAdapter({bucket}) {
  return {
    sourceReader: {async read(path) {
      const file = bucket.file(path);
      const [before] = await file.getMetadata();
      const generation = String(before?.generation || "");
      if (!generation) throw new Error("CATALOG_AI_SOURCE_GENERATION_MISSING");
      const [bytes] = await file.download({ifGenerationMatch: generation});
      const [after] = await file.getMetadata();
      if (String(after?.generation || "") !== generation) throw new Error("CATALOG_AI_SOURCE_GENERATION_CHANGED");
      return {bytes,generation,contentType:before.contentType,catalogUploadMode:before.metadata?.catalogUploadMode};
    }},
    candidateWriter: {async write({job, bytes, contentType, writeKind}) {
      const metadata = await sharp(bytes).metadata();
      const candidateWidth = Number(metadata.width), candidateHeight = Number(metadata.height);
      if (!Number.isInteger(candidateWidth) || !Number.isInteger(candidateHeight) || candidateWidth < 1 || candidateHeight < 1) {
        throw new Error("CATALOG_AI_CANDIDATE_DIMENSIONS_INVALID");
      }
      const id = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 24);
      const queueId = String(job.queueId || job.jobId || "");
      if (!queueId) throw new Error("CATALOG_AI_CANDIDATE_QUEUE_ID_MISSING");
      const path = `wardrobe_ai_candidates/${job.uid}/${job.itemId}/${queueId}/${id}.${writeKind==="verifiedCutout"?"png":"jpg"}`;
      let token = crypto.randomUUID();
      const file=bucket.file(path);
      if(writeKind==="verifiedCutout" && (contentType!=="image/png" || metadata.format!=="png" || !metadata.hasAlpha))
        throw Error("CATALOG_CUTOUT_STORAGE_INVALID");
      try {
        await file.save(bytes, {contentType, ...(writeKind==="verifiedCutout"&&{preconditionOpts:{ifGenerationMatch:0}}),
          metadata: {metadata: {firebaseStorageDownloadTokens: token, catalogPhotoJobId: queueId, sourceSha256: job.sourceSha256}}});
      } catch(error) {
        if(writeKind!=="verifiedCutout"||Number(error.code)!==412)throw error;
        const [existing]=await file.getMetadata();
        const [stored]=await bucket.file(path,{generation:existing.generation}).download();
        if(!stored.equals(bytes)||existing.contentType!==contentType||existing.metadata?.sourceSha256!==job.sourceSha256||
          existing.metadata?.catalogPhotoJobId!==queueId||!existing.metadata?.firebaseStorageDownloadTokens)throw error;
        token=existing.metadata.firebaseStorageDownloadTokens;
      }
      const encoded = encodeURIComponent(path);
      return {id, storagePath: path, candidateWidth, candidateHeight, candidateAspectRatio: candidateWidth / candidateHeight, downloadUrl: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encoded}?alt=media&token=${token}`};
    }},
  };
}

function createNoRetryGeminiTransport({fetchImpl = fetch, getApiKey, providerReady = false, timeoutMs = 90000}) {
  async function jsonBody(response) {
    // Native fetch parses directly from the body stream. The text fallback is
    // retained only for small test doubles and avoids changing the transport
    // contract; it is not used by production Response instances.
    if (typeof response?.json === "function") {
      try { return await response.json(); } catch (_) { return null; }
    }
    try { return JSON.parse(await response.text()); } catch (_) { return null; }
  }
  async function post(payload) {
    if (providerReady !== true) throw new Error("CATALOG_AI_PROVIDER_NOT_RELEASED");
    const key = getApiKey(); // never called while blocked
    const signal = AbortSignal.timeout(timeoutMs);
    let response;
    try {
      response = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/interactions", {method: "POST", signal, headers: {"Content-Type": "application/json", "x-goog-api-key": key, "Api-Revision": "2026-05-20"}, body: JSON.stringify(payload)});
    } catch (e) { throw new Error(`CATALOG_AI_TRANSPORT_AMBIGUOUS:${e?.name || "network"}`); }
    const parsed = await jsonBody(response);
    if (!response.ok) {
      const diagnostics = safeResponseDiagnostics(parsed, {httpStatus: response.status});
      diagnostics.parserReason = "HTTP_NON_SUCCESS";
      throw new CatalogProviderResponseError(`CATALOG_AI_HTTP_${response.status}`, diagnostics);
    }
    if (!parsed || typeof parsed !== "object") throw new CatalogProviderResponseError("CATALOG_AI_RESPONSE_JSON_INVALID", {httpStatus: response.status, parserReason: "RESPONSE_JSON_INVALID"});
    Object.defineProperty(parsed, "__catalogTransportMeta", {value: {httpStatus: response.status}, enumerable: false});
    return parsed;
  }
  // Catalog image generation/Repair uses the documented GenerateContent
  // image response shape. Keep `post` intact for old immutable validation
  // contracts; new generation never routes through Interactions.
  async function postGeneration(payload) {
    if (providerReady !== true) throw new Error("CATALOG_AI_PROVIDER_NOT_RELEASED");
    if (!payload || typeof payload.model !== "string" || !payload.model) throw new Error("CATALOG_AI_GENERATION_MODEL_INVALID");
    const key = getApiKey();
    const signal = AbortSignal.timeout(timeoutMs);
    let response;
    try {
      response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(payload.model)}:generateContent`, {method:"POST",signal,headers:{"Content-Type":"application/json","x-goog-api-key":key},body:JSON.stringify(payload.body)});
    } catch (e) { throw new Error(`CATALOG_AI_TRANSPORT_AMBIGUOUS:${e?.name || "network"}`); }
    const parsed = await jsonBody(response);
    const transportMeta = {httpStatus:response.status, contentType:typeof response?.headers?.get === "function" ? response.headers.get("content-type") || null : null, contentLength:typeof response?.headers?.get === "function" ? response.headers.get("content-length") || null : null};
    if (!response.ok) {
      const diagnostics=safeResponseDiagnostics(parsed,transportMeta); diagnostics.parserReason="HTTP_NON_SUCCESS";
      throw new CatalogProviderResponseError(`CATALOG_AI_HTTP_${response.status}`,diagnostics);
    }
    if (!parsed || typeof parsed !== "object") throw new CatalogProviderResponseError("CATALOG_AI_RESPONSE_JSON_INVALID",{...transportMeta,parserReason:"RESPONSE_JSON_INVALID"});
    Object.defineProperty(parsed,"__catalogTransportMeta",{value:transportMeta,enumerable:false});
    return parsed;
  }
  return {post,postGeneration};
}

function buildGenerationPayload({model, prompt, source, candidateReference = null, imageSize = "1K", thinkingLevel = "minimal", maxOutputTokens, store}) {
  if (thinkingLevel !== undefined && !["minimal","medium","high"].includes(thinkingLevel)) throw new Error("CATALOG_AI_GENERATION_THINKING_INVALID");
  // `thinkingLevel: minimal` is not supported by the deployed image model.
  // The immutable legacy field is validated for lineage but intentionally is
  // not serialized into the GenerateContent contract.
  const parts=[{text:prompt},{inlineData:{mimeType:source.mimeType || "image/jpeg",data:source.bytes.toString("base64")}}];
  if(candidateReference){if(!Buffer.isBuffer(candidateReference.bytes)||!candidateReference.bytes.length)throw new Error("CATALOG_AI_REPAIR_REFERENCE_INVALID");parts.push({inlineData:{mimeType:candidateReference.contentType||candidateReference.mimeType||"image/jpeg",data:candidateReference.bytes.toString("base64")}});}
  const body = {contents:[{role:"user",parts}],generationConfig:{responseModalities:["IMAGE"],imageConfig:{imageSize}}};
  if (store !== undefined && store !== false) throw new Error("CATALOG_AI_GENERATION_STORE_INVALID");
  if (maxOutputTokens !== undefined) {
    if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1536 || maxOutputTokens > 8192) throw new Error("CATALOG_AI_GENERATION_MAX_OUTPUT_TOKENS_INVALID");
    body.generationConfig.maxOutputTokens = maxOutputTokens;
  }
  return {model,body};
}

function buildValidationPayload({model, prompt, schema, source, candidate, maxOutputTokens}) {
  const payload = {model, store: false, input: [{type: "text", text: prompt}, {type: "image", mime_type: source.mimeType || "image/jpeg", data: source.bytes.toString("base64")}, {type: "image", mime_type: candidate.contentType || "image/jpeg", data: candidate.bytes.toString("base64")}], response_format: {type: "text", mime_type: "application/json", schema}};
  // Validation jobs normally leave this undefined to preserve their immutable
  // production snapshot.  A local, explicitly bounded diagnostic may opt in.
  // Reject malformed values before dispatch rather than silently weakening the
  // requested financial guard.
  if (maxOutputTokens !== undefined) {
    if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 256 || maxOutputTokens > 8192) throw new Error("CATALOG_AI_VALIDATION_MAX_OUTPUT_TOKENS_INVALID");
    payload.generation_config = {max_output_tokens: maxOutputTokens};
  }
  return payload;
}

function createGeminiAdapters({transport, v32Transport = null, generationPrompt, validationPrompt, validationSchema, normalizeAndEvaluate}) {
  return {
    generator: {
      // The caller may pre-build this value for a narrowly allowlisted audit.
      // The exact same string is then put into the provider payload; there is
      // no separate repair-prompt construction path.
      preparePrompt: ({job}) => generationPrompt(job),
      async generate({job, source, candidateReference = null, prompt = null}) {
      const exactPrompt = prompt == null ? generationPrompt(job) : prompt;
      if (typeof exactPrompt !== "string" || !exactPrompt.length) throw new Error("CATALOG_AI_GENERATION_PROMPT_INVALID");
      const payload=buildGenerationPayload({model: job.generationModel, prompt: exactPrompt, source, candidateReference, imageSize: job.imageSize, thinkingLevel: job.generationThinkingLevel, maxOutputTokens: job.generationMaxOutputTokens, store: job.localOnlyStoreResponse});
      const response = typeof transport.postGeneration === "function" ? await transport.postGeneration(payload,{job}) : await transport.post(payload,{job});
      return parseGeneratedImage(response);
    }},
    validator: {async validate({job, source, candidate}) {
      // V3.2 is explicitly routed through Gemini GenerateContent.  Older
      // immutable jobs retain the historical Interactions transport unchanged.
      if (job?.validationPolicyVersion === "carbon-v3.2") {
        if (!v32Transport || typeof v32Transport.validate !== "function") throw new Error("CATALOG_AI_V32_TRANSPORT_UNAVAILABLE");
        const response = await v32Transport.validate({requestId: typeof job.validationRequestId === "string" && job.validationRequestId ? job.validationRequestId : crypto.randomUUID(), promptKind: "FIRST", modelId: job.validationModel, source: job.sourceStoragePath, candidate: candidate.storagePath || candidate.id || "candidate", sourceBytes: source.bytes, candidateBytes: candidate.bytes, sourceMimeType: source.mimeType || source.contentType, candidateMimeType: candidate.contentType, maxOutputTokens: 4096, wardrobeTypeSnapshot: job.wardrobeTypeSnapshot || null});
        const observation = response?.observation;
        if (!observation || typeof observation !== "object") throw new CatalogProviderResponseError("CATALOG_AI_VALIDATION_OUTPUT_MISSING", {httpStatus:null, parserReason:"V32_OUTPUT_MISSING"});
        let evaluation;
        try { evaluation = normalizeAndEvaluate({rawResponse: null, text: JSON.stringify(observation), job}); }
        catch (_) { throw new CatalogProviderResponseError("CATALOG_AI_VALIDATION_CONTRACT_INVALID", {httpStatus:null, parserReason:"V32_CONTRACT_INVALID"}); }
        const publishable = evaluation?.practicalRecognizabilityVerdict === "ACCEPT" && evaluation?.catalogQualityVerdict === "PASS" && evaluation?.overallVerdict === "PASS";
        const practical = safeVerdict(evaluation.practicalRecognizabilityVerdict), quality = safeVerdict(evaluation.catalogQualityVerdict), overall = safeVerdict(evaluation.overallVerdict);
        const rejectionReasonCodes = evaluation?.review?.reason ? [String(evaluation.review.reason)] : [];
        const diagnostics = {httpStatus:200, providerInteractionIdPresent:typeof response.providerInteractionId === "string", responseStatus:"COMPLETED", responseParserBranch:"GENERATE_CONTENT_JSON", validationDisposition:publishable?"ACCEPT_PASS":practical === "REJECT"?"EXPLICIT_REJECT":"NOT_ACCEPT_PASS", normalizedVerdict:{practicalRecognizabilityVerdict:practical,catalogQualityVerdict:quality,overallVerdict:overall}, rejectionReasonCodes, qualityFlags:null, contractCode:null, usageMetadataPresent:!!response.usage};
        return {...evaluation, usageMetadata:response.usage || null, diagnostics, validationOutcome:{practicalRecognizabilityVerdict:practical,catalogQualityVerdict:quality,overallVerdict:overall,disposition:diagnostics.validationDisposition,rejectionReasonCodes}, validationObservation:validationObservationForAudit(observation)};
      }
      const schema = typeof validationSchema === "function" ? validationSchema(job) : validationSchema;
      const response = await transport.post(buildValidationPayload({model: job.validationModel, prompt: validationPrompt(job), schema, source, candidate, maxOutputTokens: job.validationMaxOutputTokens}), {job});
      const extracted = outputTextResult(response);
      if (typeof extracted.text !== "string") {
        throw new CatalogProviderResponseError("CATALOG_AI_VALIDATION_OUTPUT_MISSING", validationDiagnostics({response, parserBranch: extracted.branch, disposition: "OUTPUT_MISSING"}));
      }
      let observation;
      try {
        observation = JSON.parse(extracted.text);
      } catch (_) {
        throw new CatalogProviderResponseError("CATALOG_AI_VALIDATION_JSON_INVALID", validationDiagnostics({response, parserBranch: extracted.branch, disposition: "MALFORMED_JSON"}));
      }
      let evaluation;
      try {
        evaluation = normalizeAndEvaluate({rawResponse: response, text: extracted.text, job});
      } catch (error) {
        throw new CatalogProviderResponseError("CATALOG_AI_VALIDATION_CONTRACT_INVALID", validationDiagnostics({response, parserBranch: extracted.branch, disposition: "INVALID_CONTRACT", observation, contractCode: String(error?.message || "")}));
      }
      const publishable = evaluation?.practicalRecognizabilityVerdict === "ACCEPT" && evaluation?.catalogQualityVerdict === "PASS" && evaluation?.overallVerdict === "PASS";
      const diagnostics = validationDiagnostics({response, parserBranch: extracted.branch, disposition: publishable ? "ACCEPT_PASS" : evaluation?.practicalRecognizabilityVerdict === "REJECT" ? "EXPLICIT_REJECT" : "NOT_ACCEPT_PASS", evaluation, observation});
      const validationOutcome = {
        practicalRecognizabilityVerdict: diagnostics.normalizedVerdict.practicalRecognizabilityVerdict,
        catalogQualityVerdict: diagnostics.normalizedVerdict.catalogQualityVerdict,
        overallVerdict: diagnostics.normalizedVerdict.overallVerdict,
        disposition: diagnostics.validationDisposition,
        rejectionReasonCodes: diagnostics.rejectionReasonCodes,
      };
      return {...evaluation, usageMetadata: usageMetadataOf(response), diagnostics, validationOutcome, validationObservation: validationObservationForAudit(observation)};
    }},
  };
}

module.exports = {CatalogProviderResponseError, safeResponseDiagnostics, parseGeneratedImage, outputTextOf, outputTextResult, usageMetadataOf, validationDiagnostics, validationObservationForAudit, createFirestoreCatalogJobStore, createFirebaseStorageCatalogAdapter, createNoRetryGeminiTransport, buildGenerationPayload, buildValidationPayload, createGeminiAdapters};
