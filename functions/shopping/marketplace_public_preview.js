"use strict";
const {createHash}=require("node:crypto");
const {productUrl,verifiedImage,safeText}=require("../stylist/v2/stylist_partner_web_v2");
const {canonicalIdentifier,sizeKey}=require("./wishlist_web_v1_service");
const snapshot=require("./marketplace_public_snapshot.json");
const PAGE_SIZE=24;
const categories={t_shirt:"Tričká",dress_shirt:"Košele",hoodie:"Mikiny",jeans:"Rifle",trousers:"Nohavice",shorts:"Kraťasy",jacket:"Bundy",sneakers:"Tenisky",boots:"Čižmy",hiking_shoes:"Turistická obuv",loafers:"Mokasíny"};
const colors={white:"Biela",black:"Čierna",navy:"Tmavomodrá",grey:"Sivá",beige:"Béžová",blue:"Modrá",green:"Zelená",red:"Červená",brown:"Hnedá"};
const audiences={men:"Pánske",women:"Dámske",unisex:"Unisex"};
const fold=v=>String(v??"").normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().trim();
function verifiedRows(raw,now=Date.now()){
  if(raw?.schemaVersion!==1||raw.source!=="MANUALLY_VERIFIED_PUBLIC_PDP_PREVIEW"||!Array.isArray(raw.products))return [];
  const result=new Map();
  for(const entry of raw.products.slice(0,50)){
    const c=productUrl(entry.url);
    if(!c||canonicalIdentifier(c)!==entry.id||entry.store!==c.store.name||
       entry.storeId!==c.store.id||!Number.isInteger(entry.priceMinor)||entry.priceMinor<1||
       !Number.isSafeInteger(entry.checkedAt)||entry.checkedAt<=0||!categories[entry.category])continue;
    const image=verifiedImage(entry.imageUrl,c.store),name=safeText(entry.name);
    if(!image||!name)continue;
    const sizes=[];
    for(const s of Array.isArray(entry.sizeFacts)?entry.sizeFacts:[]){
      const key=sizeKey(s.size);
      if(!key)continue;
      sizes.push({size:key,state:now-entry.checkedAt>8*60*60*1000?"UNKNOWN":s.state==="met"?"AVAILABLE":s.state==="unmet"?"UNAVAILABLE":"UNKNOWN"});
    }
    result.set(entry.id,{id:entry.id,name,store:c.store.name,storeId:c.store.id,url:c.url,imageUrl:image,
      brand:safeText(entry.brand,80),category:entry.category,color:colors[entry.color]?entry.color:null,
      colorLabel:safeText(entry.colorLabel,70)||null,audience:audiences[entry.audience]?entry.audience:null,
      priceMinor:entry.priceMinor,currency:"EUR",sizes,checkedAt:entry.checkedAt,publicPreview:true,demo:false});
  }
  return [...result.values()];
}
function choices(map){return Object.entries(map).map(([id,label])=>({id,label}));}
const garmentSizes=["XS","S","M","L","XL","XXL","3XL"],shoeSizes=["36","37","38","39","40","41","42","43","44","45","46","47"];
const shoeTypes=new Set(["sneakers","boots","hiking_shoes","loafers"]);
function options(rows){
  const types=[...new Set(rows.map(r=>r.category))];
  const sizesByCategory={};
  for(const type of types){
    const fromSource=rows.filter(r=>r.category===type).flatMap(r=>r.sizes.map(s=>s.size));
    // These are search inputs only, not a claim that any shop has these sizes.
    sizesByCategory[type]=[...new Set([...(shoeTypes.has(type)?shoeSizes:garmentSizes),...fromSource])];
  }
  return {categories:choices(categories).filter(o=>types.includes(o.id)),
    colors:choices(colors),audiences:choices(audiences),
    stores:[...new Map(rows.map(r=>[r.storeId,{id:r.storeId,label:r.store}])).values()],
    sizes:[...new Set([...garmentSizes,...shoeSizes,...Object.values(sizesByCategory).flat()])],sizesByCategory};
}
function searchPublicPreview(query={},source=snapshot,now=Date.now()){
  if(!query||typeof query!=="object"||Array.isArray(query))throw Error("INVALID_FILTER");
  const rows=verifiedRows(source,now);
  const allow=(v,allowed)=>v==null||v===""?null:typeof v==="string"&&allowed.includes(v)?v:(()=>{throw Error("INVALID_FILTER");})();
  const q={category:allow(query.category,Object.keys(categories)),color:allow(query.color,Object.keys(colors)),
    audience:allow(query.audience,Object.keys(audiences)),store:allow(query.store,rows.map(r=>r.storeId)),
    sort:allow(query.sort,["recommended","price_asc","price_desc"])||"recommended",
    size:query.size==null||query.size===""?null:sizeKey(query.size),maxPriceMinor:query.maxPriceMinor??null,
    includeUnknown:query.includeUnknown===true,search:fold(query.search),offset:query.offset??0};
  if((query.size&&q.size===null)||q.search.length>100||!Number.isSafeInteger(q.offset)||q.offset<0||q.offset%PAGE_SIZE!==0||
    (q.maxPriceMinor!==null&&(!Number.isInteger(q.maxPriceMinor)||q.maxPriceMinor<1||q.maxPriceMinor>1_000_000)))throw Error("INVALID_FILTER");
  const cursor=createHash("sha256").update(JSON.stringify({...q,offset:0,version:rows.map(r=>[r.id,r.checkedAt,r.sizes])})).digest("hex").slice(0,20);
  if(q.offset&&query.cursor!==cursor)throw Error("CATALOG_CHANGED");
  const matched=rows.filter(r=>(!q.category||r.category===q.category)&&(!q.color||r.color===q.color)&&
    (!q.audience||r.audience===q.audience)&&(!q.store||r.storeId===q.store)&&
    (q.maxPriceMinor===null||r.priceMinor<=q.maxPriceMinor)&&
    (!q.search||q.search.split(/\s+/).every(t=>fold([r.name,r.brand,r.store,r.colorLabel,categories[r.category]].join(" ")).includes(t))));
  const getSizeState=r=>r.sizes.find(s=>s.size===q.size)?.state||"UNKNOWN";
  const sizeUnknownCount=q.size?matched.filter(r=>getSizeState(r)==="UNKNOWN").length:0;
  let out=matched.filter(r=>!q.size||getSizeState(r)==="AVAILABLE"||(q.includeUnknown&&getSizeState(r)==="UNKNOWN"));
  out.sort((a,b)=>{
    if(q.sort==="price_asc"&&a.priceMinor!==b.priceMinor)return a.priceMinor-b.priceMinor;
    if(q.sort==="price_desc"&&a.priceMinor!==b.priceMinor)return b.priceMinor-a.priceMinor;
    return a.name.localeCompare(b.name,"sk")||a.id.localeCompare(b.id);
  });
  return {publicPreview:true,demo:false,complete:false,total:out.length,items:out.slice(q.offset,q.offset+PAGE_SIZE),
    nextOffset:q.offset+PAGE_SIZE<out.length?q.offset+PAGE_SIZE:null,cursor,options:options(rows),
    sizeUnknownCount,checkedAt:rows.length?Math.min(...rows.map(r=>r.checkedAt)):null};
}
module.exports={verifiedRows,searchPublicPreview};
