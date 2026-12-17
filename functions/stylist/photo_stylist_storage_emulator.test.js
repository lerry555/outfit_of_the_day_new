"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {initializeTestEnvironment, assertFails, assertSucceeds} = require("@firebase/rules-unit-testing");
const {ref, uploadBytes, getMetadata, deleteObject} = require("firebase/storage");

test("chat photo bucket path is private, image-only and create-once", async () => {
  const env = await initializeTestEnvironment({projectId: "demo-ootd-rules-9cr", storage: {rules: fs.readFileSync(
    path.resolve(__dirname, "../../storage.rules"), "utf8")}});
  const owner = env.authenticatedContext("author").storage();
  const other = env.authenticatedContext("other").storage();
  const anon = env.unauthenticatedContext().storage();
  const name = "stylist_chat_photos/author/stylist_1797535600000.jpg";
  const bytes = Uint8Array.from([255, 216, 255, 217]);
  try {
    await assertFails(uploadBytes(ref(other, name), bytes, {contentType:"image/jpeg"}));
    await assertFails(uploadBytes(ref(owner, name), bytes, {contentType:"text/plain"}));
    await assertFails(uploadBytes(ref(owner, "stylist_chat_photos/author/other.jpg"), bytes, {contentType:"image/jpeg"}));
    await assertSucceeds(uploadBytes(ref(owner, name), bytes, {contentType:"image/jpeg"}));
    assert.equal((await assertSucceeds(getMetadata(ref(owner, name)))).contentType, "image/jpeg");
    await assertFails(getMetadata(ref(other, name)));
    await assertFails(getMetadata(ref(anon, name)));
    await assertFails(uploadBytes(ref(owner, name), bytes, {contentType:"image/jpeg"}));
    await assertFails(deleteObject(ref(other, name)));
    await assertSucceeds(deleteObject(ref(owner, name)));
  } finally {await env.cleanup();}
});
