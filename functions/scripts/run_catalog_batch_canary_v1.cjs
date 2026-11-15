"use strict";

// Audited production-admin command for a newly approved, bounded CANARY.
// Default is read-only dry run. It never reads GEMINI_API_KEY: only the
// deployed worker can dispatch, and only after the explicit --resume action.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const admin = require("firebase-admin");
const {createFirestoreCatalogPhotoQueueStore} = require("../catalog_photo_queue_store_v1");
const {eligibleForQueue, queueId} = require("../catalog_photo_queue_v1");
const {manifestRequirement} = require("../catalog_photo_queue_runtime_v1");
const manifest = require("../catalog_photo_pricing_manifest_v1.json");
const {PROJECT_ID, validateBatchActivation} = require("../catalog_photo_batch_activation_command_v1");

const args = process.argv.slice(2);
const arg = name => args.find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
const action = ["prepare", "resume", "stop"].filter(name => args.includes(`--${name}-approved-batch-canary`));
const selectionPath = arg("--selection"), rolloutId = arg("--rollout-id"), budgetEur = Number(arg("--budget-eur"));
const ttlMinutes = Number(arg("--ttl-minutes") || 20);
const confirmations = {confirmProject:arg("--confirm-project"),confirmRollout:arg("--confirm-rollout"),confirmBudget:arg("--confirm-budget")};
if (action.length > 1) throw new Error("BATCH_CANARY_MODE_CONFLICT");
if (!selectionPath || !rolloutId || !Number.isFinite(budgetEur) || !Number.isFinite(ttlMinutes) || ttlMinutes < 5 || ttlMinutes > 60) throw new Error("BATCH_CANARY_ARGUMENTS_INVALID");
if (process.env.GCLOUD_PROJECT && process.env.GCLOUD_PROJECT !== PROJECT_ID) throw new Error("BATCH_CANARY_PROJECT_MISMATCH");
if (!admin.apps.length) admin.initializeApp({projectId: PROJECT_ID, storageBucket: `${PROJECT_ID}.firebasestorage.app`});
const db = admin.firestore(), bucket = admin.storage().bucket();
const fail = code => { throw new Error(code); };
const millis = value => value?.toMillis ? value.toMillis() : typeof value === "string" ? Date.parse(value) : Number(value || 0);
const ready = item => item?.processing?.cutout === "done" && item?.processing?.product === "done";
const validPath = (uid, source) => new RegExp(`^wardrobe/${String(uid).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^/]+$`).test(String(source || ""));

