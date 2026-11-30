"use strict";
// Local-only DRY RUN. It accepts a previously exported, sanitized inventory;
// it never imports Firebase Admin or any provider adapter.
const fs=require("node:fs"), path=require("node:path");
const {planBackfill}=require("../functions/catalog_photo_backfill_planner_v1");
const input=process.argv[2], output=process.argv[3];
if(!input||!output||process.argv.includes("--enqueue")) throw new Error("usage: node tool/plan_catalog_photo_backfill_v1.cjs inventory.json report.json (DRY_RUN only)");
const data=JSON.parse(fs.readFileSync(path.resolve(input),"utf8"));
const sourceByPath=new Map(Object.entries(data.sources||{}));
const report=planBackfill({items:data.items||[],sourceByPath,queuedIds:new Set(data.queuedIds||[]),estimateEur:Number(data.estimateEur||.05)});
fs.writeFileSync(path.resolve(output),JSON.stringify(report,null,2)+"\n",{encoding:"utf8",flag:"wx"});
console.log(JSON.stringify({mode:report.mode,counts:report.counts,estimatedEligibleEur:report.estimatedEligibleEur}));
