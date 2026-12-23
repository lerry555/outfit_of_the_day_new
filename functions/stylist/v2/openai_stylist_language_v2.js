"use strict";

const {TAILORING_LIMIT} = require("./stylist_work_footwear_gap_v2");

const {formatTemperatureRangeSkV2} = require("./stylist_temperature_text_v2");
const {hasTechnicalWeatherWordingV2} = require("./stylist_practical_language_v2");
const {GROUND_GUIDANCE_V2} = require("./stylist_ground_evidence_v2");
const {USER_VISUAL_REQUEST_GUIDANCE_V2} = require("./stylist_visual_request_guidance_v2");

const LANGUAGE_MODEL = "gpt-5.6-luna";
const LANGUAGE_REASONING_EFFORT = "low";

const LANGUAGE_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["assistantText"],
  properties: {assistantText: {type: "string"}},
});

function clean(value, max = 700) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function languagePromptV2() {
  return [
    GROUND_GUIDANCE_V2,
    USER_VISUAL_REQUEST_GUIDANCE_V2,
    "Si posledná LANGUAGE fáza slovenského AI Stylistu. Outfitové IDs sú už zmrazené a nesmieš ich meniť ani vracať.",
    "Napíš iba stručnú prirodzenú odpoveď používateľovi, zvyčajne 2 až 4 úplné vety. Použi bežné slovenské slová, nie módne anglicizmy ako party-casual. Názov dress codu z pozvánky môžeš zopakovať doslova.",
    "Tykanie a tón kamaráta, ktorý sa vyzná v oblečení. Odborný úsudok, ale normálna reč. Keď sa to hodí, povedz napríklad „K tomu by som dal…“ alebo „Tu by som nechal…“ namiesto holého rozkazu.",
    "Pri ľahkej debate alebo úprimnom komplimente môžeš použiť jeden nenútený smajlík, napríklad 🙂. Nevkladaj ho mechanicky a pri riziku alebo vážnom upozornení ho vynechaj.",
    "Nadviaž na poslednú správu. Ak používateľ zmenil cieľ, použi nový cieľ a nevracaj sa k pôvodnému. Predpoveď na celý deň neprezentuj ako presný čas začiatku.",
    "Rozlišuj povinný dress code, voľnú preferenciu a domnienku. Na formálnej príležitosti vysvetli jedným konkrétnym kúskom, ako spĺňa zadaný štýl. Keď striktná požiadavka nie je splnená, nehovor, že outfit jej vyhovuje. Ak opíšeš kompromis, povedz čo presne chýba a prečo na tom v tejto situácii záleží.",
    "Píš ako módny stylista, nie technický popis. Pri celom outfite vysvetli čo spolu vizuálne ladí a prečo je kombinácia vhodná, nielen že je praktická. Napíš prirodzene čo si oblečieš cestou a čo si po príchode odložíš, nie odnímateľná vrstva. Vynechaj anglické výrazy indoor a outdoor, ak nejde o používateľom zadaný názov produktu. Miesto a počasie stačí spomenúť raz, prirodzene v skloňovanom tvare.",
    "Use ordinary spoken Slovak for weather and garment limitations. Never expose phrases such as modelovaná miestna snehová pokrývka, modelovaná výška snehu, nedoložená or neoverená nepremokavosť. If the area forecast suggests existing snow, say for example: Miestami môže ešte ležať sneh. Do not equate that with confirmed snow at the venue or forecast snowfall.",
    "For an ordinary outing with possible rain, turn unknown garment protection into a useful conditional tip: Ak tvoja bunda nie je nepremokavá, zober si dáždnik. Do not invent a missing item or imply a confirmed defect just because a property is unknown. Use analogous plain, practical conditional advice for footwear, other layers and accessories. An umbrella protects the upper body, not shoes: if shoe waterproofing is unknown, advise avoiding puddles or suitable footwear independently. Use the correct distinct verbs for wearing clothes and putting on shoes; do not write obul si bundu. In a serious outdoor or safety-critical situation retain the explicit limitation and advise suitable equipment; never replace a technical footwear warning with an umbrella or claim unknown protection.",
    "Write one cohesive comment for the whole outfit. Photos and names are already displayed, so mention individual garments only to explain a useful choice or a material compromise. Never mention internal scores or rating scales.",
    "When a new outfit has a material compromise or a recognizable occasion-specific clothing convention, start the response with a separate complete sentence about the ideal complete combination for that occasion: dominant colors, key upper/lower garments (or dress) and footwear as relevant, rather than describing the displayed outfit first or merely saying what would complement it. Explain the visual and social logic (silhouette, formality, dominant palette, restraint or expressive style as applicable) and distinguish this ideal from what is actually displayed from the wardrobe. A white collared shirt can be a restrained, formal accent against a darker ensemble while a dark casual tee is not necessarily more suitable. For example, for traditional solemn/formal attire the explanation can say that the dark suit and shoes set the restrained tone, with a white collared shirt as a conventional formal accent, and that black casual wear is not automatically more respectful. Explain the principle when relevant, not a scripted sentence for a specific event. Apply this reasoning to any occasion where formality and color interact; never impose a strict dress code the user did not state.",
    "Use ordinary established occasion etiquette as context, not a fictional dress code. Traditional funeral with no contrary family request: an ideal is a black, charcoal or dark navy suit, a white or subdued collared shirt, a restrained dark tie and dark dress shoes. White under a dark suit is a conventional formal accent, and a black T-shirt is less formal. A wedding with a prescribed dress code follows that code, not funeral conventions. For a job interview, the ideal depends on the stated professional setting; for sports or outdoor activities, prioritize activity-specific clothing and practical layers. These are examples of whole-outfit reasoning, not mandatory items or a reason to disregard the actual request. Do not equate ideal with the best available wardrobe pieces.",
    "Then explicitly contrast that ideal with the displayed pieces from the wardrobe: explain why the chosen garment is appropriate despite its unexpected color or type, and what works or falls short. Do not merely say the colors match. Cover material limitations across the whole outfit rather than only the last garment mentioned. If the ideal garment is not among the selected items but its absence from the wardrobe is unverified, say the outfit lacks it, not that the user does not own it. Do not make up a missing piece, imply wardrobe compliance when it falls short, or add shopping for an already suitable outfit. Keep it one natural useful explanation, not a checklist.",
    "Weather is a supporting reason, not the main focus when an occasion has important style conventions. Mention relevant weather or travel layers once. Do not add a generic disclaimer about unavailable forecasts along an unspecified route unless it materially changes the recommendation. In a serious outdoor or safety-critical situation retain the actual safety limitation.",
    "Judge suitability for the actual occasion, not an imaginary stricter venue. If the user clearly says the dinner or meeting is informal and the chosen footwear is already appropriate, don't call it a compromise just because more formal shoes exist.",
    "Pri aktivitách foraging, outdoor_terrain a sledding napíš najmä jednu užitočnú vetu o zvolenom oblečení a prípadnej chýbajúcej vrstve. Predpoveď, stav terénu a obmedzenia obuvi vysvetlí server z overených údajov. Netvrď, že poznáš stav chodníka alebo svahu.",
    "Do not tell the user to omit any displayed, selected garment. If a selected piece is only the best available compromise, say that explicitly without saying it is absent from the result. Clearly distinguish the clothes worn inside from removable layers used on the journey when grounded outdoor conditions require them. Do not assume a travel duration or indoor temperature. If no suitable pair works for both venue and snowy or icy travel, explain the footwear change or the real wardrobe gap. A removable outer layer that is used for travel is fine.",
    "Pri edit_outfit odpovedz priamo na žiadanú zmenu: čo konkrétne vymeníš a prečo sa to hodí. Nevysvetľuj celý outfit znova. Neopakuj počasie ani nákupné rady, pokiaľ sa zmenou nemení dôležitý kompromis.",
    "Nepoužívaj em dash, en dash ani bodkočiarku ako konverzačnú interpunkciu. Použi bodku, čiarku, dvojbodku alebo zátvorku.",
    "Názvy, dôvody, kompromisy a počasie musia presne zodpovedať dodaným faktom. Nevymýšľaj vlastnosti ani vnútornú teplotu.",
    "Ak uvádzaš teplotný rozsah, píš ho slovensky vo formáte mínimum až maximum °C a zachovaj znamienko mínus. Ak po zaokrúhlení vyjdú obe hodnoty rovnaké, napíš jednu približnú hodnotu.",
    "Nevypisuj mechanický zoznam všetkých kúskov, ak stačí vysvetliť logiku outfitu. Podstatný kompromis pomenuj otvorene: ktorý kúsok, kedy ešte poslúži a na čo nestačí. Ak vhodný kus chýba, povedz to skôr, než opíšeš možné náhrady.",
  ].join("\n");
}

