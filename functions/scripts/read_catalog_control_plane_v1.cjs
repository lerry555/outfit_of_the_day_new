#!/usr/bin/env node
"use strict";
const admin = require("firebase-admin");
const args=Object.fromEntries(process.argv.slice(2).map(arg=>{const[k,v]=arg.replace(/^--/,"").split("=",2);return[k,v===undefined?true:v]}));
if(!args.project||args.write||args.activate||args.dispatch)throw Error("CONTROL_READ_ONLY_REQUIRED");
if(!admin.apps.length)admin.initializeApp({credential:admin.credential.applicationDefault(),projectId:args.project});
(async()=>{const db=admin.firestore();const [operations,budget,canary]=await Promise.all([db.doc("catalogPhotoOperations/global").get(),db.doc("catalogPhotoBudgets/current").get(),db.doc("catalogPhotoCanaryControl/current").get()]);const safe=(doc,fields)=>doc.exists?Object.fromEntries(fields.map(field=>[field,doc.data()?.[field]??null])):{exists:false};console.log(JSON.stringify({projectId:args.project,operations:safe(operations,["enabled","providerReady","killSwitch","activeLeases","maxConcurrentGenerations","rolloutId"]),budget:safe(budget,["approved","pricingVerified","expiresAtMs","maxEstimatedEur","committedEstimatedEur","reservedEstimatedEur","pricingVersion","rolloutId"]),canary:safe(canary,["mode","queueEnabled","providerReady","dispatchPaused","rolloutId","expiresAtMs","maxApprovedItems","allowedQueueIds","pricingManifestVersion","validationPolicyVersion"])},null,2));})().catch(error=>{console.error(error.stack||error);process.exit(1)});
