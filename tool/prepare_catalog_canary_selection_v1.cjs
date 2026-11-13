"use strict";
// Read-only selection helper. The output contains operational identifiers and
// must remain a local protected artifact, never a public report.
const fs=require("fs"),path=require("path");
const args=process.argv.slice(2);const get=p=>{const v=args.find(a=>a.startsWith(p));return v&&v.slice(p.length)};
const projectId=get("--project="),bucketName=get("--bucket="),output=get("--output=");
if(!args.includes("--read-only")||projectId!=="outfitoftheday-4d401"||!bucketName||!output||args.some(a=>/enqueue|write|live|provider/i.test(a)))throw new Error("CANARY_SELECTION_READ_ONLY_ARGUMENTS_REQUIRED");
if(fs.existsSync(output))throw new Error("CANARY_SELECTION_OUTPUT_ALREADY_EXISTS");
const admin=require(path.join(__dirname,"..","functions","node_modules","firebase-admin"));
const {readOnlyInventory}=require("../functions/catalog_photo_inventory_adapter_v1");
const {planBackfill}=require("../functions/catalog_photo_backfill_planner_v1");
async function main(){
 const app=admin.initializeApp({projectId,storageBucket:bucketName},"catalog-canary-selection-read-only");
 const inventory=await readOnlyInventory({db:admin.firestore(app),bucket:admin.storage(app).bucket(),computeMissingSha256:true});
 const plan=planBackfill({...inventory,estimateEur:.09});
 const eligible=plan.rows.filter(r=>r.decision==="ELIGIBLE").map(row=>{
   const item=inventory.items.find(i=>i.uid===row.uid&&i.id===row.itemId),source=inventory.sourceByPath.get(item.storagePath);
   return {uid:row.uid,itemId:row.itemId,sourceStoragePath:item.storagePath,sourceSha256:row.sourceSha256,storageGeneration:source.generation,queueId:row.queueId,canonicalFamily:item.canonicalFamily||item.category||"unknown"};
 }).filter(r=>r.storageGeneration&&r.sourceSha256);
 const chosen=[],families=new Set();
 for(const row of eligible){if(chosen.length<5&&!families.has(row.canonicalFamily)){chosen.push(row);families.add(row.canonicalFamily);}}
 for(const row of eligible){if(chosen.length<5&&!chosen.some(x=>x.queueId===row.queueId))chosen.push(row);}
 const manifest={schemaVersion:"catalog-canary-selection-v1",projectId,readOnly:true,generatedAt:new Date().toISOString(),maxItems:5,selection:chosen,excludedApproved:true,queueCountAtAudit:inventory.queuedIds.size};
 fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(manifest,null,2),{encoding:"utf8",flag:"wx"});
 console.log(JSON.stringify({selected:chosen.length,families:[...new Set(chosen.map(r=>r.canonicalFamily))],readOnly:true}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
