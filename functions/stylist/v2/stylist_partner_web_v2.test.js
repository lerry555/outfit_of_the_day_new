"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {performance}=require("node:perf_hooks");
const {MODEL, MAX_TOOL_CALLS, DAILY_LIMIT, testStores, productUrl, verifiedImage,
  buildSearchRequest, citationProducts, productEvidence, priceFromOffers, createPartnerWebSearchV2,
  createPartnerWebReservationV2, isPartnerWebPilotV2, outcome}=require("./stylist_partner_web_v2");
const {partnerOfferV2,partnerPreviewTurnV2,directPartnerIntakeV2}=require("./stylist_partner_preview_v2");
const {createMemoryStylistSessionRepositoryV2}=require("./stylist_session_repository_v2");
const {createStylistChatV2Handler}=require("./stylist_production_bridge_one_brain_v2");

const reserved="https://www.reserved.com/sk/sk/kozene-loafery-063im-59x";
const hm="https://www2.hm.com/sk_sk/productpage.1224142004.html";
const decathlon="https://www.decathlon.sk/p/panska-nizka-nepremokava-turisticka-obuv-mh100-cierna/335193/c382c274m8796238";
const decathlonWrong="https://www.decathlon.sk/p/panska-nizka-nepremokava-turisticka-obuv-mh100-siva/335193/c33c382m8796235";
const sport="https://www.sportisimo.sk/adidas/terrex-skychaser-ax5/1615217/";
const testQuery={category:"shoes",criteria:["canonical_type:loafers"],merchantScope:{mode:"all"},brand:null,size:{system:"EU",value:42}};
const reservedObject={"@context":"https://schema.org/","@type":"Product",name:"Ko\u017een\u00e9 loafery",brand:{"@type":"Brand",name:"Reserved"},
  image:"https://static.reserved.com/media/catalog/product/cache/850/a4e40ebdc3e371adff845072e1c73f37/0/6/063IM-59X-010-1-1168640_1.jpg",
  description:"Mokas\u00edny s priamym strihom.",offers:{"@type":"Offer",url:reserved,priceCurrency:"EUR",price:"22.99"}};
const decathlonProduct={"@type":"Product",isVariantOf:{"@id":"#ItemGroup-335193"},image:"https://contents.mediadecathlon.com/p3106110/k$538c3d1e24cb56e9209cd86f2ad72b96/picture.jpg",
  name:"P\u00e1nska n\u00edzka nepremokav\u00e1 turistick\u00e1 obuv MH100 \u010dierna",description:"Nepremokav\u00e1 membr\u00e1na.",color:"\u010dierna",
  offers:{"@type":"Offer",url:decathlon,availability:"https://schema.org/InStock",priceSpecification:{"@type":"UnitPriceSpecification",price:49.95,priceCurrency:"EUR"}}};
const decathlonGroup={"@graph":[{"@type":"ProductGroup","@id":"#ItemGroup-335193",brand:{"@type":"Brand",name:"QUECHUA"}},decathlonProduct,
  {...decathlonProduct,name:"P\u00e1nska turistick\u00e1 obuv siv\u00e1",image:"https://contents.mediadecathlon.com/p999/picture.jpg",offers:{...decathlonProduct.offers,url:decathlonWrong,priceSpecification:{"@type":"UnitPriceSpecification",price:15.95,priceCurrency:"EUR"}}}]};
