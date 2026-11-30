"use strict";
// One-shot numeric cleanup for a fully terminal authorized rollout.  It only
// converts an IEEE-754 dust residual to exact zero; committed accounting and
// every other budget/control field remain unchanged.
const admin = require("firebase-admin");
if (!admin.apps.length) admin.initializeApp({projectId:"outfitoftheday-4d401"});
const db=admin.firestore();
const R="fresh-regen-dcbd32d9-cbb5-40d4-8e7c-0bfa904acce4";
const T=new Set(["APPROVED","FALLBACK","REJECTED","AMBIGUOUS"]);
async function main(){const result=await db.runTransaction(async tx=>{const br=db.doc(`catalogPhotoLoadBatches/${R}`),or=db.doc("catalogPhotoOperations/global"),bur=db.doc("catalogPhotoBudgets/current");const [b,o,bu]=await Promise.all([tx.get(br),tx.get(or),tx.get(bur)]);const batch=b.data()||{},ops=o.data()||{},budget=bu.data()||{},rows=Array.isArray(batch.items)?batch.items:[];if(batch.status!=="ACTIVE"||batch.rolloutId!==R||Number(ops.activeLeases||0)!==0||budget.rolloutId!==R||Math.abs(Number(budget.reservedEstimatedEur||0))>1e-9||rows.length!==46||rows.some(r=>r.status!=="ENQUEUED"||!r.queueId))throw new Error("FRESH_BUDGET_RESIDUAL_PRECONDITION_FAILED");const queues=await Promise.all(rows.map(r=>tx.get(db.doc(`catalogPhotoQueue/${r.queueId}`))));if(queues.some(s=>!s.exists||!T.has(String(s.data()?.state))))throw new Error("FRESH_BUDGET_RESIDUAL_NOT_TERMINAL");const atMs=Date.now();tx.update(bur,{reservedEstimatedEur:0,updatedAtMs:atMs});tx.update(br,{audit:admin.firestore.FieldValue.arrayUnion({event:"FRESH_BUDGET_FLOATING_RESIDUAL_NORMALIZED",atMs,previousReservedEstimatedEur:Number(budget.reservedEstimatedEur||0)})});return {kind:"FRESH_BUDGET_FLOATING_RESIDUAL_NORMALIZED",previous:Number(budget.reservedEstimatedEur||0)};});console.log(JSON.stringify(result));}
main().then(()=>process.exit(0)).catch(e=>{console.error(e.stack||e);process.exit(1)});
