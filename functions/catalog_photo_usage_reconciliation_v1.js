"use strict";

// Pure, server-side accounting projection.  It intentionally never decides a
// provider invoice: Firestore holds request/audit evidence, not Cloud Billing
// SKU line items.  This module keeps evidence, usage-derived cost, reservation
// and legacy internal ledger values separate.

function finite(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function sum(target, source) {
  for (const [key, value] of Object.entries(source || {})) target[key] = (target[key] || 0) + value;
}

function modalityTokens(usage, modality) {
  return Number((usage?.output_tokens_by_modality || []).find(entry => entry?.modality === modality)?.tokens || 0);
}

function generationCostEur(usage, manifest) {
  if (!usage || !manifest) return null;
  const rates = manifest.pricingUsdPerMillionTokens || {};
  const usdToEur = Number(manifest.exchangeRate?.usdToEur || 0);
  const input = Number(usage.total_input_tokens || 0);
  const image = modalityTokens(usage, "image");
  const textAndThinking = Math.max(0, Number(usage.total_output_tokens || 0) - image);
  if (!usdToEur || !Number.isFinite(input + image + textAndThinking)) return null;
  return {
    inputEur: input * Number(rates.generationInputTextImageVideo || 0) / 1e6 * usdToEur,
    textAndThinkingEur: textAndThinking * Number(rates.generationOutputTextAndThinking || 0) / 1e6 * usdToEur,
    imageEur: image * Number(rates.generationOutputImage || 0) / 1e6 * usdToEur,
  };
}

function validationCostEur(usage, manifest) {
  if (!usage || !manifest) return null;
  const rates = manifest.pricingUsdPerMillionTokens || {};
  const usdToEur = Number(manifest.exchangeRate?.usdToEur || 0);
  const input = Number(usage.total_input_tokens || 0);
  const outputAndThinking = Number(usage.total_output_tokens || 0);
  if (!usdToEur || !Number.isFinite(input + outputAndThinking)) return null;
  return {
    inputEur: input * Number(rates.validationInput || 0) / 1e6 * usdToEur,
    outputAndThinkingEur: outputAndThinking * Number(rates.validationOutputIncludingThinking || 0) / 1e6 * usdToEur,
  };
}

function isProvenPreDispatchFailure(job) {
  return job?.state === "FALLBACK" &&
    Number(job?.generationCalls || 0) === 1 &&
    Number(job?.validationCalls || 0) === 0 &&
    !job?.candidate && !job?.generationUsageMetadata && !job?.usageMetadata &&
    /^(?:gemini_secret_unavailable|gemini_api_key_missing|CATALOG_AI_PROVIDER_NOT_RELEASED)$/.test(String(job?.reason || ""));
}

function costTotal(parts) {
  return Object.values(parts || {}).reduce((total, value) => total + Number(value || 0), 0);
}

function reconcileCatalogUsage({jobs = [], manifest, billingConfirmedEur = null}) {
  const summary = {
    jobs: jobs.length,
    states: {},
    providerDispatch: {proven: 0, ambiguous: 0, preDispatchFailure: 0, unknown: 0},
    calls: {generationIntent: 0, validationIntent: 0, generationUsage: 0, validationUsage: 0},
    usageDerivedEur: {generation: {inputEur: 0, textAndThinkingEur: 0, imageEur: 0}, validation: {inputEur: 0, outputAndThinkingEur: 0}},
    internal: {estimatedEur: 0, chargedEur: 0, observedEur: 0, legacyOrUnverifiedEur: 0},
    billingConfirmedEur: finite(billingConfirmedEur),
    missing: {generationUsage: 0, validationUsage: 0, ambiguousCost: 0},
  };

  for (const job of jobs) {
    const state = job?.state || "UNKNOWN";
    summary.states[state] = (summary.states[state] || 0) + 1;
    summary.calls.generationIntent += Number(job?.generationCalls || 0);
    summary.calls.validationIntent += Number(job?.validationCalls || 0);
    summary.internal.estimatedEur += Number(job?.estimatedEur || 0);
    summary.internal.chargedEur += Number(job?.chargedEur || 0);
    summary.internal.observedEur += Number(job?.observedEur || 0);

    const preDispatch = isProvenPreDispatchFailure(job) || job?.billingBasis === "NO_PROVIDER_DISPATCH";
    const generationUsage = job?.generationUsageMetadata || job?.usageMetadata?.generation || null;
    const validationUsage = job?.usageMetadata?.validation || null;
    const generationCost = generationCostEur(generationUsage, manifest);
    const validationCost = validationCostEur(validationUsage, manifest);

    if (preDispatch) summary.providerDispatch.preDispatchFailure++;
    else if (state === "AMBIGUOUS") summary.providerDispatch.ambiguous++;
    else if (generationUsage || job?.generationRequestId || job?.candidate) summary.providerDispatch.proven++;
    else summary.providerDispatch.unknown++;

    if (generationCost) {
      summary.calls.generationUsage++;
      sum(summary.usageDerivedEur.generation, generationCost);
    } else if (Number(job?.generationCalls || 0) > 0 && !preDispatch) summary.missing.generationUsage++;
    if (validationCost) {
      summary.calls.validationUsage++;
      sum(summary.usageDerivedEur.validation, validationCost);
    } else if (Number(job?.validationCalls || 0) > 0) summary.missing.validationUsage++;
    if (state === "AMBIGUOUS" && !generationCost && !validationCost) summary.missing.ambiguousCost++;

    // Values created by pre-dispatch failures and old fixed €0.05 records are
    // not provider evidence. Keep them visible rather than treating them as
    // spend or silently rewriting production history.
    if (preDispatch || job?.billingBasis == null) summary.internal.legacyOrUnverifiedEur += Number(job?.observedEur || job?.chargedEur || 0);
  }

  summary.usageDerivedEur.generation.totalEur = costTotal(summary.usageDerivedEur.generation);
  summary.usageDerivedEur.validation.totalEur = costTotal(summary.usageDerivedEur.validation);
  summary.usageDerivedEur.totalEur = summary.usageDerivedEur.generation.totalEur + summary.usageDerivedEur.validation.totalEur;
  summary.costPer = {
    pricedGenerationEur: summary.calls.generationUsage ? summary.usageDerivedEur.generation.totalEur / summary.calls.generationUsage : null,
    pricedValidationEur: summary.calls.validationUsage ? summary.usageDerivedEur.validation.totalEur / summary.calls.validationUsage : null,
    approvedEur: summary.states.APPROVED ? summary.usageDerivedEur.totalEur / summary.states.APPROVED : null,
  };
  return summary;
}

module.exports = {generationCostEur, validationCostEur, isProvenPreDispatchFailure, reconcileCatalogUsage};
