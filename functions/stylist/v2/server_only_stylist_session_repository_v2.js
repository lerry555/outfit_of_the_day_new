"use strict";

const {createHash} = require("node:crypto");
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

  const api = {
    async get({uid, chatId, turnId = null}) {
      ({uid, chatId} = validateIdentity(uid, chatId));
      const {sessionRef} = refs(uid, chatId);
      const snapshot = await sessionRef.get();
      if (!snapshot.exists) return null;
      const raw = snapshot.data();
      const record = decodeSessionDocument(raw, {uid, chatId});
      if (turnId && raw.outfitTimeouts) {
        const key = timeoutKey(turnId);
        const prior = timeoutReceipts(raw).find(entry => entry.key === key);
        if (prior) record.outfitTimeout = {revision: prior.revision, until: prior.until};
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
        if (state.revision !== expectedRevision || state.replay.turns.some(t => t.turnId === turnId) ||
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

    async commitTurn({uid, chatId, turnId, expectedRevision, nextState, result}) {
      ({uid, chatId} = validateIdentity(uid, chatId));
      turnId = requiredId(turnId, "turn_id");
      const {sessionRef, turnRef} = refs(uid, chatId, turnId);
      return db.runTransaction(async (transaction) => {
        const [priorTurn, currentSnapshot] = typeof transaction.getAll === "function" ?
          await transaction.getAll(turnRef, sessionRef) : [await transaction.get(turnRef)];
        if (priorTurn.exists) {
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
        const raw = snapshot.data();
        const current = decodeSessionDocument(raw, {uid, chatId});
        const timeouts = timeoutReceipts(raw);
        const key = timeouts.length && timeoutKey(turnId);
        // An earlier success has priority above. A late worker must not mutate
        // an outfit after delivery of a terminal failure for this same turn.
        if (current.state.revision !== expectedRevision ||
            timeouts.some(entry => entry.key === key)) {
          throw new StylistSessionRepositoryV2Error("SESSION_CONFLICT");
        }

        const timestamp = now();
        const encoded = encodeSessionDocument({
          uid,
          state: validatedNext,
          createdAt: current.createdAt ?? timestamp,
          updatedAt: timestamp,
        });
        if (timeouts.length) encoded.outfitTimeouts = timeouts;
        transaction.set(sessionRef, encoded);
        transaction.create(
          turnRef,
          encodeTurnReceipt({
            uid,
            chatId,
            turnId,
            result,
            resultingSessionRevision: validatedNext.revision,
            createdAt: timestamp,
          }),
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
