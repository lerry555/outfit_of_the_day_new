"use strict";

const STYLIST_MODEL_DEADLINE_CODE_V2 = "stylist_v2_model_deadline";
const MODEL_TURN_BUDGET_MS_V2 = 100_000; // Leave room under the 120 s callable limit.
const MODEL_STAGE_BUDGET_MS_V2 = Object.freeze({
  stylist_v2_one_brain: 35_000,
  stylist_v2_selector: 45_000,
  stylist_v2_quality_judge: 40_000,
  stylist_v2_language: 20_000,
  stylist_v2_clarification_language: 8_000, // The existing 5 s caller signal still takes precedence.
});

function isStylistModelDeadlineV2(error) {
  return error?.code === STYLIST_MODEL_DEADLINE_CODE_V2;
}

// The reused transport can wait through a backoff, even after the stage that
// owned it has timed out. Never dispatch another provider request in that case.
function guardedStylistModelFetchV2(fetchImpl) {
  return (url, options) => {
    options?.signal?.throwIfAborted();
    return fetchImpl(url, options);
  };
}

function withStylistModelDeadlineV2(execute, {
  feature, turnStartedAt, logger = console, now = Date.now,
  turnBudgetMs = MODEL_TURN_BUDGET_MS_V2, stageBudgetsMs = MODEL_STAGE_BUDGET_MS_V2,
} = {}) {
  const stageMs = stageBudgetsMs[feature] ?? MODEL_STAGE_BUDGET_MS_V2[feature];
  if (!Number.isSafeInteger(stageMs) || stageMs <= 0 ||
      !Number.isSafeInteger(turnBudgetMs) || turnBudgetMs <= 0 || !Number.isFinite(turnStartedAt)) {
    throw new TypeError("stylist_v2_model_deadline_configuration_invalid");
  }
  return async (input, options = {}) => {
    const callerSignal = options.signal;
    callerSignal?.throwIfAborted();
    const remaining = turnBudgetMs - Math.max(0, now() - turnStartedAt);
    const budget = Math.min(stageMs, remaining);
    const ownController = new AbortController();
    const signal = callerSignal ? AbortSignal.any([ownController.signal, callerSignal]) : ownController.signal;
    const timeout = () => {
      const error = Object.assign(new Error(STYLIST_MODEL_DEADLINE_CODE_V2), {
        code: STYLIST_MODEL_DEADLINE_CODE_V2,
      });
      try {
        logger?.warn?.("STYLIST_V2_MODEL_DEADLINE", {
          feature,
          limit: remaining <= stageMs ? "turn" : "stage",
          budgetMs: Math.max(0, budget),
        });
      } catch (_) {}
      return error;
    };
    if (budget <= 0) throw timeout();
    let onAbort;
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, {once: true});
    });
    const timer = setTimeout(() => ownController.abort(timeout()), budget);
    try {
      // Race the entire operation, not just receipt of the response headers:
      // JSON, usage bookkeeping, and transport backoff can all block.
      const model = Promise.resolve().then(() => {
        signal.throwIfAborted();
        return execute(input, {...options, signal});
      });
      return await Promise.race([model, aborted]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  };
}

module.exports = {
  STYLIST_MODEL_DEADLINE_CODE_V2, isStylistModelDeadlineV2,
  guardedStylistModelFetchV2, withStylistModelDeadlineV2,
};