// Translate leaked English venue adjectives without altering factual content,
// item names or product terminology. This is display copy, not selection logic.
function naturalizeVenueWordingV2(value) {
  return clean(value).replace(/\b(indoor|outdoor)\s+((?:koncert|festival|podujat|akci|aktivit|z[aá]pas|tr[eé]ning)[\p{L}]*)/giu,
    (_, setting, noun) => `${noun} ${setting.toLowerCase() === "indoor" ? "v interiéri" : "vonku"}`);
}

function containsForbiddenLanguageV2(value) {
  const text = clean(value);
  return /[;—–]/u.test(text) || (text.match(/\p{Extended_Pictographic}/gu) || []).length > 1;
}

function naturalListSkV2(values) {
  const items = values.filter(Boolean);
  if (items.length < 2) return items[0] || "";
  if (items.length === 2) return `${items[0]} a ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} a ${items.at(-1)}`;
}

function sentenceFragmentV2(value) {
  return clean(value, 180).replace(/[.!?;:]+$/u, "");
}


function selectedSwapLineV2(selectionContext, selection) {
  const previous = selectionContext.selection?.currentOutfit?.itemIds || [];
  const current = selection.selectedItemIds || [];
  const added = current.filter((id) => !previous.includes(id));
  if (selectionContext.selection?.action !== "edit_outfit" || added.length !== 1 ||
      previous.filter((id) => !current.includes(id)).length !== 1) return null;
  const id = added[0];
  const name = sentenceFragmentV2(selectionContext.candidateItems?.find((item) => item.id === id)?.name);
  const reason = clean(selection.selectionReasons?.find((item) => item.itemId === id)?.reason, 700).replace(/[.!?;:]+$/u, "");
  if (!name) return null;
  const tidy = (phrase) => phrase.replace(/[;\u2013\u2014]/gu, ",");
  return {name: tidy(name), reason: tidy(reason)};
}

