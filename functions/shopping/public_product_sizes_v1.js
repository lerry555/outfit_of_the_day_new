"use strict";
// Read only literal public PDP data. No script execution, browser session,
// inventory endpoint, redirects or inference from a generic in-stock flag.
function parseReturnedJson(html){
  const marker=/window\[['"]getProductData['"]\]\s*=\s*function\s*\(\s*\)\s*\{\s*return\s*(\{)/g;
  const matches=[...html.matchAll(marker)];
  if(matches.length!==1)return null;
  const start=matches[0].index+matches[0][0].length-1;
  let depth=0,quoted=false,escaped=false;
  for(let i=start;i<Math.min(html.length,start+1_000_000);i++){
    const c=html[i];
    if(quoted){
      if(escaped){escaped=false;continue;}
      if(c==="\\"){escaped=true;continue;}
      if(c==='"')quoted=false;
      continue;
    }
    if(c==='"'){quoted=true;continue;}
    if(c==="{")depth++;
    if(c==="}"&&--depth===0){
      try{return JSON.parse(html.slice(start,i+1));}catch(_){return null;}
    }
  }
  return null;
}
function supplementalSizeFacts(candidate,html,normalizeSize){
  if(typeof html!=="string")return [];
  const path=new URL(candidate.url).pathname.replace(/\/$/,"");
  if(candidate.store.id==="reserved_sk"){
    const match=path.match(/([a-z0-9]{5}-[a-z0-9]{3})$/i);
    if(!match)return [];
    const variant=match[1].toUpperCase(),data=parseReturnedJson(html);
    if(typeof data?.sku!=="string"||data.sku.toUpperCase()!==variant||!Array.isArray(data.sizes))return [];
    return data.sizes.slice(0,100).flatMap(record=>{
      const size=normalizeSize(record?.sizeName);
      if(!size||typeof record.sku!=="string"||record.sku.toUpperCase()!==variant+"-"+size.toUpperCase())return [];
      const quantity=record.stockQuantity;
      let state="unknown";
      if(record.isInStock===true&&record.stock===true&&(quantity==null||Number.isFinite(quantity)&&quantity>0))state="met";
      if(record.isInStock===false&&record.stock===false&&(quantity==null||quantity===0))state="unmet";
      return [{size,state,priceMinor:null}];
    });
  }
  if(candidate.store.id==="decathlon_sk"){
    const variant=path.match(/\/\d+\/([a-z0-9]+)$/i)?.[1];
    if(!variant)return [];
    const groups=[...html.matchAll(/<fieldset\b[^>]*aria-labelledby="variant-selector-size"[^>]*>([\s\S]*?)<\/fieldset>/gi)];
    const sizes=new Set();
    for(const group of groups){
      for(const row of group[1].matchAll(/<input\b[^>]*>/gi)){
        const tag=row[0];
        if(!/\btype="radio"/i.test(tag))continue;
        if(tag.match(/\bname="([^"]+)"/i)?.[1]!==("variant-"+variant))continue;
        const label=tag.match(/\baria-label="Variant:\s*([^"]+)"/i)?.[1];
        const size=normalizeSize(label);
        if(size)sizes.add(size);
      }
    }
    // A rendered radio label proves the model offers that size, not actual
    // stock. The initial Decathlon selector is explicitly aria-busy.
    return [...sizes].slice(0,100).map(size=>({size,state:"unknown",priceMinor:null}));
  }
  return [];
}
function mergeSizeEvidence(primary,supplemental){
  const bySize=new Map();
  for(const s of [...primary,...supplemental]){
    if(!bySize.has(s.size))bySize.set(s.size,[]);
    bySize.get(s.size).push(s);
  }
  return [...bySize].map(([size,rows])=>{
    const known=[...new Set(rows.filter(r=>["met","unmet"].includes(r.state)).map(r=>r.state))];
    const prices=rows.map(r=>r.priceMinor).filter(v=>v!=null);
    return {size,state:known.length===1?known[0]:"unknown",
      priceMinor:prices.length&&prices.every(v=>v===prices[0])?prices[0]:null};
  }).slice(0,100);
}
module.exports={supplementalSizeFacts,mergeSizeEvidence,parseReturnedJson};
