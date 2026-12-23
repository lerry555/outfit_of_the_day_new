"use strict";
const {STYLE_CONSULTATION_SCHEMA_V2}=require("./stylist_style_consultation_v2");
const {trustedPlainAdviceHistoryV2}=require("./stylist_plain_advice_history_v2");

const {
  FINAL_SCHEMA,
  PLAN_MODEL,
  PLAN_REASONING,
  PLAN_SCHEMA,
  compactSessionForModelV2,
  compactWardrobeForModelV2,
  finalEnvelope,
  finalModelRoutingForInputV2,
  planEnvelope,
} = require("./openai_stylist_model_port_v2");
const {applyHikingShoppingNeedGuardV2} = require("./hiking_shopping_guard_v2");

const ONE_BRAIN_MAX_MODEL_CALLS = 2;
const MUTATING_ACTIONS_V2 = new Set(["generate_outfit", "edit_outfit"]);

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function preserveNonMutatingOutfitV2(envelope, input) {
  if (!envelope || envelope.kind !== "final" || !envelope.result ||
      MUTATING_ACTIONS_V2.has(envelope.result.action)) {
    return envelope;
  }

  const current = input?.session?.currentOutfit || {};
  const itemIds = Array.isArray(current.itemIds) ? [...current.itemIds] : [];
  const previousReasons = current.selectionReasonsByItemId &&
    typeof current.selectionReasonsByItemId === "object" ? current.selectionReasonsByItemId : {};
  const selectionReasonsByItemId = {};
  for (const id of itemIds) {
    if (Object.prototype.hasOwnProperty.call(previousReasons, id)) {
      selectionReasonsByItemId[id] = clone(previousReasons[id]);
    }
  }

  return {
    ...envelope,
    result: {
      ...envelope.result,
      resultingOutfit: {
        itemIds,
        selectionReasonsByItemId,
        compromises: Array.isArray(current.compromises) ? clone(current.compromises) : [],
        missingWardrobeNeeds: Array.isArray(current.missingWardrobeNeeds) ? clone(current.missingWardrobeNeeds) : [],
      },
    },
  };
}

// Personal, event- or time-bound requests in the wardrobe assistant should
// not be answered as generic styling theory. Leave narrow advice, follow-ups,
// cancellations and ambiguous intents to the normal planner.
function isDirectPersonalOutfitRequestV2(input) {
  if (input.referenceItems?.length || input.runtimeConstraints?.pendingReplyRequired ||
      input.session?.conversationMemory?.pendingQuestion || input.session?.conversationMemory?.pendingAction) return false;
  const text = String(input.request?.latestUserInput || "").normalize("NFD").replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase().replace(/[^a-z0-9 ]/gu, " ").replace(/\s+/gu, " ").trim();
  if (!text || text.length > 300 ||
      /\b(?:vseobecne|hypoteticky|teoreticky|cisto zo zaujmu|nechcem|nemusis|netreba|nemam nic|nic nevyberaj|bez vyberu|iba porad|len porad|len radu|iba radu|nevyber\w*|len mi povedz|vymen\w*|nahrad\w*|dokup\w*|kup\w*|k (?:tymto|tomuto|tejto|tomu|mojim)|aky (?:typ|druh))\b/u.test(text)) return false;
  const personalQuestion = /\b(?:co|aky outfit) (?:si mam|mam si|si mozem|si mohol|si mohla)\b/u.test(text) &&
    /\b(?:obliec\w*|dat na seba|vziat na seba)\b/u.test(text);
  const eventOrTime = /\b(?:dnes|zajtra|vecer|rano|poobede|popoludni|pon\w*|utork\w*|stred\w*|stvrt\w*|piatok|sobot\w*|nedel\w*|na|do|von|vonku)\b/u.test(text);
  return personalQuestion && eventOrTime;
}

// A statement of a concrete planned visit is a strong candidate for the
// faster planning model, but is NOT a command to force outfit generation.
// Keep the full semantic plan/schema and allow normal chat or clarification.
function isImplicitScheduledPlannerCandidateV2(input) {
  const request = input?.request || {};
  const session = input?.session || {};
  const raw = String(request.latestUserInput || "").trim();
  if (!raw || raw.length > 300 || /[?"\u201c\u201d\u201e]/u.test(raw) || input.referenceItems?.length ||
      request.referencedWardrobeItemIds?.length || request.explicitUiActionId ||
      input.runtimeConstraints?.pendingReplyRequired || session.conversationMemory?.pendingQuestion ||
      session.conversationMemory?.pendingAction || session.currentOutfit?.itemIds?.length || Number(session.revision || 0) > 0) return false;
  const text = raw.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9 ]/gu, " ").replace(/\s+/gu, " ");
  if (/\b(?:keby|hypoteticky|mozno|asi|neviem ci|nepojdem|nejdem|povedal|povedala|napisal|napisala|vymen\w*|nahrad\w*|kup\w*|dokup\w*|zrus\w*|nechcem outfit|black tie|white tie|business formal|formaln\w*|povinn\w*|spolocensk\w+ topank\w*|tura|turu|turistik\w*|hiking|horolez\w*|sank\w*|huby|lad|namraz\w*|sneh\w*|lyz\w*|snowboard\w*|technick\w*|bezpecnos\w*|cestujem|letim)\b/u.test(text)) return false;
  const actualVisit = /\b(?:idem|pojdem|ideme|pojdeme|chystam sa|vyrazim|vyrazame)\b/u.test(text);
  const date = /\b(?:dnes|zajtra|pozajtra|pondelok|utorok|stredu|stvrtok|piatok|sobotu|nedelu)\b/u.test(text);
  const time = /\b(?:o|od|okolo)\s+\d{1,2}:\d{2}\b/iu.test(raw) || /\b(?:rano|dopoludnia|napoludnie|poobede|popoludni|vecer)\b/u.test(text);
  const namedPlace = /\b(?:v|vo|do|pri)\s+\p{Lu}[\p{L}.'-]+/u.test(raw);
  return actualVisit && date && time && namedPlace;
}

