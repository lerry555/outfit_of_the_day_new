"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),test=require("node:test");
const {initializeTestEnvironment,assertFails,assertSucceeds}=require("@firebase/rules-unit-testing");
const {ref,uploadBytes,deleteObject,getBytes}=require("firebase/storage");
const PROJECT_ID="demo-ootd-storage-rules";
const OWNER="owner-uid", FOREIGN="foreign-uid";
let env;
function rules(){return fs.readFileSync(path.resolve(__dirname,"../storage.rules"),"utf8");}
function storage(uid){return env.authenticatedContext(uid).storage();}
test.before(async()=>{env=await initializeTestEnvironment({projectId:PROJECT_ID,storage:{rules:rules()}});});
test.after(async()=>{if(env)await env.cleanup();});
test.beforeEach(async()=>{await env.clearStorage();});
test("owner can create and delete an original but cannot overwrite it",async()=>{
  const target=ref(storage(OWNER),`wardrobe/${OWNER}/item/original.jpg`);
  await assertSucceeds(uploadBytes(target,Buffer.from("first"),{contentType:"image/jpeg"}));
  await assertFails(uploadBytes(target,Buffer.from("replacement"),{contentType:"image/jpeg"}));
  await assertSucceeds(deleteObject(target));
});
test("originals remain isolated between owners",async()=>{
  const target=ref(storage(OWNER),`wardrobe/${OWNER}/item/original.jpg`);
  await env.withSecurityRulesDisabled(async context=>uploadBytes(ref(context.storage(),`wardrobe/${OWNER}/item/original.jpg`),Buffer.from("x"),{contentType:"image/jpeg"}));
  await assertFails(getBytes(ref(storage(FOREIGN),target.fullPath)));
  await assertFails(deleteObject(ref(storage(FOREIGN),target.fullPath)));
});
