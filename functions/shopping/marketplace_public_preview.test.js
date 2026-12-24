"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {verifiedRows,searchPublicPreview}=require("./marketplace_public_preview");
const snapshot=require("./marketplace_public_snapshot.json");
test("public pilot uses only exact authorized product and image links, verified EUR prices",()=>{
  const rows=verifiedRows(snapshot);
  assert.equal(rows.length,15);assert.equal(new Set(rows.map(r=>r.store)).size,2);
  assert.ok(rows.every(r=>r.publicPreview&&!r.demo&&r.imageUrl&&r.url&&r.priceMinor>0));
  const corrupt={...snapshot,products:[{...snapshot.products[0],imageUrl:"https://evil.example/photo.jpg"}]};
  assert.equal(verifiedRows(corrupt).length,0);
});
test("real exact size cannot match general stock; unknown requires explicit opt-in",()=>{
  const query={category:"t_shirt",color:"white",audience:"men",size:"M",maxPriceMinor:3000};
  const page=searchPublicPreview(query);
  assert.equal(page.total,0);assert.ok(page.sizeUnknownCount>0);
  const explicit=searchPublicPreview({...query,includeUnknown:true});
  assert.equal(explicit.total,page.sizeUnknownCount);
  assert.ok(explicit.items.every(r=>r.sizes.every(s=>s.state!=="AVAILABLE")&&r.priceMinor<=3000&&r.color==="white"));
});
test("store filter and price sorting preserve source listing identity, no global completeness claim",()=>{
  const page=searchPublicPreview({store:"reserved_sk",sort:"price_asc"});
  assert.ok(page.items.length>1);assert.equal(page.complete,false);
  assert.ok(page.items.every(r=>r.store==="Reserved"));
  assert.deepEqual(page.items.map(v=>v.priceMinor),page.items.map(v=>v.priceMinor).sort((a,b)=>a-b));
});

test("exact Reserved M available in current checked snapshot, stale stock cannot qualify",()=>{
  const at=Math.max(...snapshot.products.map(r=>r.checkedAt));
  const result=searchPublicPreview({store:"reserved_sk",category:"t_shirt",size:"M"},snapshot,at);
  assert.ok(result.items.some(r=>r.sizes.some(s=>s.size==="M"&&s.state==="AVAILABLE")));
  assert.equal(searchPublicPreview({store:"reserved_sk",category:"t_shirt",size:"M"},snapshot,at+9*60*60*1000).total,0);
});
