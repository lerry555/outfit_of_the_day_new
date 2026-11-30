"use strict";

// Server-only operator command for a human decision after Repair-2 reached
// AWAITING_MANUAL_REVIEW. It performs no provider I/O and cannot enqueue work.
// Usage (after a human has inspected the stored candidate):
// node functions/scripts/resolve_candidate_audit_repair_continuation_manual_review.cjs \
//   --project=outfitoftheday-4d401 --queue-id=... --authorization-id=... \
//   --decision=APPROVE --confirm-queue-id=...
const admin=require("firebase-admin");
const {createContinuationManualReviewResolver}=require("../catalog_photo_candidate_audit_repair_continuation_v1");
const {catalogPhotoPatch}=require("../catalog_photo_runtime_v1");

function option(name){const prefix=`--${name}=`;return process.argv.find(value=>value.startsWith(prefix))?.slice(prefix.length)||null;}
function fail(code){throw new Error(code);}

const projectId=option("project"),queueId=option("queue-id"),authorizationId=option("authorization-id"),decision=option("decision"),confirmation=option("confirm-queue-id");
if(!projectId||!queueId||!authorizationId||!["APPROVE","REJECT"].includes(decision)||confirmation!==queueId)fail("MANUAL_REVIEW_OPERATOR_CONFIRMATION_REQUIRED");
admin.initializeApp({projectId});
const db=admin.firestore(),now=()=>Date.now(),authorizations=db.collection("catalogPhotoCandidateAuditRepairContinuationManualReviewAuthorizations");

(async()=>{
  const queueRef=db.collection("catalogPhotoQueue").doc(queueId),authRef=authorizations.doc(authorizationId);
  await db.runTransaction(async tx=>{
    const [queueSnap,authSnap]=await Promise.all([tx.get(queueRef),tx.get(authRef)]);
    if(!queueSnap.exists)fail("MANUAL_REVIEW_QUEUE_NOT_FOUND");
    const queue=queueSnap.data()||{},continuation=queue.candidateAuditRepairContinuation||{},review=queue.manualReview||{};
    if(queue.state!=="AWAITING_MANUAL_REVIEW"||continuation.kind!=="CANDIDATE_AUDIT_REPAIR_CONTINUATION_V1"||review.kind!=="CANDIDATE_AUDIT_REPAIR_CONTINUATION_MANUAL_REVIEW_V1"||!queue.candidate)fail("MANUAL_REVIEW_QUEUE_NOT_AWAITING");
    const expected={kind:"CANDIDATE_AUDIT_REPAIR_CONTINUATION_MANUAL_REVIEW_V1",used:false,uid:queue.uid,itemId:queue.itemId,queueId,sourceSha256:queue.sourceSha256,sourceGeneration:queue.sourceGeneration,candidateStoragePath:queue.candidate.storagePath,candidateSha256:queue.candidate.sha256,candidateGeneration:queue.candidate.generation,validationObservationSha256:review.validationObservationSha256,catalogPhotoRevision:Number(continuation.catalogPhotoRevision),catalogPhotoRevisionToken:continuation.catalogPhotoRevisionToken,publishedByQueueId:continuation.publishedByQueueId,wardrobeTypeSnapshot:queue.wardrobeTypeSnapshot,decision,manualReviewAuthorizationId:authorizationId,createdAtMs:now()};
    if(authSnap.exists){const existing=authSnap.data()||{};for(const key of ["kind","uid","itemId","queueId","sourceSha256","sourceGeneration","candidateStoragePath","candidateSha256","candidateGeneration","validationObservationSha256","catalogPhotoRevision","catalogPhotoRevisionToken","publishedByQueueId","decision","manualReviewAuthorizationId"]){if(existing[key]!==expected[key])fail("MANUAL_REVIEW_AUTHORIZATION_CONFLICT");}return;}
    tx.create(authRef,expected);
  });
  let itemPatch=null;
  if(decision==="APPROVE"){
    const queue=(await queueRef.get()).data()||{};
    itemPatch=catalogPhotoPatch({job:queue,candidate:queue.candidate,validation:queue.validationOutcome,downloadUrl:queue.candidate?.downloadUrl});
  }
  const resolve=createContinuationManualReviewResolver({db,now});
  const result=await resolve({queueId,manualReviewAuthorizationId:authorizationId,decision,itemPatch});
  if(!["APPROVED","APPROVE_IDEMPOTENT","MANUAL_REVIEW_REJECTED","MANUAL_REVIEW_REJECT_IDEMPOTENT"].includes(result.kind))fail(`MANUAL_REVIEW_RESOLUTION_FAILED:${result.kind}`);
  console.log(JSON.stringify({kind:result.kind,queueId,decision},null,2));
})().catch(error=>{console.error(error?.message||String(error));process.exitCode=1;});
