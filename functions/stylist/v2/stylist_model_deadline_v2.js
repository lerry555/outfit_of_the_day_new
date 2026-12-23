"use strict";

const STYLIST_MODEL_DEADLINE_CODE_V2 = "stylist_v2_model_deadline";
const MODEL_TURN_BUDGET_MS_V2 = 100_000; // Leave room under the 120 s callable limit.
const RECOVERABLE_STAGES = new Set([
  "stylist_v2_one_brain", "stylist_v2_selector", "stylist_v2_quality_judge",
]);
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
        feature,
        deadlineLimit: remaining <= stageMs ? "turn" : "stage",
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

// A timed-out model can be replaced once per turn. Retry the same contract with
// a fresh abort signal; never replay application writes or waive kind of review.
function createStylistModelRecoveryV2({
  turnStartedAt, turnBudgetMs = MODEL_TURN_BUDGET_MS_V2, now = Date.now,
  maxRecoveryMs = 20_000, minRecoveryMs = 12_000, repairSelectionBudgetMs = 28_000,
  firstSelectorBudgetMs = 26_000, firstJudgeBudgetMs = 22_000, logger = console, onProductionTerraDowngrade = () => {},
} = {}) {
  let used = false;
  return (execute, options) => {
    const {feature} = options;
    const run = withStylistModelDeadlineV2(execute, options);
    if (!RECOVERABLE_STAGES.has(feature)) return run;
    return async (input, callOptions = {}) => {
      // The second selection needs time for a complete second review. Avoid
      // letting a single hung repair spend that whole window.
      const configuredStageMs = options.stageBudgetsMs?.[feature] ?? MODEL_STAGE_BUDGET_MS_V2[feature];
      const repair = feature === "stylist_v2_selector" && callOptions.modelAttempt === 2;
      // 19–22 Dec observed 59 successful selectors up to 22.87 s and 57
      // successful reviews up to 16.93 s. Reserve recovery sooner for an
      // unusually stalled first response, without reducing model effort or
      // altering repair budgets. Explicit shorter caller limits still win.
      const first = (callOptions.modelAttempt || 1) === 1 && callOptions.repairReview !== true;
      const firstCap = feature === "stylist_v2_selector" ? firstSelectorBudgetMs :
        feature === "stylist_v2_quality_judge" ? firstJudgeBudgetMs : configuredStageMs;
      const cap = repair ? repairSelectionBudgetMs : first ? firstCap : configuredStageMs;
      const attempt = cap < configuredStageMs ?
        withStylistModelDeadlineV2(execute, {...options, stageBudgetsMs: {[feature]: cap}}) : run;
      try {
        const result = await attempt(input, callOptions);
        if (callOptions.productionTerraFallback === true && input.model === "gpt-6.1-terra" &&
          result?.stylistComment === "" && result?.resultingOutfitItemIds === null && result?.displayItemIds === null) {
          throw Object.assign(new Error("stylist_terra_invalid_output"), {code:"stylist_terra_invalid_output"});
        }
        if (callOptions.productionTerraFallback === true && input.model === "gpt-6.1-terra" &&
            feature === "stylist_v2_quality_judge" && input.schemaName === "stylist_v2_outfit_quality_judgment" &&
            (!result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length !== 3 ||
              !Array.isArray(result.problems) || result.problems.length > 10 || !result.problems.every(p => typeof p === "string" && p.trim()) || !(result.verdict === "pass" ? result.problems.length === 0 && result.retryGuidance === null :
              result.verdict === "retry" && result.problems.length > 0 && typeof result.retryGuidance === "string" && result.retryGuidance.trim()))) {
          throw Object.assign(new Error("stylist_quality_review_invalid"), {code:"stylist_quality_review_invalid"});
        }
        return result;
      } catch (error) {
        // An immutable visible answer cannot be regenerated by a model retry.
        if (callOptions.plainAdviceStream) throw error;
        const routedDirectPlanner = feature === "stylist_v2_one_brain" &&
          callOptions.directPlannerFallback === true && input.model === "gpt-6.1-terra";
        const routedNewSelector = feature === "stylist_v2_selector" &&
          callOptions.directSelectorQaFallback === true && input.model === "gpt-6.1-terra";
        const routedNewJudge = feature === "stylist_v2_quality_judge" &&
          callOptions.directJudgeQaFallback === true && input.model === "gpt-6.1-terra";
        const routedProductionTerra = callOptions.productionTerraFallback === true && input.model === "gpt-6.1-terra";
        const routedNewModel = routedDirectPlanner || routedNewSelector || routedNewJudge || routedProductionTerra;
        const modelNotFound = routedNewModel && error?.code === "simple_agent_provider_failed" &&
          error.providerStatus === 404 && error.providerErrorCode === "model_not_found";
        const stageExpired = error?.code === STYLIST_MODEL_DEADLINE_CODE_V2 && error.deadlineLimit === "stage";
        const fullJudgeTokenLimit = feature === "stylist_v2_quality_judge" &&
          input.schemaName === "stylist_v2_outfit_quality_judgment" &&
          error?.code === "stylist_quality_review_invalid" && error.providerIncompleteReason === "max_output_tokens" &&
          Number.isSafeInteger(input.maxOutputTokens) && input.maxOutputTokens < 1800;
        const providerUnavailable = routedProductionTerra && error?.code === "simple_agent_provider_failed" &&
          ([408,409].includes(error.providerStatus) || (Number.isInteger(error.providerStatus) && error.providerStatus >= 500));
        const cacheRejected = routedProductionTerra && error?.cacheLayoutRejected === true;
        const invalidOutput = routedProductionTerra && ["stylist_terra_invalid_output","simple_agent_provider_empty_result","stylist_quality_review_invalid"].includes(error?.code);
        if ((!stageExpired && !modelNotFound && !fullJudgeTokenLimit && !providerUnavailable && !cacheRejected && !invalidOutput) || used || callOptions.signal?.aborted) throw error;
        // A recovered selection still needs a meaningful window for review.
        const reserveMs = feature === "stylist_v2_one_brain" ? 30_000 :
          feature === "stylist_v2_selector" ? 18_000 : 0;
        const remaining = turnBudgetMs - Math.max(0, now() - turnStartedAt);
        const budgetMs = Math.min(maxRecoveryMs, remaining - reserveMs);
        if (budgetMs < minRecoveryMs) throw error;
        used = true;
        if (routedProductionTerra) onProductionTerraDowngrade();
        logger?.info?.("STYLIST_V2_MODEL_RECOVERY", {feature, budgetMs, outcome: "started"});
        const recover = withStylistModelDeadlineV2(execute, {...options,
          stageBudgetsMs: {[feature]: budgetMs}});
        try {
          // Reuse the same single recovery slot and contract. Never retry quota
          // errors or remove the independent reviewer. QA comparisons stay on their assigned model.
          const recoveryInput = fullJudgeTokenLimit ? {...input, maxOutputTokens: 1800, ...(routedNewJudge || routedProductionTerra ? {model: "gpt-5.6-terra"} : {})} :
            routedNewModel ? {...input, model: "gpt-5.6-terra"} : input;
          const recoveryOptions = routedNewModel || fullJudgeTokenLimit ? {...callOptions, maxProviderAttempts: 1,
            modelAttempt: (callOptions.modelAttempt || 1) + 1} : callOptions;
          if (fullJudgeTokenLimit) logger?.info?.("STYLIST_V2_JUDGE_TOKEN_RECOVERY", {maxOutputTokens: 1800});
          if (routedNewModel) logger?.info?.(routedProductionTerra ? "STYLIST_V2_TERRA_ROLLOUT_FALLBACK" : routedDirectPlanner ? "STYLIST_V2_DIRECT_PLANNER_FALLBACK" : routedNewJudge ? "STYLIST_V2_JUDGE_QA_FALLBACK" : "STYLIST_V2_SELECTOR_QA_FALLBACK",
            {reason: modelNotFound ? "model_not_found" : fullJudgeTokenLimit ? "max_output_tokens" : cacheRejected ? "cache_layout_rejected" : providerUnavailable ? "provider_unavailable" : invalidOutput ? "invalid_output" : "stage_deadline", model: recoveryInput.model, ...(routedProductionTerra ? {feature} : {})});
          const result = await recover(recoveryInput, recoveryOptions);
          logger?.info?.("STYLIST_V2_MODEL_RECOVERY", {feature, outcome: "responded"});
          return result;
        } catch (recoveryError) {
          logger?.info?.("STYLIST_V2_MODEL_RECOVERY", {feature, outcome: "unavailable"});
          throw recoveryError;
        }
      }
    };
  };
}

module.exports = {
  STYLIST_MODEL_DEADLINE_CODE_V2, isStylistModelDeadlineV2,
  guardedStylistModelFetchV2, withStylistModelDeadlineV2, createStylistModelRecoveryV2,
};
