"use strict";

// Server-only preparation for a bounded owner rollout.  This module creates
// no provider request and deliberately has no import-time Firebase side
// effects.  The caller owns the explicit LIVE authorization and control-plane
// writes; dry-run returns the exact immutable manifest it would use.
const crypto = require("crypto");
const {freshRegenerationQueueId} = require("./catalog_photo_queue_v1");

const FRESH_KIND = "FRESH_REGENERATION_V1";
const MAX_GROUP_SIZE = 5;

function sha256(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function validHex(value) { return typeof value === "string" && /^[a-f0-9]{64}$/.test(value); }
function eligible(item) {
  return item && typeof item.id === "string" && typeof item.uid === "string" &&
    /^wardrobe\/[^/]+\/[^/]+$/.test(item.storagePath || "") &&
    item.processing?.cutout === "done" && item.processing?.product === "done";
}

function buildFreshManifest({ownerUid, rolloutId, inventory, sourceEvidence, startedAtMs}) {
  if (typeof ownerUid !== "string" || !ownerUid || typeof rolloutId !== "string" || !rolloutId || !Number.isFinite(startedAtMs)) throw new Error("FRESH_OPERATOR_ARGUMENT_INVALID");
  const rows=[]; const ids=new Set();
  for (const item of inventory || []) {
    if (!eligible(item) || item.uid !== ownerUid) continue;
    if (ids.has(item.id)) throw new Error("FRESH_OPERATOR_DUPLICATE_ITEM");
    const source=sourceEvidence?.get ? sourceEvidence.get(item.id) : sourceEvidence?.[item.id];
    if (!source || String(source.generation || "") === "" || !validHex(source.sha256)) continue;
    if (source.storagePath && source.storagePath !== item.storagePath) throw new Error("FRESH_OPERATOR_SOURCE_PATH_MISMATCH");
    const queueId=freshRegenerationQueueId({uid:ownerUid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256:source.sha256,freshRolloutId:rolloutId});
    const group=Math.floor(rows.length / MAX_GROUP_SIZE);
    rows.push({itemId:item.id,sourceStoragePath:item.storagePath,sourceGeneration:String(source.generation),sourceSha256:source.sha256,queueId,ingressKind:"FRESH_REGENERATION",scheduledAtMs:startedAtMs+(group*60000),status:"PENDING",catalogSnapshot:{catalogPhoto:item.catalogPhoto || null,catalogPhotoRevision:Number.isSafeInteger(Number(item.catalogPhotoRevision))?Number(item.catalogPhotoRevision):0,catalogPhotoRevisionToken:item.catalogPhotoRevisionToken || null,publishedByQueueId:item.publishedByQueueId || null}});
    ids.add(item.id);
  }
  if (!rows.length) throw new Error("FRESH_OPERATOR_NO_ELIGIBLE_ITEMS");
  if (rows.some(row => !row.catalogSnapshot.catalogPhotoRevisionToken)) throw new Error("FRESH_OPERATOR_CATALOG_FENCE_MISSING");
  // The durable scheduler uses maxItems as the independently persisted scope
  // bound when it compares the batch with the control-plane allowlist.  Keep
  // it in the immutable manifest rather than deriving it only at activation.
  const manifest={kind:FRESH_KIND,ownerUid,rolloutId,maxItems:rows.length,maxConcurrentGenerations:5,maxConcurrentProviderDispatches:5,maxGroupSize:MAX_GROUP_SIZE,minimumGroupIntervalMs:60000,repairEnabled:true,maxRepairAttempts:3,items:rows,createdAtMs:startedAtMs};
  return {...manifest,manifestDigest:sha256(JSON.stringify(manifest))};
}

function assertSingleOwnerAllowlist(manifest) {
  if (!manifest || manifest.kind !== FRESH_KIND || !Array.isArray(manifest.items) || manifest.items.length > 46) throw new Error("FRESH_OPERATOR_MANIFEST_INVALID");
  const ids=manifest.items.map(row=>row.queueId);
  if (Number(manifest.maxItems) !== ids.length || new Set(ids).size !== ids.length || !ids.every(id=>/^[a-f0-9]{64}$/.test(id))) throw new Error("FRESH_OPERATOR_ALLOWLIST_INVALID");
  return ids;
}

// The operator is deliberately separate from the worker.  Calling this is a
// Firestore mutation and requires a future explicit LIVE authorization; merely
// importing the module or building a manifest has no side effects.
async function activateFreshRollout({db, manifest, authorization, pricing, nowMs=Date.now()}) {
  if (authorization?.execute !== true || authorization?.rolloutId !== manifest?.rolloutId || authorization?.ownerUid !== manifest?.ownerUid) throw new Error("FRESH_OPERATOR_EXPLICIT_LIVE_AUTHORIZATION_REQUIRED");
  const allowedQueueIds=assertSingleOwnerAllowlist(manifest);
  if (!pricing?.approved || !pricing?.version || !Number.isFinite(pricing.maxEstimatedEur) || pricing.maxEstimatedEur <= 0 || Number(pricing.expiresAtMs) <= nowMs) throw new Error("FRESH_OPERATOR_PRICING_OR_BUDGET_INVALID");
  const batchRef=db.doc(`catalogPhotoLoadBatches/${manifest.rolloutId}`), controlRef=db.doc("catalogPhotoCanaryControl/current"), operationsRef=db.doc("catalogPhotoOperations/global"), budgetRef=db.doc("catalogPhotoBudgets/current");
  await db.runTransaction(async tx=>{
    const [batch,control,operations,budget]=await Promise.all([tx.get(batchRef),tx.get(controlRef),tx.get(operationsRef),tx.get(budgetRef)]);
    if(batch.exists) throw new Error("FRESH_OPERATOR_ROLLOUT_ALREADY_EXISTS");
    if(control.exists && control.data()?.queueEnabled===true) throw new Error("FRESH_OPERATOR_CONTROL_ALREADY_ACTIVE");
    if(operations.exists && (operations.data()?.enabled===true || operations.data()?.providerReady===true || operations.data()?.killSwitch!==true || Number(operations.data()?.activeLeases||0)!==0)) throw new Error("FRESH_OPERATOR_OPERATIONS_NOT_OFF");
    if(budget.exists && (budget.data()?.approved===true || Number(budget.data()?.reservedEstimatedEur||0)!==0)) throw new Error("FRESH_OPERATOR_BUDGET_NOT_OFF");
    const expiresAtMs=Math.min(Number(pricing.expiresAtMs),nowMs+(48*60*60*1000));
    tx.create(batchRef,{...manifest,status:"ACTIVE",manifestDigest:manifest.manifestDigest,expiresAtMs,activatedAtMs:nowMs});
    tx.set(controlRef,{mode:"LIMITED_LIVE",queueEnabled:true,providerReady:true,dispatchPaused:false,rolloutId:manifest.rolloutId,expiresAtMs,maxApprovedItems:allowedQueueIds.length,allowedQueueIds:[],validationPolicyVersion:"carbon-v3.2",freshRegeneration:true,preparedAllowlistDigest:sha256(JSON.stringify(allowedQueueIds)),updatedAtMs:nowMs});
    tx.set(operationsRef,{enabled:true,providerReady:true,killSwitch:false,activeLeases:0,maxConcurrentGenerations:5,maxConcurrentProviderDispatches:5,rolloutId:manifest.rolloutId,updatedAtMs:nowMs},{merge:true});
    tx.set(budgetRef,{approved:true,pricingVerified:pricing.pricingVerified===true,expiresAtMs,maxEstimatedEur:pricing.maxEstimatedEur,reservedEstimatedEur:0,committedEstimatedEur:Number(budget.data()?.committedEstimatedEur||0),rolloutId:manifest.rolloutId,pricingVersion:pricing.version,updatedAtMs:nowMs},{merge:true});
  });
  return {kind:"FRESH_OPERATOR_ACTIVATED",rolloutId:manifest.rolloutId,itemCount:allowedQueueIds.length};
}

module.exports={FRESH_KIND,MAX_GROUP_SIZE,eligible,buildFreshManifest,assertSingleOwnerAllowlist,activateFreshRollout};
