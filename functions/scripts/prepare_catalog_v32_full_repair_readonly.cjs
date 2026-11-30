#!/usr/bin/env node
"use strict";
// Read-only preflight for a future full production-equivalent repair batch.
// It intentionally performs no Storage writes/downloads, queue ingress,
// control-plane mutations, provider calls, or credential disclosure.
const crypto=require("node:crypto"),fs=require("node:fs"),path=require("node:path"),admin=require("firebase-admin");
const pricing=require("../catalog_photo_pricing_manifest_v1.json");
const args=Object.fromEntries(process.argv.slice(2).map(x=>{const [k,v]=x.replace(/^--/,"").split("=",2);return[k,v??true];}));
if(!args.project||!args.owner||!args.out||args.write||args.enqueue||args.dispatch||args.activate)throw Error("READ_ONLY_ARGUMENTS_REQUIRED");
if(!admin.apps.length)admin.initializeApp({credential:admin.credential.applicationDefault(),projectId:args.project});
const upper=x=>String(x||"").toUpperCase();
const terminal=q=>["APPROVED","FALLBACK","REJECTED","AMBIGUOUS"].includes(upper(q?.state));
const timestamp=q=>Number(q?.finalizedAtMs||q?.updatedAtMs||q?.createdAtMs||q?.enqueuedAtMs||0);
const digest=x=>crypto.createHash("sha256").update(x).digest("hex");
(async()=>{
 const db=admin.firestore(),owner=String(args.owner);
 const [wardrobeSnap,queueSnap,batchSnap]=await Promise.all([
  db.collection("users").doc(owner).collection("wardrobe").get(),
  db.collection("catalogPhotoQueue").where("uid","==",owner).get(),
  db.collection("catalogPhotoLoadBatches").where("ownerUid","==",owner).get(),
 ]);
 const queues=queueSnap.docs.map(d=>({queueId:d.id,...d.data()}));
 const batches=batchSnap.docs.map(d=>({batchId:d.id,...d.data()}));
 const rows=[];
 for(const doc of wardrobeSnap.docs){
  const item={itemId:doc.id,...doc.data()};
  const related=queues.filter(q=>q.itemId===item.itemId).sort((a,b)=>timestamp(b)-timestamp(a));
  const last=related.find(terminal)||related[0]||null;
  const approved=item.catalogPhoto?.state==="APPROVED"&&item.catalogPhoto?.displayEligible===true;
  const active=related.some(q=>["PENDING","LEASED","PROCESSING"].includes(upper(q.state)));
  const ambiguous=related.some(q=>upper(q.state)==="AMBIGUOUS");
  const sourceSha=last?.sourceSha256||item.catalogPhoto?.sourceSha256||null;
  const basicReady=item.processing?.cutout==="done"&&item.processing?.product==="done"&&typeof item.storagePath==="string"&&item.storagePath.startsWith(`wardrobe/${owner}/`);
  let exclusion=null;
  if(approved)exclusion="CURRENT_APPROVED_CATALOG";
  else if(!basicReady)exclusion="SOURCE_OR_PROCESSING_NOT_READY";
  else if(!sourceSha)exclusion="SOURCE_HASH_NOT_RECORDED";
  else if(active)exclusion="ACTIVE_QUEUE_EXCLUDED";
  else if(ambiguous)exclusion="AMBIGUOUS_HISTORY_EXCLUDED";
  rows.push({
   itemId:item.itemId,canonicalFamily:item.canonicalFamily||null,canonicalType:item.canonicalType||null,
   sourceStoragePath:item.storagePath||null,sourceSha256:sourceSha,
   currentCatalogState:item.catalogPhoto?.state||null,currentDisplayEligible:item.catalogPhoto?.displayEligible===true,
   lastQueue:last?{queueId:last.queueId,state:last.state||null,reason:last.reason||null,finalizedAtMs:timestamp(last),generationCalls:Number(last.generationCalls||0),validationCalls:Number(last.validationCalls||0),repairEnabled:last.repairEnabled===true,maxRepairAttempts:Number(last.maxRepairAttempts||0),policyVersion:last.validationPolicyVersion||null}:null,
   historicalQueueIds:related.map(q=>q.queueId),eligible:exclusion===null,exclusion,
  });
 }
 rows.sort((a,b)=>a.itemId.localeCompare(b.itemId));
 const selected=rows.filter(x=>x.eligible).map((x,index)=>({...x,policyVersion:"carbon-v3.2",repairEnabled:true,maxRepairAttempts:2,scheduledArrivalOffsetSeconds:index*60,idempotencyKey:digest(`${owner}:${x.itemId}:${x.sourceSha256}:carbon-v3.2:full-workflow-repair-v1`)}));
 const attemptsPerItem=3,estimate=Number(pricing?.estimate?.conservativeEur);
 const payload={
  kind:"CATALOG_V32_FULL_REPAIR_READ_ONLY_PREFLIGHT",mode:"READ_ONLY_NOT_AUTHORIZED",generatedAt:new Date().toISOString(),projectId:args.project,ownerUid:owner,
  pricingManifest:{version:pricing.version,status:pricing.status,expiresAt:pricing.expiresAt,conservativeEurPerGenerationValidationAttempt:Number.isFinite(estimate)?estimate:null,limitations:pricing.limitations||[]},
  limits:{arrivalIntervalSeconds:60,maxConcurrentGenerations:2,selectedItems:selected.length,initialGenerationCallsMax:selected.length,repairGenerationCallsMax:selected.length*2,carbonValidationCallsMax:selected.length*attemptsPerItem,providerCallsMax:selected.length*attemptsPerItem*2,internalReservationEur:Number.isFinite(estimate)?Number((selected.length*attemptsPerItem*estimate).toFixed(6)):null,repairEnabled:true,maxRepairAttempts:2},
  selected,exclusions:rows.filter(x=>!x.eligible),allItems:rows,
  knownBatches:batches.map(b=>({batchId:b.batchId,status:b.status||null,policyVersion:b.policyVersion||null,repairEnabled:b.repairEnabled===true,maxRepairAttempts:Number(b.maxRepairAttempts||0),startedAtMs:Number(b.startedAtMs||0),completedAtMs:Number(b.completedAtMs||0)})),
  liveEligible:false,note:"Read-only preflight only. No queue job, budget reservation, control-plane update, provider request, or publication was created. Before LIVE, recheck source bytes/SHA-256 from Storage immediately before immutable ingress."
 };
 const destination=path.resolve(String(args.out));fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,JSON.stringify(payload,null,2)+"\n",{flag:"wx"});
 console.log(JSON.stringify({kind:payload.kind,totalItems:rows.length,selectedItems:selected.length,providerCallsMax:payload.limits.providerCallsMax,internalReservationEur:payload.limits.internalReservationEur,destination},null,2));
})().catch(e=>{console.error(e.stack||String(e));process.exit(1)});
