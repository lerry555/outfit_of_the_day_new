"use strict";

// Server-owned append-only text for one authoritative turn. The prefix is a
// validated, useful sentence, not partial provider output or a waiting label.
const STREAM_LEASE_MS = 130_000;
const MAX_PREFIX_LENGTH = 600;
const MAX_STREAM_ABORTS = 8;
const STREAM_FAILURE_SUFFIX = " Odporúčanie sa nepodarilo dokončiť. Pôvodný outfit nechávam nezmenený.";

function streamFailureTextV2(lock) {
  return lock.prefix + (lock.kind === "plain_advice" ? " Odpove\u010f sa nepodarilo dokon\u010di\u0165." :
    lock.kind === "weather_fact" ? " V\u00fdber outfitu sa mi nepodarilo spo\u013eahlivo dokon\u010di\u0165. Zatia\u013e ti neposielam neoveren\u00e9 k\u00fasky." : STREAM_FAILURE_SUFFIX);
}

function safePrefixV2(prefix) {
  return typeof prefix === "string" && prefix.length > 0 && prefix.length <= MAX_PREFIX_LENGTH &&
    prefix.trim() === prefix && !/[\r\n]/u.test(prefix) && /[.!?]$/u.test(prefix);
}

function streamTextV2(prefix, continuation) {
  if (!safePrefixV2(prefix)) throw new TypeError("invalid_stream_prefix");
  const suffix = typeof continuation === "string" ? continuation.trim() : "";
  return suffix ? `${prefix} ${suffix}` : prefix;
}

function validStreamFinalV2(prefix, text) {
  return safePrefixV2(prefix) && typeof text === "string" &&
    (text === prefix || text.startsWith(prefix + " "));
}

function streamPublicDocumentV2({chatId, turnId, expectedRevision, prefix, expiresAt, kind = "outfit"}, status = "streaming", text = prefix) {
  if (!validStreamFinalV2(prefix, text) || !["streaming", "done", "failed"].includes(status) ||
      (status === "streaming" && text !== prefix)) throw new TypeError("invalid_stream_document");
  return {version: 1, chatId, turnId, expectedRevision, kind, prefix, text, status, expiresAt,
    purgeAt: new Date(expiresAt + 24 * 60 * 60_000)};
}

module.exports = {STREAM_LEASE_MS, MAX_STREAM_ABORTS, STREAM_FAILURE_SUFFIX,
  safePrefixV2, streamTextV2, validStreamFinalV2, streamPublicDocumentV2, streamFailureTextV2};
