"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {reservationEstimateForQueue}=require("./catalog_photo_queue_runtime_v1");

test("candidate-only audit reserves only its single Carbon validation envelope",()=>{
  const values={estimateEur:.285572,repairEstimateEur:1.142288,candidateAuditEstimateEur:.136899};
  assert.equal(reservationEstimateForQueue({candidateAuditRevalidation:{kind:"CANDIDATE_AUDIT_REVALIDATION_V1"},repairEnabled:false},values),.136899);
  assert.equal(reservationEstimateForQueue({candidateAuditRepairContinuation:{kind:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_V1"},repairEnabled:true},values),.285572);
  assert.equal(reservationEstimateForQueue({repairEnabled:true},values),1.142288);
  assert.equal(reservationEstimateForQueue({repairEnabled:false},values),.285572);
});
