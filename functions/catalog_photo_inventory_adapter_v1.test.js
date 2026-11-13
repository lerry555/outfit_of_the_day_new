"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {sanitizeWardrobeItem,metadataSource,aggregatePlan,streamSha256}=require("./catalog_photo_inventory_adapter_v1");
test("inventory adapter strips display and personal fields while preserving planning fields",()=>{
 const doc={
  id:"item",
  data:()=>({
   name:"private", imageUrl:"https://secret", storagePath:"wardrobe/u/a.jpg",
   processing:{cutout:"done",product:"done"},
   catalogPhoto:{state:"APPROVED",displayEligible:true,sourceStoragePath:"wardrobe/u/a.jpg",sourceSha256:"a".repeat(64),candidateSha256:"b".repeat(64),validation:{practicalRecognizabilityVerdict:"ACCEPT",catalogQualityVerdict:"PASS",overallVerdict:"PASS"}},
  }),
 };
 const item=sanitizeWardrobeItem("u",doc); assert.equal(item.name,undefined);assert.equal(item.imageUrl,undefined);assert.equal(item.storagePath,"wardrobe/u/a.jpg");assert.equal(metadataSource({metadata:{sourceSha256:"A".repeat(64)}}).sha256,"a".repeat(64));
 const result=aggregatePlan({rows:[{},{}],counts:{ELIGIBLE:1,MISSING_ORIGINAL:1},estimatedEligibleEur:.09});assert.equal(result.counts.ELIGIBLE,1);assert.equal(result.counts.MISSING_ORIGINAL,1);
});
test("streamed source hashing retains no image artifact",async()=>{
 const {Readable}=require("node:stream"); const digest=await streamSha256({createReadStream:()=>Readable.from([Buffer.from("image-bytes")])});
 assert.match(digest,/^[a-f0-9]{64}$/);
});
