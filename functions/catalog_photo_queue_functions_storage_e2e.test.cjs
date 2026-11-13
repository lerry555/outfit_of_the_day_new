"use strict";

// Black-box ingress check: this script imports no queue/runtime module. A real
// Storage Emulator upload must reach the registered Functions onFinalize
// handler and create exactly one PENDING queue record, never provider work.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const admin = require("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT || "demo-catalog-queue-functions";
if (process.env.CATALOG_AI_EMULATOR_E2E !== "true" || !process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
  throw new Error("QUEUE_FUNCTIONS_EMULATOR_GUARD_REQUIRED");
}
admin.initializeApp({projectId, storageBucket: `${projectId}.appspot.com`});
const db = admin.firestore();
const bucket = admin.storage().bucket();
const uid = "queue-e2e-owner", itemId = "queue-e2e-item";
const path = `wardrobe/${uid}/queue-e2e.jpg`;
const bytes = Buffer.from("queue-functions-storage-source");
const expectedHash = crypto.createHash("sha256").update(bytes).digest("hex");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function eventually(read, predicate, label) {
  const deadline = Date.now() + 30000;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (predicate(last)) return last;
    await sleep(250);
  }
  throw new Error(`QUEUE_FUNCTIONS_E2E_TIMEOUT:${label}:${JSON.stringify(last)}`);
}

(async () => {
  await db.collection("users").doc(uid).collection("wardrobe").doc(itemId).set({
    storagePath: path, canonicalFamily: "sweatshirt",
    processing: {cutout: "done", product: "done"}, testFixture: true,
  });
  await bucket.file(path).save(bytes, {contentType: "image/jpeg"});
  const queue = await eventually(async () => {
    const snapshot = await db.collection("catalogPhotoQueue").where("uid", "==", uid).get();
    return snapshot.docs.map(doc => doc.data());
  }, rows => rows.length === 1, "queue-enqueue");
  assert.equal(queue[0].itemId, itemId);
  assert.equal(queue[0].sourceStoragePath, path);
  assert.equal(queue[0].sourceSha256, expectedHash);
  assert.equal(queue[0].state, "PENDING");
  assert.equal(queue[0].generationCalls, 0);
  assert.equal(queue[0].validationCalls, 0);
  process.stdout.write(JSON.stringify({event: "STORAGE_FINALIZE_DELIVERED", queueState: queue[0].state, providerCalls: 0}) + "\n");
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
