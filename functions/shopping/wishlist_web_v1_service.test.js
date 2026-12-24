"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {productUrl}=require("../stylist/v2/stylist_partner_web_v2");
const {sizeKey,canonicalIdentifier,exactProductEvidence,verifyWishlistUrl,createMemoryWishlistWebRepository,
  createWishlistWebService,createWishlistWebPush,POLL_MS,REFRESH_MS,FRESH_MS,MAX_ITEMS,MAX_FETCH_PER_DAY}=require("./wishlist_web_v1_service");

const url="https://www.reserved.com/sk/sk/kozene-loafery-063im-59x";
const decathlon="https://www.decathlon.sk/p/panska-nepremokava-turisticka-obuv-nh100-ciernosiva/352773/c71c407m8871780";
const image="https://static.reserved.com/a.jpg";
const product={ "@type":"Product",name:"Tri\u010dko",color:"\u010cierna",sku:"SKU-BLK",image,
  offers:[{ "@type":"Offer",url,price:"20.00",priceCurrency:"EUR",itemOffered:{size:"S"},availability:"https://schema.org/OutOfStock"},
    {"@type":"Offer",price:"20.00",priceCurrency:"EUR",itemOffered:{size:"M"},availability:"https://schema.org/InStock"}]};
const html=p=>'<html><script type="application/ld+json">'+JSON.stringify(p)+'</script></html>';
const raw=(patch={})=>({...product,...patch});
const offers=(price=20,stock="OutOfStock",size="S")=>[
  {...product.offers[0],price:String(price),availability:"https://schema.org/"+stock,itemOffered:{size}},
  {...product.offers[1],price:String(price)},
];
const goodFacts=(price=20,stock="OutOfStock",size="S")=>exactProductEvidence(productUrl(url),html(raw({offers:offers(price,stock,size)})));
function fixture({notify=async()=>{},verify=null,enabled=true,polling=true,initialFacts=goodFacts()}={}) {
  const repository=createMemoryWishlistWebRepository(), calls=[],pushes=[];
  let now=Date.UTC(2026,11,24,9), facts=initialFacts;
  const service=createWishlistWebService({repository,ownerUid:"owner",pilotEnabled:enabled,pollingEnabled:polling,
    clock:()=>now,logger:{},verify:async candidate=>{calls.push(candidate.url);return verify?verify(candidate):facts;},
    notify:async(...a)=>{pushes.push(a);return notify(...a);}});
  const send=(operation,data={},uid="owner")=>service.dispatch(uid===null?null:{uid},{operation,...data});
  return {service,repository,send,calls,pushes,setFacts:v=>{facts=v;},advance:n=>{now+=n;},get now(){return now;}};
}
async function track(f,{targetPriceMinor=1000,size="S"}={}) {
  const added=await f.send("ADD",{url}),itemId=added.item.itemId;
  assert.equal(added.item.enabled,false);assert.equal(added.item.status,"neutral");
  const tracked=await f.send("UPDATE",{itemId,targetPriceMinor,size,enabled:true});
  return {itemId,item:tracked.item,refresh:async()=>{f.advance(REFRESH_MS+1);return (await f.send("REFRESH",{itemId})).item;}};
}