const html=obj=>'<html><head><script type="application/ld+json">'+JSON.stringify(obj)+'</script></head><body></body></html>';
const title=(url)=>url===hm?"Mokas\u00edny - \u010cierna - MU\u017dI | H&M SK":url===sport?"adidas TERREX SKYCHASER AX5 - P\u00e1nska outdoorov\u00e1 obuv":url===reserved?"Ko\u017een\u00e9 loafery Farba tmavomodr\u00e1 - RESERVED - 063IM-59X":"P\u00e1nska n\u00edzka nepremokav\u00e1 turistick\u00e1 obuv MH100 \u010dierna";
const citation=(url)=>({type:"url_citation",url,title:title(url)});
const provider=(urls,images=[])=>({status:"completed",model:MODEL,output:[
  {type:"web_search_call",status:"completed",results:images},
  {type:"message",content:[{type:"output_text",text:"Generated text cannot invent prices or URLs.",annotations:urls.map(citation)}]}
],usage:{input_tokens:400,output_tokens:100,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:10}}});
function createFixture({urls=[reserved],query=testQuery,images=[],responses={},reserve=async()=>true,searchMs=1000,verifyMs=1000,audience="men"}={}){
  const calls=[],usage=[];
  const fetchImpl=async(url,options)=>{
    calls.push({url,options});
    if(url==="https://api.openai.com/v1/responses"){
      return new Response(JSON.stringify(provider(urls,images)),{status:200,headers:{"content-type":"application/json"}});
    }
    const fixture=responses[url]??(url===reserved?html(reservedObject):url===decathlon?html(decathlonGroup):403);
    if(typeof fixture==="number")return new Response("",{status:fixture,headers:{"content-type":"text/html"}});
    if(fixture instanceof Response)return fixture;
    if(typeof fixture==="function")return fixture(options);
    return new Response(fixture,{status:200,headers:{"content-type":"text/html"}});
  };
  const search=createPartnerWebSearchV2({uid:"owner",db:{},fetchImpl,resolveOpenAISecret:()=>"fake-secret",reserve,logger:{},
    audienceReader:async()=>audience,recordUsage:e=>usage.push(e),searchMs,verifyMs});
  return {calls,usage,search,send:(q=query)=>search.search({query:q,chatId:"chat",turnId:"turn",outfitItems:[{id:"private-item",name:"private person's clothes",colors:["white"],catalogEvidenceUrl:"https://private.example/person.jpg"}]})};
}

test("exact domains, Slovak PDP patterns, no ambiguous userinfo, external redirects or non-product URLs",()=>{
  for(const u of [reserved,hm,decathlon,decathlonWrong,sport,"https://www.decathlon.sk/p/302371-630038-panska-nizka-nepremokava-turisticka-obuv-nh100.html"])assert.ok(productUrl(u),u);
  for(const u of ["http://www2.hm.com/sk_sk/productpage.1224142004.html","https://hm.com.evil.example/sk_sk/productpage.1224142004.html",
    "https://@www2.hm.com/sk_sk/productpage.1224142004.html","https://www2.hm.com@evil.example/sk_sk/productpage.1224142004.html",
    "https://www2.hm.com:444/sk_sk/productpage.1224142004.html","https://www2.hm.com./sk_sk/productpage.1224142004.html",
    "https://www2.hm.com/sk_sk/productpage.1224142004.html?redirect=https://evil.example","https://www.reserved.com/sk/sk/men",
    "https://www.reserved.com/sk/sk/discount-codes-in-app","https://www.decathlon.sk/sporty/turistika","https://www.sportisimo.sk/trekova-obuv/",
    "https://www.sportisimo.sk/redirect/something/1615217/","https://www2.hm.com/sk_sk/%2fproductpage.1224142004.html",
    "https://www2.hm.com/en_us/productpage.1224142004.html","https://evil.example/p/product/123456"])assert.equal(productUrl(u),null,u);
  assert.equal(productUrl(hm+"?utm_source=x#view").url,hm);
  assert.equal(productUrl(hm,[testStores[0]]),null);
  assert.equal(verifiedImage("https://image.hm.com/a.jpg",testStores[1]),"https://image.hm.com/a.jpg");
  assert.equal(verifiedImage("https://image.hm.com/a.jpg?foo=bar",testStores[1]),null);
  assert.equal(verifiedImage("https://image.hm.com/a.jpg",testStores[0]),null);
  assert.equal(verifiedImage(decathlonProduct.image,testStores[3]),decathlonProduct.image);
});
test("web request uses bounded Responses tool, declared allowlist and abstract palette only",()=>{
  const body=buildSearchRequest({...testQuery,brand:"Nike",maxPriceEur:60},testStores,
    [{id:"private-id",name:"Kristian",colors:["white"],visualDescription:"private text",catalogEvidenceUrl:"https://private.example/picture"}],"men");
  assert.equal(body.model,MODEL);assert.equal(body.store,false);assert.equal(body.max_tool_calls,MAX_TOOL_CALLS);
  assert.deepEqual(body.tools[0].filters.allowed_domains,["reserved.com","hm.com","sportisimo.sk","decathlon.sk"]);
  assert.equal(body.tools[0].return_token_budget,"default");assert.equal(body.tool_choice,"required");
  const input=JSON.parse(body.input);assert.deepEqual(input.palette,["white"]);assert.equal(input.brand,"Nike");
  assert.equal(input.audience,"men");assert.equal(input.maxPriceEur,60);assert.equal(input.size,42);
  assert.doesNotMatch(JSON.stringify(body),/private-id|Kristian|private text|private\.example/);
});

