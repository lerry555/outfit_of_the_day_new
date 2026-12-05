"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const sharp=require("sharp");
const {createFinalCatalogCutout,createPrivateCutout}=require("./catalog_final_cutout_v2");
const {sha256,catalogPhotoPatch}=require("./catalog_photo_runtime_v1");
const source=Buffer.from("source bytes");
const job={queueId:"a".repeat(64),uid:"test-owner",itemId:"test-item",sourceStoragePath:"wardrobe/test-owner/source.jpg",
  sourceGeneration:"123",sourceSha256:sha256(source),generationModel:"fixture",validationModel:"fixture"};
const good={overallVerdict:"PASS",practicalRecognizabilityVerdict:"ACCEPT",catalogQualityVerdict:"PASS"};
async function fixtures(){
 const width=100,height=100,a=Buffer.alloc(width*height*4),b=Buffer.alloc(a.length);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=4*(y*width+x),fg=(y>=20&&y<=75&&x>=24&&x<=74);
  const c=fg?[35,39,44]:[130,131,129];
  a.set([...c,255],i);b.set([...c,fg?255:0],i);
 }
 const make=arr=>sharp(arr,{raw:{width,height,channels:4}}).png().toBuffer();
 const j=await make(a),png=await make(b);
 return {j,png,candidate:{sha256:sha256(j),storagePath:"synthetic.png"},bad:await make(a)};
}
test("approved garment publishes the verified transparent PNG into exact Wardrobe display contract",async()=>{
 const {j,png,candidate}=await fixtures();let writes=0;
 const build=createFinalCatalogCutout({cutout:async x=>{assert.deepEqual(x,j);return png;},
  candidateReader:{read:async()=>({bytes:j})},
  candidateWriter:{write:async x=>{writes++;assert.deepEqual(x.bytes,png);assert.equal(x.writeKind,"verifiedCutout");return {
    id:"final",storagePath:"wardrobe_ai_candidates/test-owner/test-item/job/final.png",downloadUrl:"https://example.test/final.png"};}}});
 const result=await build({job,candidate,sourceReader:{read:async()=>({bytes:source,generation:"123"})}});
 assert.equal(result.verdict,"PASS");assert.equal(result.candidate.sha256,sha256(png));
 const patch=catalogPhotoPatch({job,validation:good,candidate:result.candidate,downloadUrl:result.candidate.downloadUrl});
 assert.equal(patch.catalogPhoto.candidateImageUrl,"https://example.test/final.png");
 assert.equal(patch.catalogPhoto.validation.overallVerdict,"PASS");assert.equal(writes,1);
});
test("corrupt original, changed source, lost lease and opaque output do not write",async()=>{
 const {j,png,bad,candidate}=await fixtures();
 const build=cutout=>createFinalCatalogCutout({cutout,candidateReader:{read:async()=>({bytes:j})},
  candidateWriter:{write:async()=>assert.fail("no output write")}});
 const input={job,candidate,sourceReader:{read:async()=>({bytes:source,generation:"123"})}};
 assert.equal((await build(()=>assert.fail("no cutout"))({...input,bytes:Buffer.from("wrong")})).verdict,"CATALOG_CANDIDATE_CHANGED");
 assert.equal((await build(async()=>png)({...input,sourceReader:{read:async()=>({bytes:source,generation:"124"})}})).verdict,"CATALOG_SOURCE_CHANGED");
 assert.equal((await build(async()=>png)({...input,canPersist:async()=>false})).verdict,"CATALOG_CUTOUT_LEASE_LOST");
 assert.equal((await build(async()=>bad)(input)).verdict,"BACKGROUND_RETAINED");
});
test("cutout transport keeps authentication private, refuses redirects, and sends only bounded raster",async()=>{
 assert.throws(()=>createPrivateCutout({endpoint:"https://example.test/"}));
 const cutout=createPrivateCutout({endpoint:"https://cutout.run.app",getClient:async origin=>{
   assert.equal(origin,"https://cutout.run.app");return {getRequestHeaders:async()=>new Headers({authorization:"Bearer scoped-token"})};
 },fetchImpl:async(url,request)=>{
   assert.equal(String(url),"https://cutout.run.app/cutout");
   assert.equal(request.headers.authorization,"Bearer scoped-token");assert.equal(request.redirect,"error");
   return new Response(Buffer.from("body"),{headers:{"content-type":"image/png"}});
 }});
 assert.deepEqual(await cutout(Buffer.from("candidate")),Buffer.from("body"));
});