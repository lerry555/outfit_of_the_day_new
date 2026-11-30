"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {summarizeCosts}=require("./catalog_photo_cost_reporting_v1");
test("internal reservations and observed usage-based charges remain distinct",()=>{assert.deepEqual(summarizeCosts([{chargedEur:.85,reservedEstimatedEur:.1,observedEur:null},{chargedEur:.2,observedEur:.12}]),{committedEstimatedEur:1.05,reservedEstimatedEur:.1,usageBackedEur:.12,usageBackedCount:1,unknownBillingCount:1,notGuaranteedBillingCap:true})});
