"use strict";
const normalized = text => String(text || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\d]+/gu," ").trim().replace(/\s+/g," ");
function personalStyleConsultationV2(message) {
  const text = normalized(message);
  if (!text || text.length > 420 || !/\b(?:styl\w*|estetik\w*|aesthetic)\b/u.test(text)) return null;
  // Personal feasibility/browsing, not a literal event, purchase or explicit full-outfit request.
  if (/\b(?:idem|pojdem|ideme|dnes|zajtra|pozajtra|pocasi\w*|pohreb\w*|svadb\w*|dress code|black tie|white tie|kup\w*|obchod\w*|vymen\w*|zmen\w*|ukaz mi outfit|zostav\w*|vyskladaj\w*|vygeneruj\w*|nechcem|bez satnika|len teoreticky|vseobecne)\b/u.test(text)) return null;
  const personal = /\b(?:moj\w*|satnik\w*|mam|by som|by som sa|viem|vedel|vedela|mohol|mohla|mozem|dokazem|chcel|chcela)\b/u.test(text);
  const applies = /\b(?:obliec\w*|obliek\w*|nosit|nosim|vyzer\w*|kus\w*|satnik\w*|oblecen\w*|hod\w*|sed\w*)\b/u.test(text);
  return personal && applies ? String(message).trim().slice(0,420) : null;
}
function styleConsultationReplyV2(message, memory, revision) {
  if (!memory || memory.offeredAtRevision !== revision || typeof memory.query !== "string") return null;
  const text = normalized(message);
  if (/^(?:ano|jasne|hej|urcite|kludne|prosim|mozes|dobre|ok|super|ano prosim|jasne prosim|ano ukaz|ano ukaz mi|ano chcem)$/u.test(text) || /^(?:(?:ano|tak|a|prosim) )*(?:ukaz\w*|zobraz\w*|posli\w*|zostav\w*|vyskladaj\w*|daj\w*) (?:mi )?(?:(?:ten|taky|cely|kompletny|ukazkovy|nejaky) )*(?:outfit|kombinaciu)(?: prosim)?$/u.test(text)) return "yes";
  if (/^(?:nie|nie dakujem|netreba|nemusis|nechaj tak|nie teraz)$/u.test(text)) return "no";
  return null;
}
const OFFER = "Chce\u0161, aby som ti z tvojho \u0161atn\u00edka zostavil uk\u00e1\u017ekov\u00fd outfit v tomto \u0161t\u00fdle?";
const MAX_STYLE_ITEMS = 200;
const STYLE_CONSULTATION_SCHEMA_V2 = {
  type: "object", additionalProperties: false,
  required: ["intro", "bestItemIds", "compromiseItemIds", "recommendedText"],
  properties: {
    intro: {type: "string"}, recommendedText: {type: "string"},
    bestItemIds: {type: "array", maxItems: MAX_STYLE_ITEMS, items: {type: "string"}},
    compromiseItemIds: {type: "array", maxItems: MAX_STYLE_ITEMS, items: {type: "string"}},
  },
};
function styleConsultationDecisionV2(result, items) {
  const owned = new Set(items.map(item => item.id).filter(id => typeof id === "string").slice(0,MAX_STYLE_ITEMS));
  const group=result?.styleConsultation;
  const ids = value => [...new Set(Array.isArray(value)?value:[])].filter(id => owned.has(id));
  const bestItemIds=ids(group?.bestItemIds ?? result?.display?.itemIds);
  const compromiseItemIds=ids(group?.compromiseItemIds).filter(id=>!bestItemIds.includes(id));
  const union=[...bestItemIds,...compromiseItemIds];
  const clean=value=>typeof value==="string"?value.trim().slice(0,1800):"";
  const fallback="V tomto štýle ti zatiaľ neviem potvrdiť konkrétne kúsky. Môžem však skúsiť zostaviť najbližšiu kombináciu z toho, čo máš.";
  let intro=clean(group?.intro ?? result?.assistantText).replace(/\s*Chceš[^?]*\?\s*$/u, "").trim();
  if(!intro || (!group && !union.length)) intro=fallback;
  if(items.length>=MAX_STYLE_ITEMS) intro += " Posúdil som najviac 200 dostupných kúskov; ďalšie nemusia byť zahrnuté.";
  const recommendedText=items.length>=MAX_STYLE_ITEMS?"":clean(group?.recommendedText);
  const styleConsultation={intro,bestItemIds,compromiseItemIds,recommendedText,offerPrompt:OFFER};
  const labels=[bestItemIds.length?`Najvhodnejšie kúsky (${bestItemIds.length}).`:"",compromiseItemIds.length?`Použiteľné s kompromisom (${compromiseItemIds.length}).`:""];
  const assistantText=[intro,...labels,recommendedText,OFFER].filter(Boolean).join("\n\n");
  return {action:union.length ? "show_items" : "chat", assistantText,styleConsultation,display:{kind:union.length?"items":"none",itemIds:union},preserveActiveOutfit:true,suppressAutomaticShopping:true};
}
module.exports={STYLE_CONSULTATION_SCHEMA_V2,MAX_STYLE_ITEMS,personalStyleConsultationV2,styleConsultationReplyV2,styleConsultationDecisionV2};