function readSelection() {
  const parsed = JSON.parse(fs.readFileSync(path.resolve(selectionPath), "utf8"));
  if (parsed.projectId !== PROJECT_ID) fail("BATCH_CANARY_SELECTION_PROJECT_MISMATCH");
  return parsed;
}
async function stableSource(storagePath) {
  const file = bucket.file(storagePath); const [before] = await file.getMetadata();
  const generation = String(before.generation || ""); if (!generation) fail("BATCH_CANARY_SOURCE_GENERATION_MISSING");
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => file.createReadStream({ifGenerationMatch:generation}).on("data", x => hash.update(x)).on("error", reject).on("end", resolve));
  const [after] = await file.getMetadata(); if (String(after.generation || "") !== generation) fail("BATCH_CANARY_SOURCE_GENERATION_CHANGED");
  return {generation, sourceSha256:hash.digest("hex")};
}
async function revalidate(selection, {allowFreshExisting = false, allowTerminalExisting = false} = {}) {
  const rows=[];
  for (const row of selection.selection) {
    const itemSnap=await db.doc(`users/${row.uid}/wardrobe/${row.itemId}`).get(); if (!itemSnap.exists) fail("BATCH_CANARY_ITEM_MISSING");
    const item={...itemSnap.data(),id:itemSnap.id,uid:row.uid};
    const queue=await db.doc(`catalogPhotoQueue/${row.queueId}`).get();
    const terminalExisting=queue.exists && ["APPROVED","FALLBACK","REJECTED","AMBIGUOUS"].includes(String(queue.data()?.state||""));
    if (!ready(item) || (item.catalogPhoto?.state === "APPROVED" && !(allowTerminalExisting && terminalExisting)) || !validPath(item.uid,item.storagePath)) fail("BATCH_CANARY_ITEM_NOT_ELIGIBLE");
    const source=await stableSource(item.storagePath);
    if (source.generation!==String(row.storageGeneration||"") || source.sourceSha256!==row.sourceSha256) fail("BATCH_CANARY_SOURCE_REVALIDATION_FAILED");
    const eligible=eligibleForQueue({item,sourceSha256:source.sourceSha256});
    const expectedQueueId=eligible.ok ? eligible.queueId : (allowTerminalExisting && terminalExisting ? queueId({uid:item.uid,itemId:item.id,sourceStoragePath:item.storagePath,sourceSha256:source.sourceSha256}) : null);
    if (expectedQueueId!==row.queueId) fail("BATCH_CANARY_QUEUE_ID_REVALIDATION_FAILED");
    if (queue.exists) { const q=queue.data()||{}; const fresh=q.state==="PENDING" && !q.dispatchIntent && Number(q.generationCalls||0)===0 && Number(q.validationCalls||0)===0; if (!(allowTerminalExisting && terminalExisting) && (!allowFreshExisting || !fresh)) fail("BATCH_CANARY_QUEUE_ALREADY_EXISTS"); }
    rows.push({item,...source,queueId:row.queueId,family:row.canonicalFamily||"unspecified",state:queue.exists ? String(queue.data()?.state||"") : null});
  }
  return rows;
}
async function safelyStopped() {
  const [control,operations,budget]=await Promise.all([db.doc("catalogPhotoCanaryControl/current").get(),db.doc("catalogPhotoOperations/global").get(),db.doc("catalogPhotoBudgets/current").get()]);
  const o=operations.data()||{}, b=budget.data()||{};
  if (o.enabled!==false || o.killSwitch!==true || Number(o.activeLeases||0)!==0 || Number(b.reservedEstimatedEur||0)!==0) fail("BATCH_CANARY_NOT_SAFELY_STOPPED");
  return {control,operations,budget};
}
function result(kind, rows) { console.log(JSON.stringify({kind,rolloutId,itemCount:rows.length,categories:rows.map(x=>x.family),budgetEur,estimatedPerItemEur:manifest.estimate.conservativeEur,sourceGenerationAndHashVerified:true},null,2)); }
async function main() {
  const now=Date.now(), selection=readSelection(), expiresAtMs=Math.min(now+ttlMinutes*60_000,Date.parse(manifest.expiresAt),Date.parse(manifest.exchangeRate.expiresAt));
  const scope=validateBatchActivation({projectId:PROJECT_ID,rolloutId,expiresAtMs,budgetEur,pricing:manifest,selection,...confirmations,nowMs:now});
  if (!Number.isFinite(expiresAtMs)||expiresAtMs<=now) fail("BATCH_CANARY_EFFECTIVE_EXPIRY_INVALID");
  if (!action.length) { const rows=await revalidate(selection,{allowFreshExisting:true}); result("BATCH_CANARY_DRY_RUN",rows); return; }
  if (action[0]==="stop") {
    // Emergency stop must remain possible while an already-dispatched request
    // holds a lease.  It blocks *new* claims and deliberately leaves those
    // fenced leases/audit records untouched for normal terminal handling.
    const [control,operations,budget]=await Promise.all([db.doc("catalogPhotoCanaryControl/current").get(),db.doc("catalogPhotoOperations/global").get(),db.doc("catalogPhotoBudgets/current").get()]);
    if (!control.exists || !operations.exists || !budget.exists) fail("BATCH_CANARY_CONTROL_MISSING");
    await db.runTransaction(async tx=>{tx.update(control.ref,{queueEnabled:false,providerReady:false,dispatchPaused:true,stoppedAt:admin.firestore.FieldValue.serverTimestamp(),stopReason:"operator_emergency_stop"});tx.update(operations.ref,{enabled:false,providerReady:false,killSwitch:true,stoppedAt:admin.firestore.FieldValue.serverTimestamp()});}); result("BATCH_CANARY_STOPPED",selection.selection);return;
  }
  const rows=await revalidate(selection,{allowFreshExisting:action[0]==="resume",allowTerminalExisting:action[0]==="resume"});
  if (action[0]==="resume") {
    const {control,operations,budget}=await safelyStopped(); const c=control.data()||{}, b=budget.data()||{};
    if (!control.exists || c.rolloutId!==rolloutId || c.mode!=="CANARY" || c.dispatchPaused!==true || millis(c.expiresAtMs)<=now || c.maxApprovedItems!==scope.maxApprovedItems || !Array.isArray(c.allowedQueueIds) || c.allowedQueueIds.length!==scope.maxApprovedItems || !scope.allowedQueueIds.every(id=>c.allowedQueueIds.includes(id)) || b.rolloutBudgetEur!==budgetEur) fail("BATCH_CANARY_RESUME_SCOPE_INVALID");
    // A bounded CANARY resumes the exact approved allowlist, not a single
    // arbitrary job. Terminal rows remain historical evidence; only the
    // still-PENDING subset can be newly claimed, and it may never exceed the
    // immutable allowlist cap verified above.
    const pending = rows.filter(row => row.state === "PENDING");
    if (pending.length < 1 || pending.length > scope.maxApprovedItems) fail("BATCH_CANARY_RESUME_PENDING_SCOPE_INVALID");
    await db.runTransaction(async tx=>{tx.update(control.ref,{dispatchPaused:false,resumedAt:admin.firestore.FieldValue.serverTimestamp()});tx.update(operations.ref,{enabled:true,killSwitch:false,resumedAt:admin.firestore.FieldValue.serverTimestamp()});}); result("BATCH_CANARY_RESUMED",rows);return;
  }
  await safelyStopped(); const store=createFirestoreCatalogPhotoQueueStore({db});
  for (const row of rows) {const r=await store.enqueue({item:row.item,sourceSha256:row.sourceSha256,manifestRequirement:manifestRequirement(row.item),providerConfig:{generationModel:manifest.generationModel,validationModel:manifest.validationModel,imageSize:"1K",generationThinkingLevel:"minimal",promptVersion:"catalog-visual-contract-v1"}});if (!["ENQUEUED","QUEUE_ALREADY_EXISTS"].includes(r.kind)||r.queueId!==row.queueId)fail("BATCH_CANARY_ENQUEUE_FAILED");}
  await db.runTransaction(async tx=>{const controlRef=db.doc("catalogPhotoCanaryControl/current"),historyRef=db.doc(`catalogPhotoCanaryControlHistory/${rolloutId}`),operationsRef=db.doc("catalogPhotoOperations/global"),budgetRef=db.doc("catalogPhotoBudgets/current");const [control,operations,budget]=await Promise.all([tx.get(controlRef),tx.get(operationsRef),tx.get(budgetRef)]);const o=operations.data()||{},b=budget.data()||{};if(o.enabled!==false||o.killSwitch!==true||Number(o.activeLeases||0)!==0||Number(b.reservedEstimatedEur||0)!==0)fail("BATCH_CANARY_STOP_STATE_CHANGED");if(control.exists)tx.set(historyRef,{...control.data(),archivedAt:admin.firestore.FieldValue.serverTimestamp(),archiveReason:"replaced_by_new_canary"});tx.set(controlRef,{mode:"CANARY",queueEnabled:true,providerReady:true,dispatchPaused:true,rolloutId,expiresAtMs,maxApprovedItems:scope.maxApprovedItems,allowedQueueIds:scope.allowedQueueIds,pricingManifestVersion:manifest.version,preparedAt:admin.firestore.FieldValue.serverTimestamp()});tx.set(operationsRef,{enabled:false,providerReady:true,killSwitch:true,activeLeases:0,maxConcurrentGenerations:2,rolloutId,updatedAtMs:now},{merge:true});tx.set(budgetRef,{approved:true,pricingVerified:true,expiresAtMs,rolloutBudgetEur:budgetEur,maxEstimatedEur:Number(b.committedEstimatedEur||0)+budgetEur,reservedEstimatedEur:0,rolloutId,pricingVersion:manifest.version,updatedAtMs:now},{merge:true});});
  result("BATCH_CANARY_PREPARED",rows);
}
main().catch(error=>{console.error(error.message||String(error));process.exit(1);});
