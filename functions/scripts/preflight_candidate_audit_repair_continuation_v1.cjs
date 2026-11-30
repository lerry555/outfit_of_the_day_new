#!/usr/bin/env node
"use strict";

// Read-only production preflight for one immutable Repair-2 continuation.
// It intentionally has no write helpers and verifies Storage by generation
// pinned stream reads before an operator is allowed to create an authorization.
const admin=require("firebase-admin");
const crypto=require("node:crypto");

const PROJECT=process.argv.find(arg=>arg.startsWith("--project="))?.slice(10);
const UID=process.argv.find(arg=>arg.startsWith("--uid="))?.slice(6);
const ITEM_ID=process.argv.find(arg=>arg.startsWith("--item="))?.slice(7);
if(!PROJECT||!UID||!ITEM_ID)throw new Error("PREFLIGHT_ARGUMENTS_REQUIRED");

function digest(value){return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");}
async function stable(bucket,path){
  if(typeof path!=="string"||!path)throw new Error("STORAGE_PATH_MISSING");
  const file=bucket.file(path);
  const [before]=await file.getMetadata();
  const generation=String(before.generation||"");
  if(!generation)throw new Error(`STORAGE_GENERATION_MISSING:${path}`);
  const hash=crypto.createHash("sha256");
  await new Promise((resolve,reject)=>file.createReadStream({ifGenerationMatch:generation})
    .on("data",chunk=>hash.update(chunk)).on("error",reject).on("end",resolve));
  const [after]=await file.getMetadata();
  if(String(after.generation||"")!==generation)throw new Error(`STORAGE_CHANGED_DURING_READ:${path}`);
  return {storagePath:path,generation,sha256:hash.digest("hex"),contentType:after.contentType||null,size:String(after.size||"")};
}

admin.initializeApp({projectId:PROJECT,storageBucket:`${PROJECT}.firebasestorage.app`});
const db=admin.firestore(),bucket=admin.storage().bucket();

(async()=>{
  const itemRef=db.doc(`users/${UID}/wardrobe/${ITEM_ID}`);
  const [itemSnap, queueSnap, operationsSnap, budgetSnap, controlSnap]=await Promise.all([
    itemRef.get(), db.collection("catalogPhotoQueue").where("uid","==",UID).get(),
    db.doc("catalogPhotoOperations/global").get(),db.doc("catalogPhotoBudgets/current").get(),db.doc("catalogPhotoCanaryControl/current").get(),
  ]);
  if(!itemSnap.exists)throw new Error("ITEM_NOT_FOUND");
  const item=itemSnap.data()||{},photo=item.catalogPhoto||{};
  const jobs=queueSnap.docs.map(doc=>doc.data()||{}).filter(job=>job.itemId===ITEM_ID);
  const original=jobs.find(job=>job.queueId===item.publishedByQueueId)||null;
  const audits=jobs.filter(job=>job.candidateAuditRevalidation?.kind==="CANDIDATE_AUDIT_REVALIDATION_V1");
  const repairs=jobs.filter(job=>job.candidateAuditRepairResume?.kind==="CANDIDATE_AUDIT_REPAIR_RESUME_V1");
  const source=await stable(bucket,item.storagePath);
  const published=await stable(bucket,photo.candidateStoragePath);
  const repairEvidence=[];
  for(const job of repairs){
    let candidate=null,error=null;
    try{candidate=await stable(bucket,job.candidate?.storagePath);}catch(err){error=err.message;}
    repairEvidence.push({queueId:job.queueId,state:job.state,generationCalls:job.generationCalls,validationCalls:job.validationCalls,candidate,storedCandidate:job.candidate||null,validationOutcome:job.validationOutcome||null,validationObservationSha256:digest(job.validationObservation||null),error});
  }
  const result={
    projectId:PROJECT,uid:UID,itemId:ITEM_ID,
    item:{uid:item.uid,storagePath:item.storagePath,catalogPhoto:photo,catalogPhotoRevision:item.catalogPhotoRevision,catalogPhotoRevisionToken:item.catalogPhotoRevisionToken,publishedByQueueId:item.publishedByQueueId},
    source,published,
    original:original&&{queueId:original.queueId,state:original.state,sourceStoragePath:original.sourceStoragePath,sourceSha256:original.sourceSha256,sourceGeneration:original.sourceGeneration,candidate:original.candidate||null,wardrobeTypeSnapshot:original.wardrobeTypeSnapshot||null,validationOutcome:original.validationOutcome||null},
    audits:audits.map(job=>({queueId:job.queueId,state:job.state,originalQueueId:job.candidateAuditRevalidation?.originalQueueId,validationOutcome:job.validationOutcome||null,validationObservationSha256:digest(job.validationObservation||null),candidate:job.candidate||null,wardrobeTypeSnapshot:job.wardrobeTypeSnapshot||null})),
    repairs:repairEvidence,
    operations:operationsSnap.data()||null,budget:budgetSnap.data()||null,control:controlSnap.data()||null,
  };
  console.log(JSON.stringify(result,null,2));
})().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
