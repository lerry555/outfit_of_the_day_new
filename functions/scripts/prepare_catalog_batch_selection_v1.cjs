"use strict";

// Read-only producer for a private, deterministic CANARY selection manifest.
// It deliberately has no queue, control-plane, provider, or mutation imports.
const fs = require("node:fs");
const path = require("node:path");
const admin = require("firebase-admin");
const {readOnlyInventory} = require("../catalog_photo_inventory_adapter_v1");
const {planBackfill} = require("../catalog_photo_backfill_planner_v1");

const PROJECT_ID = "outfitoftheday-4d401";
const args = process.argv.slice(2);
const arg = name => args.find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
const output = arg("--output");
const maxItems = Number(arg("--max-items") || 5);
if (!args.includes("--read-only") || !output || !Number.isInteger(maxItems) || maxItems < 1 || maxItems > 5) {
  throw new Error("CATALOG_BATCH_SELECTION_READ_ONLY_ARGUMENTS_REQUIRED");
}
if (process.env.GCLOUD_PROJECT && process.env.GCLOUD_PROJECT !== PROJECT_ID) {
  throw new Error("CATALOG_BATCH_SELECTION_PROJECT_MISMATCH");
}
if (fs.existsSync(output)) throw new Error("CATALOG_BATCH_SELECTION_OUTPUT_EXISTS");

function family(item) {
  return String(item.canonicalFamily || item.category || "unspecified").toLowerCase();
}
function preference(value) {
  const order = ["outerwear", "jacket", "coat", "bottom", "trouser", "footwear", "shoe", "boot", "mid_layer", "knit", "top"];
  const index = order.findIndex(token => value.includes(token));
  return index < 0 ? order.length : index;
}

async function main() {
  const app = admin.initializeApp({projectId: PROJECT_ID, storageBucket: `${PROJECT_ID}.firebasestorage.app`}, "catalog-batch-selection-read-only");
  const inventory = await readOnlyInventory({db: admin.firestore(app), bucket: admin.storage(app).bucket(), computeMissingSha256: true});
  const plan = planBackfill({items: inventory.items, sourceByPath: inventory.sourceByPath, queuedIds: inventory.queuedIds, estimateEur: 0});
  const byIdentity = new Map(inventory.items.map(item => [`${item.uid}/${item.id}`, item]));
  const candidates = plan.rows.filter(row => row.decision === "ELIGIBLE").map(row => {
    const item = byIdentity.get(`${row.uid}/${row.itemId}`);
    const source = inventory.sourceByPath.get(item.storagePath);
    return {uid: row.uid, itemId: row.itemId, sourceStoragePath: item.storagePath, sourceSha256: row.sourceSha256, storageGeneration: source.generation, queueId: row.queueId, canonicalFamily: family(item)};
  }).sort((a, b) => preference(a.canonicalFamily) - preference(b.canonicalFamily) || a.queueId.localeCompare(b.queueId));
  const chosen = [], seenFamilies = new Set();
  for (const candidate of candidates) {
    if (!seenFamilies.has(candidate.canonicalFamily)) { chosen.push(candidate); seenFamilies.add(candidate.canonicalFamily); }
    if (chosen.length === maxItems) break;
  }
  for (const candidate of candidates) {
    if (!chosen.some(value => value.queueId === candidate.queueId)) chosen.push(candidate);
    if (chosen.length === maxItems) break;
  }
  if (chosen.length !== maxItems) throw new Error("CATALOG_BATCH_SELECTION_INSUFFICIENT_ELIGIBLE_ITEMS");
  const manifest = {schemaVersion: "catalog-canary-selection-v1", projectId: PROJECT_ID, readOnly: true, generatedAt: new Date().toISOString(), maxItems, selection: chosen, excludedApproved: true, queuedIdsExcluded: true};
  fs.mkdirSync(path.dirname(path.resolve(output)), {recursive: true});
  fs.writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`, {encoding: "utf8", flag: "wx"});
  console.log(JSON.stringify({kind: "CATALOG_BATCH_SELECTION_PREPARED", projectId: PROJECT_ID, selected: chosen.length, categories: chosen.map(row => row.canonicalFamily), readOnly: true}));
}
main().catch(error => { console.error(error.message || String(error)); process.exitCode = 1; });