test("exact merchant identifiers dedupe harmless tracking, aliases and slug, not a different colour",()=>{
  assert.equal(canonicalIdentifier(productUrl(url)),canonicalIdentifier(productUrl("https://reserved.com/sk/sk/ine-meno-063im-59x?utm_source=x")));
  assert.notEqual(canonicalIdentifier(productUrl(url)),canonicalIdentifier(productUrl("https://www.reserved.com/sk/sk/kozene-loafery-063im-00x")));
  assert.equal(canonicalIdentifier(productUrl(decathlon)),canonicalIdentifier(productUrl("https://decathlon.sk/p/ine-meno/352773/c71c407m8871780")));
  assert.notEqual(canonicalIdentifier(productUrl(decathlon)),canonicalIdentifier(productUrl("https://decathlon.sk/p/ine-meno/352773/c71c408m8871781")));
  assert.equal(sizeKey("EU 42"),"42");assert.equal(sizeKey("42 EU"),"42");assert.equal(sizeKey("UK 8"),"UK 8");
  assert.notEqual(sizeKey("UK 8"),sizeKey("8"));
});
test("exact Product/Offer verification returns EUR cents, allowed image, unavailable selected size, and still shows its price",()=>{
  const facts=goodFacts();
  assert.equal(facts.ok,true);assert.equal(facts.priceMinor,2000);assert.equal(facts.imageUrl,image);
  assert.deepEqual(facts.sizeFacts,[{size:"S",state:"unmet",priceMinor:2000},{size:"M",state:"met",priceMinor:2000}]);
});
test("live-shaped Decathlon product general InStock is NOT EU42 in stock; old priceSpecification supported",()=>{
  const p={"@type":"Product",name:"P\u00e1nska obuv NH100",color:"\u010diernosiv\u00e1",image:"https://contents.mediadecathlon.com/p999/picture.jpg",
    offers:{"@type":"Offer",url:decathlon,availability:"https://schema.org/InStock",priceSpecification:{"@type":"UnitPriceSpecification",price:35.95,priceCurrency:"EUR"}}};
  const graph={"@graph":[{"@type":"ProductGroup","@id":"#group"},p,{...p,offers:{...p.offers,url:"https://www.decathlon.sk/p/panska-obuv/352773/c71c407m8888888"}}]};
  const facts=exactProductEvidence(productUrl(decathlon),html(graph));
  assert.equal(facts.ok,true);assert.equal(facts.priceMinor,3595);assert.deepEqual(facts.sizeFacts,[]);
});
test("ambiguous multi-colour/product is refused and unmatched sole product never supplies price or image",()=>{
  const candidate=productUrl(url);
  assert.deepEqual(exactProductEvidence(candidate,html([raw(),raw({color:"blue"})])),{ok:false,ambiguous:true});
  assert.deepEqual(exactProductEvidence(candidate,html(raw({color:["red","green"]}))),{ok:false,ambiguous:true});
  assert.equal(exactProductEvidence(candidate,html(raw({offers:[{price:10,priceCurrency:"EUR"}]}))).ok,false);
  assert.equal(exactProductEvidence(candidate,html(raw({offers:[{...product.offers[0],url:decathlon}]}))).ok,false);
});
test("conflicting duplicate size evidence does not establish stock or generic price; currencies do not mix",()=>{
  const p=raw({offers:[{...product.offers[0],price:10,availability:"https://schema.org/InStock"}, {...product.offers[0],price:20}]});
  const facts=exactProductEvidence(productUrl(url),html(p));
  assert.equal(facts.priceMinor,null);assert.deepEqual(facts.sizeFacts,[{size:"S",state:"unknown",priceMinor:null}]);
  assert.equal(exactProductEvidence(productUrl(url),html(raw({offers:[{...product.offers[0],priceCurrency:"USD"}]}))).priceMinor,null);
});
test("GET is bounded, no redirect, no retries, blocked pages and oversized body never verify",async()=>{
  for(const response of [
    new Response("",{status:403}),new Response("",{status:429}),new Response("",{status:302,headers:{location:"https://example.com"}}),
    new Response(html(raw()),{headers:{"content-type":"application/json"}}),
    new Response(html(raw()),{headers:{"content-type":"text/html","content-length":"3000000"}}),
  ]) {
    let calls=0;
    const facts=await verifyWishlistUrl(productUrl(url),{fetchImpl:async(_u,opt)=>{calls++;assert.equal(opt.redirect,"manual");assert.equal(opt.method,"GET");return response;}});
    assert.equal(facts.ok,false);assert.equal(calls,1);
  }
  const timed=await verifyWishlistUrl(productUrl(url),{fetchImpl:()=>new Promise(()=>{}),verifyMs:10});
  assert.equal(timed.ok,false);
  assert.equal((await verifyWishlistUrl(productUrl(url),{fetchImpl:async()=>new Response(html(product),{headers:{"content-type":"text/html"}})})).ok,true);
});
test("callable owner gate and exact allowed URL fail closed before any fetch",async()=>{
  const f=fixture();
  await assert.rejects(f.send("ADD",{url},null),{code:"UNAUTHENTICATED"});
  await assert.rejects(f.send("ADD",{url},"other"),{code:"PILOT_DISABLED"});
  await assert.rejects(f.send("ADD",{url:"https://evil.example/x"}),{code:"UNSUPPORTED_URL"});
  await assert.rejects(f.send("ADD",{url:url+"?redirect=https://evil.example"}),{code:"UNSUPPORTED_URL"});
  assert.equal(f.calls.length,0);
  assert.equal((await fixture({enabled:false}).service.poll()).status,"disabled");
});
test("save, opt-in and duplicate alias preserve tracking; price/size-only and disabled neutral",async()=>{
  const f=fixture(),t=await track(f);
  assert.equal(t.item.status,"red");assert.equal(t.item.priceMinor,2000);assert.deepEqual(t.item.availableSizes,["M"]);
  const again=await f.send("ADD",{url:"https://reserved.com/sk/sk/ine-meno-063im-59x?utm_source=x"});
  assert.equal(again.item.itemId,t.itemId);assert.equal(again.item.enabled,true);assert.equal(again.item.targetPriceMinor,1000);assert.equal(f.calls.length,1);
  assert.equal((await f.send("UPDATE",{itemId:t.itemId,enabled:true,targetPriceMinor:2500,size:null})).item.status,"green");
  assert.equal((await f.send("UPDATE",{itemId:t.itemId,enabled:true,targetPriceMinor:null,size:"S"})).item.status,"red");
  assert.equal((await f.send("UPDATE",{itemId:t.itemId,enabled:false,targetPriceMinor:2500,size:"S"})).item.status,"neutral");
  assert.equal(f.pushes.length,0);
});
test("exact requested user conditions are required and no implicit size conversion",async()=>{
  const f=fixture(),t=await track(f);
  for(const bad of [{targetPriceMinor:0},{targetPriceMinor:10.1},{targetPriceMinor:1e10},{size:"<html>"},{size:null,targetPriceMinor:null}]) {
    await assert.rejects(f.send("UPDATE",{itemId:t.itemId,enabled:true,size:"S",targetPriceMinor:1000,...bad}),WishlistErrorMatcher);
  }
  const uk=await f.send("UPDATE",{itemId:t.itemId,enabled:true,size:"UK 8",targetPriceMinor:null});
  assert.equal(uk.item.sizeState,"unknown");assert.equal(uk.item.status,"unknown");
});
function WishlistErrorMatcher(e){return ["INVALID_PRICE","INVALID_SIZE","NO_CONDITIONS"].includes(e.code);}
test("price drops first: amber notification, then size green notification, persistent highlight until ACK and no duplicate on unchanged check",async()=>{
  const f=fixture(),t=await track(f);
  f.setFacts(goodFacts(8.5));const amber=await t.refresh();
  assert.equal(amber.status,"amber");assert.equal(amber.priceMinor,850);assert.equal(amber.priceState,"met");assert.equal(amber.sizeState,"unmet");
  assert.equal(f.pushes.length,1);assert.match(f.pushes[0][2].body,/8,50/);assert.match(f.pushes[0][2].body,/S e\u0161te nie je dostupn\u00e1/);
  f.setFacts(goodFacts(8.5,"InStock"));const green=await t.refresh();
  assert.equal(green.status,"green");assert.equal(green.highlight,true);assert.equal(f.pushes.length,2);
  assert.match(f.pushes[1][2].title,/S skladom za 8,50/);assert.equal(f.pushes[1][2].imageUrl,image);
  const ack=await f.send("ACKNOWLEDGE",{itemId:t.itemId});
  assert.equal(ack.item.highlight,false);assert.equal((await t.refresh()).highlight,false);
  assert.equal(f.pushes.length,2);
});
test("size available first: amber explains still high price; simultaneous change produces a single combined push",async()=>{
  const f=fixture(),t=await track(f);
  f.setFacts(goodFacts(20,"InStock"));assert.equal((await t.refresh()).status,"amber");
  assert.match(f.pushes[0][2].title,/Veľkosť S je skladom/);assert.match(f.pushes[0][2].body,/20,00/);
  f.setFacts(goodFacts(8.5,"InStock"));assert.equal((await t.refresh()).status,"green");assert.equal(f.pushes.length,2);
  const both=fixture(),b=await track(both);both.setFacts(goodFacts(8.5,"InStock"));await b.refresh();
  assert.equal(both.pushes.length,1);assert.match(both.pushes[0][2].title,/S skladom za 8,50/);
});
test("unknown availability never red stock or green, price still may qualify; stale fetch not false/repeated alert",async()=>{
  const f=fixture(),t=await track(f);
  f.setFacts(goodFacts(8.5,"InStock"));await t.refresh();assert.equal(f.pushes.length,1);
  f.setFacts({ok:false});const failed=await t.refresh();
  assert.equal(failed.status,"unknown");assert.equal(failed.sizeState,"unknown");assert.equal(failed.priceState,"unknown");
  assert.equal(failed.stale,true);assert.equal(failed.priceMinor,850);assert.deepEqual(failed.availableSizes,[]);
  f.setFacts(goodFacts(8.5,"InStock"));assert.equal((await t.refresh()).status,"green");assert.equal(f.pushes.length,1);
  f.advance(FRESH_MS+1);assert.equal((await f.send("LIST")).items[0].status,"unknown");
});
test("explicit loss then restock is a real new transition, unknown gap alone does not count",async()=>{
  const f=fixture(),t=await track(f);
  f.setFacts(goodFacts(8,"InStock"));await t.refresh();
  f.setFacts(goodFacts(15,"OutOfStock"));assert.equal((await t.refresh()).status,"red");assert.equal(f.pushes.length,1);
  f.setFacts(goodFacts(8,"InStock"));await t.refresh();assert.equal(f.pushes.length,2);
  assert.notEqual(f.pushes[0][2].eventId,f.pushes[1][2].eventId);
});
test("identity drift and multiple unresolved variant cannot switch tracked product or send push",async()=>{
  const f=fixture(),t=await track(f);
  f.setFacts({...goodFacts(8,"InStock"),identity:{color:"red",sku:"SKU-BLK",productId:null}});
  const updated=await t.refresh();assert.equal(updated.status,"unknown");assert.equal(updated.priceMinor,2000);assert.equal(f.pushes.length,0);
  const broken=fixture({initialFacts:{ok:false,ambiguous:true}});
  await assert.rejects(broken.send("ADD",{url}),{code:"AMBIGUOUS_VARIANT"});assert.deepEqual((await broken.send("LIST")).items,[]);
});
test("blocked site saves display-only chat preview but never trusts price, image outside allowed store, or availability",async()=>{
  const f=fixture({initialFacts:{ok:false}});
  const added=await f.send("ADD",{url,preview:{name:"<b>Top</b>",imageUrl:"https://evil.example/x.jpg",priceMinor:100}});
  assert.equal(added.item.name,"Top");assert.equal(added.item.previewOnly,true);assert.equal(added.item.imageUrl,null);assert.equal(added.item.priceMinor,null);
  const tracked=await f.send("UPDATE",{itemId:added.item.itemId,size:"S",targetPriceMinor:1000,enabled:true});
  assert.equal(tracked.item.status,"unknown");
});
test("background polling is independently gated, skips disabled and recent, checks enabled when due",async()=>{
  const f=fixture(),t=await track(f);
  assert.equal((await f.service.poll()).checked,0);assert.equal(f.calls.length,1);
  f.advance(POLL_MS+1);f.setFacts(goodFacts(8,"InStock"));
  assert.equal((await f.service.poll()).checked,1);assert.equal(f.pushes.length,1);
  await f.send("UPDATE",{itemId:t.itemId,enabled:false,size:"S",targetPriceMinor:1000});
  f.advance(POLL_MS+1);assert.equal((await f.service.poll()).checked,0);assert.equal(f.calls.length,2);
  assert.equal((await fixture({polling:false}).service.poll()).status,"disabled");
});
test("concurrent ADD dedup and refresh claim fence; removing in-flight item cannot resurrect it",async()=>{
  let release,started;
  const f=fixture({verify:()=>new Promise(resolve=>{release=resolve;started?.();})});
  const begin=()=>new Promise(resolve=>{started=resolve;});
  let waiting=begin();const first=f.send("ADD",{url});await waiting;
  await assert.rejects(f.send("ADD",{url}),{code:"ADD_PENDING"});
  release(goodFacts());const {item}=await first;const itemId=item.itemId;
  await f.send("UPDATE",{itemId,enabled:true,size:"S",targetPriceMinor:1000});
  f.advance(REFRESH_MS+1);
  waiting=begin();const refresh=f.send("REFRESH",{itemId});await waiting;
  const concurrent=await f.send("REFRESH",{itemId});assert.equal(concurrent.busy,true);assert.equal(f.calls.length,2);
  await f.send("REMOVE",{itemId});release(goodFacts(8,"InStock"));
  await assert.rejects(refresh,{code:"WISHLIST_NOT_FOUND"});assert.deepEqual((await f.send("LIST")).items,[]);assert.equal(f.pushes.length,0);
});
test("disabling while verification is in flight cannot notify or re-enable tracking; changed target uses latest intent",async()=>{
  let release,started;
  const f=fixture({verify:()=>new Promise(resolve=>{release=resolve;started?.();})});
  const begin=()=>new Promise(resolve=>{started=resolve;});
  let waiting=begin(), pending=f.send("ADD",{url});await waiting;release(goodFacts());
  const {item:{itemId}}=await pending;await f.send("UPDATE",{itemId,enabled:true,size:"S",targetPriceMinor:1000});
  f.advance(REFRESH_MS+1);waiting=begin();pending=f.send("REFRESH",{itemId});await waiting;
  await f.send("UPDATE",{itemId,enabled:false,size:"S",targetPriceMinor:1000});
  release(goodFacts(8,"InStock"));assert.equal((await pending).item.status,"neutral");assert.equal(f.pushes.length,0);
  await f.send("UPDATE",{itemId,enabled:true,size:"S",targetPriceMinor:1000});assert.equal(f.pushes.length,0);
  f.advance(REFRESH_MS+1);waiting=begin();pending=f.send("REFRESH",{itemId});await waiting;
  await f.send("UPDATE",{itemId,enabled:true,size:"S",targetPriceMinor:500});
  release(goodFacts(4,"InStock"));assert.equal((await pending).item.status,"green");assert.equal(f.pushes.length,1);
});
test("manual checks are throttled, save limit is bounded and daily GET cap cannot be bypassed by remove/add",async()=>{
  const f=fixture(),t=await track(f);await f.send("REFRESH",{itemId:t.itemId});assert.equal(f.calls.length,1);
  const makeUrl=i=>"https://www.reserved.com/sk/sk/item-"+String(i).padStart(5,"0")+"-59x";
  for(let i=0;i<MAX_ITEMS-1;i++)await f.send("ADD",{url:makeUrl(i)});
  await assert.rejects(f.send("ADD",{url:makeUrl(99)}),{code:"WISHLIST_LIMIT"});assert.equal(f.calls.length,MAX_ITEMS);
  const g=fixture();
  for(let i=0;i<MAX_FETCH_PER_DAY;i++) {const result=await g.send("ADD",{url});await g.send("REMOVE",{itemId:result.item.itemId});}
  await assert.rejects(g.send("ADD",{url}),{code:"DAILY_LIMIT"});assert.equal(g.calls.length,MAX_FETCH_PER_DAY);
});
test("explicit retryable zero delivery retries same event only; uncertain send never repeats; one accepted device is delivered",async()=>{
  let attempts=0;const f=fixture({notify:async()=>++attempts===1?"retry":"delivered"});
  const t=await track(f);f.setFacts(goodFacts(8,"InStock"));await t.refresh();
  f.advance(31*60*1000);await f.service.poll();assert.equal(f.pushes.length,2);assert.equal(f.pushes[0][2].eventId,f.pushes[1][2].eventId);
  f.advance(31*60*1000);await f.service.poll();assert.equal(f.pushes.length,2);
  const uncertain=fixture({notify:async()=>{throw Error("transport uncertain");}}),u=await track(uncertain);
  uncertain.setFacts(goodFacts(8,"InStock"));await u.refresh();uncertain.advance(POLL_MS+1);await uncertain.service.poll();assert.equal(uncertain.pushes.length,1);
  let message;const push=createWishlistWebPush({messaging:{sendEachForMulticast:async m=>{message=m;return {responses:[{success:true},{success:false,error:{code:"messaging/internal-error"}}]};}},tokenStore:{getTokens:async()=>["a","b"],removeTokens:async()=>{}}});
  assert.equal(await push("owner",t.itemId,f.pushes[0][2]),"delivered");assert.equal(message.notification.imageUrl,image);
  assert.equal(message.android.notification.tag,f.pushes[0][2].eventId);assert.equal(message.data.type,"WISHLIST_WEB_V1_ITEM");assert.equal(message.data.wishlistItemId,t.itemId);
});
test("explicit merchant access denial suspends automatic checks until a successful manual check",async()=>{
  const f=fixture({initialFacts:{ok:false,blocked:true}}),t=await track(f);
  assert.equal(t.item.pollingSuspended,true);assert.equal(t.item.status,"unknown");
  f.advance(POLL_MS+1);assert.equal((await f.service.poll()).checked,0);assert.equal(f.calls.length,1);
  f.setFacts(goodFacts(20));assert.equal((await t.refresh()).pollingSuspended,false);
  f.advance(POLL_MS+1);assert.equal((await f.service.poll()).checked,1);
});
test("group-only Decathlon URL cannot choose a default color without explicit color or variant path",()=>{
  const base="https://www.decathlon.sk/p/panska-obuv/352773";
  const p={"@type":"Product",name:"Obuv",offers:{"@type":"Offer",url:base,price:35.95,priceCurrency:"EUR"}};
  assert.deepEqual(exactProductEvidence(productUrl(base),html(p)),{ok:false,ambiguous:true});
  assert.equal(exactProductEvidence(productUrl(base),html({...p,color:"black"})).ok,true);
});
test("editing only target price while evidence stale preserves already announced size and never repeats it",async()=>{
  const f=fixture(),t=await track(f);
  f.setFacts(goodFacts(20,"InStock"));await t.refresh();assert.equal(f.pushes.length,1);
  f.setFacts({ok:false});await t.refresh();
  await f.send("UPDATE",{itemId:t.itemId,enabled:true,size:"S",targetPriceMinor:1500});
  f.setFacts(goodFacts(20,"InStock"));assert.equal((await t.refresh()).status,"amber");assert.equal(f.pushes.length,1);
});
