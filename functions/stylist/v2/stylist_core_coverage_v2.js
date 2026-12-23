"use strict";
const {trustedStructuralDefinitionV2}=require("./wardrobe_integrity_projection_v2");
const CORE=["upper_body","lower_body","feet"];
const verified=new WeakMap();
const sorted=slots=>Array.isArray(slots)&&slots.length>0&&slots.every(slot=>typeof slot==="string"&&slot.length>0)&&new Set(slots).size===slots.length?[...slots].sort():null;
const same=(a,b)=>a&&b&&JSON.stringify(a)===JSON.stringify(b);
const fields=item=>({type:item.canonicalType,family:item.canonicalFamily,slots:sorted(item.bodySlots)});
const matches=(item,proof)=>{const actual=fields(item);return proof&&actual.type===proof.type&&actual.family===proof.family&&same(actual.slots,proof.slots);};
// Called solely by the complete, count-verified Firestore read, before any
// normalization/filtering. Unknown or contradictory data vetoes absence proof.
function recordCoreCoverageV2(items,rows) {
  if(!Array.isArray(items)||!Array.isArray(rows)||items.length!==rows.length)return;
  const index=new Map(),present=new Set();
  for(let i=0;i<rows.length;i++) {
    const raw=rows[i],item=items[i];
    const {trusted,conflict}=trustedStructuralDefinitionV2(raw?.canonicalType);
    if(!trusted||conflict||!item?.id||index.has(item.id)||raw.canonicalFamily!==trusted.canonicalFamily||
       !same(sorted(raw.bodySlots),sorted(trusted.defaultBodySlots)))return;
    if(["canonicalType","bodySlots","canonicalFamily"].some(key=>{
      const val=raw.fieldConfidence?.[key];return val!==undefined&&(!Number.isFinite(val)||val<0.8||val>1);
    }))return;
    const slot=sorted(raw.bodySlots);
    const category=[raw.category,raw.categoryKey,raw.mainGroup,raw.mainGroupKey].join(" ").normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]+/g," ");
    if(!slot.includes("feet")&&/\b(?:footwear|obuv|shoes|topanky|tenisky)\b/u.test(category)||
       slot.includes("feet")&&/\b(?:tops?|bottoms?|outerwear|apparel|accessories)\b/u.test(category))return;
    const proof={type:raw.canonicalType,family:raw.canonicalFamily,slots:slot};
    if(!matches(item,proof))return;
    index.set(item.id,proof);
    for(const k of CORE)if(slot.includes(k)||k!=="feet"&&slot.includes("full_body"))present.add(k);
  }
  verified.set(items,{index,present:[...present]});
}
function copyCoreCoverageV2(items,clone) {
  const proof=verified.get(items);
  if(proof)verified.set(clone,proof);
  return clone;
}
function verifiedCoreCoverageV2(items,{optionalFeet=false,candidates=null}={}) {
  const proof=verified.get(items);
  if(!proof||proof.index.size!==items.length||new Set(items.map(item=>item.id)).size!==items.length||
     items.some(item=>!matches(item,proof.index.get(item.id))))return null;
  if(candidates!==null&&(!Array.isArray(candidates)||new Set(candidates.map(item=>item.id)).size!==candidates.length||
     candidates.some(item=>!matches(item,proof.index.get(item.id)))))return null;
  const required=optionalFeet?CORE.slice(0,2):CORE;
  return {present:CORE.filter(slot=>proof.present.includes(slot)),missing:required.filter(slot=>!proof.present.includes(slot))};
}
const CORE_LABELS={upper_body:"vrchný diel",lower_body:"spodný diel",feet:"obuv"};
function coreGapLabelsV2(slots){return (slots||[]).map(slot=>CORE_LABELS[slot]).filter(Boolean);}
function verifiedCanonicalAbsenceV2(items,type){
  if(!trustedStructuralDefinitionV2(type)?.trusted||!verifiedCoreCoverageV2(items))return false;
  return !items.some(item=>item.canonicalType===type);
}
module.exports={verifiedCanonicalAbsenceV2,recordCoreCoverageV2,copyCoreCoverageV2,verifiedCoreCoverageV2,coreGapLabelsV2};
