"use strict";

const {eligibleForQueue, hasValidApprovedCatalogPhoto, queueId} = require("./catalog_photo_queue_v1");

function planBackfill({items, sourceByPath = new Map(), queuedIds = new Set(), estimateEur = 0.05}) {
  const rows = [];
  for (const item of [...items].sort((a, b) => `${a.uid}/${a.id}`.localeCompare(`${b.uid}/${b.id}`))) {
    const source = sourceByPath.get(item.storagePath);
    if (hasValidApprovedCatalogPhoto(item)) { rows.push({uid:item.uid,itemId:item.id,decision:"APPROVED_SKIP"}); continue; }
    if (!source || source.present === false) { rows.push({uid:item.uid,itemId:item.id,decision:"MISSING_ORIGINAL"}); continue; }
    if (!source?.sha256) { rows.push({uid:item.uid,itemId:item.id,decision:"INVALID_METADATA",reason:"SOURCE_SHA256_MISSING"}); continue; }
    const eligibility = eligibleForQueue({item, sourceSha256: source.sha256});
    if (!eligibility.ok) {
      const decision = eligibility.code === "QUEUE_SOURCE_PROCESSING_PENDING" ? "PROCESSING_NOT_READY" :
        eligibility.code === "QUEUE_SOURCE_HASH_INVALID" || eligibility.code === "QUEUE_ITEM_IDENTITY_MISSING" ? "INVALID_METADATA" : "INELIGIBLE";
      rows.push({uid:item.uid,itemId:item.id,decision,reason:eligibility.code}); continue;
    }
    const id = queueId({uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256:source.sha256});
    rows.push({uid:item.uid,itemId:item.id,queueId:id,sourceSha256:source.sha256,decision:queuedIds.has(id)?"ALREADY_QUEUED":"ELIGIBLE"});
  }
  const counts = Object.fromEntries([...new Set(rows.map(r=>r.decision))].map(key=>[key,rows.filter(r=>r.decision===key).length]));
  return {mode:"DRY_RUN", rows, counts, estimatedEligibleEur:(counts.ELIGIBLE||0)*estimateEur, notGuaranteedBillingCap:true};
}

function requireExplicitEnqueue({projectId, rolloutId, confirmProject, confirmRollout, mode}) {
  if (mode !== "ENQUEUE" || !projectId || confirmProject !== projectId || !rolloutId || confirmRollout !== rolloutId) throw new Error("BACKFILL_ENQUEUE_EXPLICIT_CONFIRMATION_REQUIRED");
  return true;
}
// Server-only future write adapter. The caller must have already loaded the
// current item and source hash; enqueue itself is the existing transactional,
// deterministic queue-store operation and remains safe to resume.
async function enqueuePlannedBatch({plan, queueStore, currentByItemId, sourceByPath, providerConfig, projectId, rolloutId, confirmProject, confirmRollout}) {
  requireExplicitEnqueue({mode:"ENQUEUE",projectId,rolloutId,confirmProject,confirmRollout});
  const results=[];
  for (const row of plan.rows.filter(row=>row.decision==="ELIGIBLE")) {
    const item=currentByItemId.get(row.itemId), source=sourceByPath.get(item?.storagePath);
    if (!item || !source || source.sha256!==row.sourceSha256) { results.push({itemId:row.itemId,kind:"BACKFILL_SOURCE_CHANGED"}); continue; }
    results.push({itemId:row.itemId,...await queueStore.enqueue({item,sourceSha256:source.sha256,providerConfig})});
  }
  return results;
}
module.exports = {planBackfill, requireExplicitEnqueue, enqueuePlannedBatch};