test("only provider citations from allowed exact PDP and image source association, not assistant text",()=>{
  const response=provider([reserved,reserved+"?utm_source=x",hm,"https://evil.example/product/123456","https://www.sportisimo.sk/panska-obuv/"],[
    {type:"image_result",source_website_url:hm,image_url:"https://image.hm.com/correct.jpg"},
    {type:"image_result",source_website_url:reserved,image_url:"https://image.hm.com/wrong.jpg"},
    {type:"image_result",source_website_url:"https://evil.example/p",image_url:"https://image.hm.com/other.jpg"}
  ]);
  const found=citationProducts(response,testStores);assert.deepEqual(found.map(p=>p.url),[reserved,hm]);
  assert.equal(found[0].citedImage,null);assert.equal(found[1].citedImage,"https://image.hm.com/correct.jpg");
  assert.deepEqual(citationProducts({...response,output:[response.output[1]]},testStores),[]);
  assert.deepEqual(citationProducts({...response,status:"incomplete"},testStores),[]);
});
test("actual Decathlon-shaped ProductGroup+variants resolve exact offer URL, EUR price and brand; stock is not size stock",()=>{
  const item=productEvidence({...productUrl(decathlon),citationTitle:title(decathlon)},html(decathlonGroup),
    {category:"hiking_shoes",criteria:["rain_resistant","color:black"],brand:"QUECHUA",size:{value:42},maxPriceEur:50},"men");
  assert.equal(item.priceText,"49,95 \u20ac");assert.equal(item.brand,"QUECHUA");
  assert.equal(item.imageUrl,decathlonProduct.image);assert.match(item.sizeText,/neoveren/);
  assert.match(item.reason,/da\u017e\u010f/);
  assert.equal(productEvidence({...productUrl(decathlon),citationTitle:title(decathlon)},html(decathlonGroup),
    {category:"hiking_shoes",criteria:[],brand:"Nike",size:{value:42}},"men"),null);
  assert.equal(productEvidence({...productUrl(decathlon),citationTitle:title(decathlon)},html(decathlonGroup),
    {category:"hiking_shoes",criteria:["trail_traction"],size:{value:42}},"men"),null,"generic sole/weather words do not verify traction");
  assert.equal(productEvidence({...productUrl(decathlon),citationTitle:title(decathlon)},html(decathlonGroup),
    {category:"hiking_shoes",criteria:[],maxPriceEur:40},"men"),null);
});
test("offer availability is per explicit size and no false price from another variant, explicit unavailable excluded",()=>{
  const offers={offers:[{"@type":"Offer",price:"49.95",priceCurrency:"EUR",availability:"https://schema.org/InStock"}]};
  assert.match(priceFromOffers(offers,{size:{value:42}}).sizeText,/neoveren/);
  const known={offers:[{...offers.offers[0],itemOffered:{size:"EU 42"}}]};
  assert.match(priceFromOffers(known,{size:{value:42}}).sizeText,/na sklade/);
  assert.equal(priceFromOffers({offers:[{...known.offers[0],availability:"https://schema.org/OutOfStock"}]},{size:{value:42}}).unavailable,true);
  assert.equal(priceFromOffers({offers:[{...offers.offers[0],price:59},{...offers.offers[0],price:49}]},{}).price,null);
  assert.equal(priceFromOffers({offers:[{...offers.offers[0],priceCurrency:"USD"}]},{}).price,null);
});
test("verified product requires hard criteria, not price, color, brand, audience or technical claims invented by model",()=>{
  const candidate={...productUrl(reserved),citationTitle:title(reserved)};
  const product=productEvidence(candidate,html(reservedObject),testQuery,"men");
  assert.equal(product.priceText,"22,99 \u20ac");assert.match(product.reason,/zaradenie/);
  assert.equal(productEvidence(candidate,html(reservedObject),{...testQuery,audience:"men"},"men"),null);
  assert.equal(productEvidence(candidate,html(reservedObject),{...testQuery,criteria:["color:brown"]},"men"),null);
  assert.equal(productEvidence(candidate,html(reservedObject),{...testQuery,brand:"Nike"},"men"),null);
  assert.equal(productEvidence(candidate,html(reservedObject),{...testQuery,maxPriceEur:20},"men"),null);
  assert.equal(productEvidence(candidate,html({...reservedObject,offers:{...reservedObject.offers,availability:"https://schema.org/OutOfStock"}}),testQuery,"men"),null);
  assert.equal(productEvidence(candidate,html(reservedObject).replace("</body>","Tento produkt je v e-shope aktu\u00e1lne nedostupn\u00fd</body>"),testQuery,"men"),null);
  const hiking={...decathlonProduct,description:"Obuv nie je nepremokav\u00e1. Podr\u00e1\u017eka je gumov\u00e1 a do sucha pri\u013enav\u00e1."};
  assert.equal(productEvidence({...productUrl(decathlon),citationTitle:"Turistick\u00e1 obuv"},html(hiking),
    {category:"hiking_shoes",criteria:["rain_resistant"]},"men"),null);
  assert.equal(productEvidence({...productUrl(decathlon),citationTitle:"Turistick\u00e1 obuv"},html({...hiking,description:"Je pri\u013enav\u00e1. V inej situ\u00e1cii m\u00f4\u017ee by\u0165 mokr\u00e1."}),
    {category:"hiking_shoes",criteria:["wet_traction"]},"men"),null);
});
test("verified catalog constraints survive direct and consent turns, no broadening merchants",()=>{
  const {pending}=directPartnerIntakeV2("Najdi mi mokasiny do 60 EUR iba Reserved");
  assert.equal(pending.filters.merchant,"Reserved");assert.equal(pending.filters.maxPriceEur,60);
  assert.equal(pending.stage,"size");
  const sized=partnerPreviewTurnV2(pending,"42");assert.deepEqual(sized.query,{category:"shoes",criteria:["canonical_type:loafers"],maxPriceEur:60,merchantScope:{mode:"only",name:"Reserved"},brand:null,size:{system:"EU",value:42}});
  const direct=directPartnerIntakeV2("Najdi mi v obchode Sportisimo turisticke topanky znacky Salomon velkost 43 do 120 EUR");
  assert.equal(direct.query.brand,"Salomon");assert.equal(direct.query.merchantScope.name,"Sportisimo");
  assert.equal(direct.query.maxPriceEur,120);
  assert.equal(partnerPreviewTurnV2(partnerOfferV2("shoes").pending,"Nie, nepozeraj").query,undefined);
});

