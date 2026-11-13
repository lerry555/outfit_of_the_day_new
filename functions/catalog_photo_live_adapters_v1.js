"use strict";

// Live-capable ports for the catalog runtime. They perform no work on import.
// The caller must supply a code-owned providerReady=true release binding.
const crypto = require("crypto");
const sharp = require("sharp");
const {FieldValue}=require("firebase-admin/firestore");
const {assertSafeReplay} = require("./catalog_photo_runtime_v1");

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
        tx.set(itemRef, {...patch, catalogPhoto: {...patch.catalogPhoto, approvedAt: FieldValue.serverTimestamp()}}, {merge: true});
        tx.set(jobRef, {state: "APPROVED", candidate, validation, finalizedAt: FieldValue.serverTimestamp()}, {merge: true});
      });
    },
  };
}

function createFirebaseStorageCatalogAdapter({bucket}) {
  return {
    sourceReader: {async read(path) { const [bytes] = await bucket.file(path).download(); return {bytes}; }},
    candidateWriter: {async write({job, bytes, contentType}) {
      const metadata = await sharp(bytes).metadata();
      const candidateWidth = Number(metadata.width), candidateHeight = Number(metadata.height);
      if (!Number.isInteger(candidateWidth) || !Number.isInteger(candidateHeight) || candidateWidth < 1 || candidateHeight < 1) {
        throw new Error("CATALOG_AI_CANDIDATE_DIMENSIONS_INVALID");
      }
      const id = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 24);
      const path = `wardrobe_ai_candidates/${job.uid}/${job.itemId}/${job.jobId}/${id}.jpg`;
      const token = crypto.randomUUID();
      await bucket.file(path).save(bytes, {contentType, metadata: {metadata: {firebaseStorageDownloadTokens: token, catalogPhotoJobId: job.jobId, sourceSha256: job.sourceSha256}}});
      const encoded = encodeURIComponent(path);
      return {id, storagePath: path, candidateWidth, candidateHeight, candidateAspectRatio: candidateWidth / candidateHeight, downloadUrl: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encoded}?alt=media&token=${token}`};
    }},
  };
}

function createNoRetryGeminiTransport({fetchImpl = fetch, getApiKey, providerReady = false, timeoutMs = 90000}) {
  async function post(payload) {
    if (providerReady !== true) throw new Error("CATALOG_AI_PROVIDER_NOT_RELEASED");
    const key = getApiKey(); // never called while blocked
    const signal = AbortSignal.timeout(timeoutMs);
    let response;
    try {
      response = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/interactions", {method: "POST", signal, headers: {"Content-Type": "application/json", "x-goog-api-key": key, "Api-Revision": "2026-05-20"}, body: JSON.stringify(payload)});
    } catch (e) { throw new Error(`CATALOG_AI_TRANSPORT_AMBIGUOUS:${e?.name || "network"}`); }
    const raw = await response.text();
    if (!response.ok) throw new Error(`CATALOG_AI_HTTP_${response.status}`);
    try { return JSON.parse(raw); } catch (_) { throw new Error("CATALOG_AI_RESPONSE_JSON_INVALID"); }
  }
  return {post};
}

function buildGenerationPayload({model, prompt, source, imageSize = "1K", thinkingLevel = "minimal"}) {
  // These are documented Image Generation / Interactions fields.  Do not add
  // a guessed max-output-token field here: the image endpoint does not expose
  // a documented hard billing cap for all generated/thinking output.
  return {
    model,
    input: [{type: "text", text: prompt}, {type: "image", mime_type: source.mimeType || "image/jpeg", data: source.bytes.toString("base64")}],
    response_format: {type: "image", mime_type: "image/jpeg", image_size: imageSize},
    generation_config: {thinking_level: thinkingLevel},
  };
}

function buildValidationPayload({model, prompt, schema, source, candidate}) {
  return {model, input: [{type: "text", text: prompt}, {type: "image", mime_type: source.mimeType || "image/jpeg", data: source.bytes.toString("base64")}, {type: "image", mime_type: candidate.contentType || "image/jpeg", data: candidate.bytes.toString("base64")}], response_format: {type: "text", mime_type: "application/json", schema}};
}

function createGeminiAdapters({transport, generationPrompt, validationPrompt, validationSchema, normalizeAndEvaluate}) {
  return {
    generator: {async generate({job, source}) {
      const response = await transport.post(buildGenerationPayload({model: job.generationModel, prompt: generationPrompt(job), source, imageSize: job.imageSize, thinkingLevel: job.generationThinkingLevel}), {job});
      const data = response?.output_image?.data;
      if (typeof data !== "string" || !data) throw new Error("CATALOG_AI_IMAGE_OUTPUT_MISSING");
      return {bytes: Buffer.from(data, "base64"), contentType: "image/jpeg", raw: response};
    }},
    validator: {async validate({job, source, candidate}) {
      const response = await transport.post(buildValidationPayload({model: job.validationModel, prompt: validationPrompt(job), schema: validationSchema, source, candidate}), {job});
      if (typeof response?.output_text !== "string") throw new Error("CATALOG_AI_VALIDATION_OUTPUT_MISSING");
      return normalizeAndEvaluate({rawResponse: response, text: response.output_text, job});
    }},
  };
}

module.exports = {createFirestoreCatalogJobStore, createFirebaseStorageCatalogAdapter, createNoRetryGeminiTransport, buildGenerationPayload, buildValidationPayload, createGeminiAdapters};