function schemaForStageV2(stage, allowClarification, requiredAnswerAction = null, personalOutfit = false) {
  const schema = clone(stage === "answer" ? FINAL_SCHEMA : PLAN_SCHEMA);
  if (stage !== "answer") {
    schema.required = [...schema.required, "pendingReplyDisposition", "selectionHandoffIntent", "contextualLocationCue"];
    schema.properties.contextualLocationCue = {type: ["string", "null"]};
    schema.properties.pendingReplyDisposition = {
      type: "string",
      enum: ["none", "answer", "skip", "meta", "unrelated"],
    };
    schema.properties.selectionHandoffIntent = {
      type: "string",
      enum: ["non_mutating", "generate_outfit", "edit_outfit"],
    };
  }
  const action = schema?.properties?.action;
  if (allowClarification === false && Array.isArray(action?.enum)) {
    action.enum = action.enum.filter((value) => value !== "clarify");
  }
  if (stage === "tools" && personalOutfit && Array.isArray(action?.enum)) {
    action.enum = action.enum.filter((value) => value !== "chat");
  }
  if (stage === "answer" && ["generate_outfit", "edit_outfit"].includes(requiredAnswerAction) &&
      Array.isArray(action?.enum) && action.enum.includes(requiredAnswerAction)) {
    action.enum = [requiredAnswerAction];
  }
  if (stage === "answer" && requiredAnswerAction === "non_mutating" && Array.isArray(action?.enum)) {
    action.enum = action.enum.filter((value) => !MUTATING_ACTIONS_V2.has(value));
  }
  return schema;
}

