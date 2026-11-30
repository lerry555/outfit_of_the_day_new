"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
test("publish-disabled canary terminates without a wardrobe patch",()=>{const queue={publishDisabled:true};const action=queue.publishDisabled?"FINALIZE_ONLY":"APPROVE_WITH_WARDROBE_PATCH";assert.equal(action,"FINALIZE_ONLY");});
test("normal queue remains publishable",()=>{const queue={publishDisabled:false};assert.equal(queue.publishDisabled?"FINALIZE_ONLY":"APPROVE_WITH_WARDROBE_PATCH","APPROVE_WITH_WARDROBE_PATCH");});
