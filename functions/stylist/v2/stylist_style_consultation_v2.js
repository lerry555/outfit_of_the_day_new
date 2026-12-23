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
function styleConsultationDecisionV2(result, items) {
  const owned = new Set(items.map(item => item.id));
  const ids = [...new Set(result?.display?.itemIds || [])].filter(id => owned.has(id)).slice(0,6);
  const text = String(result?.assistantText || "").trim();
  // Only surface proposed owned examples; never allow this preview to mutate an outfit or trigger shopping.
  const description = text && ids.length ? text.replace(/\s*Chce\u0161[^?]*\?\s*$/u, "").trim() :
    "V tomto \u0161t\u00fdle ti zatia\u013e neviem potvrdi\u0165 konkr\u00e9tne k\u00fasky. M\u00f4\u017eem v\u0161ak sk\u00fasi\u0165 zostavi\u0165 najbli\u017e\u0161iu kombin\u00e1ciu z toho, \u010do m\u00e1\u0161.";
  return {action:ids.length ? "show_items" : "chat", assistantText:`${description}\n\n${OFFER}`,display:{kind:ids.length?"items":"none",itemIds:ids},preserveActiveOutfit:true,suppressAutomaticShopping:true};
}
module.exports={personalStyleConsultationV2,styleConsultationReplyV2,styleConsultationDecisionV2};
