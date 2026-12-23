"use strict";

const {AsyncLocalStorage} = require("node:async_hooks");
const {scopedLocationQueryV2, parseCountryScopedLocationQueryV2} = require("./guarded_location_resolver_v2");
const {
  localCountryLocationHintV2,
  locationIsTooBroadForWeatherV2,
} = require("./open_meteo_ports_v2");
const {
  createStylistChatV2Handler,
  safeId,
} = require("./stylist_production_bridge_one_brain_v2");

function cleanTextV2(value, max = 3000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizeActivityFirstLocationOrderV2(value) {
  const raw = cleanTextV2(value);
  if (!raw) return raw;
  const pattern = /\b(idem|ideme|pojdem|pojdeme|chystam\s+sa|chystám\s+sa|chystame\s+sa|chystáme\s+sa)\s+(?:na|za)\s+(turu|túru|turistiku|vylet|výlet|koncert|festival|svadbu|pohovor|ples|lyzovacku|lyžovačku)\s+(do|na|v|vo)\s+(.+?)(?=\s+(?:a\s+)?(?:neviem|netusim|netuším|chcem|potrebujem|co|čo)\b|[,!?]|$)/iu;
  return raw.replace(pattern, (_match, verb, activity, locationPreposition, location) =>
    `${verb} ${locationPreposition} ${String(location).trim()} na ${activity}`);
}

function qualifyPendingLocationQueryV2(query, sessionState) {
  const raw = cleanTextV2(query, 240);
  if (!raw || parseCountryScopedLocationQueryV2(raw).countryCode) return raw;
  const pendingField = sessionState?.conversationMemory?.pendingQuestion?.field || null;
  if (!["destination", "eventLocation"].includes(pendingField)) return raw;
  const parent = sessionState?.context?.[pendingField] || null;
  const countryCode = String(parent?.countryCode || "").trim().toUpperCase();
  if (!locationIsTooBroadForWeatherV2(parent) || !/^[A-Z]{2}$/.test(countryCode)) return raw;
  return scopedLocationQueryV2(raw, countryCode);
}

async function initialSessionV2(sessionRepository, data, context) {
  const uid = cleanTextV2(context?.auth?.uid, 180);
  if (!uid || !sessionRepository || typeof sessionRepository.get !== "function") return null;
  const ids = [data?.v2SessionId || data?.chatId, data?.previousV2SessionId]
    .map(safeId)
    .filter(Boolean);
  for (const chatId of ids) {
    try {
      const existing = await sessionRepository.get({uid, chatId,
        turnId: safeId(data?.turnId || data?.notifyJobId || data?.requestId)});
      if (existing?.state || chatId === ids.at(-1)) return {uid, chatId, record: existing || null};
    } catch (_) {}
  }
  return null;
}

function createGroundedStylistChatV2Handler({
  handlerFactory = createStylistChatV2Handler,
  locationResolver,
  sessionRepository,
  ...dependencies
} = {}) {
  if (!locationResolver || typeof locationResolver.resolve !== "function") {
    throw new TypeError("stylist_v2_grounding_location_resolver_required");
  }
  if (!sessionRepository || typeof sessionRepository.get !== "function") {
    throw new TypeError("stylist_v2_grounding_session_repository_required");
  }
  if (typeof handlerFactory !== "function") {
    throw new TypeError("stylist_v2_grounding_handler_factory_required");
  }

  const turnContext = new AsyncLocalStorage();
  const contextualLocationResolver = Object.freeze({
    async resolveContextualLocality(query, ambiguous, cue, userInput) {
      if (typeof locationResolver.resolveContextualLocality !== "function") return null;
      const sessionState = turnContext.getStore()?.sessionState || null;
      const qualified = qualifyPendingLocationQueryV2(query, sessionState);
      if (qualified && qualified !== query) return null;
      return locationResolver.resolveContextualLocality(query, ambiguous, cue, userInput);
    },
    async resolve(query, options) {
      const sessionState = turnContext.getStore()?.sessionState || null;
      const contextualQuery = qualifyPendingLocationQueryV2(query, sessionState);
      if (contextualQuery && contextualQuery !== query) {
        try {
          const contextual = await locationResolver.resolve(contextualQuery, options);
          if (contextual) return contextual;
        } catch (_) {}
        // A refinement of a broad parent country must never silently escape
        // that country just because the scoped provider lookup returned no hit.
        // Only an explicit new country (for example "Kanada") may fall back to
        // an unscoped lookup and replace the previous country context.
        if (!localCountryLocationHintV2(query)) return null;
      }
      return locationResolver.resolve(query, options);
    },
  });
  const handler = handlerFactory({
    ...dependencies,
    locationResolver: contextualLocationResolver,
    sessionRepository,
  });

  const inFlight = new Map();
  const recentTerminalFailures = new Map();
  const replayClock = dependencies.clock || Date.now;
  const FAILURE_REPLAY_MS = 90_000;
  const MAX_FAILURE_REPLAYS = 256;
  async function run(data, context, retry = null) {
    const initial = await initialSessionV2(sessionRepository, data, context);
    if (retry && initial?.chatId === retry.session && !initial.record?.outfitTimeout &&
        !initial.record?.state?.replay?.turns?.some((entry) => entry.turnId === retry.turn)) {
      // A transport retry of the same turn can reuse a finished failure.
      // A durable success from another instance always wins.
      const saved = recentTerminalFailures.get(retry.key);
      if (saved && replayClock() < saved.until) return structuredClone(saved.result);
      recentTerminalFailures.delete(retry.key);
    }
    const originalMessage = cleanTextV2(data?.message);
    const normalizedMessage = normalizeActivityFirstLocationOrderV2(originalMessage);
    const nextData = normalizedMessage && normalizedMessage !== originalMessage ?
      {...(data || {}), message: normalizedMessage} : data;
    // The internal arguments never come from client-supplied state. Keep the
    // user's wording separate from the geocoding word-order normalization.
    return turnContext.run({sessionState: initial?.record?.state}, () => handler(nextData, context, initial, originalMessage));
  }
  return async function groundedStylistChatV2(data, context) {
    const uid = context?.auth?.uid;
    const session = safeId(data?.v2SessionId || data?.chatId);
    const turn = safeId(data?.turnId || data?.notifyJobId || data?.requestId);
    if (!uid || !session || !turn) return run(data, context);
    // Within a warm instance share model work. The transaction still arbitrates
    // cross-instance retries and delivery after this promise has settled.
    const key = JSON.stringify([uid, session, turn, safeId(data?.notifyJobId)]);
    if (inFlight.has(key)) return inFlight.get(key);
    const pending = run(data, context, {key, session, turn}).then((result) => {
      if (result?.failClosed === true && result.streamPending !== true && result.action === "simple_agent_fail_closed") {
        if (!recentTerminalFailures.has(key)) {
          recentTerminalFailures.set(key, {until: replayClock() + FAILURE_REPLAY_MS, result: structuredClone(result)});
        }
        if (recentTerminalFailures.size > MAX_FAILURE_REPLAYS) {
          recentTerminalFailures.delete(recentTerminalFailures.keys().next().value);
        }
      } else {
        recentTerminalFailures.delete(key);
      }
      return result;
    });
    inFlight.set(key, pending);
    try {return await pending;} finally {inFlight.delete(key);}
  };
}

module.exports = {
  createGroundedStylistChatV2Handler,
  normalizeActivityFirstLocationOrderV2,
  qualifyPendingLocationQueryV2,
};