test("adapter executes one paid call, parallel public PDP verification, price/size claims only from page; logs tool fee separately",async()=>{
  const f=createFixture({urls:[reserved,hm,"https://evil.example/product/123456"],images:[
    {type:"image_result",source_website_url:hm,image_url:"https://image.hm.com/a.jpg"}]});
  const started=performance.now();const result=await f.send();const elapsed=performance.now()-started;
  assert.equal(result.status,"results");
  assert.deepEqual(result.products.map(p=>p.url),[reserved,hm]);
  assert.equal(result.products[0].priceText,"22,99 \u20ac");
  assert.equal(result.products[1].priceText,undefined);assert.equal(result.products[1].imageUrl,"https://image.hm.com/a.jpg");
  assert.match(result.products[1].sizeText,/neoveren/);assert.match(result.products[1].reason,/over/);
  assert.equal(f.calls.length,3);assert.equal(f.calls[1].options.redirect,"manual");
  assert.doesNotMatch(JSON.stringify(JSON.parse(f.calls[0].options.body)),/private-item|private person|private\.example/);
  assert.equal(f.usage[0].webSearchToolCalls,1);assert.equal(f.usage[0].estimatedWebToolCostUsd,0.01);
  console.log("fixture web adapter ms",elapsed.toFixed(2));
});
test("blocked retailer is not bypassed, budget/brand unknown cannot be called a match, no external redirect",async()=>{
  const f=createFixture({urls:[hm],query:{...testQuery,maxPriceEur:60}});
  assert.equal((await f.send()).status,"empty");assert.equal(f.calls.length,2);
  const redirected=createFixture({urls:[reserved],responses:{[reserved]:new Response("",{status:302,headers:{location:"https://evil.example/"}})}});
  assert.equal((await redirected.send()).status,"empty");assert.equal(redirected.calls.length,2);
  const cross=createFixture({urls:[hm,reserved],query:{...testQuery,merchantScope:{mode:"only",name:"Reserved"}}});
  assert.equal((await cross.send()).products.length,1);assert.equal(cross.calls.length,2);
  const unknown=createFixture({query:{...testQuery,merchantScope:{mode:"only",name:"Nike"}}});
  assert.equal((await unknown.send()).status,"empty");assert.equal(unknown.calls.length,0);
});
test("partial product fetch timeout does not discard successful parallel candidates; quota/duplicate denial cannot call provider",async()=>{
  const slow=createFixture({urls:[hm,reserved],responses:{[hm]:()=>new Promise(()=>{})},verifyMs:12});
  const start=performance.now();const r=await slow.send();assert.equal(r.products.length,1);
  assert.ok(performance.now()-start<1000);
  const blocked=createFixture({reserve:async()=>false});assert.equal((await blocked.send()).status,"unavailable");assert.equal(blocked.calls.length,0);
  const duplicate=createFixture({reserve:async()=>({replay:outcome("empty",["Reserved"])})});assert.equal((await duplicate.send()).status,"empty");assert.equal(duplicate.calls.length,0);
});
test("owner flag and server UID match are both mandatory",()=>{
  for(const args of [{enabled:false,ownerUid:"owner",uid:"owner"},{enabled:true,ownerUid:"owner",uid:"other"},{enabled:true,ownerUid:null,uid:"owner"},{enabled:"true",ownerUid:"owner",uid:"owner"}])assert.equal(isPartnerWebPilotV2(args),false);
  assert.equal(isPartnerWebPilotV2({enabled:true,ownerUid:"owner",uid:"owner"}),true);
});

