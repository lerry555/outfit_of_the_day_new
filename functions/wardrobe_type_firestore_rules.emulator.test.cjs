"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {assertFails, assertSucceeds, initializeTestEnvironment} = require("@firebase/rules-unit-testing");
const {doc, getDoc, setDoc, updateDoc} = require("firebase/firestore");

const projectId = process.env.GCLOUD_PROJECT || "demo-wardrobe-type-rules";
const rules = fs.readFileSync(path.resolve(__dirname, "../firestore.rules"), "utf8");
let environment;
const ownerPath = "users/owner/stylePreferences/main";

test.before(async () => {
  environment = await initializeTestEnvironment({projectId, firestore: {rules}});
});
test.after(async () => environment.cleanup());
test.beforeEach(async () => environment.clearFirestore());

function owner() { return environment.authenticatedContext("owner").firestore(); }
function foreign() { return environment.authenticatedContext("foreign").firestore(); }
function unauthenticated() { return environment.unauthenticatedContext().firestore(); }

test("owner can persist each supported wardrobe type and existing style preferences", async () => {
  for (const wardrobeType of ["male", "female", "unspecified"]) {
    await environment.clearFirestore();
    await assertSucceeds(setDoc(doc(owner(), ownerPath), {
      wardrobeType,
      wardrobeTypeOnboardingCompleted: true,
      favoriteColors: ["Čierna"],
    }));
    await assertSucceeds(updateDoc(doc(owner(), ownerPath), {wardrobeType: "unspecified"}));
  }
});

test("style preferences remain owner-only", async () => {
  await environment.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), ownerPath), {
      wardrobeType: "male",
      wardrobeTypeOnboardingCompleted: true,
    });
  });
  await assertFails(getDoc(doc(foreign(), ownerPath)));
  await assertFails(setDoc(doc(foreign(), ownerPath), {wardrobeType: "female"}));
  await assertFails(setDoc(doc(unauthenticated(), ownerPath), {wardrobeType: "female"}));
  assert.ok(true);
});
