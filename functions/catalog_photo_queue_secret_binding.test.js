"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  SECRET_NAME,
  resolveGeminiSecret,
} = require("./clothing_vision/gemini_secret_binding");

const source = fs.readFileSync(path.join(__dirname, "index_v2.js"), "utf8");

test("Gemini secret contract is exact and resolver never exposes its value", () => {
  assert.equal(SECRET_NAME, "GEMINI_API_KEY");
  assert.equal(resolveGeminiSecret({value: () => " unit-test-secret "}), "unit-test-secret");
  assert.throws(() => resolveGeminiSecret({value: () => ""}), error => error.message === "gemini_secret_unavailable");
});

test("only the scheduled catalog worker declares the Gemini secret binding", () => {
  assert.match(source, /const \{GEMINI_API_KEY_SECRET, resolveGeminiSecret\} = require\("\.\/clothing_vision\/gemini_secret_binding"\);/);
  assert.match(source, /catalogPhotoQueueWorker = functions\.region\("us-central1"\)\.runWith\(\{\s*timeoutSeconds: 540,[\s\S]*?memory: "512MB",\s*secrets: \[GEMINI_API_KEY_SECRET\],\s*\}\)\.pubsub\.schedule/s);
  assert.doesNotMatch(source, /catalogPhotoOnWardrobeCreate = functions\.region\("us-central1"\)\.runWith\(\{secrets: \[GEMINI_API_KEY_SECRET\]/);
  assert.doesNotMatch(source, /catalogPhotoQueueOnWardrobeProcessingReady = functions\.region\("us-central1"\)\.runWith\(\{secrets: \[GEMINI_API_KEY_SECRET\]/);
});

test("normal upload configuration persists the bounded V3.2 repair contract", () => {
  assert.match(source, /validationPolicyVersion:"carbon-v3\.2"[\s\S]{0,240}repairEnabled:true, maxRepairAttempts:3/);
});
