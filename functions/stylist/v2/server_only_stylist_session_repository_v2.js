"use strict";

const {createHash, randomUUID} = require("node:crypto");
const {STREAM_LEASE_MS, MAX_STREAM_ABORTS, streamFailureTextV2, safePrefixV2,
  validStreamFinalV2, streamPublicDocumentV2} = require("./stylist_semantic_stream_v2");
const {
  bootstrapExistingChatV2,
  clone,
  createEmptySessionStateV2,
  validateStylistSessionStateV2,
} = require("./stylist_session_state_v2");
const {
  StylistSessionRepositoryV2Error,
  decodeSessionDocument,
  decodeTurnReceipt,
  encodeSessionDocument,
  encodeTurnReceipt,
  validateCommitInput,
} = require("./stylist_session_repository_v2");

function requiredId(value, label) {
  const text = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(text)) {
    throw new StylistSessionRepositoryV2Error("SESSION_MALFORMED", `invalid_${label}`);
  }
  return text;
}

// The mobile job is consumable and client-writable. Keep only bounded
// fingerprints in the server envelope, outside chat history and model input.
const MAX_TIMEOUT_RECEIPTS = 8;
const timeoutKey = id => createHash("sha256").update(id).digest("hex");
function timeoutReceipts(raw) {
  return Array.isArray(raw?.outfitTimeouts) ? raw.outfitTimeouts.slice(-MAX_TIMEOUT_RECEIPTS) : [];
}
function streamAborts(raw) {
  return Array.isArray(raw?.streamAborts) ? raw.streamAborts.slice(-MAX_STREAM_ABORTS) : [];
}
function rememberStreamAbort(raw, turnId) {
  return [...streamAborts(raw).filter(key => key !== timeoutKey(turnId)), timeoutKey(turnId)].slice(-MAX_STREAM_ABORTS);
}

function validateIdentity(uid, chatId) {
  return {
    uid: requiredId(uid, "owner_uid"),
    chatId: requiredId(chatId, "chat_id"),
  };
}

function normalizeBootstrapState(chatId, bootstrapState) {
  const state = validateStylistSessionStateV2(
    bootstrapState || createEmptySessionStateV2(chatId),
  );
  if (state.chatId !== chatId) {
    throw new StylistSessionRepositoryV2Error(
      "SESSION_MALFORMED",
      "bootstrap_chat_id_mismatch",
    );
  }
  return clone(state);
}

function serverOnlySessionPathV2(uid, chatId, turnId = null) {
  ({uid, chatId} = validateIdentity(uid, chatId));
  const base = `stylistSessionsV2Server/${uid}/sessions/${chatId}`;
  return turnId ? `${base}/turns/${requiredId(turnId, "turn_id")}` : base;
}