function firestoreFixture(){
  const data=new Map();
  const snap=id=>({exists:data.has(id),data:()=>data.get(id)});
  let chain=Promise.resolve();
  return {collection:c=>({doc:d=>({id:c+"/"+d,get:async()=>snap(c+"/"+d),update:async v=>{data.set(c+"/"+d,{...data.get(c+"/"+d),...v});}})}),
    runTransaction(fn){const run=chain.then(()=>fn({get:async r=>snap(r.id),create:(r,v)=>{assert.equal(data.has(r.id),false);data.set(r.id,v);},set:(r,v)=>data.set(r.id,v)}));chain=run.catch(()=>{});return run;},data};
}
test("durable claim is atomic across duplicate and fresh turns, replays receipt, owner daily cap",async()=>{
  const db=firestoreFixture(),claim=createPartnerWebReservationV2(db,{pollMs:5,waitMs:100});
  const args={uid:"owner",chatId:"chat",turnId:"t1"};
  assert.equal(await claim(args),true);
  const duplicate=claim(args);await claim.finish(args,outcome("empty",["Reserved"]));
  assert.deepEqual(await duplicate,{replay:outcome("empty",["Reserved"])});
  assert.deepEqual(await claim(args),{replay:outcome("empty",["Reserved"])});
  for(let i=2;i<=DAILY_LIMIT;i++)assert.equal(await claim({...args,turnId:"t"+i}),true);
  assert.equal(await claim({...args,turnId:"over-limit"}),false);
});
function callableFixture({ownerUid="owner",enabled=true}={}){
  const search=createFixture({urls:[reserved]});
  const repo=createMemoryStylistSessionRepositoryV2();
  const calls=[];
  const owned=[{id:"item",name:"neutral",canonicalType:"t_shirt",category:"tops",bodySlots:["upper_body"],colors:["white"]}];
  const handler=createStylistChatV2Handler({db:{},logger:{},sessionRepository:repo,
    resolveOpenAISecret(){assert.fail("no direct provider outside mock");},
    wardrobeToolFactory:()=>({retrieve:async()=>owned,materialize:async ids=>owned.filter(i=>ids.includes(i.id))}),
    brainFactory:()=>({async brainTurn(){assert.fail("shopping intake must be deterministic and not invoke planner");}}),
    shoppingToolFactory:()=>({async search(){assert.fail("real affiliate path must not run");}}),
    locationResolver:{async resolve(){assert.fail("no location needed");}},weatherTool:{async getForecast(){assert.fail("no weather needed");}},
    partnerWebPilotEnabled:enabled,partnerWebPilotOwnerUid:ownerUid,partnerWebSearchFactory:()=>({async search(input){calls.push(input);return search.search.search(input);}})});
  let turn=0;
  const send=(message,patch={},uid="owner")=>handler({message,chatId:"chat",turnId:"turn-"+(++turn),shoppingEnabled:true,supportsPartnerWebResults:true,currentOutfitItemIds:["item"],currentSelectionReasons:{item:"owned"},...patch},{auth:{uid}});
  return {send,calls,search};
}
test("actual V2 callable requires direct request or consent then size, normal result preserves current outfit and no duplicate list for new UI",async()=>{
  const f=callableFixture();
  const initial=await f.send("Najdi mi mokasiny do 60 EUR iba Reserved");
  assert.equal(initial.action,"chat");assert.match(initial.reply,/ve\u013ekos\u0165/);assert.equal(f.calls.length,0);
  const response=await f.send("42");
  assert.equal(response.action,"shop");assert.equal(response.outfitChanged,false);assert.deepEqual(response.displayItemIds,[]);
  assert.deepEqual(response.resultingOutfitItemIds,["item"]);assert.equal(response.partnerWebResults.products[0].url,reserved);
  assert.doesNotMatch(response.reply,/https:/);assert.equal(f.calls.length,1);
  console.log("callable verified mocked query",JSON.stringify(f.calls[0].query));
});
test("actual V2 callable denial and old APK do not begin any paid search",async()=>{
  const f=callableFixture();
  await f.send("Najdi mi mokasiny do 60 EUR iba Reserved");const no=await f.send("Nie");
  assert.equal(f.calls.length,0);assert.match(no.reply,/ni\u010d neh\u013ead\u00e1m/);
  const old=callableFixture();const preview=await old.send("Chcem kupit mokasiny velkost 42",{supportsPartnerWebResults:false});
  assert.equal(old.calls.length,0);assert.match(preview.reply,/nepreh\u013eadal/);
  const other=callableFixture();const notOwner=await other.send("Chcem kupit mokasiny velkost 42",{},"other");
  assert.equal(other.calls.length,0);assert.match(notOwner.reply,/nepreh\u013eadal/);
  const off=callableFixture({enabled:false});await off.send("Chcem kupit mokasiny velkost 42");assert.equal(off.calls.length,0);
});
test("live-shaped hiking cards explain verified differences without repeating generic fit",()=>{
  const candidate={...productUrl(decathlon),citationTitle:title(decathlon)};
  const normal=productEvidence(candidate,html(decathlonGroup),{category:"hiking_shoes",criteria:[]},"men");
  assert.match(normal.reason,/nepremokavosť.*daždivé túry/u);
  const winter={...decathlonProduct,name:"Pánska zimná nepremokavá turistická obuv"};
  const cold=productEvidence(candidate,html(winter),{category:"hiking_shoes",criteria:[]},"men");
  assert.match(cold.reason,/chladné túry/u);
  assert.notEqual(normal.reason,cold.reason);
});
test("direct search referenced current outfit keeps only authorized owned palette",async()=>{
  const f=callableFixture();
  const initial=await f.send("Najdi mi mokasiny k tomuto outfitu v obchode Reserved");
  assert.equal(initial.action,"chat"); assert.equal(f.calls.length,0);
  const response=await f.send("42");
  assert.equal(response.action,"shop");
  assert.deepEqual(f.calls[0].query.referenceItemIds,["item"]);
  assert.deepEqual(f.calls[0].outfitItems.map(x=>x.id),["item"]);
  assert.deepEqual(response.resultingOutfitItemIds,["item"]);
});
