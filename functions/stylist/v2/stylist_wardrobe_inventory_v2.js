"use strict";

const ontology = require("../../artifacts/wardrobe_ontology_v2.json").items;
const norm = value => String(value || "").normalize("NFD").replace(/\p{M}/gu,"").toLowerCase()
  .replace(/[^\p{L}\d]+/gu," ").trim().replace(/\s+/g," ");
const aliases = new Map([
  ["plavky", "plavky"], ["mikinu", "mikiny"], ["mikina", "mikiny"], ["bundy", "jackets only"],
  ["bundu", "jackets only"], ["tricka", "shirts only"], ["tricko", "shirts only"],
  ["koselu", "button shirts only"], ["kosela", "button shirts only"], ["kosele", "button shirts only"], ["sveter", "svetre"], ["svetre", "svetre"],
  ["cizmy", "cizmy"], ["tenisky", "tenisky"], ["topanky", "obuv"], ["obuv", "obuv"],
]);
const index = new Map([["jackets only",new Set(ontology.filter(i=>/bunda|prsiplast/.test(i.uiProjection?.subcategory||"")).map(i=>i.canonicalType))],["shirts only",new Set(ontology.filter(i=>/tricko/.test(i.uiProjection?.subcategory||"")).map(i=>i.canonicalType))],["button shirts only",new Set(ontology.filter(i=>/kosela/.test(i.uiProjection?.subcategory||"")).map(i=>i.canonicalType))]]);
for (const row of ontology) {
  const keys = [row.canonicalType,row.uiProjection?.category,row.uiProjection?.subcategory,row.uiProjection?.mainCategory,...(row.aliases || []),...(row.deprecatedAliases||[])];
  for (const raw of keys) {
    const key=norm(raw); if(!key) continue;
    if(!index.has(key))index.set(key,new Set());
    index.get(key).add(row.canonicalType);
  }
}
function wardrobeInventoryIntentV2(message) {
  const text=norm(message);
  if(!/\b(?:v (?:mojom )?satniku|zo (?:svojho )?satnika)\b/u.test(text))return null;
  if(!/^(?:a |tak |no )?(?:mam\b|ukaz(?: mi)?\b|najdi(?: mi)?\b|ake\b|ktore\b)/u.test(text))return null;
  // A read-only inventory question is not an edit, shopping request, or a request for advice.
  if(/\b(?:kup\w*|obchod\w*|zmen\w*|vymen\w*|vyber\w*|odporuc\w*|hod\w*|(?:obliek|obliec|oble[ck])\w*|outfit\w*|kombin\w*|pocasie|idem|pojdem)\b/u.test(text))return null;
  // Do not swallow compound requests or conditional instructions.
  if(/\b(?:a potom|a este|a ci|ale|alebo|ak|ked|ktore by|co by)\b/u.test(text))return null;
  const noun=text.replace(/\b(?:v (?:mojom )?satniku|zo (?:svojho )?satnika)\b/gu," ")
    .replace(/^(?:a |tak |no )?(?:mam|ukaz(?: mi)?|najdi(?: mi)?|ake|ktore)\s*/u,"")
    .replace(/\b(?:vlastne|aj|nejak[eyua]|nejakych|prosim|moje|svoje|vsetky|este|tam|mam)\b/gu," ")
    .trim().replace(/\s+/g," ");
  if(!noun||noun.split(" ").length>5||/\b(?:co|si|a|na|vhod\w*)\b/u.test(noun))return null;
  const types=index.get(norm(aliases.get(noun)||noun));
  return {noun, types:types ? [...types] : []};
}

function wardrobeInventoryDecisionV2(intent,items) {
  const types=new Set(intent.types);
  const known=types.size>0;
  const tokens=intent.noun.split(" ");
  const matched=items.filter(item=>{
    const type=String(item.canonicalType||"").toLowerCase();
    if(known&&types.has(type))return true;
    if(known&&type&&type!=="unknown")return false;
    const words=norm([item.name,item.category,item.subCategory,item.canonicalType,item.canonicalFamily].filter(Boolean).join(" ")).split(" ");
    return tokens.every(token=>words.includes(token));
  });
  const ids=[...new Set(matched.map(x=>x.id).filter(Boolean))].slice(0,12);
  return {action:ids.length?"show_items":"chat",
    assistantText:ids.length ? (matched.length>ids.length ? "V šatníku som našiel viac kúskov. Tu je prvých 12." : "Áno, v šatníku som našiel tieto kúsky.") :
      "V šatníku som pod týmto názvom nenašiel žiadny kúsok.",
    display:{kind:ids.length?"items":"none",itemIds:ids},preserveActiveOutfit:true,suppressAutomaticShopping:true};
}
module.exports={wardrobeInventoryIntentV2,wardrobeInventoryDecisionV2};