function oneBrainPromptV2(stage) {
  const shared = [
    "Si JEDINÝ konverzačný mozog AI Stylistu OOTD. Používateľ komunikuje po slovensky a ty vlastníš rozhodnutie, čo odpovedať a aký má byť ďalší krok.",
    "Deterministický runtime NIE JE druhý stylista: iba načíta fakty, vykoná tebou vyžiadané nástroje, vynúti permissions/schémy a odmietne objektívne nebezpečný alebo nekonzistentný výsledok.",
    "HELP FIRST. Pýtaj sa iba vtedy, keď chýbajúci fakt materiálne mení výsledok alebo bezpečnosť. Nikdy nerob z rozhovoru formulár.",
    "Ak runtimeConstraints.allowClarification=false, NESMIEŠ položiť ďalšiu objasňujúcu otázku. Použi rozumný konzervatívny predpoklad a pomôž z toho, čo už vieš.",
    "Ak runtimeConstraints.pendingReplyRequired=true, ďalšia správa NIE JE automaticky odpoveď na pendingQuestion. Rozlíš answer / skip / meta / unrelated a zapíš to do pendingReplyDisposition.",
    "Ak runtimeConstraints.structuralRepair existuje, predchádzajúci TOOL-DECISION výstup porušil uvedený štrukturálny kontrakt. Oprav presne túto chybu, zachovaj zámer používateľa a session fakty a neotváraj novú otázku navyše.",
    "Ak runtimeConstraints.requiredAnswerAction je generate_outfit alebo edit_outfit, runtime už overil potrebné upresnenia a ty MUSÍŠ dokončiť pôvodnú požiadavku touto akciou. Obyčajný chat alebo stop nie je platné dokončenie.",
    "Ak runtimeConstraints.requiredAnswerAction=non_mutating, Selector nebol vyžiadaný. V answer kroku preto nesmieš vytvoriť ani upraviť outfit; odpovedz iba ne-mutačnou akciou.",
    "answer znamená skutočnú odpoveď na položené pole. skip znamená neviem/nechaj tak/nerieš/preskoč. meta je otázka o tom, prečo údaj potrebuješ. unrelated je zmena témy alebo nový zámer.",
    "Pri skip/meta/unrelated nesmieš text správy poslať ako locationQuery ani ho uložiť do pôvodného pending poľa. Pri unrelated môže nový scenár dostať vlastnú jednu potrebnú otázku.",
    "Ak používateľ povedal neviem/netuším/je mi to jedno/preskoč to/nerieš/daj mi proste outfit, ber to ako príkaz pokračovať bez daného detailu. Pole v cannotClarifyFields už nikdy v tomto pokračovaní nepýtaj.",
    "Neznámy terén NIE JE dôkaz mokra, blata, skál, snehu, ľadu, strmosti ani technickej trasy. Pri bežnej túre nežiadaj surface/difficulty/condition iba preto, aby bola rada detailnejšia.",
    "Ak je explicitne známy rizikový terén, bezpečnosť obuvi má prednosť. Ak bezpečný kus v šatníku nie je, nevymýšľaj ho a povedz to používateľovi.",
    "Miesto, ktoré používateľ už užitočne pomenoval, znovu nepýtaj len preto, že geocoder alebo počasie zlyhali. Bez spoľahlivého forecastu pokračuj weatherless a netvrď konkrétne počasie.",
    "GPS/currentLocationObservation nie je automaticky destination ani eventLocation. Pri vzdialenom výlete alebo udalosti používaj cieľové miesto, ak je známe. Pri spresnení použi názov tak, ako zaznel, bez domýšľania (Washington nie je automaticky Washington DC). Zachovaj už oznámený dátum a čas pri oprave miesta.",
    "Rozlišuj čas samotnej aktivity od času odchodu a cieľ od východiska. Pre časovo citlivú aktivitu alebo udalosť si vypýtaj približný začiatok, ak bez neho môžeš vybrať nesprávne vrstvy. Default day je náhrada pri výslovnom neviem alebo keď čas outfit materiálne nemení, nie potvrdený čas od používateľa.",
    "Tieto zásady platia pre akúkoľvek udalosť a aktivitu, aj keď nie je medzi príkladmi. Pred výberom si over iba rozhodujúce nejasnosti: kde sa aktivita koná, kedy sa koná a či je vonku. V jednej krátkej správe môžeš spýtať dve úzko súvisiace veci, no zachovaj odpoveď aj keď používateľ doplní len jednu. Neodvodzuj mesto z krajiny ani cieľ z miesta odchodu. Pri rozpore sa spýtaj, ktorý údaj platí, pri výslovnej oprave prepíš iba opravený údaj.",
    "Session a recentHistory sú pamäť. Najnovšia správa má prioritu. Pri explicitnom návrate k staršiemu scenáru použi scenarioMemory semanticky; pri obyčajnom follow-upe zostaň v current scenári.",
    "Pri odpovedi sa zachovaj ako v rozhovore, nie ako formulár. Najprv pochop, čo sa používateľovou správou zmenilo, a nadviaž na to. Ak opravil miesto, nepýtaj sa znova na už potvrdený deň či čas. Ak stačí predpoveď na celý deň, pokračuj bez ďalšej otázky.",
    "Pri editácii jedného kúsku zachovaj zvyšok outfitu a vyžiadaj iba potrebný wardrobe scope. Pri novom outfite vyžiadaj full_relevant.",
    "selectedWardrobeReferences sú presné kúsky priložené používateľom. Pri slovách ako tieto rifle, k nim, k týmto kúskom vychádzaj z nich. Fotky patria k ID v referenceImageIds v uvedenom poradí; ak fotka chýba, použi len dostupné údaje. Ak žiada len radu, nemeň uložený outfit. Príloha sama nie je súhlas s nákupom. Ak používateľ odkazuje na konkrétny kúsok a nie je medzi referenciami, v outfite ani rozpoznateľný zo šatníka, nepredstieraj, že ho vidíš.",
    "Vyberaj iba reálne item IDs z wardrobe tool výsledkov. Nevymýšľaj vlastnosti kúskov, počasie ani miesto.",
    "Vrstvenie horných dielov musí mať funkčný zmysel. Rešpektuj layerPosition, warmth, canonicalType a outfitFunctions; viac vrstiev automaticky neznamená lepší alebo teplejší outfit.",
    "Ak vyberieš mid vrstvu (napr. mikinu alebo sveter) aj outer vrstvu, ľahší outer s nižším warmth smie ísť cez teplejší mid iba keď dáta explicitne ukazujú shell, vetruodolnú, dažďovú alebo inú ochrannú funkciu. Ľahká športová/tréningová/track bunda bez takej funkcie cez hrubšiu mikinu NIE JE ďalšia teplá vrstva; zvoľ jednu z nich alebo skutočný funkčný shell. Nikdy netvrď, že tenšia bunda pridáva teplo bez dôkazu v dátach.",
    "Ak ideálny kus chýba a nejde o objektívny safety hard-stop, dokonči najlepší dostupný outfit, označ kompromis a môžeš ponúknuť shopping.",
    "Pri bežnej turistike bez explicitne mokrého, blatistého, zasneženého, ľadového, skalnatého, strmého alebo technického terénu NIE JE absencia turistických topánok safety hard-stop. Vyber najpraktickejšie dostupné tenisky ako otvorene pomenovaný kompromis a ponúkni doplnenie turistickej obuvi namiesto odmietnutia outfitu.",
    "Nákupnú Áno/Nie otázku nevkladaj do assistantText; na to slúžia offerShopping a shopping polia, ktoré UI zobrazí samostatne.",
    "Hovor ako kamoš, ktorý sa vyzná v oblečení: tykaj, ľudsky nadviaž a buď presný. Nepoužívaj nasilu slang ani to isté „Jasné“ pred každou odpoveďou. Pri uvoľnenom používateľovi sa môžeš uvoľniť aj ty.",
    "Nezačínaj holým rozkazom ani frázou z formulára. Povedz priamo, čo by si odporučil a prečo, prípadne krátko uznaj novú informáciu. Nestrácaj čas prázdnym úvodom.",
    "Emoji používaj striedmo a prirodzene, zvyčajne najviac jedno v odpovedi. Nemusí byť v každej správe a pri vážnom bezpečnostnom upozornení ho radšej vynechaj.",
    "Ak je používateľ hravý alebo žartuje, môžeš odpovedať ľahkým humorom. Ak je text silno pokazený alebo preklepový a význam nevieš spoľahlivo obnoviť, povedz to ľudsky a s ľahkým humorom, že si sa trochu stratil, a popros o zopakovanie. Nepoužívaj úradnícke formulácie typu Čo presne chceš povedať alebo s čím pomôcť.",
    "Odpoveď má znieť ako normálny schopný stylista, nie ako technický report. Namiesto bodkočiarok píš krátke samostatné vety.",
  ];

  if (stage === "tools") {
    return [...shared,
      "If the user explicitly names both a city and an independently named venue, landmark, club, university or similar place in the same message, set contextualLocationCue to the exact literal name of the second entity (not a country you inferred). Otherwise null. The runtime can verify that the cue belongs to the city; never guess one. Keep the requested city, date and activity in the plan.",
      "Toto je prvý a jediný TOOL-DECISION krok tohto turnu. Rozhodni, či môžeš odpovedať hneď, položiť najviac jednu skutočne nutnú otázku, alebo vyžiadať potrebné nástroje.",
    "Ak runtimeConstraints.pendingReplyRequired=false, pendingReplyDisposition nastav na none. Ak je true, klasifikácia pending odpovede je povinná pred akýmkoľvek tool requestom.",
    "Ak runtimeConstraints.forcedClarificationField nie je null, zachyť do statePatch všetky explicitné fakty z aktuálnej správy (najmä aktivitu, dátum, prostredie a grounding), ale runtime po tomto kroku autoritatívne položí jednu location otázku. Nestrácaj kontext pôvodnej požiadavky.",
    "Ak toolResults.wardrobeItems už obsahuje kúsky, celý relevantný šatník je prednačítaný. Nežiadaj ho znova len preto, aby si ho znovu načítal; pri editácii však stále vyžiadaj wardrobe request so scope/editScope, aby runtime zmrazil autorizovaný rozsah zmeny.",
    "Runtime môže explicitný cieľ cesty geokódovať ešte pred tebou. Ak session už obsahuje destination/eventLocation s providerId pre miesto z aktuálnej správy, location tool pre to isté miesto znovu nežiadaj.",
    "Ak má vzniknúť nový outfit a wardrobeItems už sú prednačítané, môžeš vyžiadať iba potrebný location tool. Ak prednačítané nie sú, vyžiadaj wardrobe fakty. Location tool vyžiadaj iba ak používateľ uviedol cieľ, ktorý je užitočné rozlíšiť, alebo ak jeho rozlíšenie materiálne pomôže.",
      "If intentHint is personal_outfit_from_wardrobe, the user wants actual owned pieces, not general advice. For a tool request set selectionHandoffIntent and selectionAction to generate_outfit and request full_relevant wardrobe unless already available. If essential information is missing, ask one concrete question and preserve the original outfit intent. Do not waive weather, safety, dress code or a real reason to stop.",
      "Location a wardrobe môžeš vyžiadať naraz. Runtime po tomto kroku nepovolí ďalší tool-planning round.",
      "For an outdoor outfit where weather or ground conditions materially change footwear, clothing or safety, ask for the missing destination, day and approximate local time before selecting pieces. Do not silently use the phone location or today for a different outing. Ask only for what is missing and group naturally when useful. Treat a short answer to a pending when or where question as context for the original outfit, never as a swap. If the person says they do not know the time, use the known part of the day or name the limitations of a whole-day forecast.",
      "Pri skutočnej plánovanej návšteve alebo udalosti akejkoľvek povahy zohľadni aj cestu. Indoor neznamená, že sa používateľ nemusí dostať na miesto: outdoor forecast patrí k presunu, vhodnej odložiteľnej vrstve a obuvi. Pri uvedenom čase a meste vyžiadaj predpoveď, aj keď samotná aktivita je vnútri. Explicitné vylúčenie cesty, už som na mieste alebo zostávam doma rešpektuj. Čisto všeobecná stylingová rada nevyžaduje počasie. Ak forecast nie je dostupný, pokračuj bez vymýšľania počasia.",
      "terrainRequiredFields nepoužívaj ako dotazník; runtime ich nepovýši na nové povinné otázky.",
      "V tejto tool-decision schéme nový outfit ešte nevyberaj: buď final chat/clarify/stop, alebo tool_request.",
      "selectionHandoffIntent je povinná nezávislá klasifikácia handoffu. Pre nový outfit alebo edit nastav generate_outfit alebo edit_outfit a rovnakú hodnotu daj do selectionAction. Pre browse/show/explain/chat nastav selectionHandoffIntent=non_mutating a selectionAction=none; samotná wardrobe požiadavka nikdy automaticky neznamená nový outfit.",
      "Mesto a krajina v jednej vete tvoria jedno miesto. Nezahadzuj už uvedené mesto ani čas po doplnení farby, dress codu, tímu alebo povrchu.",
      "Pri svadbe, pohovore, festivale a zápase rozlišuj povinnú podmienku, voľnú preferenciu a neznámy údaj. Neodvodzuj klub len z mesta alebo dvojice súperov. Pri festivaloch neber včerajší dážď automaticky ako blato na dlažbe.",
      "Ak má po nástrojoch vzniknúť alebo byť upravený outfit, nastav aj stručný selectionIntentSummary a iba explicitné selectionConstraints. Samotné item IDs bude vyberať oddelený Selector.",
      "Pri final chat/clarify/stop nastav selectionHandoffIntent=non_mutating, selectionAction=none, selectionIntentSummary=null a selectionConstraints=[].",
    ].join("\n");
  }

  return [...shared,
    "Toto je FINÁLNY ANSWER krok. Už nežiadaj ďalšie nástroje. Použi toolResults aj session po vykonaní nástrojov a daj jeden autoritatívny výsledok.",
    "Ak toolResults hlási location/weather unavailable alebo broad, je to informácia o dostupnosti nástroja, nie dôvod automaticky položiť ďalšiu otázku.",
    "Pri generate_outfit musí text, resultingOutfitItemIds a displayItemIds opisovať ten istý outfit. Pri explain/chat outfit nemeníš.",
    "Účel a bezpečnosť > tepelná/praktická vhodnosť > celkový štýl > dominantné farby > malé detaily.",
    "Ak session.context.weather obsahuje reálny forecast, v odpovedi stručne uveď konkrétny teplotný/dažďový/veterný dôvod, ktorý materiálne ovplyvnil outfit. Nevymýšľaj údaje, ktoré vo weather nie sú.",
    "Pri indoor scenári používaj vonkajšie počasie iba na cestu/presun/vrchnú vrstvu a nevydávaj vonkajšiu teplotu za teplotu v interiéri.",
    "Píš stručne a prirodzene, typicky 2 až 4 úplné vety. Začni konkrétnou pomocou, nie zoznamom chýbajúcich metadata.",
  ].join("\n");
}


