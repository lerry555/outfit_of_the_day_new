"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {digest, buildFenceBootstrapPlan, provenHistoricalPublisher} = require("./catalog_photo_fresh_fencing_bootstrap_v1");

const base = {storagePath:"wardrobe/u/original.jpg", catalogPhoto:{state:"APPROVED",storagePath:"catalog/u.jpg"}, catalogPhotoRevision:0};
const expected = {storagePath:base.storagePath,catalogPhotoDigest:digest(base.catalogPhoto),catalogPhotoRevision:0};

test("legacy bootstrap is ready only for an exact immutable snapshot", () => {
  assert.equal(buildFenceBootstrapPlan({uid:"u",itemId:"i",bootstrapId:"b",item:base,expected}).kind, "FRESH_FENCE_BOOTSTRAP_READY");
  assert.equal(buildFenceBootstrapPlan({uid:"u",itemId:"i",bootstrapId:"b",item:{...base,catalogPhoto:{state:"APPROVED",storagePath:"other.jpg"}},expected}).kind, "FRESH_FENCE_BOOTSTRAP_STALE");
});

test("existing fencing is idempotent and does not need a legacy migration", () => {
  assert.equal(buildFenceBootstrapPlan({uid:"u",itemId:"i",bootstrapId:"b",item:{...base,catalogPhotoRevisionToken:"token-token-token-1"},expected}).kind, "FRESH_FENCE_BOOTSTRAP_ALREADY_INITIALIZED");
});

test("a historical publisher is accepted only with an APPROVED exact queue proof", () => {
  assert.equal(provenHistoricalPublisher({queueId:"q",uid:"u",itemId:"i",state:"APPROVED"},"u","i","q"), true);
  assert.equal(provenHistoricalPublisher({queueId:"q",uid:"u",itemId:"i",state:"FALLBACK"},"u","i","q"), false);
  assert.equal(provenHistoricalPublisher({queueId:"q",uid:"u",itemId:"other",state:"APPROVED"},"u","i","q"), false);
});
