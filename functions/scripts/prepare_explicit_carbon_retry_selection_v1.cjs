"use strict";

// Read-only selector for the explicit Carbon retry command. The private
// selection file deliberately contains IDs required by the server-only command
// but stdout exposes only aggregate/reason information.
const fs=require("fs"),path=require("path"),admin=require("firebase-admin");
const {PROJECT_ID}=require("../catalog_photo_batch_activation_command_v1");
const output=process.argv.find(x=>x.startsWith("--output="))?.slice(9);
if(!output)throw new Error("CARBON_RETRY_SELECTION_OUTPUT_REQUIRED");
if(process.env.GCLOUD_PROJECT&&process.env.GCLOUD_PROJECT!==PROJECT_ID)throw new Error("CARBON_RETRY_SELECTION_PROJECT_MISMATCH");
if(!admin.apps.length)admin.initializeApp({projectId:PROJECT_ID,storageBucket:`${PROJECT_ID}.firebasestorage.app`});
const db=admin.firestore(),bucket=admin.storage().bucket();
const reasons=q=>new Set([...(q.validationDiagnostics?.rejectionReasonCodes||[]),...(q.validationOutcome?.rejectionReasonCodes||[])]);
async function main(){const snap=await db.collection("catalogPhotoQueue").where("state","==","FALLBACK").get(),rows=[];for(const d of snap.docs){const q={...d.data(),queueId:d.id};if(q.reason!=="VALIDATION_NOT_ACCEPT_PASS"||Number(q.generationCalls||0)!==1||Number(q.validationCalls||0)!==1||!q.uid||!q.itemId||!q.sourceStoragePath||!q.sourceSha256)continue;const[item,candidate]=await Promise.all([db.doc(`users/${q.uid}/wardrobe/${q.itemId}`).get(),q.candidate?.storagePath?bucket.file(q.candidate.storagePath).exists():[false]]);if(!item.exists||!candidate[0])continue;const v=item.data()||{};if(v.catalogPhoto?.state==="APPROVED"||v.storagePath!==q.sourceStoragePath||v.processing?.cutout!=="done"||v.processing?.product!=="done")continue;const r=reasons(q);rows.push({uid:q.uid,itemId:q.itemId,originalQueueId:q.queueId,kind:r.has("PRESENTATION_NOT_ELIGIBLE")?"PRESENTATION":r.has("CATALOG_QUALITY_FAIL")?"QUALITY":"OTHER",reasonCodes:[...r].sort(),candidateAvailable:true});}
 const first=rows.filter(r=>r.kind==="PRESENTATION"), second=rows.filter(r=>r.kind==="QUALITY"),chosen=[];if(first[0])chosen.push(first[0]);const q=second.find(x=>x.originalQueueId!==chosen[0]?.originalQueueId)||rows.find(x=>x.originalQueueId!==chosen[0]?.originalQueueId);if(q)chosen.push(q);if(chosen.length<1)throw new Error("CARBON_RETRY_NO_SAFE_CANDIDATE");const report={projectId:PROJECT_ID,plannerVersion:"explicit-carbon-retry-selection-v1",createdAt:new Date().toISOString(),selection:chosen};fs.mkdirSync(path.dirname(path.resolve(output)),{recursive:true});fs.writeFileSync(path.resolve(output),JSON.stringify(report,null,2));console.log(JSON.stringify({kind:"CARBON_RETRY_SELECTION_READY",selected:chosen.length,reasonGroups:chosen.map(x=>x.kind),allEligibleHistoricalFallbacks:rows.length},null,2));}
main().catch(e=>{console.error(e.message||String(e));process.exit(1);});