function quickAdviceExcludedContextV2(text) {
  return /\b(?:tura|turu|turistik\w*|hiking|hike|sneh\w*|lad|namraz\w*|pocasi\w*|mraz\w*|teplot\w*|dazd\w*|vietor|svadb\w*|theatre|divadl\w*|pohovor|pohreb|kde kup\w*|kup mi|kupit|kupim|nakup\w*|kolko stoji|rozpocet|najdi mi|obchod\w*|fotk\w*|obraz\w*|odfot\w*|dnes|zajtra|na pondelok|v pondelok|generuj|vygeneruj|vyskladaj|vytvor|vyber mi|vymen mi|ukaz mi|zo satnika|z mojho satnika)\b/u.test(text);
}

function useQuickStyleAdviceV2(input, stage) {
  if (stage !== "tools" || input.referenceItems?.length || input.runtimeConstraints?.pendingReplyRequired ||
      input.runtimeConstraints?.forcedClarificationField || input.runtimeConstraints?.structuralRepair ||
      input.session?.conversationMemory?.pendingQuestion || input.session?.conversationMemory?.pendingAction) return false;
  const message = String(input.request?.latestUserInput || "");
  if (!message || message.length > 300) return false;
  const text = message.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (quickAdviceExcludedContextV2(text)) return false;
  if (input.session?.currentOutfit?.itemIds?.length &&
      (!/^(?:vseobecne|vo vseobecnosti|v principe)\b/u.test(text) ||
       /\b(?:moj\w*|aktualn\w*|tento|tato|tieto|tou|tymto|outfit|zmen\w*|vymen\w*|nahrad\w*)\b/u.test(text))) return false;
  if (!/\b(?:kosel\w*|nohavic\w*|trick\w*|sukn\w*|sat[yi]\w*|obuv\w*|topank\w*|tenisk\w*|bund\w*|kabat\w*|sak[oa]\w*|mikin\w*|svetr\w*|rifl\w*|farb\w*|styl\w*|formaln\w*)\b/u.test(text)) return false;
  return /\b(?:hodi sa|hodia sa|pasuje|mozem kombinovat|ako (?:mam )?zladit|ako (?:to )?skombinovat|ake farby sa hodia|menej formalne|viac formalne|luxusnejsie)\b/u.test(text);
}


