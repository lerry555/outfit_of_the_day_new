#!/usr/bin/env node
"use strict";

// One-time, intentionally narrow correction for the two audit jobs that were
// terminally fenced before any Carbon dispatch, but predated the zero-charge
// audit finalizer. It changes no verdict, candidate, or wardrobe document.
const admin=require("firebase-admin");
const {createFirestoreCatalogPhotoQueueStore}=require("../catalog_photo_queue_store_v1");
const PROJECT="outfitoftheday-4d401";
const IDS=[
  "1ea72de15f43b66ea7534676085a5abd8fcca59890ed3ed8d9365436012bcaa5",
  "25ed4c894133109a4a5cdf4548856b191b3e595ef4688f36da15b08ca57227a0",
];

async function main(){
  if(!process.argv.includes("--execute-owner-authorized")) throw Error("EXPLICIT_EXECUTE_FLAG_REQUIRED");
  if(!admin.apps.length)admin.initializeApp({credential:admin.credential.applicationDefault(),projectId:PROJECT});
  const store=createFirestoreCatalogPhotoQueueStore({db:admin.firestore()});
  const results=[];
  for(const queueId of IDS)results.push({queueId,...await store.correctCandidateAuditNoProviderCharge({queueId})});
  if(results.some(result=>result.kind!=="CANDIDATE_AUDIT_CHARGE_CORRECTED"&&result.kind!=="CANDIDATE_AUDIT_CHARGE_ALREADY_CORRECTED"))throw Error(`CORRECTION_REFUSED:${JSON.stringify(results)}`);
  console.log(JSON.stringify({kind:"CANDIDATE_AUDIT_NO_PROVIDER_CHARGE_CORRECTION_COMPLETE",results},null,2));
}
if(require.main===module)main().catch(error=>{console.error(error.stack||error.message);process.exit(1)});
