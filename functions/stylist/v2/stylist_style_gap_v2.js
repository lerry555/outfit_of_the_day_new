"use strict";
const {verifiedCanonicalAbsenceV2,verifiedCoreCoverageV2}=require('./stylist_core_coverage_v2');
const norm=v=>String(v||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const TYPES={
 loafers:['shoes','klasické mokasíny',/\b(?:mokasin\w*|loafers?)\b/u],
 dress_shoes:['shoes','spoločenské poltopánky',/\b(?:spolocensk\w* (?:pol)?topank\w*|formal\w* obuv|dress shoes|poltopank\w*)\b/u],
 blazer:['outerwear','jednoduché spoločenské sako',/\b(?:sak[oaue]|blejzer\w*|blazer\w*)\b/u],
 polo_shirt:['top','polo tričko',/\b(?:polo(?: trick\w*)?|poloshirt)\b/u],
 sweater:['top','pletený sveter',/\b(?:svetr\w*|sveter|sweater\w*|pullover\w*)\b/u],
 dress_shirt:['top','spoločenskú košeľu',/\b(?:spolocensk\w* kosel\w*|dress shirt)\b/u],
 chinos:['bottom','chino nohavice',/\b(?:chinos?|chino nohavic\w*)\b/u],
 dress_trousers:['bottom','spoločenské nohavice',/\b(?:spolocensk\w* nohavic\w*|dress trousers|dress pants)\b/u],
 cardigan:['top','pletený kardigán',/\b(?:kardigan\w*|cardigan\w*)\b/u],
 leather_jacket:['outerwear','koženú bundu',/\b(?:kozen\w* bund\w*|leather jacket)\b/u],
 denim_jacket:['outerwear','rifľovú bundu',/\b(?:riflov\w* bund\w*|denim jacket)\b/u],
 tailored_shorts:['bottom','elegantné šortky',/\b(?:elegantn\w* sortk\w*|tailored shorts)\b/u],
};
const ROLE={shoes:/\b(?:tenisk\w*|obuv\w*|(?:pol)?topank\w*|cizm\w*|mokasin\w*|footwear|shoe\w*)\b/u,outerwear:/\b(?:bund\w*|kabat\w*|sak[oaue]|blazer\w*|outerwear)\b/u,top:/\b(?:trick\w*|kosel\w*|mikin\w*|svetr\w*|sveter|polo|top|shirt\w*)\b/u,bottom:/\b(?:nohavic\w*|rifl\w*|sortk\w*|chinos?|pants|trousers)\b/u};
const COLORS={black:'čiernu',white:'bielu',red:'červenú',blue:'modrú',green:'zelenú',beige:'béžovú'};
const COLOR_ROLE={feet:['shoes','obuv'],upper_body:['top','vrchnú časť oblečenia'],lower_body:['bottom','spodnú časť oblečenia']};
function specificStyleDetailV2(key){
 if(typeof key!=='string')return null;
 const type=key.match(/^style_type:([a-z_]+)$/)?.[1];if(type&&Object.hasOwn(TYPES,type))return {label:TYPES[type][1],criteria:[`canonical_type:${type}`]};
 const color=key.match(/^style_color:(black|white|red|blue|green|beige):(feet|upper_body|lower_body)$/);if(color)return {label:`${COLORS[color[1]]} ${COLOR_ROLE[color[2]][1]}`,criteria:[`color:${color[1]}`]};
 return null;
}
function styleGapV2(result,state,wardrobe,request){
 if(!['generate_outfit','edit_outfit'].includes(result.action))return null;
 const original=norm([request?.latestUserInput,state.conversationMemory?.outfitBrief?.source==='user_request'?state.conversationMemory.outfitBrief.summary:'',state.conversationMemory?.occasionStyleV2?.input].join(' '));
 if(!/\b(?:styl\w*|estetik\w*|dress code|dresscode|formaln\w*|black tie|white tie|full black)\b/u.test(original)||/\b(?:bez nakupu|len zo satnika|iba zo satnika|nechcem (?:nic )?(?:kupovat|nakupovat)|nehladaj|nepozeraj)\b/u.test(original))return null;
 const outfit=result.resultingOutfit||{};const gaps=(outfit.missingWardrobeNeeds||[]).map(norm);const compromises=(outfit.compromises||[]).map(norm).filter(s=>!/^\s*(?:netreba|nechcem|nepotreb)/u.test(s));
 const explanation=norm(result.assistantText);
 const seen=new Set(result.display?.itemIds||[]);
 for(const [type,[need,label,pattern]] of Object.entries(TYPES)){
  if(!compromises.some(line=>ROLE[need].test(line)))continue;
  const named=gaps.some(line=>pattern.test(line));
  // The reviewed selection confirms a material compromise in this role. A
  // precise alternative in the final explanation can recover a missing label.
  const namedAlternative=pattern.test(explanation)&&/\b(?:leps\w*|vhodnejs\w*|presnejs\w*|idealn\w*|vystih\w*|chyba\w*|chybaj\w*)\b/u.test(explanation);
  if(!named&&!namedAlternative)continue;
  // Don't upsell an alternative already present in the complete wardrobe.
  if(!verifiedCanonicalAbsenceV2(wardrobe,type))continue;
  if(!wardrobe.some(item=>seen.has(item.id)&&ROLE[need].test(norm([item.name,item.category,item.canonicalType].join(' ')))))continue;
  return {need,detailKey:`style_type:${type}`};
 }
 return null;
}
function requiredColorGapV2(wardrobe,color,slot){
 if(!verifiedCoreCoverageV2(wardrobe)||!Object.hasOwn(COLORS,color?.key)||!Object.hasOwn(COLOR_ROLE,slot))return null;
 return {need:COLOR_ROLE[slot][0],detailKey:`style_color:${color.key}:${slot}`};
}
module.exports={styleGapV2,specificStyleDetailV2,requiredColorGapV2};
