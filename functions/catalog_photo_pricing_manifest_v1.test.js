"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const manifest=require("./catalog_photo_pricing_manifest_v1.json");
test("pricing manifest is versioned, finite and never an activation switch",()=>{
 assert.equal(manifest.generationModel,"gemini-nano-banana-2.1");assert.equal(manifest.validationModel,"gemini-4-carbon");
 assert.equal(manifest.dispatchAllowed,false);assert.match(manifest.status,/BLOCKING/);
 assert.ok(Number.isFinite(manifest.estimate.conservativeEur));assert.ok(manifest.estimate.conservativeEur>manifest.estimate.subtotalEur);
 assert.ok(Date.parse(manifest.expiresAt)>Date.parse(manifest.verifiedAt));
 assert.equal(manifest.version,"catalog-photo-pricing-v5");assert.equal(manifest.validationPricingValidity.inputUsdPerMillionTokens,2);assert.equal(manifest.validationPricingValidity.outputIncludingThinkingUsdPerMillionTokens,10);
 assert.equal(manifest.effectiveAt,"2026-11-30T00:00:00+01:00");
 assert.equal(manifest.validationPricingValidity.effectiveFrom,manifest.effectiveAt);
 assert.equal(manifest.validationPricingValidity.thinkingBilling,"included_in_output_price");
 assert.equal(manifest.validationPricingValidity.imageInputBilling,"included_in_input_price");
 assert.equal(manifest.validationPricingValidity.groundingAndTools,"not_enabled");
 assert.equal(manifest.candidateAuditValidationEstimate.twoRequestConservativeEur,0.273798);
 assert.ok(Date.parse(manifest.expiresAt)>Date.parse(manifest.effectiveAt));
});
