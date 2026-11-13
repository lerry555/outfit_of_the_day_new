"use strict";
// Production reader: Firestore get + Cloud Storage getMetadata only.  There are
// no mutation, provider, download, signed-URL, or enqueue code paths here.
const fs=require("fs"),path=require("path");
const args=process.argv.slice(2); const value=prefix=>{const a=args.find(x=>x.startsWith(prefix));return a&&a.slice(prefix.length);};
const projectId=value("--project="),bucketName=value("--bucket="),output=value("--output="); const computeMissingSha256=args.includes("--compute-missing-sha256");
if (!args.includes("--read-only") || !projectId || !bucketName || !output || args.some(a=>/enqueue|write|live|provider/i.test(a))) throw new Error("BACKFILL_DRY_RUN_EXPLICIT_READ_ONLY_ARGUMENTS_REQUIRED");
if (projectId!=="outfitoftheday-4d401") throw new Error("BACKFILL_DRY_RUN_PROJECT_MISMATCH");
if (fs.existsSync(output)) throw new Error("BACKFILL_DRY_RUN_OUTPUT_ALREADY_EXISTS");
const admin=require(path.join(__dirname,"..","functions","node_modules","firebase-admin"));
const {readOnlyInventory,aggregatePlan}=require("../functions/catalog_photo_inventory_adapter_v1");
const {planBackfill}=require("../functions/catalog_photo_backfill_planner_v1");
async function main(){
 const app=admin.initializeApp({projectId,storageBucket:bucketName},"catalog-backfill-read-only");
 const inventory=await readOnlyInventory({db:admin.firestore(app),bucket:admin.storage(app).bucket(),computeMissingSha256});
 const plan=planBackfill({...inventory,estimateEur:0.09});
 const report={schemaVersion:"catalog-photo-backfill-dry-run-v1",plannerVersion:"catalog-photo-queue-v1",projectId,readOnly:true,computedMissingSha256:computeMissingSha256,generatedAt:new Date().toISOString(),...aggregatePlan(plan,inventory.sourceByPath)};
 fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(report,null,2),{encoding:"utf8",flag:"wx"});
 console.log(JSON.stringify(report));
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
