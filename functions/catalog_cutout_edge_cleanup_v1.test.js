"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const sharp=require("sharp");
const {cleanCatalogContour}=require("./catalog_cutout_edge_cleanup_v1");
const {createFinalCatalogCutout}=require("./catalog_final_cutout_v2");
const {validateGuidedCatalogCutout}=require("./catalog_outline_contrast_v2");
const {sha256}=require("./catalog_photo_runtime_v1");
const width=140,height=140;
const enc=data=>sharp(data,{raw:{width,height,channels:4}}).png().toBuffer();
const at=(x,y)=>(y*width+x)*4;

async function fixture({white=false,shadow=false}={}){
  const rgb=Buffer.alloc(width*height*4),rgba=Buffer.alloc(rgb.length);
  const backdrop=white?[29,41,95]:[202,202,201];
  const fabric=white?[237,235,230]:[25,28,30];
  const halo=shadow?null: fabric.map((v,k)=>Math.round(v*.2+backdrop[k]*.8));
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const inside=x>=26&&x<=108&&y>=22&&y<=115&&!(y>64&&x>=61&&x<=72);
    const testHalo=inside&&((x===26&&y>=45&&y<=91)||(x===60&&y>=74&&y<=105));
    const logo=inside&&x>=43&&x<=51&&y>=48&&y<=53;
    const edgeTrim=inside&&x>=105&&y>=39&&y<=99;
    const color=!inside?backdrop:logo||edgeTrim?[255,255,255]:testHalo&&halo?halo:fabric;
    rgb.set([...color,255],at(x,y));
    rgba.set([...color,inside?255:0],at(x,y));
  }
  return {rgb:await enc(rgb),raw:await enc(rgba),rgba,backdrop,fabric};
}
for(const white of [false,true])test("suppresses edge spill, protects artwork and true trim on "+(white?"white":"black")+" fabric",async()=>{
  const f=await fixture({white});
  const result=await cleanCatalogContour(f.rgb,f.raw,f.backdrop);assert(!result.reject);assert(result.changed>=60);
  const v=await sharp(result.png).raw().toBuffer();const pix=(d,x,y)=>[...d.subarray(at(x,y),at(x,y)+4)];
  for(const [x,y] of [[48,50],[108,82],[40,80]])assert.deepEqual(pix(v,x,y),pix(f.rgba,x,y));
  for(const [x,y] of [[26,58],[60,85]]){assert.deepEqual(pix(v,x,y).slice(0,3),f.fabric);assert(v[at(x,y)+3]<90);}
});
test("an already clean image is returned byte-for-byte",async()=>{
  const f=await fixture({shadow:true});const out=await cleanCatalogContour(f.rgb,f.raw,f.backdrop);
  assert.equal(out.changed,0);assert(out.png.equals(f.raw));
});
test("final publication receives revalidated cleaned bytes, not the original cutout",async()=>{
  const f=await fixture(); const original=Buffer.from("source");let actual;
  const cutout=createFinalCatalogCutout({cutout:async()=>f.raw,candidateReader:{read:async()=>({bytes:f.rgb})},
    candidateWriter:{write:async({bytes})=>{actual=bytes;return {storagePath:"test/final.png"};}}});
  const r=await cutout({job:{sourceGeneration:"1",sourceSha256:sha256(original)},candidate:{sha256:sha256(f.rgb)},
    sourceReader:{read:async()=>({bytes:original,generation:"1"})}});
  assert.equal(r.verdict,"PASS");
  assert(!actual.equals(f.raw));
  assert.equal(r.candidate.sha256,sha256(actual));
  assert.equal((await validateGuidedCatalogCutout(f.rgb,actual)).verdict,"PASS");
});

test("if a softer alpha would remove fabric, retry with silhouette unchanged",async()=>{
  const f=await fixture(); const original=Buffer.from("source");let actual,calls=0;
  const cutout=createFinalCatalogCutout({cutout:async()=>f.raw,
    validate:async(j,p)=>++calls===2?{verdict:"GARMENT_REGION_MISSING"}:validateGuidedCatalogCutout(j,p),
    candidateWriter:{write:async({bytes})=>{actual=bytes;return {storagePath:"test/final.png"};}}});
  const result=await cutout({job:{sourceGeneration:"1",sourceSha256:sha256(original)},candidate:{sha256:sha256(f.rgb)},bytes:f.rgb,
    sourceReader:{read:async()=>({bytes:original,generation:"1"})}});
  assert.equal(result.verdict,"PASS");assert.equal(calls,3);
  const bytes=await sharp(actual).raw().toBuffer();
  for(let i=3;i<bytes.length;i+=4)assert.equal(bytes[i],f.rgba[i]);
  assert.deepEqual([...bytes.subarray(at(26,61),at(26,61)+3)],f.fabric);
});

test("uses a stable local backdrop where the JPEG edge differs from the frame colour",async()=>{
  const f=await fixture({shadow:true});
  const reference=await sharp(f.rgb).raw().toBuffer(), mask=Buffer.from(f.rgba);
  for(let y=42;y<=90;y++){
    for(let x=23;x<26;x++){
      reference.set([221,220,220,255],at(x,y));
      mask.set([221,220,220,0],at(x,y));
    }
    reference.set([157,158,159,255],at(26,y));
    mask.set([157,158,159,255],at(26,y));
  }
  for(let y=60;y<=76;y++){
    reference.set([248,248,248,255],at(108,y));
    mask.set([248,248,248,255],at(108,y));
  }
  const r=await cleanCatalogContour(await enc(reference),await enc(mask),f.backdrop);
  assert(!r.reject);
  assert(r.changed>=40);
  const a=await sharp(r.png).raw().toBuffer();
  const pixel=(x,y)=>[...a.subarray(at(x,y),at(x,y)+4)];
  assert.deepEqual(pixel(26,65).slice(0,3),f.fabric);
  assert(a[at(26,65)+3]<120);
  assert.deepEqual(pixel(108,65),[248,248,248,255]);
  assert.deepEqual(pixel(48,50),[255,255,255,255]);
});

test("recognizes a broken diagonal-style fringe without deleting an isolated pale pixel",async()=>{
  const f=await fixture({shadow:true});
  const reference=await sharp(f.rgb).raw().toBuffer(), mask=Buffer.from(f.rgba);
  for(let y=35;y<=90;y++){
    for(let x=23;x<26;x++){
      reference.set([221,220,220,255],at(x,y));
      mask.set([221,220,220,0],at(x,y));
    }
    if(y%3===0){
      reference.set([157,158,159,255],at(26,y));
      mask.set([157,158,159,255],at(26,y));
    }
  }
  for(let y=93;y<=111;y++)for(let x=23;x<26;x++){
    reference.set([221,220,220,255],at(x,y));
    mask.set([221,220,220,0],at(x,y));
  }
  reference.set([157,158,159,255],at(26,102));
  mask.set([157,158,159,255],at(26,102));
  const result=await cleanCatalogContour(await enc(reference),await enc(mask),f.backdrop);
  assert(!result.reject);
  const a=await sharp(result.png).raw().toBuffer();
  assert(a[at(26,60)+3]<120);
  assert.deepEqual([...a.subarray(at(26,102),at(26,102)+4)],[157,158,159,255]);
});
