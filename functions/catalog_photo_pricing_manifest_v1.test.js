"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const manifest=require("./catalog_photo_pricing_manifest_v1.json");
test("pricing manifest is versioned, finite and never an activation switch",()=>{
 assert.equal(manifest.generationModel,"gemini-nano-banana-2.1");assert.equal(manifest.validationModel,"gemini-4-carbon");
 assert.equal(manifest.dispatchAllowed,false);assert.match(manifest.status,/BLOCKING/);
 assert.ok(Number.isFinite(manifest.estimate.conservativeEur));assert.ok(manifest.estimate.conservativeEur>manifest.estimate.subtotalEur);
 assert.ok(Date.parse(manifest.expiresAt)>Date.parse(manifest.verifiedAt));
});
