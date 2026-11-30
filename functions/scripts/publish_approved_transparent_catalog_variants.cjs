#!/usr/bin/env node
"use strict";

// Explicit owner-scoped server operator. It has no provider calls, no queue
// activation and no catalog-generation path; it only publishes already
// reviewed local alpha derivatives through the strict CAS contract.
const fs = require("node:fs");
const path = require("node:path");
const admin = require("firebase-admin");
const {publishTransparentVariant} = require("../catalog_photo_transparent_variant_publisher_v1");

function arg(name) {
  const value = process.argv.find(entry => entry.startsWith(`${name}=`));
  return value && value.slice(name.length + 1);
}

function csvArg(name) {
  const value = arg(name);
  return value ? new Set(value.split(",").map(entry => entry.trim()).filter(Boolean)) : null;
}

function safeReportFile(name) {
  const value = name || "publish_report.json";
  if (!/^[A-Za-z0-9_.-]+\.json$/.test(value)) throw new Error("REPORT_FILE_INVALID");
  return value;
}

function loadSegmentRows(reviewDir) {
  const validationReport = path.join(reviewDir, "local_alpha_validation_complete", "segment_report.json");
  const completeReport = path.join(reviewDir, "local_alpha_preview_complete", "segment_report.json");
  // A complete run is a single immutable review set.  Prefer it over any
  // earlier interrupted batch evidence so a safe retry never combines two
  // competing local derivatives for one catalog candidate.
  const reports = fs.existsSync(validationReport) ? [validationReport] :
    (fs.existsSync(completeReport) ? [completeReport] : fs.readdirSync(reviewDir, {withFileTypes: true})
    .filter(entry => entry.isDirectory() && entry.name.startsWith("local_alpha_"))
    .map(entry => path.join(reviewDir, entry.name, "segment_report.json"))
    .filter(reportPath => fs.existsSync(reportPath)));
  if (!reports.length) throw new Error("LOCAL_SEGMENTATION_REPORT_MISSING");
  const rows = new Map();
  for (const reportPath of reports) {
    const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    if (report.localOnly !== true || !Array.isArray(report.rows)) {
      throw new Error(`LOCAL_SEGMENTATION_REPORT_INVALID:${reportPath}`);
    }
    for (const row of report.rows) {
      const itemId = path.basename(row.sourceFile || "", path.extname(row.sourceFile || ""));
      if (!itemId || rows.has(itemId)) throw new Error(`LOCAL_SEGMENTATION_EVIDENCE_DUPLICATE:${itemId}`);
      rows.set(itemId, row);
    }
  }
  return rows;
}

async function main() {
  if (!process.argv.includes("--execute-owner-authorized")) throw new Error("EXPLICIT_OWNER_AUTHORIZATION_REQUIRED");
  const ownerId = arg("--owner");
  const requestedIds = csvArg("--item-ids");
  const reportFile = safeReportFile(arg("--report-file"));
  const reviewDir = path.resolve(arg("--review-dir") || "");
  const projectId = arg("--project") || "outfitoftheday-4d401";
  const bucketName = arg("--bucket") || `${projectId}.firebasestorage.app`;
  if (!ownerId || !reviewDir || !fs.existsSync(reviewDir)) throw new Error("OWNER_AND_PRIVATE_REVIEW_DIRECTORY_REQUIRED");
  const inventory = JSON.parse(fs.readFileSync(path.join(reviewDir, "inventory.json"), "utf8"));
  if (inventory.readOnly !== true) throw new Error("PRIVATE_REVIEW_EVIDENCE_REQUIRED");
  const app = admin.initializeApp({credential:admin.credential.applicationDefault(),projectId,storageBucket:bucketName}, "catalog-transparent-operator");
  const db = admin.firestore(app), bucket = admin.storage(app).bucket();
  const eligibleRows = inventory.rows.filter(row => row.status === "APPROVED_OPAQUE");
  const rows = requestedIds ? eligibleRows.filter(row => requestedIds.has(row.id)) : eligibleRows;
  if (requestedIds && (rows.length !== requestedIds.size || !rows.length)) {
    throw new Error("REQUESTED_ITEM_SCOPE_INVALID");
  }
  const byId = loadSegmentRows(reviewDir);
  const samples = new Map(inventory.samples.map(sample => [sample.itemId, sample]));
  const report = {schemaVersion:"catalog-transparent-publish-report-v1", ownerId, published:[], skipped:[], failed:[]};
  for (const [index, row] of rows.entries()) {
    try {
      const segmentation = byId.get(row.id), sample = samples.get(row.id);
      if (!segmentation || !sample) throw new Error("LOCAL_SEGMENTATION_EVIDENCE_MISSING");
      report.published.push(await publishTransparentVariant({db,bucket,bucketName,ownerId,itemId:row.id,row,segmentation,sample,localRoot:reviewDir}));
    } catch (error) {
      report.failed.push({itemId:row.id, code:String(error.message || error)});
    }
    console.error(`TRANSPARENT_VARIANT_PROCESSED ${index + 1}/${rows.length} ${row.id}`);
  }
  fs.writeFileSync(path.join(reviewDir, reportFile), JSON.stringify(report, null, 2), {encoding:"utf8",flag:"wx"});
  console.log(JSON.stringify({published:report.published.length,failed:report.failed.length,failedItems:report.failed},null,2));
  if (report.failed.length) process.exitCode = 2;
}
if (require.main === module) main().catch(error => { console.error(error.stack || error.message); process.exit(1); });
