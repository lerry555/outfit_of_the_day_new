#!/usr/bin/env node
"use strict";
// One-purpose server-side activation command for the owner-approved ten-item
// repair batch.  It creates no provider request: the deployed scheduler and
// queue worker own all later ingress and dispatch.
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),admin=require("firebase-admin");
const {recoveryQueueId,fallbackRetryQueueId}=require("../catalog_photo_queue_v1");
const pricing=require("../catalog_photo_pricing_manifest_v1.json");
const PROJECT="outfitoftheday-4d401",OWNER="ZYag22IU3sbQOQEa9kTAbkaeSqb2";
const EXPECTED=["3ylq88QIUzQEyAnM281I","DQ7bcUOaG4vs5Mm2Ig8a","fOPgQuslHooofRH46KLt","H9mj2D4fgJxFWlOLLXeQ","HnuW35HtioHHxnC5988y","i1UEJrCF3LlGR9CHqZFy","oDSRFO6NA7ohaa5kULAI","QlWvlsNWtK8ks9t4OupL","RGsHRR2hmiD6oeP1ayrm","WZq0QiZ2uowdnt2xKQsp"];
const args=process.argv.slice(2),execute=args.includes("--activate-owner-approved-ten-item-batch"),arg=n=>args.find(x=>x.startsWith(`${n}=`))?.slice(n.length+1);
const ROLLOUT=arg("--rollout-id")||"owner-v32-ten-repair-prompt-audit-20261123";
const manifestPath=path.resolve(arg("--manifest")||".local_canary_audit/catalog_v32_full_repair_preapproval_20261123_refresh.json");
const MAX_REPAIRS=2,BUDGET=8.541420,MAX_ITEMS=10,MAX_PROVIDER_CALLS=60;
const fail=code=>{throw Error(code)},now=()=>Date.now(),sha=x=>crypto.createHash("sha256").update(x).digest("hex");
if(!admin.apps.length)admin.initializeApp({projectId:PROJECT,storageBucket:`${PROJECT}.firebasestorage.app`});
const db=admin.firestore(),bucket=admin.storage().bucket();
async function stable(storagePath){
 const file=bucket.file(storagePath),[before]=await file.getMetadata(),generation=String(before.generation||"");
 if(!generation)fail("SOURCE_GENERATION_MISSING");
 const hash=crypto.createHash("sha256");
 await new Promise((resolve,reject)=>file.createReadStream({ifGenerationMatch:generation}).on("data",chunk=>hash.update(chunk)).on("error",reject).on("end",resolve));
 const [after]=await file.getMetadata(); if(String(after.generation||"")!==generation)fail("SOURCE_CHANGED_DURING_HASH");
 return {generation,sha256:hash.digest("hex")};
}
async function historicalIngress(item,row){
 const snap=await db.collection("catalogPhotoQueue").where("uid","==",OWNER).where("itemId","==",item.id).get();
 const all=snap.docs.map(d=>({queueId:d.id,...d.data()}));
 const common=q=>q.sourceSha256===row.sourceSha256&&q.sourceStoragePath===item.storagePath;
 const recovery=all.filter(q=>q.state==="FALLBACK"&&Number(q.generationCalls||0)===1&&Number(q.validationCalls||0)===0&&!q.candidate&&!q.generationUsageMetadata&&!q.usageMetadata&&/^gemini_(?:secret_unavailable|api_key_missing)$/.test(String(q.reason||""))&&q.billingBasis==null&&q.chargedEur==null&&common(q));
 if(recovery.length===1)return {ingressKind:"RECOVERY",originalQueueId:recovery[0].queueId};
 const retry=all.filter(q=>q.state==="FALLBACK"&&q.reason==="VALIDATION_NOT_ACCEPT_PASS"&&Number(q.generationCalls||0)===1&&Number(q.validationCalls||0)===1&&common(q)).sort((a,b)=>Number(b.finalizedAtMs||b.updatedAtMs||0)-Number(a.finalizedAtMs||a.updatedAtMs||0));
 if(!retry.length)fail(`HISTORICAL_RETRY_SOURCE_MISSING:${item.id}`);
 return {ingressKind:"CARBON_RETRY",originalQueueId:retry[0].queueId};
}
async function prepare(){
 const manifest=JSON.parse(fs.readFileSync(manifestPath,"utf8"));
 const selected=Array.isArray(manifest.selected)?manifest.selected:[];
 if(manifest.projectId!==PROJECT||manifest.ownerUid!==OWNER||selected.length!==MAX_ITEMS||selected.map(x=>x.itemId).join("|")!==EXPECTED.join("|"))fail("MANIFEST_SCOPE_INVALID");
 if(Date.parse(pricing.expiresAt)<=now()||Date.parse(pricing.exchangeRate?.expiresAt)<=now())fail("PRICING_EXPIRED");
 if(Number(manifest.limits?.providerCallsMax)!==MAX_PROVIDER_CALLS||Number(manifest.limits?.internalReservationEur)!==BUDGET||manifest.limits?.repairEnabled!==true||Number(manifest.limits?.maxRepairAttempts)!==MAX_REPAIRS)fail("MANIFEST_LIMITS_INVALID");
 const rows=[];
 for(let index=0;index<selected.length;index++){
  const row=selected[index],wardrobe=await db.doc(`users/${OWNER}/wardrobe/${row.itemId}`).get();
  if(!wardrobe.exists)fail(`WARDROBE_ITEM_MISSING:${row.itemId}`); const item={id:wardrobe.id,uid:OWNER,...wardrobe.data()};
  if(item.catalogPhoto?.state==="APPROVED"||item.processing?.cutout!=="done"||item.processing?.product!=="done"||item.storagePath!==row.sourceStoragePath)fail(`ITEM_NOT_ELIGIBLE:${row.itemId}`);
  // The approved preflight pins the immutable bytes by SHA-256.  Historical
  // queue records may not have retained a Storage generation, so the current
  // generation is recorded as fresh evidence instead of inventing a historic
  // value.
  const source=await stable(item.storagePath); if(source.sha256!==row.sourceSha256)fail(`SOURCE_HASH_CHANGED:${row.itemId}`);
  const historical=await historicalIngress(item,row); const queueId=historical.ingressKind==="RECOVERY"?recoveryQueueId({uid:OWNER,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256:source.sha256,recoveryRolloutId:ROLLOUT}):fallbackRetryQueueId({uid:OWNER,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256:source.sha256,retryRolloutId:ROLLOUT});
  rows.push({itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256:source.sha256,sourceGeneration:source.generation,originalQueueId:historical.originalQueueId,ingressKind:historical.ingressKind,scheduledAtMs:now()+index*60000,status:"PENDING",queueId});
 }
 return {manifest,rows};
}
async function main(){
 const {manifest,rows}=await prepare();
 if(!execute){console.log(JSON.stringify({kind:"TEN_ITEM_PROMPT_AUDIT_BATCH_DRY_PASS",rolloutId:ROLLOUT,items:rows.map(r=>({itemId:r.itemId,queueId:r.queueId,sourceSha256:r.sourceSha256})),maxProviderCalls:MAX_PROVIDER_CALLS,internalReservationEur:BUDGET},null,2));return;}
 const started=now(),expiresAtMs=Math.min(started+120*60000,Date.parse(pricing.expiresAt),Date.parse(pricing.exchangeRate.expiresAt));
 await db.runTransaction(async tx=>{
  const batchRef=db.doc(`catalogPhotoLoadBatches/${ROLLOUT}`),controlRef=db.doc("catalogPhotoCanaryControl/current"),operationsRef=db.doc("catalogPhotoOperations/global"),budgetRef=db.doc("catalogPhotoBudgets/current");
  const [batch,control,operations,budget]=await Promise.all([tx.get(batchRef),tx.get(controlRef),tx.get(operationsRef),tx.get(budgetRef)]);
  if(batch.exists)fail("ROLLOUT_ALREADY_EXISTS"); const o=operations.data()||{},b=budget.data()||{};
  if(o.enabled!==false||o.providerReady!==false||o.killSwitch!==true||Number(o.activeLeases||0)!==0||b.approved!==false||Number(b.reservedEstimatedEur||0)!==0)fail("CONTROL_PLANE_NOT_SAFELY_STOPPED");
  for(const row of rows){if((await tx.get(db.collection("catalogPhotoQueue").doc(row.queueId))).exists)fail(`QUEUE_ID_ALREADY_EXISTS:${row.itemId}`);}
  tx.set(batchRef,{kind:"CATALOG_V32_OWNER_LOAD_BATCH",status:"ACTIVE",rolloutId:ROLLOUT,ownerUid:OWNER,policyVersion:"carbon-v3.2",repairEnabled:true,maxRepairAttempts:MAX_REPAIRS,promptAuditEnabled:true,manifestDigest:sha(fs.readFileSync(manifestPath)),maxItems:MAX_ITEMS,maxGenerationCalls:30,maxValidationCalls:30,maxRepairCalls:20,maxProviderCalls:MAX_PROVIDER_CALLS,maxConcurrentGenerations:2,internalReservationEur:BUDGET,startedAtMs:started,expiresAtMs,items:rows,createdAtMs:started});
  tx.set(controlRef,{mode:"LIMITED_LIVE",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:ROLLOUT,expiresAtMs,maxApprovedItems:MAX_ITEMS,allowedQueueIds:[],promptAuditEnabled:true,promptAuditAllowedQueueIds:[],validationPolicyVersion:"carbon-v3.2",pricingManifestVersion:pricing.version,repairEnabled:true,maxRepairAttempts:MAX_REPAIRS,loadTest:true,preparedAt:admin.firestore.FieldValue.serverTimestamp()});
  tx.set(operationsRef,{enabled:true,providerReady:true,killSwitch:false,activeLeases:0,maxConcurrentGenerations:2,rolloutId:ROLLOUT,updatedAtMs:started},{merge:true});
  tx.set(budgetRef,{approved:true,pricingVerified:true,expiresAtMs,rolloutBudgetEur:BUDGET,maxEstimatedEur:Number(b.committedEstimatedEur||0)+BUDGET,reservedEstimatedEur:0,rolloutId:ROLLOUT,pricingVersion:pricing.version,updatedAtMs:started},{merge:true});
 });
 console.log(JSON.stringify({kind:"TEN_ITEM_PROMPT_AUDIT_BATCH_ACTIVE",rolloutId:ROLLOUT,items:rows.length,maxProviderCalls:MAX_PROVIDER_CALLS,internalReservationEur:BUDGET,expiresAtMs},null,2));
}
main().catch(error=>{console.error(error.stack||error.message);process.exit(1)});
