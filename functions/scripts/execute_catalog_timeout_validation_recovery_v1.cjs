#!/usr/bin/env node
"use strict";

// Server-only, deliberately narrow operator command for separately
// authorised candidate-only Carbon recovery.  It never retries an ambiguous
// provider request in place and can address exactly the two named originals.
const crypto=require("node:crypto"), admin=require("firebase-admin");
const manifest=require("../catalog_photo_pricing_manifest_v1.json");
const {candidateValidationRecoveryQueueId}=require("../catalog_photo_queue_v1");
const {recoveryAuthorizationId}=require("../catalog_photo_timeout_recovery_scheduler_v1");

const PROJECT="outfitoftheday-4d401";
const OWNER="ZYag22IU3sbQOQEa9kTAbkaeSqb2";
const ORIGINALS=new Map([
  ["RGsHRR2hmiD6oeP1ayrm","480e677226ca316c879590586907ad5cbd92481d948dc563f63725384dc94e0c"],
  ["6bQGkDlKVBSWitrP9Z8N","6aa655c435c435cd5fc87a7c9043b74027ed25c39bbb408120c94ff3a35091a8"],
]);
const args=new Set(process.argv.slice(2));
const mode=args.has("--activate")?"activate":args.has("--cleanup")?"cleanup":"preflight";
if(process.env.GCLOUD_PROJECT&&process.env.GCLOUD_PROJECT!==PROJECT) throw Error("RECOVERY_PROJECT_MISMATCH");
if(!admin.apps.length) admin.initializeApp({projectId:PROJECT,storageBucket:`${PROJECT}.firebasestorage.app`});
const db=admin.firestore(), bucket=admin.storage().bucket();
const now=()=>Date.now();
const sha=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
async function evidence(storagePath){
  if(typeof storagePath!=="string"||!storagePath)return {ok:false,code:"PATH_INVALID"};
  const f=bucket.file(storagePath); const [exists]=await f.exists(); if(!exists)return {ok:false,code:"OBJECT_MISSING",storagePath};
  const [before]=await f.getMetadata(), generation=String(before.generation||"");
  const h=crypto.createHash("sha256"); await new Promise((resolve,reject)=>f.createReadStream({ifGenerationMatch:generation}).on("data",x=>h.update(x)).on("end",resolve).on("error",reject));
  const [after]=await f.getMetadata(); if(String(after.generation||"")!==generation)return {ok:false,code:"GENERATION_CHANGED",storagePath};
  return {ok:true,storagePath,generation,sha256:h.digest("hex"),size:Number(before.size||0),contentType:before.contentType||null};
}
function cleanQueue(q){return {queueId:q.queueId,itemId:q.itemId,state:q.state,dispatchPhase:q.dispatchPhase,generationCalls:Number(q.generationCalls||0),validationCalls:Number(q.validationCalls||0),sourceStoragePath:q.sourceStoragePath,sourceSha256:q.sourceSha256,sourceGeneration:q.sourceGeneration||null,candidate:{storagePath:q.candidate?.storagePath||null,sha256:q.candidate?.sha256||null,generation:q.candidate?.generation||null}};}
async function inspect(){
  const [opsSnap,budgetSnap,controlSnap]=await Promise.all([db.doc("catalogPhotoOperations/global").get(),db.doc("catalogPhotoBudgets/current").get(),db.doc("catalogPhotoCanaryControl/current").get()]);
  const operations=opsSnap.data()||{}, budget=budgetSnap.data()||{}, control=controlSnap.data()||{};
  const rows=[];
  for(const [itemId,originalQueueId] of ORIGINALS){
    const [itemSnap,originalSnap]=await Promise.all([db.doc(`users/${OWNER}/wardrobe/${itemId}`).get(),db.doc(`catalogPhotoQueue/${originalQueueId}`).get()]);
    const blockers=[]; const item=itemSnap.exists?itemSnap.data():null; const original=originalSnap.exists?{queueId:originalSnap.id,...originalSnap.data()}:null;
    if(!item)blockers.push("ITEM_MISSING"); if(!original)blockers.push("ORIGINAL_QUEUE_MISSING");
    if(item?.uid&&item.uid!==OWNER)blockers.push("OWNER_MISMATCH");
    if(!item?.catalogPhotoRevisionToken)blockers.push("CATALOG_FENCE_MISSING");
    if(original&&!(original.uid===OWNER&&original.itemId===itemId&&original.state==="AMBIGUOUS"&&original.dispatchPhase==="VALIDATION"&&Number(original.generationCalls||0)===1&&Number(original.validationCalls||0)===1&&original.validationPolicyVersion==="carbon-v3.2"))blockers.push("ORIGINAL_QUEUE_NOT_RECOVERABLE");
    if(item&&original&&item.storagePath!==original.sourceStoragePath)blockers.push("SOURCE_PATH_CHANGED");
    const source=item?await evidence(item.storagePath):{ok:false,code:"ITEM_MISSING"}; const candidate=original?await evidence(original.candidate?.storagePath):{ok:false,code:"ORIGINAL_QUEUE_MISSING"};
    if(!source.ok)blockers.push(`SOURCE_${source.code}`); if(!candidate.ok)blockers.push(`CANDIDATE_${candidate.code}`);
    if(original&&source.ok&&(source.sha256!==original.sourceSha256||String(source.generation)!==String(original.sourceGeneration||"")))blockers.push("SOURCE_EVIDENCE_MISMATCH");
    // Historic queue rows predate candidate-generation persistence.  The
    // recovery authorization pins the freshly-read generation; only a
    // recorded historic generation may be compared, while candidate bytes
    // must always match exactly.
    if(original&&candidate.ok&&(candidate.sha256!==original.candidate?.sha256||(original.candidate?.generation&&String(candidate.generation)!==String(original.candidate.generation))))blockers.push("CANDIDATE_EVIDENCE_MISMATCH");
    const authId=original?recoveryAuthorizationId(original.queueId):null;
    const recoveryQueueId=original&&source.ok?candidateValidationRecoveryQueueId({uid:OWNER,itemId,sourceSha256:source.sha256,originalQueueId:original.queueId,recoveryAuthorizationId:authId}):null;
    if(recoveryQueueId){const existing=await db.doc(`catalogPhotoQueue/${recoveryQueueId}`).get();if(existing.exists)blockers.push("RECOVERY_QUEUE_ALREADY_EXISTS");}
    rows.push({itemId,originalQueueId,original:original?cleanQueue(original):null,item:{exists:!!item,catalogPhotoRevision:item?.catalogPhotoRevision??null,catalogPhotoRevisionToken:item?.catalogPhotoRevisionToken?"PRESENT":null,publishedByQueueId:item?.publishedByQueueId||null,storagePath:item?.storagePath||null},source,candidate,recoveryAuthorizationId:authId,recoveryQueueId,eligible:blockers.length===0,blockers});
  }
  const safeOff=operations.enabled===false&&operations.providerReady===false&&operations.killSwitch===true&&Number(operations.activeLeases||0)===0&&control.queueEnabled===false&&control.providerReady===false&&control.dispatchPaused===true&&Array.isArray(control.allowedQueueIds)&&control.allowedQueueIds.length===0&&budget.approved===false&&Number(budget.reservedEstimatedEur||0)===0;
  const remaining=Number(budget.maxEstimatedEur||100)-Number(budget.committedEstimatedEur||0)-Number(budget.reservedEstimatedEur||0);
  const estimate=Number(manifest?.estimate?.conservativeEur||0); const budgetOk=Number.isFinite(estimate)&&remaining>=estimate*2;
  return {operations,budget,control,rows,safeOff,budgetOk,remaining,estimate,totalEligible:rows.filter(x=>x.eligible).length};
}
async function activate(pre){
  if(!pre.safeOff)throw Error("RECOVERY_CONTROL_PLANE_NOT_OFF"); if(!pre.budgetOk)throw Error("RECOVERY_BUDGET_INSUFFICIENT"); if(pre.totalEligible!==2)throw Error("RECOVERY_PREFLIGHT_NOT_TWO_ELIGIBLE");
  const ids=pre.rows.map(x=>x.recoveryQueueId), originalIds=pre.rows.map(x=>x.originalQueueId), rollout=`carbon-validation-recovery-${crypto.randomUUID()}`, expiry=Math.min(now()+20*60*1000,Date.parse(manifest.expiresAt));
  await db.runTransaction(async tx=>{
    const [op,bud,ctl]=await Promise.all([tx.get(db.doc("catalogPhotoOperations/global")),tx.get(db.doc("catalogPhotoBudgets/current")),tx.get(db.doc("catalogPhotoCanaryControl/current"))]);
    const o=op.data()||{},b=bud.data()||{},c=ctl.data()||{}; if(!(o.enabled===false&&o.killSwitch===true&&Number(o.activeLeases||0)===0&&c.queueEnabled===false&&c.providerReady===false&&c.dispatchPaused===true&&Array.isArray(c.allowedQueueIds)&&c.allowedQueueIds.length===0&&b.approved===false&&Number(b.reservedEstimatedEur||0)===0))throw Error("RECOVERY_CONTROL_CHANGED");
    if(Number(b.maxEstimatedEur||100)-Number(b.committedEstimatedEur||0)<pre.estimate*2)throw Error("RECOVERY_BUDGET_CHANGED");
    tx.set(db.doc("catalogPhotoCanaryControl/current"),{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:rollout,expiresAtMs:expiry,maxApprovedItems:2,allowedQueueIds:ids,pricingManifestVersion:manifest.version,validationPolicyVersion:"carbon-v3.2",timeoutRecoveryEnabled:true,timeoutRecoveryRepairEnabled:false,timeoutRecoveryAllowedOriginalQueueIds:originalIds,promptAuditEnabled:false,promptAuditAllowedQueueIds:[],activatedAtMs:now()});
    tx.set(db.doc("catalogPhotoOperations/global"),{enabled:true,providerReady:true,killSwitch:false,activeLeases:0,maxConcurrentGenerations:1,maxConcurrentProviderDispatches:1,rolloutId:rollout,updatedAtMs:now()},{merge:true});
    tx.set(db.doc("catalogPhotoBudgets/current"),{approved:true,pricingVerified:true,expiresAtMs:expiry,rolloutBudgetEur:pre.estimate*2,maxEstimatedEur:Number(b.maxEstimatedEur||100),rolloutId:rollout,pricingVersion:manifest.version,notGuaranteedBillingCap:true,updatedAtMs:now()},{merge:true});
    tx.create(db.doc(`catalogPhotoRecoveryRollouts/${rollout}`),{rolloutId:rollout,kind:"CANDIDATE_VALIDATION_TIMEOUT_RECOVERY_V1",uid:OWNER,originalQueueIds:originalIds,recoveryQueueIds:ids,repairEnabled:false,maxProviderCalls:2,createdAtMs:now()});
  });
  return {rollout,ids,originalIds,expiry};
}
async function cleanup(){
  await db.runTransaction(async tx=>{const [op,bud,ctl]=await Promise.all([tx.get(db.doc("catalogPhotoOperations/global")),tx.get(db.doc("catalogPhotoBudgets/current")),tx.get(db.doc("catalogPhotoCanaryControl/current"))]); if(Number(op.data()?.activeLeases||0)!==0)throw Error("RECOVERY_ACTIVE_LEASES_REMAIN"); tx.set(db.doc("catalogPhotoCanaryControl/current"),{mode:"LIMITED_LIVE",queueEnabled:false,providerReady:false,dispatchPaused:true,rolloutId:null,allowedQueueIds:[],timeoutRecoveryEnabled:false,timeoutRecoveryRepairEnabled:false,timeoutRecoveryAllowedOriginalQueueIds:[],promptAuditEnabled:false,promptAuditAllowedQueueIds:[],stoppedAtMs:now()},{merge:true});tx.set(db.doc("catalogPhotoOperations/global"),{enabled:false,providerReady:false,killSwitch:true,rolloutId:null,updatedAtMs:now()},{merge:true});tx.set(db.doc("catalogPhotoBudgets/current"),{approved:false,pricingVerified:false,rolloutId:null,rolloutBudgetEur:0,updatedAtMs:now()},{merge:true});}); return {kind:"RECOVERY_CLEANED_UP"};
}
(async()=>{const pre=await inspect();if(mode==="preflight"){console.log(JSON.stringify({kind:"CANDIDATE_VALIDATION_TIMEOUT_RECOVERY_PREFLIGHT",mode:"READ_ONLY",...pre},null,2));return;}if(mode==="activate"){console.log(JSON.stringify({kind:"CANDIDATE_VALIDATION_TIMEOUT_RECOVERY_ACTIVATED",...(await activate(pre))},null,2));return;}console.log(JSON.stringify(await cleanup(),null,2));})().catch(e=>{console.error(e.stack||String(e));process.exit(1);});
