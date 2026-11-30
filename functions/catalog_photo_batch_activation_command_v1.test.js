"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {validateBatchActivation} = require("./catalog_photo_batch_activation_command_v1");
const now = 1_000;
const ids = Array.from({length: 5}, (_, i) => String(i).repeat(64));
const base = {projectId:"outfitoftheday-4d401", rolloutId:"canary-001", expiresAtMs:2_000, budgetEur:5, confirmProject:"outfitoftheday-4d401", confirmRollout:"canary-001", confirmBudget:"5", nowMs:now, pricing:{status:"VERIFIED_BLOCKING_UNTIL_EXPLICIT_LIVE_APPROVAL",dispatchAllowed:false,effectiveAt:"1970-01-01T00:00:00.000Z",expiresAt:"1970-01-01T00:00:02.000Z",exchangeRate:{expiresAt:"1970-01-01T00:00:02.000Z"},estimate:{conservativeEur:.28}},selection:{selection:ids.map(queueId=>({queueId}))}};
test("batch activation accepts exactly five explicit queue identities within the configured cap",()=>{
  assert.equal(validateBatchActivation(base).allowedQueueIds.length,5);
});
test("batch activation rejects a sixth item, insufficient budget, expired pricing and missing confirmation",()=>{
  assert.throws(()=>validateBatchActivation({...base,selection:{selection:[...base.selection.selection,{queueId:"f".repeat(64)}]}}),/SELECTION/);
  assert.throws(()=>validateBatchActivation({...base,budgetEur:1,confirmBudget:"1"}),/BUDGET_INSUFFICIENT/);
  assert.throws(()=>validateBatchActivation({...base,pricing:{...base.pricing,effectiveAt:"1970-01-01T00:00:01.001Z"}}),/PRICING/);
  assert.throws(()=>validateBatchActivation({...base,pricing:{...base.pricing,expiresAt:"1970-01-01T00:00:00.999Z"}}),/PRICING/);
  assert.throws(()=>validateBatchActivation({...base,confirmBudget:"4"}),/CONFIRMATION/);
});