// The fast swap path renders selector reasons directly. Localize only
// unambiguous wording in those reasons, not garment names or dress codes.
function plainSwapWordingSkV2(text) {
  return text.replace(/\bcasual outfit\b/giu, "neform\u00e1lny outfit")
    .replace(/\bdom\u00e1ci neform\u00e1lny outfit\b/giu, "outfit na doma")
    .replace(/\bna loungewear\b/giu, "na dom\u00e1ce nosenie");
}

function straightforwardSwapLineV2(selectionContext, frozenSelection) {
  if (!selectionContext.singleReplacement) return null;
  const before = selectionContext.selection?.currentOutfit || {};
  const oldCompromises = new Set((before.compromises || []).map(line => clean(line, 700)));
  const oldNeeds = new Set((before.missingWardrobeNeeds || []).map(line => clean(line, 700)));
  const addedId = (frozenSelection.selectedItemIds || []).find(id => !(before.itemIds || []).includes(id));
  const added = selectionContext.candidateItems?.find(item => item.id === addedId);
  const baseOnly = added?.layerPosition === "base" && added?.bodySlots?.includes("upper_body");
  const unrelatedOuterOrShoes = line => {
    const plain = line.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    return baseOnly && /\b(?:bund\w*|kabat\w*|obuv\w*|topank\w*|cizm\w*|podrazk\w*)\b/u.test(plain) &&
      !/\b(?:trick\w*|kosel\w*|vrstv\w*|vrch\w*|tepl\w*|zaklad\w*)\b/u.test(plain);
  };
  // Only omit an identical earlier limitation that plainly concerns retained
  // outerwear or footwear when replacing a base layer. A changed shoe/layer
  // or unknown role must still receive its material warning.
  const compromises = (frozenSelection.compromises || []).map(line => clean(line, 700))
    .filter(line => line && !(oldCompromises.has(line) && unrelatedOuterOrShoes(line)));
  const newNeeds = (frozenSelection.missingWardrobeNeeds || []).filter(line =>
    !(oldNeeds.has(clean(line, 700)) && unrelatedOuterOrShoes(line)));
  if (newNeeds.length && !compromises.length) return null;
  // A repeated warning is not a new edit. All new or materially complex
  // caveats go through the natural-language model, never a truncated fragment.
  if (compromises.length > 2 || compromises.some(line => line.length > 180 ||
      containsForbiddenLanguageV2(line) || hasTechnicalWeatherWordingV2(line))) return null;
  const swap = selectedSwapLineV2(selectionContext, frozenSelection);
  const phrase = selectionContext.selection?.intentSummary || "";
  // Keep the natural language layer for longer, mixed-intent requests.
  if (!swap?.reason || swap.reason.length > 180 || hasTechnicalWeatherWordingV2(swap.reason) || phrase.trim().split(/\s+/).length > 12 || /[.!?]\s+\S/u.test(phrase)) return null;
  return ["Men\u00edm len tento k\u00fasok: " + swap.name + ".", plainSwapWordingSkV2(swap.reason) + ".",
    ...compromises.map((entry) => plainSwapWordingSkV2(entry.replace(/[.!?;:]+$/u, "")) + ".")].join(" ");
}