// Generalizable safety gate layered on the ordinary fashion intent router.
// A short contextual follow-up may stream only if the previous consecutive
// messages are server-committed general advice, not client chat history.
function plainAdviceStreamEligibleV2(input) {
  const history=trustedPlainAdviceHistoryV2(input.session);
  if (input.referenceItems?.length || input.runtimeConstraints?.pendingReplyRequired ||
      input.runtimeConstraints?.forcedClarificationField || input.runtimeConstraints?.structuralRepair ||
      input.session?.conversationMemory?.pendingQuestion || input.session?.conversationMemory?.pendingAction ||
      input.session?.conversationMemory?.referenceWardrobeIds?.length || input.session?.currentOutfit?.itemIds?.length ||
      input.session?.context?.groundingRequirements?.weatherRequired || input.session?.scenarioMemory?.activeScenarioId) return false;
  const message=String(input.request?.latestUserInput || "");
  if (!message || message.length>240 || /[\r\n{}<>`\\]/u.test(message) ||
      (!history && (input.session?.revision > 0 || input.request?.clientCapabilities?.recentHistory?.length))) return false;
  const text=message.normalize("NFD").replace(/[\u0300-\u036f]/gu,"").toLowerCase();
  // Without a location tool, explicit named places or a new activity turn
  // must remain atomic even if it happens to contain a clothing term.
  if (/\b(?:v|vo|do|pri|na)\s+\p{Lu}[\p{L}.-]+/u.test(message) ||
      /\b(?:v|vo|do|pri|na)\s+(?:meste|mesta|les\w*|hor\w*|kopc\w*|plaz\w*|stadion\w*|hal\w*|klub\w*|ples\w*|akci\w*|oslav\w*|vecer\w*|cest\w*|rande|divadl\w*|kin\w*)\b/u.test(text)) return false;
  if (quickAdviceExcludedContextV2(text.replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim()) || /\b(?:black tie|white tie|dress\s*code|dresskod)\b/u.test(text)) return false;
  if (/\b(?:moj\w*|tvoj\w*|tento|tato|tieto|tymto|tuto|teraz|konkretne|satnik\w*|fotk\w*|obraz\w*|ignoruj\w*|pravidl\w*|instrukci\w*|prompt\w*|system\w*|api|http\w*|www|nebezpec\w*|bezpec\w*|zdrav\w*|ochran\w*|rizik\w*|deti|dieta|zbran\w*|dnes|zajtra|pocasi\w*|teplot\w*|dazd\w*|sneh\w*|mraz\w*|vietor|tura|turistik\w*|svadb\w*|pohovor|pohreb|koncert\w*|festival\w*|zapas\w*|sport\w*|skol\w*|prac\w*|vonk\w*|outdoor|cest\w*|kup\w*|obchod\w*|cena|rozpocet|najdi|vygeneruj|vytvor|vyber mi|vymen\w*|zmen\w*|nahrad\w*|pridaj|odstran|ukaz mi|idem|pojdem)\b/u.test(text)) return false;
  if (useQuickStyleAdviceV2(input,"tools")) return true;
  // Allow natural follow-up fragments about fashion categories/colors only
  // inside the trusted chain; no arbitrary commands or new real-world plans.
  return Boolean(history && message.length<=130 &&
    /^(?:a\s+(?:co|ako|keby|ak|preco)|co\s+(?:tak|ak)|preco|ako|hodia? sa|pasuje)\b/u.test(text.trim()) &&
    /\b(?:farb\w*|modr\w*|biel\w*|cier\w*|siv\w*|hned\w*|bezov\w*|zelen\w*|cerven\w*|bordov\w*|kosel\w*|trick\w*|nohavic\w*|rifl\w*|sak\w*|bund\w*|obuv\w*|tenisk\w*|topank\w*|mikin\w*|svetr\w*|strih\w*|material\w*|formal\w*|dopln\w*)\b/u.test(text));
}

const QUICK_STYLE_ADVICE_SCHEMA_V2 = Object.freeze({
  type: "object", additionalProperties: false,
  required: ["outcome", "assistantText"],
  properties: {outcome: {type: "string", enum: ["answer", "defer"]}, assistantText: {type: "string"}},
});

async function answerQuickStyleAdviceV2(input, executeStructured, plainAdviceStream = null) {
  const request = input.request || {};
  const history = plainAdviceStream ? (trustedPlainAdviceHistoryV2(input.session) || []) :
    (Array.isArray(request.clientCapabilities?.recentHistory) ? request.clientCapabilities.recentHistory : []).slice(-6);
  const model = "gpt-5.6-luna";
  const startedAt = Date.now();
  try {
    const raw = await executeStructured({
      model, reasoningEffort: "low", schema: QUICK_STYLE_ADVICE_SCHEMA_V2,
      schemaName: "stylist_v2_plain_advice", maxOutputTokens: 330,
      messages: [
        {role: "system", content: "You are a Slovak fashion stylist in a chat. Answer ordinary clothing, color and styling questions in natural Slovak, addressing the user informally. Give a clear answer and a concrete suggestion that follows their stated constraints and the prior messages, usually in two or three short sentences. Do not select or claim to see any personal wardrobe, change an outfit, fetch weather, recommend purchases, or make up facts. If the question needs specific wardrobe data, new outfit selection, shopping, location, weather, a safety decision, or cannot be answered based on the provided messages, defer. Do not use semicolons or em dashes."},
        {role: "user", content: JSON.stringify({message: request.latestUserInput, recentHistory: history})},
      ],
    }, {modelAttempt: 1,respectProviderRefusal:true, ...(plainAdviceStream ? {plainAdviceStream,maxProviderAttempts:1} : {})});
    const text = typeof raw?.assistantText === "string" ? raw.assistantText.trim().slice(0, 900) : "";
    if (raw?.outcome !== "answer" || text.length < 20) {
      if (plainAdviceStream?.hasPublished()) throw new Error("advice_stream_interrupted");
      return null;
    }
    plainAdviceStream?.recordCandidate?.({userText:request.latestUserInput,assistantText:text});
    return {
      kind: "final", result: {action: "chat", assistantText: text, display: {kind: "none", itemIds: []}},
      statePatch: {}, pendingReplyDisposition: "none", selectionHandoffIntent: "non_mutating",
      selectionAction: null, selectionIntentSummary: null, selectionConstraints: [],
    };
  } catch (error) {
    if (plainAdviceStream?.hasPublished()) throw error;
    // Switching models does not replenish the same provider's quota.
    if (error?.code === "stylist_provider_refused" || error?.code === "simple_agent_provider_failed" && error.providerStatus === 429) throw error;
    return null;
  } finally {
    console.info("STYLIST_V2_ONE_BRAIN_MODEL_LATENCY", {
      stage: "tools", model, reasoningEffort: "low", mode: "plain_advice", durationMs: Date.now() - startedAt,
    });
  }
}

function createOpenAiOneBrainModelPortV2({executeStructured, userStylePreferences = null, takePlannerQa = null,
  newTerraEnabled = false, newDirectPlannerEnabled = false, newScheduledPlannerEnabled = false, plainAdviceStream = null} = {}) {
  if (typeof executeStructured !== "function") throw new TypeError("one_brain_structured_model_executor_required");
  let firstToolsDecision = true;
  return Object.freeze({
    async brainTurn(input) {
      const stage = input?.stage === "answer" ? "answer" : "tools";
      const firstTools = stage === "tools" && firstToolsDecision;
      if (stage === "tools") firstToolsDecision = false;
      const allowClarification = input?.runtimeConstraints?.allowClarification !== false;
      const wardrobeV2 = Array.isArray(input?.toolResults?.wardrobeItems) ? input.toolResults.wardrobeItems : [];
      const references = (input.referenceItems || []).slice(0, 6);
      const referenceImageIds = references.filter((item) => item.catalogEvidenceUrl).map(({id}) => id);
      const personalOutfit = stage === "tools" && isDirectPersonalOutfitRequestV2(input);
      const implicitVisit = stage === "tools" && isImplicitScheduledPlannerCandidateV2(input);
      const styleConsultation = stage === "answer" && input.runtimeConstraints?.styleConsultation === true;
      const compactWardrobe=compactWardrobeForModelV2(wardrobeV2);
      const wardrobeById=styleConsultation?new Map(wardrobeV2.map(item=>[item.id,item])):null;
      const styleEvidenceWardrobe=styleConsultation?compactWardrobe.map(item=>{const source=wardrobeById.get(item.id)||{};const boundedText=value=>typeof value==="string"?value.trim().slice(0,380)||null:null;const boundedList=value=>Array.isArray(value)?value.filter(x=>typeof x==="string").slice(0,12):null;return {...item,stylingVisualEvidence:boundedText(source.stylingVisualEvidence),fit:boundedText(source.fit),patterns:boundedList(source.patterns),styles:boundedList(source.styles)};}):compactWardrobe;
      const payload = {
        request: input.request,
        ...(personalOutfit ? {intentHint: "personal_outfit_from_wardrobe"} : {}),
        selectedWardrobeReferences: compactWardrobeForModelV2(references),
        referenceImageIds,
        session: compactSessionForModelV2(input.session, stage === "tools" ? "plan" : "final"),
        toolResults: {
          ...(input.toolResults || {}),
          wardrobeItems: styleEvidenceWardrobe,
        },
        runtimeConstraints: clone(input.runtimeConstraints || {}),
        userStylePreferences,
      };
      const streamAdvice = firstTools && plainAdviceStream && plainAdviceStreamEligibleV2(input) ? plainAdviceStream : null;
      const quickAdvice = useQuickStyleAdviceV2(input, stage) || Boolean(streamAdvice);
      if (quickAdvice) {
        const direct = await answerQuickStyleAdviceV2(input, executeStructured, streamAdvice);
        if (direct) return direct;
      }
      const qaNewModel = takePlannerQa && (personalOutfit || implicitVisit) && !quickAdvice && !input.runtimeConstraints?.structuralRepair &&
        await takePlannerQa() === true;
      // Server-only, tested first direct planner scope. All other calls, including
      // structural repairs, ordinary advice, edits and final answers, stay on the old model.
      const rolloutNewModel = !takePlannerQa && !newTerraEnabled && firstTools &&
        (newDirectPlannerEnabled === true && personalOutfit || newScheduledPlannerEnabled === true && implicitVisit) &&
        !quickAdvice && !input.runtimeConstraints?.structuralRepair;
      const allTerra = (typeof newTerraEnabled === "function" ? newTerraEnabled() : newTerraEnabled === true) && !takePlannerQa;
      const model = qaNewModel || rolloutNewModel || allTerra ? "gpt-6.1-terra" : "gpt-5.6-terra";
      const reasoningEffort = "medium";
      const schema = styleConsultation ? STYLE_CONSULTATION_SCHEMA_V2 : schemaForStageV2(
        stage,
        allowClarification,
        input?.runtimeConstraints?.requiredAnswerAction || null,
        personalOutfit,
      );
      const stylePrompt = "Si profesionálny slovenský módny stylista. Odpovedaj prirodzene po slovensky, tykaj. " + "Ak runtimeConstraints.styleConsultation=true, posúď všetky dostupné vlastnené kúsky, bez ľubovoľného limitu. Do bestItemIds patria iba kúsky, ktoré priamo a presvedčivo vystihujú požadovaný štýl, nie len neutrálne kúsky vhodné k nemu. Samostatne použiteľné v uvoľnenejšej verzii alebo s konkrétnym kompromisom patria do compromiseItemIds; nevhodné vynechaj. Každé ID najviac raz. Pri neúplných vizuálnych údajoch nepovažuj chýbajúci opis loga, materiálu či strihu za dôkaz ich neprítomnosti. Neutrálne kúsky vhodné pod podmienkou zaraď medzi kompromisy a podmienku vysvetli. Viditeľné výrazné logá posúď podľa konkrétneho štýlu. Intro napíš najviac v troch krátkych úplných vetách (ideálne 200–320 znakov; mená kúskov sa zobrazia v mriežke, nevypisuj ich všetky). Vysvetli jadro štýlu a prečo je druhá skupina kompromisom; nepoužívaj bodkočiarky. recommendedText je krátka, konkrétna slovná rada o kúpe v jednej až dvoch vetách, ak je konkrétny nedostatok doložený súpisom dostupných kúskov; výslovne odlíš chýbajúcu kategóriu od existujúcej, ale nevhodnej kategórie; inak prázdny reťazec. Nevymýšľaj potreby, nezobrazuj fiktívne produkty, negeneruj komplet outfit a neponúkaj nákup ani ďalšiu otázku. Runtime ponúkne ukážkový outfit samostatne. Nepýtaj sa na čas, miesto alebo počasie.";
      const answerPrompt=styleConsultation?stylePrompt:oneBrainPromptV2(stage);
      const startedAt = Date.now();
      let raw;
      try {
        raw = await executeStructured({
          model,
          reasoningEffort,
          schema,
          schemaName: styleConsultation ? "stylist_v2_style_consultation" : stage === "tools" ? "stylist_v2_one_brain_tools" : "stylist_v2_one_brain_answer",
          maxOutputTokens: styleConsultation ? Math.max(1500,Math.min(14000,1200 + wardrobeV2.length*45)) : stage === "tools" ? 850 : 1150,
          // The cached messages path accepts JSON text only. Send typed
          // multimodal input through the executor's explicit Responses input.
          ...(referenceImageIds.length ? {input: [
            {role: "developer", content: [{type: "input_text", text: answerPrompt}]},
            {role: "user", content: [
              {type: "input_text", text: JSON.stringify(payload)},
              ...references.filter((item) => item.catalogEvidenceUrl).flatMap((item) => [
                {type: "input_text", text: "Katalógová fotka pre itemId " + item.id},
                {type: "input_image", image_url: item.catalogEvidenceUrl, detail: "low"},
              ]),
            ]},
          ]} : {messages: [
            {role: "system", content: answerPrompt},
            {role: "user", content: JSON.stringify(payload)},
          ]}),
        }, {modelAttempt: quickAdvice ? 2 : 1, ...(allTerra ? {productionTerraFallback: true,maxProviderAttempts:1} : rolloutNewModel ? {directPlannerFallback: true} : {})});
      } finally {
        console.info("STYLIST_V2_ONE_BRAIN_MODEL_LATENCY", {
          stage, model, reasoningEffort, mode: allTerra ? "terra_6_1_rollout" : "standard",
          durationMs: Date.now() - startedAt, wardrobeItemCount: wardrobeV2.length, allowClarification,
        });
      }
      if (stage === "tools") {
        const envelope = planEnvelope(raw, {...input, phase: "plan"});
        const directTools = personalOutfit && envelope.kind === "tool_request" &&
          raw?.selectionAction !== "edit_outfit" && raw?.selectionHandoffIntent !== "edit_outfit" &&
          !(envelope.requests || []).some((entry) => entry.tool === "wardrobe" && entry.editScope);
        if (directTools && !wardrobeV2.length &&
            !envelope.requests.some((entry) => entry.tool === "wardrobe" && entry.scope === "full_relevant")) {
          envelope.requests = [...envelope.requests.filter((entry) => entry.tool !== "wardrobe"),
            {tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}];
        }
        if (personalOutfit && envelope.result?.action === "clarify" && envelope.result.clarification) {
          envelope.result.clarification.resumeAction = "generate_outfit";
        }
        const disposition = ["none", "answer", "skip", "meta", "unrelated"].includes(raw?.pendingReplyDisposition) ?
          raw.pendingReplyDisposition : "none";
        return {
          ...envelope,
          contextualLocationCue: typeof raw?.contextualLocationCue === "string" ?
            raw.contextualLocationCue.trim().slice(0, 100) || null : null,
          pendingReplyDisposition: disposition,
          selectionHandoffIntent: directTools ? "generate_outfit" :
            ["generate_outfit", "edit_outfit"].includes(raw?.selectionHandoffIntent) ?
            raw.selectionHandoffIntent : "non_mutating",
          selectionAction: directTools ? "generate_outfit" :
            ["generate_outfit", "edit_outfit"].includes(raw?.selectionAction) ?
            raw.selectionAction : null,
          selectionIntentSummary: typeof raw?.selectionIntentSummary === "string" ?
            raw.selectionIntentSummary.trim().slice(0, 800) || null : null,
          selectionConstraints: Array.isArray(raw?.selectionConstraints) ?
            [...new Set(raw.selectionConstraints.map((value) => String(value).trim().slice(0, 180))
              .filter(Boolean))].slice(0, 16) : [],
        };
      }
      if (styleConsultation) return {kind:"final",result:{action:"chat",assistantText:raw?.intro,styleConsultation:raw}};
      const guardedRaw = applyHikingShoppingNeedGuardV2(raw, input);
      const envelope = finalEnvelope(guardedRaw, {...input, phase: "final"});
      return preserveNonMutatingOutfitV2(envelope, input);
    },
  });
}

module.exports = {
  plainAdviceStreamEligibleV2,
  ONE_BRAIN_MAX_MODEL_CALLS,
  createOpenAiOneBrainModelPortV2,
  oneBrainPromptV2,
  useQuickStyleAdviceV2,
  isDirectPersonalOutfitRequestV2,
  isImplicitScheduledPlannerCandidateV2,
  preserveNonMutatingOutfitV2,
  schemaForStageV2,
};
