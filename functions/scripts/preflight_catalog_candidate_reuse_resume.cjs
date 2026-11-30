#!/usr/bin/env node
"use strict";

// Read-only evidence collector for an explicitly enumerated Candidate Reuse
// operation. It has no write API calls and cannot enqueue, authorize, publish
// or dispatch a provider request.
const crypto=require("node:crypto");
const fs=require("node:fs");
const path=require("node:path");
const admin=require("firebase-admin");
const {contractForJob}=require("../catalog_photo_validation_contract_v1");

const args=Object.fromEntries(process.argv.slice(2).map(x=>{const [k,v]=x.replace(/^--/,"").split("=",2);return [k,v??true];}));
if(!args.project||!args.owner||!args.items||!args.out||args.write||args.enqueue||args.authorize||args.publish||args.dispatch||args.activate)throw new Error("CANDIDATE_REUSE_PREFLIGHT_READ_ONLY_ARGUMENTS_REQUIRED");
const ids=[...new Set(String(args.items).split(",").map(x=>x.trim()).filter(Boolean))];
if(!ids.length||ids.length>20)throw new Error("CANDIDATE_REUSE_PREFLIGHT_ITEMS_INVALID");
const bucketName=args.bucket||`${args.project}.firebasestorage.app`;
if(!admin.apps.length)admin.initializeApp({credential:admin.credential.applicationDefault(),projectId:args.project,storageBucket:bucketName});
const sha256=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
const terminal=q=>["APPROVED","FALLBACK","REJECTED","AMBIGUOUS"].includes(String(q?.state||"").toUpperCase());
const time=q=>Number(q?.finalizedAtMs||q?.updatedAtMs||q?.createdAtMs||q?.enqueuedAtMs||0);
async function evidence(bucket,storagePath){
  if(typeof storagePath!=="string"||!storagePath)return {ok:false,code:"STORAGE_PATH_INVALID"};
  const file=bucket.file(storagePath);const [exists]=await file.exists();if(!exists)return {ok:false,code:"STORAGE_OBJECT_MISSING",storagePath};
  const [metadata]=await file.getMetadata();const [bytes]=await file.download();
  return {ok:true,storagePath,sha256:sha256(bytes),generation:String(metadata.generation||""),size:Number(metadata.size||bytes.length),contentType:metadata.contentType||null};
}
function compatibleReplay(queue){
  const observation=queue?.validationObservation;
  if(!observation||queue?.validationPolicyVersion!=="carbon-v3.2")return {ok:false,code:"OBSERVATION_OR_POLICY_MISSING"};
  if(observation.schemaVersion!=="catalog-identity-observation-v3.2")return {ok:false,code:"OBSERVATION_SCHEMA_INCOMPATIBLE"};
  try { const outcome=contractForJob(queue).evaluate(observation,queue.manifestRequirement||{});return {ok:true,observationSha256:sha256(Buffer.from(JSON.stringify(observation))),outcome:{practicalRecognizabilityVerdict:outcome.practicalRecognizabilityVerdict,catalogQualityVerdict:outcome.catalogQualityVerdict,overallVerdict:outcome.overallVerdict,reasonCode:outcome.reasonCode||null}}; }
  catch(error){return {ok:false,code:"OBSERVATION_EVALUATION_FAILED",detail:String(error?.message||error)};}
}
(async()=>{
  const db=admin.firestore(),bucket=admin.storage().bucket(bucketName),owner=String(args.owner);
  const queues=(await db.collection("catalogPhotoQueue").where("uid","==",owner).get()).docs.map(d=>({queueId:d.id,...d.data()}));
  const rows=[];
  for(const itemId of ids){
    const itemSnap=await db.collection("users").doc(owner).collection("wardrobe").doc(itemId).get();
    if(!itemSnap.exists){rows.push({itemId,eligible:false,blockers:["WARDROBE_ITEM_MISSING"]});continue;}
    const item={itemId,...itemSnap.data()},related=queues.filter(q=>q.itemId===itemId).sort((a,b)=>time(b)-time(a));
    const original=related.find(q=>q.state==="FALLBACK"&&q.validationPolicyVersion==="carbon-v3.2"&&Number(q.generationCalls||0)===1&&Number(q.validationCalls||0)===1&&q.candidate&&q.validationObservation)||null;
    const blockers=[];
    if(item.catalogPhoto?.state==="APPROVED"||item.catalogPhoto?.displayEligible===true)blockers.push("CURRENT_APPROVED_CATALOG_PRESENT");
    if(!original)blockers.push("ELIGIBLE_HISTORICAL_V32_FALLBACK_NOT_FOUND");
    const newerApproved=original&&related.some(q=>q.state==="APPROVED"&&time(q)>time(original));if(newerApproved)blockers.push("NEWER_APPROVED_QUEUE_PRESENT");
    const source=await evidence(bucket,item.storagePath);if(!source.ok)blockers.push(source.code);
    // Early historic jobs legitimately lack sourceGeneration.  The resume
    // authorization then pins the freshly checked generation; do not pretend
    // the historical value was known, but do reject a recorded mismatch.
    const historicalGenerationRecorded=typeof original?.sourceGeneration==="string"&&original.sourceGeneration.length>0;
    if(original&&source.ok&&(source.sha256!==original.sourceSha256||(historicalGenerationRecorded&&String(original.sourceGeneration)!==source.generation)))blockers.push("SOURCE_BYTES_OR_GENERATION_CHANGED");
    const candidate=original?await evidence(bucket,original.candidate?.storagePath):{ok:false,code:"CANDIDATE_NOT_AVAILABLE"};if(!candidate.ok)blockers.push(candidate.code);
    if(original&&candidate.ok&&candidate.sha256!==original.candidate?.sha256)blockers.push("CANDIDATE_BYTES_CHANGED");
    const replay=original?compatibleReplay(original):{ok:false,code:"NO_ORIGINAL"};if(!replay.ok)blockers.push(replay.code);
    rows.push({itemId,ownerUid:owner,current:{storagePath:item.storagePath||null,catalogPhotoState:item.catalogPhoto?.state||null,displayEligible:item.catalogPhoto?.displayEligible===true},originalJob:original?{queueId:original.queueId,state:original.state,reason:original.reason||null,sourceStoragePath:original.sourceStoragePath,sourceSha256:original.sourceSha256,sourceGeneration:original.sourceGeneration||null,candidateStoragePath:original.candidate?.storagePath||null,candidateSha256:original.candidate?.sha256||null,generationCalls:Number(original.generationCalls||0),validationCalls:Number(original.validationCalls||0)}:null,source,sourceGenerationEvidence:source.ok?{historicalGenerationStatus:historicalGenerationRecorded?"HISTORICAL_GENERATION_RECORDED":"HISTORICAL_GENERATION_NOT_RECORDED",currentGeneration:source.generation,currentSourceSha256:source.sha256}:null,candidate,replay,newerApproved,relatedQueueIds:related.map(q=>q.queueId),eligible:blockers.length===0,blockers});
  }
  const output={kind:"CATALOG_CANDIDATE_REUSE_RESUME_PREFLIGHT_V1",mode:"READ_ONLY_NOT_AUTHORIZED",generatedAt:new Date().toISOString(),projectId:args.project,ownerUid:owner,storageBucket:bucketName,rows,eligibleCount:rows.filter(x=>x.eligible).length,note:"No authorization, queue job, Firestore mutation, publication or provider dispatch was performed."};
  const destination=path.resolve(String(args.out));fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,JSON.stringify(output,null,2)+"\n",{flag:"wx"});
  console.log(JSON.stringify({kind:output.kind,items:rows.map(x=>({itemId:x.itemId,eligible:x.eligible,blockers:x.blockers,replay:x.replay?.outcome||null})),destination},null,2));
})().catch(error=>{console.error(error.stack||String(error));process.exit(1)});
