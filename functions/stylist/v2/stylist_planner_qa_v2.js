"use strict";

const {createHash} = require("node:crypto");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const digest = (s) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const WINDOW_MS = 10 * 60_000;
const CALLABLE_MS = 120_000; // Do not start a pair member that could outlive the grant.
const ALLOCATION_MS = 1200;

// Only the operator's expiring server setting and the verified Firebase Auth
// identity authorize this test. No account claims or client-controlled flags.
// The Admin-only immutable documents record consumption only.
function createPlannerQaV2(raw, {db, clock = Date.now, logger, kind = "planner"} = {}) {
  if (!["planner", "selector", "selector_prefix", "judge"].includes(kind)) return null;
  const prefix = kind === "selector_prefix";
  const judge = kind === "judge";
  const collection = judge ? "stylistJudgeQaV2Server" : kind === "planner" ? "stylistPlannerQaV2Server" : "stylistSelectorQaV2Server";
  const logKey = prefix ? "STYLIST_V2_SELECTOR_PREFIX_QA" :
    kind === "selector" ? "STYLIST_V2_SELECTOR_QA" : judge ? "STYLIST_V2_JUDGE_QA" : "STYLIST_V2_PLANNER_QA";
  if (typeof raw !== "string" || !raw || raw.length > 1024) return null;
  let grant;
  try { grant = JSON.parse(raw); } catch (_) { return null; }
  // A weather-grounded request carries live date/forecast facts that can
  // legitimately change between repeats. The seed/warm pair proves actual
  // cross-intent cache reuse without claiming an identical-input A/B speed test.
  const pairOnly = prefix && grant?.layout === "prefix_30m_v5_pair";
  const cross = prefix && (grant?.layout === "prefix_30m_v4_cross" || pairOnly);
  const keys = cross ? "expiresAtMs,layout,messageSha256,runId,secondMessageSha256,startsAtMs,uid" :
    prefix ? "expiresAtMs,layout,messageSha256,runId,startsAtMs,uid" :
    "expiresAtMs,messageSha256,runId,startsAtMs,uid";
  if (!grant || Object.keys(grant).sort().join() !== keys ||
      (prefix && !cross && grant.layout !== "prefix_30m_v3_control") ||
      (cross && (!digest(grant.secondMessageSha256) || grant.secondMessageSha256 === grant.messageSha256))) return null;
  const {uid, runId, startsAtMs, expiresAtMs, messageSha256} = grant;
  if (typeof uid !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid) ||
      typeof runId !== "string" || !/^[a-f0-9]{32}$/.test(runId) || !digest(messageSha256) ||
      !Number.isSafeInteger(startsAtMs) || startsAtMs <= 0 || !Number.isSafeInteger(expiresAtMs) ||
      expiresAtMs - startsAtMs > WINDOW_MS || expiresAtMs - startsAtMs <= CALLABLE_MS) return null;

  const grantBinding = sha(JSON.stringify([uid, runId, startsAtMs, expiresAtMs, messageSha256, ...(cross ? [grant.secondMessageSha256] : [])]));
  const open = (now) => Number.isSafeInteger(now) && now >= startsAtMs && now + CALLABLE_MS < expiresAtMs;
  let exhausted = false; // Deny-only warm cache. A cold instance must still check the ledger.
  // Match only the authorized account, exact text and live time window before
  // suppressing any normal model/cache feature. This read-only scope test does
  // not grant a slot, even for the matching owner.
  const matchesTurn = (auth, message) => {
    const token = auth?.token;
    const provider = token?.firebase?.sign_in_provider;
    if (auth?.uid !== uid || token?.sub !== uid || typeof provider !== "string" || !provider ||
        provider === "anonymous" || !open(clock()) || typeof message !== "string") return false;
    const messageHash = sha(message);
    return messageHash === messageSha256 || cross && messageHash === grant.secondMessageSha256;
  };
  const take = async ({auth, data, sessionId, turnId, message, selectorInputDigest, selectorPrefixDigest}) => {
    if (exhausted || !matchesTurn(auth, message)) return false;
    // Only the ordinary first-turn Android payload, never a provisional migration,
    // an edit, a reference, or an arbitrary prompt. None of these fields grant access.
    if (!sessionId || !turnId || data?.chatId !== sessionId || data.v2SessionId !== sessionId ||
        data.turnId !== turnId || data.notifyJobId !== turnId || data.previousV2SessionId != null ||
        data.explicitUiActionId != null || !Array.isArray(data.history) || data.history.length ||
        !Array.isArray(data.currentOutfitItemIds) || data.currentOutfitItemIds.length ||
        data.referencedWardrobeItemIds != null || data.currentSelectionReasons != null ||
        message !== data.message || typeof message !== "string") return false;
    const messageHash = sha(message);
    const secondMessage = cross && messageHash === grant.secondMessageSha256;
    if (messageHash !== messageSha256 && !secondMessage) return false;

    // C/A always share exact full input. In the cross-intent experiment only
    // B may have a different full input, with exactly the same stable prefix.
    if ((prefix || judge) && !digest(selectorInputDigest) || cross && !digest(selectorPrefixDigest)) return false;
    const binding = prefix ? sha(JSON.stringify([grantBinding, grant.layout,
      cross ? selectorPrefixDigest : selectorInputDigest])) : judge ? sha(JSON.stringify([grantBinding,selectorInputDigest])) : grantBinding;
    const chat = sha(sessionId), turn = sha(turnId);
    const start = clock();
    const timely = (now) => open(now) && now >= start && now - start < ALLOCATION_MS;
    let timer, closed = false;
    try {
      const slots = db.collection(collection).doc(runId).collection("slots");
      const a = slots.doc("A"), b = slots.doc("B");
      // Slots are immutable. Firestore create() atomically requires nonexistence.
      // Only a confirmed winner may use its slot. On a race or uncertain commit
      // never advance to the other slot, retry, or send a shadow model request.
      const reserve = (async () => {
        const controlSlot = prefix ? slots.doc("C") : null;
        const [first, second, control] = await db.getAll(a, b, ...(controlSlot ? [controlSlot] : []));
        if (second.exists === true) exhausted = true;
        if (closed || !timely(clock()) || second.exists !== false || pairOnly && control?.exists !== false) return null;
        const record = {binding, chat, turn, ...(cross ? {fullDigest: selectorInputDigest} : {})};
        const sameBindingNewTurn = (snapshot) => {
          const prev = snapshot?.data();
          return snapshot?.exists === true && prev?.binding === binding && digest(prev.chat) && digest(prev.turn) &&
            Object.keys(prev).length === (cross ? 4 : 3) && (!cross || digest(prev.fullDigest)) && prev.chat !== chat && prev.turn !== turn;
        };
        if (prefix && !pairOnly) {
          // C is the ordinary production request; A and B are explicit-cache
          // attempts. V3 shares full input; V4 requires C/A full equality and B
          // a different full input with the same stable prefix.
          if (control?.exists === false && first.exists === false && !secondMessage) {
            await controlSlot.create(record);
            return "C";
          }
          if (!sameBindingNewTurn(control)) return null;
          if (cross && (first.exists === false ? secondMessage || control.data().fullDigest !== selectorInputDigest :
              !secondMessage || control.data().fullDigest === selectorInputDigest)) return null;
        }
        if (pairOnly && (first.exists === false ? secondMessage :
            !secondMessage || first.data()?.fullDigest === selectorInputDigest)) return null;
        if (first.exists === false) {
          await a.create(record);
          return "A";
        }
        if (!sameBindingNewTurn(first) || cross && !pairOnly && first.data().fullDigest !== control.data().fullDigest) return null;
        await b.create(record);
        exhausted = true;
        return "B";
      })();
      const slot = await Promise.race([reserve, new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), ALLOCATION_MS);
      })]);
      const finished = clock();
      if (!slot || !timely(finished)) return false;
      logger?.info?.(logKey, {slot, allocationMs: finished - start});
      // Cold and repeat must share one layout. Never return a model-switching "B".
      if (prefix) return "prefix_" + slot;
      return kind === "selector" || judge ? slot : slot === "B";
    } catch (_) {
      return false;
    } finally {
      closed = true;
      clearTimeout(timer);
    }
  };
  return Object.assign(take, {matchesTurn});
}

function createSelectorQaV2(raw, {prefixGrant, ...options} = {}) {
  if (raw && prefixGrant) return null;
  return createPlannerQaV2(prefixGrant || raw, {...options, kind: prefixGrant ? "selector_prefix" : "selector"});
}

module.exports = {createPlannerQaV2, createSelectorQaV2};
