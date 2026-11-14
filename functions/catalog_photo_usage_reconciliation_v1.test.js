"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const manifest = require("./catalog_photo_pricing_manifest_v1.json");
const {reconcileCatalogUsage} = require("./catalog_photo_usage_reconciliation_v1");

const generation = {total_input_tokens: 1327, total_output_tokens: 1418, output_tokens_by_modality: [{modality: "image", tokens: 1120}]};
const validation = {total_input_tokens: 3414, total_output_tokens: 470};

test("reconciliation separates provider usage, reservation and pre-dispatch failure", () => {
  const report = reconcileCatalogUsage({manifest, jobs: [
    {state: "APPROVED", generationCalls: 1, validationCalls: 1, estimatedEur: .283118, generationRequestId: "provider-id", generationUsageMetadata: generation, usageMetadata: {generation, validation}},
    {state: "FALLBACK", generationCalls: 1, validationCalls: 0, estimatedEur: .05, observedEur: .05, reason: "gemini_secret_unavailable"},
    {state: "AMBIGUOUS", generationCalls: 1, validationCalls: 0, estimatedEur: .283118, reason: "LEASE_EXPIRED_AFTER_GENERATION"},
  ]});
  assert.equal(report.providerDispatch.proven, 1);
  assert.equal(report.providerDispatch.preDispatchFailure, 1);
  assert.equal(report.providerDispatch.ambiguous, 1);
  assert.equal(report.calls.generationUsage, 1);
  assert.equal(report.calls.validationUsage, 1);
  assert.equal(report.missing.ambiguousCost, 1);
  assert.equal(report.internal.legacyOrUnverifiedEur, .05);
  assert.ok(report.usageDerivedEur.totalEur > .04 && report.usageDerivedEur.totalEur < .06);
});
