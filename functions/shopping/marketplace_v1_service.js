"use strict";
const {createHash}=require("node:crypto");
const {AVAILABILITY,LIFECYCLE,effectivePublicPrice}=require("./catalog_contract");
const {createFixturePartnerAdapter}=require("./adapters/fixture_partner_adapter");
const {createMemoryCatalogRepository}=require("./catalog_repository");
const {syncFixtureSnapshot,SNAPSHOT_SCOPE}=require("./catalog_sync_service");
const {searchCatalog,catalogRevisionFor}=require("./catalog_search_service");
const CATEGORIES={t_shirt:"Tričká",dress_shirt:"Košele",hoodie:"Mikiny",jeans:"Rifle",trousers:"Nohavice",shorts:"Kraťasy",jacket:"Bundy",sneakers:"Tenisky",boots:"Čižmy"};
const COLORS={white:"Biela",black:"Čierna",navy:"Tmavomodrá",grey:"Sivá",beige:"Béžová",blue:"Modrá",green:"Zelená",red:"Červená"};
const AUDIENCES={men:"Pánske",women:"Dámske",unisex:"Unisex"};
const PAGE_SIZE=24,MAX_SAVED=50;
class MarketplaceError extends Error {constructor(code){super(code);this.code=code;}}
const fail=code=>{throw new MarketplaceError(code);};
const fold=v=>String(v??"").normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().trim();
const choice=(v,allowed)=>{if(v==null||v==="")return null;if(typeof v!=="string"||!allowed.includes(v))fail("INVALID_FILTER");return v;};
function normalizeQuery(raw,catalog){
  raw=raw??{};
  if(typeof raw!=="object"||Array.isArray(raw))fail("INVALID_FILTER");
  const category=choice(raw.category,Object.keys(CATEGORIES)),color=choice(raw.color,Object.keys(COLORS));
  const audience=choice(raw.audience,Object.keys(AUDIENCES)),store=choice(raw.store,catalog.partners.map(p=>p.partnerId));
  const size=raw.size==null||raw.size===""?null:typeof raw.size==="string"?raw.size.trim().toUpperCase():null;
  if(raw.size!=null&&raw.size!==""&&(!size||!/^([A-Z0-9.]{1,12})$/.test(size)))fail("INVALID_FILTER");
  const budget=raw.maxPriceMinor??null;
  if(budget!==null&&(!Number.isSafeInteger(budget)||budget<1||budget>1000000))fail("INVALID_FILTER");
  if(raw.search!=null&&(typeof raw.search!=="string"||raw.search.length>100))fail("INVALID_FILTER");
  const sort=choice(raw.sort,["recommended","price_asc","price_desc"])||"recommended";
  const offset=raw.offset??0;
  if(!Number.isSafeInteger(offset)||offset<0||offset>100000||offset%PAGE_SIZE!==0)fail("INVALID_PAGE");
  return {category,color,audience,store,size,budget,search:fold(raw.search),sort,offset};
}
function options(catalog){
  const pairs=o=>Object.entries(o).map(([id,label])=>({id,label}));
  const sorted=values=>[...new Set(values)].sort((a,b)=>{
    const order=["XS","S","M","L","XL","XXL"];
    if(order.includes(a)&&order.includes(b))return order.indexOf(a)-order.indexOf(b);
    return a.localeCompare(b,"sk",{numeric:true});
  });
  const sizesByCategory={};
  const types=new Map(catalog.products.map(p=>[p.productId,p.canonicalType]));
  const variantTypes=new Map(catalog.variants.map(v=>[v.variantId,types.get(v.productId)]));
  const offerTypes=new Map(catalog.offers.map(o=>[o.offerId,variantTypes.get(o.variantId)]));
  for(const s of catalog.sizes){
    const type=offerTypes.get(s.offerId);
    if(type)(sizesByCategory[type]??=[]).push(s.normalizedSizeKey);
  }
  for(const type of Object.keys(sizesByCategory))sizesByCategory[type]=sorted(sizesByCategory[type]);
  return {categories:pairs(CATEGORIES),colors:pairs(COLORS),audiences:pairs(AUDIENCES),
    stores:catalog.partners.map(p=>({id:p.partnerId,label:p.publicStoreName})),
    sizes:sorted(catalog.sizes.map(s=>s.normalizedSizeKey)),sizesByCategory};
}
function projectOffer({offer,product,variant,catalog,demo}){
  const price=effectivePublicPrice(offer);
  const partner=catalog.partners.find(p=>p.partnerId===offer.partnerId);
  const image=variant.publicImage||product.publicImage;
  return {id:offer.offerId,variantId:variant.variantId,productId:product.productId,
    name:product.normalizedModelIdentity,brand:product.brand,category:product.canonicalType,
    color:variant.colorProfile?.primary?.family||null,colorLabel:variant.exactColorName||null,
    audience:variant.detailAttributes?.audience||null,storeId:offer.partnerId,store:partner?.publicStoreName||offer.partnerId,
    priceMinor:price.price.amountMinor,currency:price.price.currency,couponCode:price.requiresPublicCoupon?price.couponCode:null,
    sizes:catalog.sizes.filter(s=>s.offerId===offer.offerId).map(s=>({size:s.normalizedSizeKey,state:s.availability})),
    // This pilot never exposes fake external links or treats demo data as inventory.
    url:demo?null:offer.url,imageUrl:demo?null:(image?.status==="AVAILABLE_VERIFIED_GARMENT_ONLY"?image.url:null),demo:demo===true};
}
function buildMarketplacePage({catalog,rawQuery={},demo=true}){
  const q=normalizeQuery(rawQuery,catalog);
  // All constraints on the same listing: a cheap sold-out offer must not
  // satisfy the budget of a different in-stock offer for the same variant.
  const allowedOffers=catalog.offers.filter(o=>{
    if(o.lifecycleState!==LIFECYCLE.ACTIVE||o.freshness?.stale!==false||o.overallAvailability!==AVAILABILITY.AVAILABLE)return false;
    if(q.store&&o.partnerId!==q.store)return false;
    const price=effectivePublicPrice(o).price;
    if(price.currency!=="EUR"||(q.budget!==null&&price.amountMinor>q.budget))return false;
    if(q.size&&!catalog.sizes.some(s=>s.offerId===o.offerId&&s.normalizedSizeKey===q.size&&s.availability===AVAILABILITY.AVAILABLE))return false;
    return true;
  });
  const ids=new Set(allowedOffers.map(o=>o.offerId));
  const scoped={...catalog,offers:allowedOffers,sizes:catalog.sizes.filter(s=>ids.has(s.offerId))};
  const constraints=[];
  if(q.category)constraints.push({field:"canonicalType",operator:"equals",strength:"hard",value:q.category});
  if(q.color)constraints.push({field:"color",operator:"equals",strength:"hard",value:q.color});
  if(q.audience)constraints.push({field:"detail",operator:"equals",strength:"hard",value:{key:"audience",value:q.audience}});
  const revision=catalogRevisionFor(catalog);
  const cursor=createHash("sha256").update(JSON.stringify({...q,offset:0,revision})).digest("hex").slice(0,20);
  if(q.offset&&rawQuery.cursor!==cursor)fail("CATALOG_CHANGED");
  const result=searchCatalog({catalog:scoped,query:{queryId:"market",sessionId:"market",constraints,selectedSizeKeys:q.size?[q.size]:[],preferredSizeKey:q.size,availableNow:!!q.size},catalogRevision:revision});
  const matching=new Set(result.candidates.map(c=>c.variantId));
  const variants=new Map(catalog.variants.map(v=>[v.variantId,v])),products=new Map(catalog.products.map(p=>[p.productId,p]));
  let entries=allowedOffers.filter(o=>matching.has(o.variantId)).map(offer=>{
    const variant=variants.get(offer.variantId),product=products.get(variant.productId);
    return projectOffer({offer,product,variant,catalog:scoped,demo});
  }).filter(item=>!q.search||q.search.split(/\s+/).every(token=>fold([item.name,item.brand,item.colorLabel,item.store,CATEGORIES[item.category]].join(" ")).includes(token)));
  // Materialize each distinct offer and sort deterministically for paging.
  entries=[...new Map(entries.map(v=>[v.id,v])).values()];
  entries.sort((a,b)=>{
    if(q.sort==="price_asc"&&a.priceMinor!==b.priceMinor)return a.priceMinor-b.priceMinor;
    if(q.sort==="price_desc"&&a.priceMinor!==b.priceMinor)return b.priceMinor-a.priceMinor;
    return a.name.localeCompare(b.name,"sk")||a.store.localeCompare(b.store,"sk")||a.id.localeCompare(b.id);
  });
  const complete=result.completeness==="COMPLETE"&&catalog.complete!==false;
  return {demo,complete,total:complete?entries.length:null,shown:entries.length,items:entries.slice(q.offset,q.offset+PAGE_SIZE),
    nextOffset:q.offset+PAGE_SIZE<entries.length?q.offset+PAGE_SIZE:null,cursor,options:options(catalog)};
}
const FORMS=[
  ["t_shirt","top","Basic tričko",1290,["white","black","navy","beige","green"]],
  ["t_shirt","top","Tričko z jemnej bavlny",1990,["white","black","grey","red"]],
  ["dress_shirt","top","Oxford košeľa",2990,["white","blue","beige"]],
  ["hoodie","top","Mikina s kapucňou",3490,["grey","navy","black"]],
  ["jeans","bottom","Rifle straight",3990,["blue","black"]],
  ["trousers","bottom","Chino nohavice",3590,["beige","navy","grey"]],
  ["shorts","bottom","Bavlnené kraťasy",2290,["beige","navy"]],
  ["jacket","top","Ľahká bunda",5990,["black","green","beige"]],
  ["sneakers","shoe","Tenisky Classic",4490,["white","black","grey"]],
  ["boots","shoe","Členková obuv",6990,["black","beige"]],
];
let fixturePromise;
async function fixtureCatalog(){
  if(!fixturePromise)fixturePromise=(async()=>{
    const repository=createMemoryCatalogRepository();
    const stores=[["atelier","Atelier Demo","Atelier"],["urban","Urban Demo","Urban"],["everyday","Everyday Demo","Everyday"]];
    for(let i=0;i<stores.length;i++){
      const [id,name,brand]=stores[i],domain=id+".example";
      const adapter=createFixturePartnerAdapter({partnerId:id,publicStoreName:name,allowedDomains:[domain]});
      const records=[];
      for(let f=0;f<FORMS.length;f++){
        const [type,family,label,base,colors]=FORMS[f];
        for(let c=0;c<colors.length;c++){
          const color=colors[c],audience=(f+c+i)%4===0?"women":(f+c+i)%5===0?"unisex":"men";
          const sku=id+"-"+f+"-"+color;
          const sizeKeys=family==="shoe"?["37","38","39","40","41","42","43","44","45","46"]:["XS","S","M","L","XL","XXL"];
          records.push({fixtureProductRef:id+"-"+f+"-"+audience,fixtureVariantRef:sku,fixtureListingRef:sku,
            fixtureBrand:brand,fixtureModelIdentity:label,fixtureCanonicalType:type,fixtureCanonicalFamily:family,
            fixtureColorName:COLORS[color],fixtureColorCode:color,fixtureColorProfile:{primary:{family:color}},
            fixtureRegularPrice:{currency:"EUR",amountMinor:base+i*300+(c%3)*100},
            fixtureOfferAvailability:AVAILABILITY.AVAILABLE,fixtureObservedAt:"2026-12-24T00:00:00.000Z",
            fixtureDetailAttributes:{audience},fixtureUrl:"https://"+domain+"/products/"+sku,
            fixtureSizes:sizeKeys.map((key,k)=>({normalizedSizeKey:key,partnerSizeLabel:key,sizeSystem:family==="shoe"?"EU":"INTL",
              availability:(k+c+f+i)%7===0?AVAILABILITY.UNKNOWN:(k+c+f+i)%4===0?AVAILABILITY.UNAVAILABLE:AVAILABILITY.AVAILABLE})),
          });
        }
      }
      await syncFixtureSnapshot({adapter,rawRecords:records,repository,snapshotScope:SNAPSHOT_SCOPE.FULL,runId:"market-demo-"+id,now:"2026-12-24T00:00:00.000Z"});
    }
    const data=repository.dump();return Object.fromEntries(["partners","products","variants","offers","sizes"].map(k=>[k,Object.values(data[k])]));
  })();
  return fixturePromise;
}
function createMarketplaceMemoryRepository(){
  const data=new Map();
  return {async list(uid){return [...(data.get(uid)||[])];},async mutate(uid,id,save){
    const value=new Set(data.get(uid)||[]);
    if(save&&!value.has(id)&&value.size>=MAX_SAVED)fail("LIMIT");
    if(save)value.add(id);else value.delete(id);
    data.set(uid,value);return [...value];
  }};
}
function createMarketplaceFirestoreRepository(db){
  const ref=uid=>db.collection("marketplaceDemoOwners").doc(uid);
  const ids=snap=>Array.isArray(snap.data()?.ids)?snap.data().ids.filter(id=>typeof id==="string").slice(0,MAX_SAVED):[];
  return {async list(uid){return ids(await ref(uid).get());},async mutate(uid,id,save){
    return db.runTransaction(async tx=>{
      const value=new Set(ids(await tx.get(ref(uid))));
      if(save&&!value.has(id)&&value.size>=MAX_SAVED)fail("LIMIT");
      if(save)value.add(id);else value.delete(id);
      tx.set(ref(uid),{ids:[...value]});
      return [...value];
    });
  }};
}
function createMarketplaceService({repository,ownerUid,pilotEnabled=false,catalogProvider=fixtureCatalog}){
  return {async dispatch(auth,request){
    const uid=auth?.uid;
    if(!uid)fail("UNAUTHENTICATED");
    if(!pilotEnabled||!ownerUid||uid!==ownerUid)fail("PILOT_DISABLED");
    const op=request?.operation;
    if(op==="PUBLIC_SEARCH"){
      const {searchPublicPreview}=require("./marketplace_public_preview");
      try {return searchPublicPreview(request.query);}
      catch(error){if(["INVALID_FILTER","CATALOG_CHANGED"].includes(error.message))fail(error.message);throw error;}
    }
    const catalog=await catalogProvider();
    if(op==="SEARCH")return {...buildMarketplacePage({catalog,rawQuery:request.query,demo:true}),savedIds:await repository.list(uid)};
    if(op==="SAVED"){
      const savedIds=await repository.list(uid),ids=new Set(savedIds);
      const products=new Map(catalog.products.map(p=>[p.productId,p])),variants=new Map(catalog.variants.map(v=>[v.variantId,v]));
      const items=catalog.offers.filter(o=>ids.has(o.offerId)).map(offer=>{
        const variant=variants.get(offer.variantId);
        return projectOffer({offer,variant,product:products.get(variant.productId),catalog,demo:true});
      });
      return {demo:true,items,savedIds};
    }
    if(op==="SAVE"||op==="REMOVE"){
      const id=request.id;
      if(typeof id!=="string"||!catalog.offers.some(o=>o.offerId===id))fail("INVALID_PRODUCT");
      return {demo:true,savedIds:await repository.mutate(uid,id,op==="SAVE")};
    }
    fail("INVALID_OPERATION");
  }};
}
module.exports={buildMarketplacePage,fixtureCatalog,createMarketplaceService,createMarketplaceMemoryRepository,createMarketplaceFirestoreRepository,MarketplaceError,PAGE_SIZE};
