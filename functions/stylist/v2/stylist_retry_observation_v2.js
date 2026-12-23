"use strict";

// A lossy label for diagnostics only. Do not expose the matched text, infer a
// replacement role or use a label to authorize a change to an outfit.
const FAMILIES = [
  ["terrain_safety", /\b(?:bezpec\w*|nebezpec\w*|prilnav\w*|klzk\w*|teren\w*|blat\w*|unsafe|safety|terrain|grip|traction|muddy|wet grass|mokr\w* trav\w*)\b/],
  ["weather_thermal", /\b(?:tepl\w*|tepel\w*|chlad\w*|prehriev\w*|zimn\w*|pocasi\w*|dazd\w*|vetern\w*|sneh\w*|weather|warm\w*|cold|thermal|rain\w*|snow\w*|wind\w*)\b/],
  ["coverage_layering", /\b(?:vrstven\w*|pokryti\w*|nadbytoc\w*|coverage|layering|redundan\w*)\b/],
  ["occasion_formality", /\b(?:formal\w*|neformal\w*|prilezitost\w*|occasion|dress[ -]?code)\b/],
  ["visual", /\b(?:farb\w*|farebn\w*|palet\w*|siluet\w*|strih\w*|propor\w*|colou?r\w*|visual\w*|silhouette\w*)\b/],
  ["constraint", /\b(?:obmedzen\w*|poziadav\w*|constraint\w*|scope|pinned)\b/],
  ["reason", /\b(?:dovod\w*|odovodnen\w*|reason\w*|rationale|explanation|metadata)\b/],
];

function retryCategories({source, problems, guidance}) {
  if (source === "deterministic_contract") {
    const codes = new Set(problems.map((problem) => problem.split(":")[0]));
    if (codes.has("selection_empty")) return ["empty"];
    if (codes.has("selection_unknown_item")) return ["unknown_item"];
    if (codes.has("selection_core_coverage_missing")) return ["core_coverage"];
    if (codes.has("selection_reason_missing") || codes.has("selection_reason_detached")) return ["reason"];
    if ([...codes].some((code) => code.startsWith("edit_"))) return ["constraint"];
    return ["other"];
  }
  // Already bounded to 10 x 180 characters and 600 characters by the pipeline.
  for (const part of [problems.join(" "), guidance || ""]) {
    const text = part.normalize("NFD").replace(/\p{M}/gu, "").replace(/[_-]/g, " ").toLowerCase();
    const hits = FAMILIES.filter(([, pattern]) => pattern.test(text));
    if (hits.length) return hits.map(([label]) => label);
  }
  return ["other"];
}

// Only classify the difference between two server-owned proposals. Keep
// raw IDs, reason text and claims in memory for comparison; never log them.
// A text-only delta is NOT proof the first judgment was wrong, and may not
// authorize a reason-only repair or turn a rejection into a pass.
function proposalDeltaV2(before, next, sameGarmentIds) {
  if (!sameGarmentIds) return {proposalDelta: "item_changes", changedReasonCount: null};
  const ids = before.selectedItemIds;
  if (new Set(ids).size !== ids.length || new Set(next.selectedItemIds).size !== next.selectedItemIds.length || ids.length > 12) {
    return {proposalDelta: "unknown", changedReasonCount: null};
  }
  const clean = value => String(value ?? "").normalize("NFC").replace(/\s+/gu, " ").trim();
  const reasons = proposal => new Map((Array.isArray(proposal.selectionReasons) ? proposal.selectionReasons : [])
    .filter(row => typeof row?.itemId === "string" && typeof row.reason === "string")
    .map(row => [row.itemId, clean(row.reason)]));
  const a = reasons(before), b = reasons(next);
  const changedReasonCount = ids.filter(id => a.get(id) !== b.get(id)).length;
  const normalizedClaims = value => Array.isArray(value) ? JSON.stringify(value.map(clean).sort()) : "[]";
  const changedClaims = normalizedClaims(before.compromises) !== normalizedClaims(next.compromises) ||
    normalizedClaims(before.missingWardrobeNeeds) !== normalizedClaims(next.missingWardrobeNeeds);
  const changedOrder = ids.some((id, i) => id !== next.selectedItemIds[i]);
  const proposalDelta = changedClaims ? "claims_changed" : changedOrder ? "order_changed" :
    changedReasonCount > 0 ? "reasons_only" : "unchanged";
  return {proposalDelta, changedReasonCount};
}

function observeRetryV2(logger, before, feedback) {
  const source = feedback.source === "quality_judge" ? "quality_judge" : "deterministic_contract";
  const started = Date.now();
  let selectedAt = null;
  let sameGarmentIds = null;
  let delta = {proposalDelta: "not_available", changedReasonCount: null};
  function finish(outcome) {
    try {
      const now = Date.now();
      const ms = (duration) => Math.min(600000, Math.max(0, duration));
      const reviewed = !["invalid", "identical", "selector_error"].includes(outcome);
      const reasonCategories = retryCategories(feedback);
      logger?.info?.("STYLIST_V2_SELECTION_RETRY", {
        source, reasonCategory: reasonCategories.length === 1 ? reasonCategories[0] : "mixed",
        reasonCategories, sameGarmentIds, ...delta, outcome,
        selectorMs: ms((selectedAt ?? now) - started), reviewMs: reviewed ? ms(now - selectedAt) : null,
      })?.catch?.(() => {});
    } catch (_) {
      // Diagnostics must not change selection, error propagation or fallback.
    }
  }
  return {
    selected(next) {
      selectedAt = Date.now();
      sameGarmentIds = before.selectedItemIds.length === next.selectedItemIds.length &&
        before.selectedItemIds.every((id) => next.selectedItemIds.includes(id));
      try {delta = proposalDeltaV2(before, next, sameGarmentIds);} catch (_) {
        delta = {proposalDelta: "unknown", changedReasonCount: null};
      }
    },
    reviewed(result) {
      finish(result?.verdict === "pass" ? "approved" : result?.verdict === "retry" ? "rejected" : "unknown_review");
    },
    failed() {finish(selectedAt === null ? "selector_error" : "review_error");},
    discarded(valid) {finish(valid ? "identical" : "invalid");},
  };
}

module.exports = {observeRetryV2};
