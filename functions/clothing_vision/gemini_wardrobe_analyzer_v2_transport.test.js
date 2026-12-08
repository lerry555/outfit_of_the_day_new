"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildGeminiWardrobeAnalyzerV2Schema,
  normalizeGeminiWardrobeAnalyzerV2Transport,
} = require("./gemini_wardrobe_analyzer_v2_transport");
const {validateAnalyzerV2} = require("../wardrobe_analyzer_v2_contract");

function transport(overrides = {}) {
  return {
    contractVersion: "wardrobe-analyzer-v2",
    canonicalType: "trousers",
    candidateTypes: [{canonicalType: "trousers", confidence: 0.94}],
    identityConfidence: 0.94,
    primaryColor: {family: "gray", hex: "#808080", proportion: 0.9},
    secondaryColor: {family: "", hex: "", proportion: 0},
    accentColors: [],
    metalTone: "none",
    hardwareTone: "none",
    patterns: ["solid"],
    materialAppearance: "smooth woven",
    fit: "straight",
    visualScale: "medium",
    formality: 6,
    warmth: 4,
    styles: ["classic"],
    occasionFit: ["business_casual"],
    attributes: [],
    visibleRegions: ["front"],
    fieldConfidence: [
      {field: "canonicalType", confidence: 0.94},
      {field: "primaryColor", confidence: 0.98},
    ],
    ...overrides,
  };
}

test("Gemini projection is compact, flat, enum-light and nullable-free", () => {
  const schema = buildGeminiWardrobeAnalyzerV2Schema();
  const serialized = JSON.stringify(schema);
  assert.ok(Buffer.byteLength(serialized) < 6000);
  assert.equal(schema.properties.canonicalType.enum, undefined);
  assert.equal(schema.properties.candidateTypes.items.properties.canonicalType.enum, undefined);
  assert.equal(schema.properties.identity, undefined);
  assert.equal(serialized.includes('"null"'), false);
  assert.equal(serialized.includes("additionalProperties"), false);
});

test("transport normalization restores strict provider-neutral V2 contract", () => {
  const domain = normalizeGeminiWardrobeAnalyzerV2Transport(transport());
  assert.equal(domain.identity.canonicalType, "trousers");
  assert.equal(domain.observed.colorProfile.secondary, null);
  assert.equal(domain.evidence.fieldConfidence.canonicalType, 0.94);
  assert.equal(validateAnalyzerV2(domain).ok, true);
});

test("strict server validator rejects unknown identity and invalid confidence", () => {
  const unknown = normalizeGeminiWardrobeAnalyzerV2Transport(transport({canonicalType: "invented_pants"}));
  assert.equal(validateAnalyzerV2(unknown).ok, false);
  const invalid = normalizeGeminiWardrobeAnalyzerV2Transport(transport({
    candidateTypes: [{canonicalType: "trousers", confidence: 1.2}],
  }));
  assert.equal(validateAnalyzerV2(invalid).ok, false);
});

test("strict server validator rejects family-disallowed attributes", () => {
  const domain = normalizeGeminiWardrobeAnalyzerV2Transport(transport({
    attributes: [{key: "accessory.watchStyle", value: "sport"}],
  }));
  assert.equal(validateAnalyzerV2(domain).ok, false);
});

test("recognizes a confidently attributed logo without inventing unknown brands", () => {
  const {observedBrand} = require("./gemini_wardrobe_analyzer_v2_transport");
  const nike = {brandName: "Nike", brandEvidence: "DISTINCTIVE_LOGO", brandConfidence: 0.96};
  assert.equal(observedBrand(nike), "Nike");
  assert.equal(observedBrand({...nike, brandEvidence: "NONE"}), "");
  assert.equal(observedBrand({...nike, brandConfidence: 0.6}), "");
  assert.equal(observedBrand({...nike, brandName: "unknown"}), "");
  assert.equal(observedBrand({brandName: "New Balance", brandEvidence: "READABLE_LABEL", brandConfidence: 0.93}), "New Balance");
});

test("Gemini can report several directly visible facts without an extra call", () => {
  const {getClothingAnalyzerGeminiPromptV2} = require("./prompts/clothing_analyzer_gemini_v2");
  const {adaptAnalyzerV2ToClientResponse} = require("./production_response_adapter_v2");
  const {prompt, responseSchema} = getClothingAnalyzerGeminiPromptV2();
  const field = "visualStylingDescriptionV1";
  assert.equal(responseSchema.properties[field].type, "string");
  assert.match(prompt, /as many sentences as the visible facts need/);
  assert.match(prompt, /Omit every uncertain detail/);
  const caption = "Na bokoch sú úzke kontrastné pruhy. Nohavice majú rovný strih.";
  const raw = transport({[field]: caption});
  const result = adaptAnalyzerV2ToClientResponse(normalizeGeminiWardrobeAnalyzerV2Transport(raw));
  assert.equal(result[field], caption);
  assert.equal(result.wardrobeV2.canonicalType, raw.canonicalType);
});

test("old, oversized, malformed or url-bearing descriptions do not affect Add Clothing", () => {
  const {adaptAnalyzerV2ToClientResponse} = require("./production_response_adapter_v2");
  const field = "visualStylingDescriptionV1";
  for (const bad of [undefined, "", {}, "d".repeat(801), "https://example.com"]) {
    const parsed = normalizeGeminiWardrobeAnalyzerV2Transport(transport({[field]: bad}));
    assert.equal(validateAnalyzerV2(parsed).ok, true);
    assert.equal(adaptAnalyzerV2ToClientResponse(parsed)[field], undefined);
  }
});
