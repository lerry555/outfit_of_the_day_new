"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {assertFails, initializeTestEnvironment} = require("@firebase/rules-unit-testing");

const projectId = process.env.GCLOUD_PROJECT || "demo-catalog-queue-rules";
let environment;

test.before(async () => {
  environment = await initializeTestEnvironment({
    projectId,
    firestore: {host: "127.0.0.1", port: Number(process.env.FIRESTORE_EMULATOR_HOST?.split(":").pop() || 18080)},
  });
});
test.after(async () => environment.cleanup());

test("clients cannot write catalog queue control-plane documents", async () => {
  const firestore = environment.authenticatedContext("owner").firestore();
  await assertFails(firestore.doc("catalogPhotoQueue/q").set({state: "PENDING"}));
  await assertFails(firestore.doc("catalogPhotoOperations/global").set({enabled: true}));
  await assertFails(firestore.doc("catalogPhotoBudgets/current").set({maxEstimatedEur: 999}));
  await assertFails(firestore.doc("catalogPhotoCanaryControl/current").set({mode: "CANARY"}));
  assert.ok(true);
});
