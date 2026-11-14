#!/usr/bin/env node
"use strict";

// Read-only operator report. No set/update/delete methods are imported or used.
const fs = require("node:fs");
const path = require("node:path");
const admin = require("firebase-admin");
const manifest = require("../catalog_photo_pricing_manifest_v1.json");
const {reconcileCatalogUsage} = require("../catalog_photo_usage_reconciliation_v1");

const args = Object.fromEntries(process.argv.slice(2).map(arg => {
  const [key, value] = arg.replace(/^--/, "").split("=", 2);
  return [key, value === undefined ? true : value];
}));
const project = args.project;
if (!project || !args.out || args.write || args.enqueue || args.dispatch) throw new Error("USAGE_RECONCILIATION_READ_ONLY_REQUIRED");
if (!admin.apps.length) admin.initializeApp({credential: admin.credential.applicationDefault(), projectId: project});

function sanitizedJob(data) {
  const {uid, itemId, sourceStoragePath, sourceSha256, queueId, candidate, leaseToken, ...safe} = data;
  return safe;
}

(async () => {
  const db = admin.firestore();
  const [queue, budget] = await Promise.all([db.collection("catalogPhotoQueue").get(), db.collection("catalogPhotoBudgets").get()]);
  const report = reconcileCatalogUsage({jobs: queue.docs.map(doc => sanitizedJob(doc.data())), manifest});
  report.generatedAt = new Date().toISOString();
  report.project = project;
  report.mode = "READ_ONLY";
  report.manifest = {version: manifest.version, verifiedAt: manifest.verifiedAt, expiresAt: manifest.expiresAt};
  report.budgets = budget.docs.map(doc => ({id: doc.id, reservedEstimatedEur: doc.data().reservedEstimatedEur || 0, committedEstimatedEur: doc.data().committedEstimatedEur || 0}));
  const destination = path.resolve(args.out);
  fs.mkdirSync(path.dirname(destination), {recursive: true});
  fs.writeFileSync(destination, `${JSON.stringify(report, null, 2)}\n`, {encoding: "utf8", flag: "wx"});
  console.log(JSON.stringify({kind: "CATALOG_USAGE_RECONCILIATION_WRITTEN", destination, jobs: report.jobs, usageDerivedEur: report.usageDerivedEur.totalEur}, null, 2));
})().catch(error => { console.error(error.stack || error); process.exit(1); });