function createServerOnlyFirestoreStylistSessionRepositoryV2(
  db,
  {now = () => Date.now()} = {},
) {
  if (!db || typeof db.collection !== "function" || typeof db.runTransaction !== "function") {
    throw new Error("stylist_session_v2_server_only_repository_requires_admin_firestore");
  }

  function refs(uid, chatId, turnId = null) {
    ({uid, chatId} = validateIdentity(uid, chatId));
    const sessionRef = db
      .collection("stylistSessionsV2Server")
      .doc(uid)
      .collection("sessions")
      .doc(chatId);
    return {
      sessionRef,
      turnRef: turnId ? sessionRef.collection("turns").doc(requiredId(turnId, "turn_id")) : null,
    };
  }
  function publicStreamRef(uid, turnId) {
    return db.collection("users").doc(uid).collection("stylistTurnStreamsV2").doc(requiredId(turnId, "turn_id"));
  }
  function recordStreamAbort(transaction, uid, lock) {
    transaction.set(publicStreamRef(uid, lock.turnId), streamPublicDocumentV2(lock, "failed", streamFailureTextV2(lock)));
    // Keep an immutable private negative receipt, even after the bounded
    // fast-rejection ring/public preview is deleted or expired.
    transaction.create(refs(uid, lock.chatId, lock.turnId).turnRef, {
      schemaVersion: "stream_abort_v1", ownerUid: uid, chatId: lock.chatId, turnId: lock.turnId,
      expectedRevision: lock.expectedRevision, failureText: streamFailureTextV2(lock),
    });
  }
  function closeExpiredStream(transaction, uid, raw, timestamp) {
    const lock = raw?.semanticStream;
    if (!lock || lock.expiresAt > timestamp) return raw;
    recordStreamAbort(transaction, uid, lock);
    const next = {...raw, streamAborts: rememberStreamAbort(raw, lock.turnId)};
    delete next.semanticStream;
    return next;
  }

  const api = {
    async get({uid, chatId, turnId = null}) {
      ({uid, chatId} = validateIdentity(uid, chatId));
      const {sessionRef, turnRef} = refs(uid, chatId, turnId);
      const snapshot = await sessionRef.get();
      if (!snapshot.exists) return null;
      const raw = snapshot.data();
      const record = decodeSessionDocument(raw, {uid, chatId});
      if (turnId && raw.outfitTimeouts) {
        const key = timeoutKey(turnId);
        const prior = timeoutReceipts(raw).find(entry => entry.key === key);
        if (prior) record.outfitTimeout = {revision: prior.revision, until: prior.until};
      }
      if (raw.semanticStream) record.semanticStream = {turnId: raw.semanticStream.turnId,
        expiresAt: raw.semanticStream.expiresAt};
      if (turnId && (streamAborts(raw).length || raw.semanticStream?.turnId === turnId)) {
        const receipt = (await turnRef.get()).data();
        if (receipt?.schemaVersion === "stream_abort_v1") record.streamAborted = receipt.failureText || true;
        else if (raw.semanticStream?.turnId === turnId && raw.semanticStream.expiresAt <= now()) {
          record.streamAborted = streamFailureTextV2(raw.semanticStream);
        }
      }
      return record;
    },

    async recordOutfitTimeout({uid, chatId, turnId, expectedRevision, job, value}) {
      const {sessionRef} = refs(uid, chatId, turnId);
      const key = timeoutKey(turnId);
      return db.runTransaction(async transaction => {
        const raw = (await transaction.get(sessionRef)).data();
        const {state} = decodeSessionDocument(raw, {uid, chatId});
        const prior = timeoutReceipts(raw);
        if (raw.semanticStream || state.revision !== expectedRevision || state.replay.turns.some(t => t.turnId === turnId) ||
            prior.some(entry => entry.key === key)) return false;
        const receipt = {key, revision: state.revision, until: value.result.outfitRetryExpiresAtMs};
        transaction.create(job, value);
        transaction.set(sessionRef, {...raw, outfitTimeouts: [...prior.slice(1 - MAX_TIMEOUT_RECEIPTS), receipt]});
        return true;
      });
    },

    async ensure({uid, chatId, bootstrapState = null}) {
      ({uid, chatId} = validateIdentity(uid, chatId));
      const state = normalizeBootstrapState(chatId, bootstrapState);
      const {sessionRef} = refs(uid, chatId);
      return db.runTransaction(async (transaction) => {
        const existing = await transaction.get(sessionRef);
        if (existing.exists) {
          return {
            created: false,
            ...decodeSessionDocument(existing.data(), {uid, chatId}),
          };
        }
        const timestamp = now();
        const encoded = encodeSessionDocument({
          uid,
          state,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        transaction.create(sessionRef, encoded);
        return {
          created: true,
          ...decodeSessionDocument(encoded, {uid, chatId}),
        };
      });
    },

    async ensureFromLegacy({uid, chatId, bootstrapInput}) {
      const state = bootstrapExistingChatV2({
        ...clone(bootstrapInput || {}),
        chatId,
      });
      return api.ensure({uid, chatId, bootstrapState: state});
    },

    // Atomically claim this canonical revision and expose one immutable,
    // validated sentence. No client can create or mutate the stream document.
    // This is a staged approval, not yet a final outfit-state mutation.
    async reserveStreamPrefix({uid, chatId, turnId, expectedRevision, prefix, kind="outfit"}) {
      ({uid, chatId} = validateIdentity(uid, chatId));
      turnId = requiredId(turnId, "turn_id");
      if (!safePrefixV2(prefix) || !["outfit","plain_advice","weather_fact"].includes(kind)) throw new TypeError("invalid_stream_prefix");
      const {sessionRef, turnRef} = refs(uid, chatId, turnId);
      const streamRef = publicStreamRef(uid, turnId);
      const token = randomUUID();
      return db.runTransaction(async transaction => {
        const [receipt, session, stream] = await Promise.all([transaction.get(turnRef), transaction.get(sessionRef), transaction.get(streamRef)]);
        if (receipt.exists || !session.exists || stream.exists) return null;
        let raw = session.data();
        const {state} = decodeSessionDocument(raw, {uid, chatId});
        const timestamp = now();
        if (state.revision !== expectedRevision || timeoutReceipts(raw).some(x => x.key === timeoutKey(turnId)) ||
            streamAborts(raw).includes(timeoutKey(turnId)) || raw.semanticStream?.expiresAt > timestamp) return null;
        raw = closeExpiredStream(transaction, uid, raw, timestamp);
        const lock = {chatId, turnId, expectedRevision, prefix, kind, expiresAt: timestamp + STREAM_LEASE_MS, token};
        transaction.set(sessionRef, {...raw, semanticStream: lock});
        transaction.create(streamRef, streamPublicDocumentV2(lock));
        return {token, prefix, kind};
      });
    },

    async appendStreamPrefix({uid, chatId, turnId, token, prefix}) {
      ({uid, chatId} = validateIdentity(uid, chatId));
      if (!safePrefixV2(prefix)) return false;
      const {sessionRef} = refs(uid, chatId, turnId);
      return db.runTransaction(async transaction => {
        const snapshot = await transaction.get(sessionRef);
        const raw = snapshot.data(), lock = raw?.semanticStream;
        if (!lock || lock.turnId !== turnId || lock.token !== token || lock.expiresAt <= now() ||
            !validStreamFinalV2(lock.prefix, prefix) || prefix === lock.prefix) return false;
        const nextLock = {...lock,prefix};
        transaction.set(sessionRef,{...raw,semanticStream:nextLock});
        transaction.set(publicStreamRef(uid,turnId),streamPublicDocumentV2(nextLock));
        return true;
      });
    },

    async recoverStreamPrefix({uid, chatId, turnId}) {
      ({uid, chatId} = validateIdentity(uid, chatId));
      const {sessionRef, turnRef} = refs(uid, chatId, turnId);
      return db.runTransaction(async transaction => {
        const [session, receipt, publicDoc] = await Promise.all([transaction.get(sessionRef), transaction.get(turnRef), transaction.get(publicStreamRef(uid, turnId))]);
        if (!session.exists) return null;
        const raw = session.data(), saved = receipt.data(), published = publicDoc.data();
        if (saved?.schemaVersion === "stream_abort_v1") return {status: "failed", text: saved.failureText};
        if (receipt.exists && (saved?.semanticStreamCommitted === true || (published?.chatId === chatId && published.status === "done"))) {
          return {status: "done", result: decodeTurnReceipt(saved,{uid,chatId,turnId}).result};
        }
        const lock = raw.semanticStream;
        if (lock?.turnId !== turnId) return null;
        if (lock.expiresAt > now()) return {status: "streaming"};
        const next = closeExpiredStream(transaction, uid, raw, now());
        transaction.set(sessionRef, next);
        return {status: "failed", text: streamFailureTextV2(lock)};
      });
    },

    async abortStreamPrefix({uid, chatId, turnId, token}) {
      ({uid, chatId} = validateIdentity(uid, chatId));
      const {sessionRef} = refs(uid, chatId, turnId);
      return db.runTransaction(async transaction => {
        const snapshot = await transaction.get(sessionRef);
        if (!snapshot.exists) return false;
        const raw = snapshot.data();
        const lock = raw.semanticStream;
        if (!lock || lock.turnId !== turnId || lock.token !== token) return false;
        recordStreamAbort(transaction, uid, lock);
        const next = {...raw, streamAborts: rememberStreamAbort(raw, turnId)};
        delete next.semanticStream;
        transaction.set(sessionRef, next);
        return true;
      });
    },

    async commitTurn({uid, chatId, turnId, expectedRevision, nextState, result, streamToken = null}) {
      ({uid, chatId} = validateIdentity(uid, chatId));
      turnId = requiredId(turnId, "turn_id");
      const {sessionRef, turnRef} = refs(uid, chatId, turnId);
      return db.runTransaction(async (transaction) => {
        const [priorTurn, currentSnapshot] = typeof transaction.getAll === "function" ?
          await transaction.getAll(turnRef, sessionRef) : [await transaction.get(turnRef)];
        if (priorTurn.exists) {
          if (priorTurn.data()?.schemaVersion === "stream_abort_v1") throw new StylistSessionRepositoryV2Error("SESSION_CONFLICT", "stream_turn_aborted");
          const decoded = decodeTurnReceipt(priorTurn.data(), {uid, chatId, turnId});
          return {
            replayed: true,
            result: decoded.result,
            resultingSessionRevision: decoded.resultingSessionRevision,
          };
        }

        const validatedNext = validateCommitInput({
          chatId,
          turnId,
          expectedRevision,
          nextState,
          result,
        });
        const snapshot = currentSnapshot || await transaction.get(sessionRef);
        if (!snapshot.exists) {
          throw new StylistSessionRepositoryV2Error("SESSION_NOT_FOUND");
        }
        let raw = snapshot.data();
        const current = decodeSessionDocument(raw, {uid, chatId});
        const timeouts = timeoutReceipts(raw);
        const key = timeouts.length && timeoutKey(turnId);
        // An earlier success has priority above. A late worker must not mutate
        // an outfit after delivery of a terminal failure for this same turn.
        if (current.state.revision !== expectedRevision ||
            timeouts.some(entry => entry.key === key) || streamAborts(raw).includes(timeoutKey(turnId))) {
          throw new StylistSessionRepositoryV2Error("SESSION_CONFLICT");
        }

        const timestamp = now();
        const lock = raw.semanticStream;
        if (streamToken) {
          if (!lock || lock.turnId !== turnId || lock.token !== streamToken || lock.expiresAt <= timestamp ||
              lock.expectedRevision !== expectedRevision || !validStreamFinalV2(lock.prefix, result.assistantText)) {
            throw new StylistSessionRepositoryV2Error("SESSION_CONFLICT", "stream_commit_mismatch");
          }
          transaction.set(publicStreamRef(uid, turnId), streamPublicDocumentV2(lock, "done", result.assistantText));
        } else if (lock) {
          if (lock.turnId === turnId || lock.expiresAt > timestamp) throw new StylistSessionRepositoryV2Error("SESSION_CONFLICT", "stream_turn_in_progress");
          raw = closeExpiredStream(transaction, uid, raw, timestamp);
        }
        const encoded = encodeSessionDocument({
          uid,
          state: validatedNext,
          createdAt: current.createdAt ?? timestamp,
          updatedAt: timestamp,
        });
        if (timeouts.length) encoded.outfitTimeouts = timeouts;
        if (streamAborts(raw).length) encoded.streamAborts = streamAborts(raw);
        transaction.set(sessionRef, encoded);
        transaction.create(
          turnRef,
          {...encodeTurnReceipt({
            uid,
            chatId,
            turnId,
            result,
            resultingSessionRevision: validatedNext.revision,
            createdAt: timestamp,
          }), ...(streamToken ? {semanticStreamCommitted:true} : {})},
        );
        return {
          replayed: false,
          result: clone(result),
          resultingSessionRevision: validatedNext.revision,
        };
      });
    },
  };

  return api;
}

module.exports = {
  createServerOnlyFirestoreStylistSessionRepositoryV2,
  serverOnlySessionPathV2,
};
