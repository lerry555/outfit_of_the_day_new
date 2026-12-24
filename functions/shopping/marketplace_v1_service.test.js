"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {buildMarketplacePage,fixtureCatalog,createMarketplaceService,createMarketplaceMemoryRepository,PAGE_SIZE}=require("./marketplace_v1_service");
test("complete multi-store demo catalog uses normalized feeds and deterministic pagination",async()=>{
  const catalog=await fixtureCatalog();
  const first=buildMarketplacePage({catalog});
  assert.equal(first.demo,true);assert.equal(first.complete,true);assert.equal(first.total,90);assert.deepEqual(first.options.sizesByCategory.t_shirt,["XS","S","M","L","XL","XXL"]);assert.ok(first.options.sizesByCategory.sneakers.includes("42"));
  const all=[...first.items];let page=first;
  while(page.nextOffset!==null){
    page=buildMarketplacePage({catalog,rawQuery:{offset:page.nextOffset,cursor:page.cursor}});
    all.push(...page.items);
  }
  assert.equal(all.length,first.total);
  assert.equal(new Set(all.map(i=>i.id)).size,all.length);
  assert.equal(new Set(all.map(i=>i.storeId)).size,3);
  assert.ok(all.every(i=>i.demo&&i.url===null));
});
test("category color exact size budget and audience apply jointly to EACH shop offer",async()=>{
  const catalog=await fixtureCatalog();
  const page=buildMarketplacePage({catalog,rawQuery:{category:"t_shirt",color:"white",size:"M",maxPriceMinor:3000,audience:"men",sort:"price_asc"}});
  assert.ok(page.items.length>1);assert.ok(new Set(page.items.map(v=>v.storeId)).size>1);
  for(const item of page.items){
    assert.equal(item.category,"t_shirt");assert.equal(item.color,"white");
    assert.equal(item.audience,"men");assert.ok(item.priceMinor<=3000);
    assert.ok(item.sizes.some(s=>s.size==="M"&&s.state==="AVAILABLE"));
  }
  assert.deepEqual(page.items.map(i=>i.priceMinor),page.items.map(i=>i.priceMinor).sort((a,b)=>a-b));
  assert.equal(buildMarketplacePage({catalog,rawQuery:{category:"t_shirt",size:"42"}}).total,0);
});
test("search tolerates accented words, store filter and empty results",async()=>{
  const catalog=await fixtureCatalog();
  const result=buildMarketplacePage({catalog,rawQuery:{search:"tricko biela",store:"atelier"}});
  assert.ok(result.items.length);assert.ok(result.items.every(i=>i.storeId==="atelier"&&i.color==="white"&&i.category==="t_shirt"));
  assert.equal(buildMarketplacePage({catalog,rawQuery:{maxPriceMinor:1}}).total,0);
});
test("price/size cannot be incorrectly combined from different offers of same variant; stale offers excluded",async()=>{
  const c=await fixtureCatalog();
  const base=c.offers[0],cheap={...base,offerId:"cheap",regularPrice:{amountMinor:100,currency:"EUR"}};
  const expensive={...base,offerId:"expensive",regularPrice:{amountMinor:9000,currency:"EUR"}};
  const stale={...cheap,offerId:"stale",freshness:{stale:true}};
  const catalog={...c,offers:[cheap,expensive,stale],sizes:[
    {offerId:"cheap",normalizedSizeKey:"M",availability:"UNAVAILABLE"},
    {offerId:"expensive",normalizedSizeKey:"M",availability:"AVAILABLE"},
    {offerId:"stale",normalizedSizeKey:"M",availability:"AVAILABLE"},
  ]};
  assert.equal(buildMarketplacePage({catalog,rawQuery:{size:"M",maxPriceMinor:1000}}).total,0);
});
test("incomplete catalog never claims exact total, illegal filters and stale cursor rejected",async()=>{
  const c=await fixtureCatalog();
  assert.equal(buildMarketplacePage({catalog:{...c,complete:false}}).total,null);
  assert.throws(()=>buildMarketplacePage({catalog:c,rawQuery:{category:"fake"}}),/INVALID_FILTER/);
  assert.throws(()=>buildMarketplacePage({catalog:c,rawQuery:{maxPriceMinor:-1}}),/INVALID_FILTER/);
  assert.throws(()=>buildMarketplacePage({catalog:c,rawQuery:{offset:PAGE_SIZE,cursor:"bad"}}),/CATALOG_CHANGED/);
});
test("owner-only demo saves are idempotent and isolated, no invented item or live link",async()=>{
  const repo=createMarketplaceMemoryRepository();
  const svc=createMarketplaceService({repository:repo,ownerUid:"owner",pilotEnabled:true});
  await assert.rejects(svc.dispatch(null,{operation:"SEARCH"}),/UNAUTHENTICATED/);
  await assert.rejects(svc.dispatch({uid:"other"},{operation:"SEARCH"}),/PILOT_DISABLED/);
  const auth={uid:"owner"},p=await svc.dispatch(auth,{operation:"SEARCH"});
  const id=p.items[0].id;
  await assert.rejects(svc.dispatch(auth,{operation:"SAVE",id:"fake"}),/INVALID_PRODUCT/);
  await svc.dispatch(auth,{operation:"SAVE",id});await svc.dispatch(auth,{operation:"SAVE",id});
  const saved=await svc.dispatch(auth,{operation:"SAVED"});
  assert.deepEqual(saved.savedIds,[id]);assert.equal(saved.items[0].id,id);assert.equal(saved.items[0].url,null);
  await svc.dispatch(auth,{operation:"REMOVE",id});
  assert.deepEqual((await svc.dispatch(auth,{operation:"SAVED"})).items,[]);
});
