"use strict";

// Provides an honest reporting boundary.  Internal estimates reserve budget;
// they are never provider invoices.  Usage can support a later price-based
// estimate only when the applicable verified price version is present.
function summarizeCosts(jobs = []) {
  const rows = Array.isArray(jobs) ? jobs : [];
  let committedEstimatedEur=0,reservedEstimatedEur=0,usageBackedEur=0,usageBackedCount=0,unknownBillingCount=0;
  for (const job of rows) {
    committedEstimatedEur += Number(job.chargedEur || 0);
    reservedEstimatedEur += Number(job.reservedEstimatedEur || 0);
    if (Number.isFinite(job.observedEur)) { usageBackedEur += Number(job.observedEur); usageBackedCount++; }
    else unknownBillingCount++;
  }
  return {committedEstimatedEur,reservedEstimatedEur,usageBackedEur:usageBackedCount?usageBackedEur:null,usageBackedCount,unknownBillingCount,notGuaranteedBillingCap:true};
}
module.exports={summarizeCosts};