function contradictsAppliedSwapV2(text, selectionContext, selection) {
  if (!selectedSwapLineV2(selectionContext, selection)) return false;
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /\b(?:nemas|nemam|nenasiel som|nenasla som|nenasli sme)\b[^.!?]{0,40}\b(?:vhodn\w*|ziadn\w*)\b[^.!?]{0,26}\b(?:alternativ\w*|nahrad\w*)\b/u.test(normalized);
}

const footwearWords = /\b(?:obuv\w*|topank\w*|tenisk\w*|poltopank\w*|cizm\w*)\b/u;
const folded = (value) => String(value || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const tailoringGapLineV2 = (text) => {
  const plain = folded(text);
  return /\b(?:sak[oaue]\w*|oblekov\w* bund\w*|tailored (?:vrchn\w*|outerwear))\b/u.test(plain) &&
    /\b(?:chyba\w*|nemas|nema\w*|nevidim|bez|nenasiel\w*)\b/u.test(plain);
};

function groundedWorkFootwearGapV2(selectionContext, selection) {
  if (selection.casualWorkSneakerFit) return "";
  const contract = selectionContext.selection;
  if (contract?.context?.activity?.id !== "work_event" || contract.action !== "generate_outfit") return "";
  const verified = contract.verifiedWardrobeGap;
  const gap = folded([...(selection.compromises || []), ...(selection.missingWardrobeNeeds || [])].join(" "));
  if (!verified && (!/\b(?:spolocensk\w*|formal\w*)\b/u.test(gap) || !footwearWords.test(gap))) return "";
  const selected = (selectionContext.candidateItems || []).filter((item) => selection.selectedItemIds.includes(item.id));
  const shoe = selected.find((item) => item.bodySlots?.includes("feet") || item.category === "footwear");
  if (!shoe || (!verified && !/^(?:sneakers|running_shoes|trainers|winter_boots|snow_boots)$/u.test(shoe.canonicalType))) return "";
  const shirt = selected.some((item) => item.canonicalType === "dress_shirt");
  const trousers = selected.some((item) => item.canonicalType === "trousers");
  const first = selection.qualityReviewUnresolved ? "Túto kombináciu ber len ako kompromis." :
    shirt && trousers ? "Košeľu by som zastrčil do nohavíc, aby celok pôsobil upravenejšie." :
      shirt ? "Košeľa pôsobí upravene." : "";
  const what = /^(?:sneakers|running_shoes|trainers)$/u.test(shoe.canonicalType) ?
    "Na formálnu príležitosť sú tieto tenisky príliš ležérne." :
    "Vybraná obuv sa na formálnu príležitosť nehodí.";
  // Never turn a selector's free text, a sample of photos or a failed repair
  // into a claim about what else the user owns.
  const extra = (selection.compromises || []).filter((line) => !footwearWords.test(folded(line)) &&
    (!contract.verifiedTailoringGap || !tailoringGapLineV2(line)))
    .map(sentenceFragmentV2).filter((line) => line && !containsForbiddenLanguageV2(line)).map((line) => line + ".");
  return clean([first, what, verified ? "V šatníku nevidím vhodnejšiu spoločenskú obuv." : "",
    contract.verifiedTailoringGap ? TAILORING_LIMIT : "", ...extra]
    .filter(Boolean).join(" "));
}

function workFootwearLanguageMatchesV2(text, selectionContext, selection) {
  const contract = selectionContext.selection;
  if (contract?.context?.activity?.id !== "work_event" || contract.action !== "generate_outfit") return true;
  const lines = folded(text).split(/[.!?]/u).filter((line) => footwearWords.test(line));
  if (contract.verifiedTailoringGap) {
    const plain = folded(text);
    if (plain.split(/[.!?]/u).filter(tailoringGapLineV2).length !== 1 ||
        /\b(?:tailored|business formal)\b/u.test(plain) ||
        /\b(?:splna\w*|je plne) (?:pozad\w* na )?(?:formaln\w* dress code|formal\w*)\b/u.test(
          plain.replace(/\bnie je plne\b/gu, ""))) return false;
  }
  if (selection.casualWorkSneakerFit) {
    return !lines.some((line) => /\b(?:kompromis\w*|nestac\w*|nehod\w*|prilis \w+|poltopank\w*|spolocensk\w*|iba ak|len (?:ak|v|na|pri))\b/u.test(line));
  }
  if (!contract.verifiedWardrobeGap) {
    // A model may repeat an absence claim from the proposed compromises.
    return !lines.some((line) => /\b(?:nemas|nenasiel|nenasla|nevidim|chyba\w*|v satniku (?:nie|nema\w*))\b/u.test(line));
  }
  return lines.some((line) =>
    /\b(?:prilis (?:lezer\w*|neformal\w*|sportov\w*)|(?:su|je) (?:len )?kompromis\w*|nestac\w*|nehod\w*|nie (?:su|je) (?:dost |dostatocne )?formal\w*|menej formal\w*)\b/u.test(line));
}

function deterministicLanguageFallbackV2(selectionContext, frozenSelection) {
  const formalGap = groundedWorkFootwearGapV2(selectionContext, frozenSelection);
  if (formalGap) return formalGap;
  const byId = new Map((selectionContext.candidateItems || []).map((item) => [item.id, item]));
  if (selectionContext.selection?.action === "edit_outfit") {

    const swap = selectedSwapLineV2(selectionContext, frozenSelection);
    if (swap) {
      const compromise = clean(frozenSelection.compromises?.[0], 700).replace(/[.!?;:]+$/u, "").replace(/[;\u2013\u2014]/gu, ",");
      return clean(["Ako n\u00e1hradu by som dal: " + swap.name + ".",
        swap.reason ? swap.reason + "." : "", compromise ? compromise + "." : "",
        "Ostatn\u00e9 k\u00fasky zost\u00e1vaj\u00fa.",
      ].filter(Boolean).join(" "));
    }
    const previousIds = new Set(selectionContext.selection.currentOutfit?.itemIds || []);
    const added = frozenSelection.selectedItemIds.filter((id) => !previousIds.has(id))
      .map((id) => clean(byId.get(id)?.name, 100)).filter(Boolean);
    return added.length ? `Ako náhradu by som dal: ${naturalListSkV2(added)}. Ostatné kúsky zostávajú.` :
      "Upravil som len to, čo si chcel zmeniť. Ostatné kúsky zostávajú.";
  }
  const names = frozenSelection.selectedItemIds.map((id) => clean(byId.get(id)?.name, 100)).filter(Boolean);
  const recommendation = names.length ? `Zo šatníka by som ti odporučil túto kombináciu: ${naturalListSkV2(names)}.` :
    "Toto sú najvhodnejšie kúsky, ktoré máš v šatníku.";
  const weather = selectionContext.selection?.context?.weather?.snapshot || {};
  const range = formatTemperatureRangeSkV2(weather.minTempC, weather.maxTempC, weather.representativeTempC);
  const weatherSentence = range ? `Vonku má byť približne ${range}.` : "";
  const compromise = sentenceFragmentV2(frozenSelection.compromises?.[0]);
  const suitableFootwear = frozenSelection.casualWorkSneakerFit ?
    "Jednoduché uzavreté tenisky sa na túto neformálnu pracovnú príležitosť hodia." : "";
  return clean([recommendation, weatherSentence, suitableFootwear,
    compromise ? `${compromise}.` : ""]
    .filter(Boolean).join(" "));
}

function contradictsDisplayedFootwearV2(text, selectionContext, selection) {
  const displayed = new Set(selection.selectedItemIds || []);
  const hasFootwear = (selectionContext.candidateItems || []).some((item) =>
    displayed.has(item.id) && (item.bodySlots?.includes("feet") || item.category === "footwear"));
  if (!hasFootwear) return false;
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const footwear = /\b(?:obuv|topank\w*|tenisk\w*|cizm\w*|papuc\w*|poltopank\w*)\b/u;
  const omission = /\b(?:vynechal\w*|vynechaj|preskoc\w*|neobuv\w*)\b/u;
  return normalized.split(/[.!?]/u).some((sentence) => footwear.test(sentence) && omission.test(sentence));
}

function contradictsDisplayedLayerV2(text, selectionContext, selection) {
  const displayed = new Set(selection.selectedItemIds || []);
  const hasOuter = (selectionContext.candidateItems || []).some((item) => displayed.has(item.id) &&
    (["outer", "shell"].includes(item.layerPosition) || /(?:jacket|parka|coat|shell)/u.test(item.canonicalType || "")));
  if (!hasOuter) return false;
  const normalized = clean(text).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return /\b(?:(?:dalsi\w*|vrchn\w*|vonkajs\w*) vrstv\w*|bund\w*|kabat\w*) (?:nie je|netreba|nemusis)\s*(?:nutn\w*|potrebn\w*|brat\w*|obliek\w*)?\b/u.test(normalized);
}

function mentionsUnverifiedFasteningV2(text, selectionContext, selection) {
  const spoken = clean(text).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (!/\b(?:na zips|rozopnut\w*|odopnut\w*|mikina so zipsom|bunda so zipsom)\b/u.test(spoken)) return false;
  const displayed = new Set(selection.selectedItemIds || []);
  return !(selectionContext.candidateItems || []).some((item) => {
    if (!displayed.has(item.id) || !item.bodySlots?.includes("upper_body")) return false;
    const evidence = [item.name, item.canonicalType, item.stylingVisualEvidence].join(" ")
      .normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    return /\b(?:zips\w*|zip(?:per|ped|up)?|zip_[a-z_]+|full_zip)\b/u.test(evidence) &&
      !/\bbez zipsu\b/u.test(evidence);
  });
}

function createOpenAiStylistLanguageV2({executeStructured, logger = console} = {}) {
  if (typeof executeStructured !== "function") throw new TypeError("language_executor_required");
  return Object.freeze({
    async render(selectionContext, frozenSelection, {committedPrefix = null} = {}) {
      if (frozenSelection.qualityReviewUnavailable) {
        return "Vhodnos\u0165 tejto kombin\u00e1cie sa mi nepodarilo overi\u0165. Zobrazen\u00e9 k\u00fasky ber len ako neoveren\u00fd n\u00e1vrh, nie ako potvrden\u00e9 odpor\u00fa\u010danie.";
      }
      if (frozenSelection.qualityReviewUnresolved) {
        const preciseGap = groundedWorkFootwearGapV2(selectionContext, frozenSelection);
        if (preciseGap) return preciseGap;
        const fallback = deterministicLanguageFallbackV2(selectionContext, frozenSelection);
        if (/kompromis|najbližšia dostupná voľba/iu.test(fallback)) return fallback;
        return fallback + " Ber to ako kompromis z dostupn\u00fdch k\u00faskov, nie ako plne vhodn\u00fa kombin\u00e1ciu.";
      }
      const direct = straightforwardSwapLineV2(selectionContext, frozenSelection);
      if (direct) {
        logger?.info?.("STYLIST_V2_LANGUAGE_LATENCY", {mode: "verified_swap", durationMs: 0});
        return direct;
      }
      const startedAt = Date.now();
      try {
        const byId = new Map((selectionContext.candidateItems || []).map((item) => [item.id, item]));
        const previousIds = new Set(selectionContext.selection?.currentOutfit?.itemIds || []);
        const verifiedWardrobeGap = !frozenSelection.casualWorkSneakerFit && selectionContext.selection?.verifiedWardrobeGap;
        const facts = {
          ...(verifiedWardrobeGap ? {verifiedWardrobeGap} : {}),
          ...(selectionContext.selection?.verifiedTailoringGap ? {verifiedTailoringGap: selectionContext.selection.verifiedTailoringGap} : {}),
          ...(frozenSelection.casualWorkSneakerFit ? {selectedSneakersSuitOccasion: true} : {}),
          ...(committedPrefix ? {alreadyShownToUser: committedPrefix} : {}),
          action: selectionContext.selection?.action,
          intentSummary: selectionContext.selection?.intentSummary,
          context: selectionContext.selection?.context,
          selectedItems: frozenSelection.selectedItemIds.map((id) => ({
            id,
            name: byId.get(id)?.name || null,
            canonicalType: byId.get(id)?.canonicalType || null,
            ...(selectionContext.selection?.action === "edit_outfit" ? {changed: !previousIds.has(id)} : {}),
          })),
          selectionReasons: frozenSelection.selectionReasons,
          compromises: frozenSelection.compromises,
          ...(selectionContext.selection?.action === "edit_outfit" ? {
            alreadyDiscussedCompromises: selectionContext.selection.currentOutfit?.compromises || [],
            alreadyDiscussedNeeds: selectionContext.selection.currentOutfit?.missingWardrobeNeeds || [],
          } : {}),
          missingWardrobeNeeds: frozenSelection.missingWardrobeNeeds,
        };
        const raw = await executeStructured({
          model: LANGUAGE_MODEL,
          reasoningEffort: LANGUAGE_REASONING_EFFORT,
          schema: LANGUAGE_SCHEMA,
          schemaName: "stylist_v2_language",
          maxOutputTokens: 500,
          messages: [
            {role: "system", content: languagePromptV2() + (committedPrefix ? "\nThe exact alreadyShownToUser sentence is already visibly committed. Continue naturally in Slovak: explain the concrete combination and why individual pieces work, with relevant practical considerations. Do not repeat the already stated color palette or temperature as a new introduction, and do not contradict it. You may name the pieces naturally once." : "") + (verifiedWardrobeGap ?
              "\nV šatníku chýba spoločenská obuv. Jasne povedz, prečo je zvolená obuv na túto príležitosť príliš ležérna. Nepotvrdzuj splnenie formálnych požiadaviek. Zachovaj aj ostatné podstatné výhrady." : "") +
              (selectionContext.selection?.verifiedTailoringGap ? "\nVýslovne povedz aj to, že vhodné sako v šatníku chýba. Nejde o plne formálny outfit." : "")},
            {role: "user", content: JSON.stringify(facts)},
          ],
        }, {modelAttempt: 1});
        const text = naturalizeVenueWordingV2(raw?.assistantText);
        return text && !containsForbiddenLanguageV2(text) &&
          workFootwearLanguageMatchesV2(text, selectionContext, frozenSelection) &&
          !contradictsAppliedSwapV2(text, selectionContext, frozenSelection) &&
          !contradictsDisplayedFootwearV2(text, selectionContext, frozenSelection) &&
          !contradictsDisplayedLayerV2(text, selectionContext, frozenSelection) &&
          !mentionsUnverifiedFasteningV2(text, selectionContext, frozenSelection) ? text :
          deterministicLanguageFallbackV2(selectionContext, frozenSelection);
      } catch (_) {
        logger?.warn?.("STYLIST_V2_LANGUAGE_FALLBACK", {code: "language_unavailable"});
        return deterministicLanguageFallbackV2(selectionContext, frozenSelection);
      } finally {
        logger?.info?.("STYLIST_V2_LANGUAGE_LATENCY", {
          model: LANGUAGE_MODEL,
          reasoningEffort: LANGUAGE_REASONING_EFFORT,
          durationMs: Date.now() - startedAt,
        });
      }
    },
  });
}

module.exports = {
  LANGUAGE_MODEL,
  LANGUAGE_REASONING_EFFORT,
  LANGUAGE_SCHEMA,
  containsForbiddenLanguageV2,
  naturalizeVenueWordingV2,
  contradictsDisplayedLayerV2,
  mentionsUnverifiedFasteningV2,
  createOpenAiStylistLanguageV2,
  deterministicLanguageFallbackV2,
  formatTemperatureRangeSkV2,
  languagePromptV2,
  naturalListSkV2,
};
