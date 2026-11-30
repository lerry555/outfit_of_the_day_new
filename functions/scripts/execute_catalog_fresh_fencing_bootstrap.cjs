#!/usr/bin/env node
"use strict";

// Deliberately narrow, one-purpose server-only production operator. It cannot
// enqueue work or contact a provider; it only invokes the transactional legacy
// fence bootstrap for rows produced by the read-only preflight.
const fs = require("fs");
const crypto = require("crypto");
const admin = require("firebase-admin");
const {bootstrapCatalogPhotoFence} = require("../catalog_photo_fresh_fencing_bootstrap_v1");

const args = Object.fromEntries(process.argv.slice(2).map(arg => {
  const [key, value] = arg.replace(/^--/, "").split("=", 2);
  return [key, value === undefined ? true : value];
}));
if (args.execute !== true || args["owner-approved-fence-bootstrap"] !== true || !args.project || !args.owner || !args.manifest || !args.out || args.live || args.dispatch || args.activate) {
  throw new Error("FRESH_FENCE_BOOTSTRAP_EXPLICIT_EXECUTION_REQUIRED");
}
const manifest = JSON.parse(fs.readFileSync(args.manifest, "utf8"));
if (manifest.kind !== "FRESH_REGENERATION_PREFLIGHT_V1" || manifest.mode !== "READ_ONLY_NOT_AUTHORIZED" ||
    manifest.projectId !== args.project || manifest.ownerUid !== args.owner || !Array.isArray(manifest.rows)) {
  throw new Error("FRESH_FENCE_BOOTSTRAP_MANIFEST_INVALID");
}
const rows = manifest.rows.filter(row => row.freshEligibleAfterBootstrap === true && Array.isArray(row.blockers) && row.blockers.length === 1 && row.blockers[0] === "CATALOG_FENCE_BOOTSTRAP_REQUIRED");
if (rows.length !== 46 || new Set(rows.map(row => row.itemId)).size !== rows.length) throw new Error("FRESH_FENCE_BOOTSTRAP_SCOPE_NOT_EXACTLY_46");
if (!admin.apps.length) admin.initializeApp({credential: admin.credential.applicationDefault(), projectId: args.project});

(async () => {
  const bootstrapId = args["bootstrap-id"] || `fresh-fence-${crypto.randomUUID()}`;
  const db = admin.firestore();
  // The control plane is read before writes, and must remain in its safe OFF
  // state. This bootstrap is not an activation mechanism.
  const [operations, canary, budget] = await Promise.all([
    db.doc("catalogPhotoOperations/global").get(),
    db.doc("catalogPhotoCanaryControl/current").get(),
    db.doc("catalogPhotoBudgets/current").get(),
  ]);
  if (operations.data()?.enabled === true || operations.data()?.providerReady === true || operations.data()?.killSwitch !== true ||
      canary.data()?.queueEnabled === true || canary.data()?.providerReady === true || canary.data()?.dispatchPaused !== true ||
      budget.data()?.approved === true) throw new Error("FRESH_FENCE_BOOTSTRAP_CONTROL_PLANE_NOT_OFF");
  const results = [];
  for (const row of rows) {
    const expected = {storagePath: row.storagePath, catalogPhotoDigest: row.catalogPhotoDigest, catalogPhotoRevision: Number(row.catalogPhotoRevision)};
    const result = await bootstrapCatalogPhotoFence({db, uid: args.owner, itemId: row.itemId, bootstrapId, expected});
    results.push({itemId: row.itemId, result: result.kind, revision: result.revision ?? null, publisherProvenance: result.publisherProvenance ?? null});
  }
  const output = {kind:"FRESH_FENCE_BOOTSTRAP_EXECUTION_V1", projectId:args.project, ownerUid:args.owner, bootstrapId, at:new Date().toISOString(), results,
    initialized:results.filter(row => row.result === "FRESH_FENCE_BOOTSTRAP_INITIALIZED").length,
    idempotent:results.filter(row => row.result === "FRESH_FENCE_BOOTSTRAP_IDEMPOTENT").length,
    skipped:results.filter(row => !["FRESH_FENCE_BOOTSTRAP_INITIALIZED","FRESH_FENCE_BOOTSTRAP_IDEMPOTENT"].includes(row.result)).length,
    note:"No queue job, provider request, budget reservation, allowlist or control-plane mutation was performed."};
  fs.writeFileSync(args.out, `${JSON.stringify(output, null, 2)}\n`, {encoding:"utf8",mode:0o600});
  console.log(JSON.stringify({kind:output.kind,bootstrapId,initialized:output.initialized,idempotent:output.idempotent,skipped:output.skipped,output:args.out},null,2));
})().catch(error => {console.error(error.stack || error);process.exit(1);});
