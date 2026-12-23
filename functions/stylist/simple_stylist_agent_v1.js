"use strict";

const {randomUUID} = require("node:crypto");
const {openAiUsageV1} = require("../costs/ai_usage_v1");
const {buildCachedSimpleAgentInputV1} = require("./simple_stylist_prompt_cache_v1");
const {validateFootwearV1} = require("./simple_stylist_footwear_v1");

const SIMPLE_AGENT_MODEL = "gpt-5.6-sol";
const SIMPLE_AGENT_REASONING_EFFORT = "medium";
const SIMPLE_AGENT_CONTRACT_VERSION = 1;

function cleanText(value, max = 1200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function stringList(value, max = 24, itemMax = 120) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    const item = cleanText(raw, itemMax);
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

function safeMap(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function safeNumber(value, fallback = null) {
  if (value === null || value === undefined || typeof value === "boolean" ||
      (typeof value === "string" && !value.trim())) return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function primaryColorFamily(raw) {
  const colorProfile = safeMap(raw && raw.colorProfile);
  return cleanText(safeMap(colorProfile.primary).family, 60).toLowerCase();
}

function compactWardrobeItemV1(raw) {
  const item = safeMap(raw);
  if (cleanText(item.ontologyVersion, 40) !== "2.0.0") return null;
  const id = cleanText(item.id || item.itemId, 180);
  const canonicalType = cleanText(item.canonicalType, 100).toLowerCase();
  const canonicalFamily = cleanText(item.canonicalFamily, 100).toLowerCase();
  const bodySlots = stringList(item.bodySlots, 8, 80).map((value) => value.toLowerCase());
  const layerPosition = cleanText(item.layerPosition, 80).toLowerCase();
  const primaryColor = primaryColorFamily(item);
  if (!id || !canonicalType || !canonicalFamily || !bodySlots.length ||
      !layerPosition || !primaryColor) return null;

  const colorProfile = safeMap(item.colorProfile);
  const secondary = safeMap(colorProfile.secondary);
  const accents = Array.isArray(colorProfile.accents) ? colorProfile.accents : [];
  const knownAccents = accents.filter((color) => cleanText(safeMap(color).family, 60)).slice(0, 4);
  const proportion = (color) => {
    const value = safeMap(color).proportion;
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
  };
  return Object.freeze({
    id,
    name: cleanText(item.name || item.typePretty || item.type || canonicalType, 160),
    canonicalType,
    canonicalFamily,
    bodySlots: Object.freeze(bodySlots),
    layerPosition,
    primaryColor,
    secondaryColor: cleanText(secondary.family, 60).toLowerCase() || null,
    accentColors: Object.freeze(knownAccents
      .map((color) => cleanText(safeMap(color).family, 60).toLowerCase())
      .filter(Boolean)
      .slice(0, 4)),
    colorProportions: Object.freeze({
      primary: proportion(colorProfile.primary),
      secondary: proportion(secondary),
      accents: Object.freeze(knownAccents.map(proportion)),
    }),
    warmth: safeNumber(item.warmth, 0),
    formality: safeNumber(item.formality, 0),
    outfitFunctions: Object.freeze(stringList(item.outfitFunctions, 16, 80)
      .map((value) => value.toLowerCase())),
    styles: Object.freeze(stringList(item.styles, 12, 80)),
    occasionFit: Object.freeze(stringList(item.occasionFit, 12, 80)),
    seasons: Object.freeze(stringList(item.seasons, 8, 40)),
    accessoryGroup: cleanText(item.accessoryGroup, 80).toLowerCase() || null,
  });
}

function publicWardrobeItemV1(raw, compact) {
  const item = safeMap(raw);
  const imageUrl = cleanText(
    item.productImageUrl || item.cutoutImageUrl || item.cleanImageUrl || item.imageUrl,
    2000,
  );
  return Object.freeze({
    id: compact.id,
    name: compact.name,
    category: cleanText(item.category || item.categoryKey, 100),
    subCategory: cleanText(item.subCategory || item.subCategoryKey, 100),
    mainGroup: cleanText(item.mainGroup || item.mainGroupKey, 100),
    canonicalType: compact.canonicalType,
    canonicalFamily: compact.canonicalFamily,
    bodySlots: compact.bodySlots,
    layerPosition: compact.layerPosition,
    colorProfile: safeMap(item.colorProfile),
    colors: Array.isArray(item.colors) ? stringList(item.colors, 8, 60) :
      [compact.primaryColor],
    warmth: compact.warmth,
    formality: compact.formality,
    outfitFunctions: compact.outfitFunctions,
    occasionFit: compact.occasionFit,
    seasons: compact.seasons,
    productImageUrl: cleanText(item.productImageUrl, 2000),
    cutoutImageUrl: cleanText(item.cutoutImageUrl, 2000),
    cleanImageUrl: cleanText(item.cleanImageUrl, 2000),
    imageUrl,
  });
}

function normalizeHistoryV1(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];
  return rawHistory.slice(-10).map((item) => {
    const role = item && (item.role === "user" || item.role === "assistant") ?
      item.role : null;
    const content = cleanText(item && item.content, 2400);
    return role && content ? Object.freeze({role, content}) : null;
  }).filter(Boolean);
}

function normalizeRequestV1(input) {
  const data = safeMap(input);
  const message = cleanText(data.message, 3000);
  if (!message) throw new Error("simple_agent_message_required");

  const wardrobe = [];
  const rawById = new Map();
  const byId = new Map();
  for (const raw of Array.isArray(data.wardrobeItems) ? data.wardrobeItems : []) {
    const compact = compactWardrobeItemV1(raw);
    if (!compact || byId.has(compact.id)) continue;
    wardrobe.push(compact);
    rawById.set(compact.id, safeMap(raw));
    byId.set(compact.id, compact);
  }
  const currentOutfitItemIds = stringList(data.currentOutfitItemIds, 12, 180);
  const missingCurrent = currentOutfitItemIds.filter((id) => !byId.has(id));
  if (missingCurrent.length) {
    const error = new Error("simple_agent_current_outfit_not_owned");
    error.validationErrors = missingCurrent.map((id) => `current_item_not_owned:${id}`);
    throw error;
  }
  return Object.freeze({
    message,
    history: Object.freeze(normalizeHistoryV1(data.history)),
    currentOutfitItemIds: Object.freeze(currentOutfitItemIds),
    currentOutfit: Object.freeze(currentOutfitItemIds.map((id) => byId.get(id))),
    currentSelectionReasons: Object.freeze((Array.isArray(data.currentSelectionReasons) ?
      data.currentSelectionReasons : []).filter((entry) =>
      currentOutfitItemIds.includes(entry?.itemId) && cleanText(entry?.reason, 240))
      .map((entry) => Object.freeze({itemId: entry.itemId, reason: cleanText(entry.reason, 240)}))),
    wardrobe: Object.freeze(wardrobe),
    byId,
    rawById,
    weatherContext: safeMap(data.weatherContext),
    clientContext: safeMap(data.clientContext),
    eventContext: safeMap(data.eventContext),
    preferences: safeMap(data.preferences || data.userStylePreferences),
    shoppingEnabled: data.shoppingEnabled === true,
  });
}

const SIMPLE_AGENT_RESULT_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: [
    "stylistComment",
    "resultingOutfitItemIds",
    "displayItemIds",
    "outfitChanged",
    "outfitRequested",
    "weatherContextKey",
    "hardRequirementEvidence",
    "commentGroundingEvidence",
    "selectionReasons",
    "footwearAssessment",
    "quickReplyMode",
  ],
  properties: {
    quickReplyMode: {type: "string", enum: ["none", "yes_no"]},
    footwearAssessment: {
      type: "object", additionalProperties: false,
      required: ["use", "weatherWindow", "status", "message"],
      properties: {
        use: {type: "string", enum: ["everyday", "terrain", "sport", "formal", "other", "none"]},
        weatherWindow: {type: "string", enum: ["morning", "noon", "evening", "day", "unknown"]},
        status: {type: "string", enum: ["suitable", "conditional", "missing", "not_applicable"]},
        message: {type: "string", maxLength: 300},
      },
    },
    selectionReasons: {
      type: "array",
      maxItems: 12,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["itemId", "reason"],
        properties: {
          itemId: {type: "string", minLength: 1, maxLength: 180},
          reason: {type: "string", minLength: 1, maxLength: 240},
        },
      },
    },
    stylistComment: {type: "string", maxLength: 500},
    resultingOutfitItemIds: {
      type: "array",
      maxItems: 12,
      items: {type: "string", minLength: 1, maxLength: 180},
    },
    displayItemIds: {
      type: "array",
      maxItems: 12,
      items: {type: "string", minLength: 1, maxLength: 180},
    },
    outfitChanged: {type: "boolean"},
    outfitRequested: {type: "boolean"},
    weatherContextKey: {
      type: "string",
      enum: ["none", "current", "today", "tomorrow"],
    },
    hardRequirementEvidence: {
      type: "array",
      maxItems: 16,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["itemId", "field", "expectedValue"],
        properties: {
          itemId: {type: "string", minLength: 1, maxLength: 180},
          field: {
            type: "string",
            enum: [
              "included",
              "primaryColor",
              "canonicalType",
              "canonicalFamily",
              "bodySlot",
              "layerPosition",
            ],
          },
          expectedValue: {type: "string", minLength: 1, maxLength: 100},
        },
      },
    },
    commentGroundingEvidence: {
      type: "array",
      maxItems: 24,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["itemId", "outfitContext", "field", "expectedValue"],
        properties: {
          itemId: {type: "string", minLength: 1, maxLength: 180},
          outfitContext: {type: "string", enum: ["current", "result"]},
          field: {
            type: "string",
            enum: [
              "included",
              "name",
              "primaryColor",
              "secondaryColor",
              "accentColor",
              "canonicalType",
              "canonicalFamily",
            ],
          },
          expectedValue: {type: "string", minLength: 1, maxLength: 160},
        },
      },
    },
  },
});

function buildSystemPromptV1(request = {}) {
  return [
    "Si SIMPLE AGENT pre osobného stylistu. Si jediná autorita pre význam prirodzeného jazyka.",
    "Rozhoduješ priamo výsledný outfit z reálneho Wardrobe V2; nevraciaš intent, swap, directive ani edit plan.",
    "Vždy rešpektuj celú recent history. Pri follow-upe vychádzaj z exact current outfit.",
    "Ak používateľ žiada zmeniť iba jednu vec, zachovaj všetky ostatné current IDs.",
    "Ak žiada pridať kus, zachovaj current outfit a pridaj vhodné existujúce ID.",
    "Ak chce ukázať celý outfit, displayItemIds musia byť celý resultingOutfitItemIds.",
    "Pri explicitnej farbe používaj dominantnú primaryColor. Accent color nestačí.",
    "Každú explicitnú požiadavku na farbu, typ, rodinu, slot alebo konkrétne zahrnutie zapíš aj do hardRequirementEvidence a naviaž ju na vybrané itemId. Pre field=included nastav expectedValue na true; pre ostatné fields použi presnú hodnotu z wardrobe metadát. Bez explicitnej požiadavky vráť prázdne pole.",
    "Nikdy nevymýšľaj ID. Použi iba wardrobe[].id.",
    "Outfit má mať core top + bottom + shoes, alebo full_body + shoes; vrstvy a doplnky sú navyše. Ak pre daný účel nemáš vhodné topánky ani poctivo použiteľnú náhradu, nastav footwearAssessment.status=missing, vynechaj shoes a ukáž zvyšok outfitu. Nevkladaj nevhodný pár len kvôli kompletnosti.",
    "Zohľadni hard weather/safety, event a preferences. occasionFit je mäkké metadata, nie dôvod vyradiť inak platný kus.",
    "Poradie rozhodovania: účel a podmienky použitia, tepelná/praktická vhodnosť, celkový štýl a dominantná paleta, až potom drobné farebné prepojenia. Samotná existencia kúsku v šatníku ani zhodná farba z neho nerobí vhodnú voľbu.",
    "footwearAssessment sa týka rozhodnutia o OBUVI v tomto turne, nie povinnej rekapitulácie celého outfitu. Pri novom výbere obuvi urč use podľa významu požiadavky: terrain pre nerovný lesný terén, hubárčenie a turistiku; everyday pre mesto alebo výslovne ľahkú spevnenú prechádzku; sport/formal/other podľa účelu. weatherWindow je skutočný čas nosenia podľa celej konverzácie, nie najchladnejšia hodina na obhájenie topánok. Ak iba vysvetľuješ rifle, pridávaš mikinu, ukazuješ existujúci outfit alebo sa rozprávaš bez nového rozhodnutia o obuvi, použi none/not_applicable a prázdnu message. To neznamená, že predchádzajúce obmedzenie obuvi prestalo platiť.",
    "Zimná a výrazne zateplená obuv patrí do doloženého chladu, snehu alebo zimných podmienok. Nevytiahni ju na mierny či teplý deň ako náhradu za turistickú obuv, kvôli dažďu, lesu, farbe ani preto, že kalendár hovorí zima. Pri 16 °C ráno a 24 °C cez deň bez zimných podmienok uprednostni vhodné tenisky. Pri mraze alebo snehu môže byť zimná obuv naopak správna aj mimo zimných mesiacov. Ľahké Chelsea čižmy nie sú automaticky zimné; samy osebe však nie sú turistická obuv.",
    "V lese má prednosť doložená turistická obuv. Ak chýba, pre ľahký suchý terén môžeš navrhnúť dostupné tenisky ako podmienený kompromis, nie ako plnohodnotnú turistickú náhradu. Nastav status=conditional a vysvetli obmedzenie; pri mokrom/strmom náročnom teréne bez vhodnej obuvi radšej status=missing. Nevyhlasuj všetky tenisky za vhodné do lesa. Z typu/color/warmth nemožno vyvodiť priľnavosť podrážky, nepremokavosť ani bezpečnosť na ľade. Zimné podmienky oprávňujú zvažovať zimný pár, nie vymýšľať tieto vlastnosti.",
    "footwearAssessment.status=suitable znamená vhodný pár; conditional vyžaduje jeden pár s obmedzením; missing nulový počet topánok. Pri NOVOM výbere kompromisu alebo vzniku medzery daj do message stručné prirodzené obmedzenie a zahrň ho do stylistComment. Už oznámené upozornenie neopakuj pri otázke o inom kuse, počasí či pridaní vrstvy. Vráť sa k nemu pri otázke na obuv alebo novej podstatnej okolnosti, napríklad zmene suchého chodníka na strmý mokrý terén; vysvetli nový praktický dôsledok, nekopíruj starý odsek. Pri suitable/not_applicable je message prázdna. Zachovaj aj čiastočný outfit bez topánok pri vysvetlení alebo úprave iného kusa; medzeru nezakrývaj nevhodným párom.",
    "Technický kontrakt iba pre NOVÝ kompromis/medzeru: footwearAssessment.message musí byť DOSLOVNÝ súvislý úsek z tvojho stylistComment obsahujúci obmedzenie obuvi, najviac 300 znakov. Najprv napíš prirodzenú odpoveď a príslušný úsek skopíruj bez parafrázy, zmeny interpunkcie či slov. Nepripájaj ho druhýkrát a nekopíruj starú vetu z history. Pri footwear_limitation_not_in_comment oprav zhodu týchto dvoch polí; ak samotná odpoveď obmedzenie neobsahuje, najprv ho prirodzene vyjadri v nej. Toto pravidlo nevyžaduje upozornenie v nesúvisiacej ďalšej konzultácii.",
    "Pri slovnej otázke na už vybrané topánky ich bez žiadosti o zmenu nevyraď ani nevymieňaj. Ak nové podmienky prekračujú pôvodný kompromis, otvorene to povedz; zachovanie current IDs nie je tvrdením, že sú topánky vhodné do nových podmienok. Pri existing kompromisnom páre môže conditional vysvetliť, kde sa už použiť nehodí. status=missing znamená skutočnú neprítomnosť páru vo výsledku, nie príkaz automaticky ho odstrániť pri konzultácii.",
    "Pri skladaní outfitu aktívne zohľadni aj secondaryColor a accentColors: zopakovanie malej farby jedného kusa na inom kuse môže outfit zámerne prepojiť. Medzi inak rovnako vhodnými možnosťami uprednostni takéto doložené prepojenie, ak sedí k používateľovej požiadavke a celku. Je to stylingová výhoda, nie tvrdá podmienka; nenaruš kvôli nej počasie, účel, preferencie ani kusy, ktoré používateľ nežiadal meniť. Dominantná farba a farebný detail nie sú zameniteľné.",
    "colorProportions sú odhadnuté podiely 0–1; accents sú v rovnakom poradí ako accentColors. null znamená neznámy podiel, nie nulu. Drobné približne 1–5 % akcenty nesmú byť hlavným dôvodom výberu veľkej farebnej plochy mikiny ani rozhodnúť proti vhodnejšiemu kúsku. Čierna bodka na svetlomodrej mikine sama neobháji jej ladenie s čiernym outfitom. Posúď mikinu aj bez tej bodky: účel, celkovú svetlomodrú farbu, štýl a výrazné ostatné kusy. Výrazný červený detail môže zmysluplne prepojiť červené tenisky; drobný čierny detail na inak modrej mikine nemusíš vôbec spomínať. Pri neznámom podiele netvrď veľkosť ani vizuálnu výraznosť detailu.",
    "weatherContextKey urči podľa celej konverzácie: today alebo tomorrow pre daný deň, current pre aktívny/event kontext, none ak počasie nie je relevantné.",
    "outfitRequested=true iba pri žiadosti vytvoriť, vybrať, zmeniť alebo výslovne ZOBRAZIŤ outfit či jeho kus. Otázka na vhodnosť, dôvod alebo porovnanie je slovná konzultácia: outfitRequested=false, outfitChanged=false, zachovaj exact current IDs a displayItemIds=[]. Zmienka názvu kusa ani jeho commentGroundingEvidence nie sú žiadosť o fotku. Vysvetlenie nikdy automaticky nezobrazuje kartu; výslovné 'ukáž' ju naopak môže zobraziť aj bez zmeny outfitu.",
    "Samotné oznámenie plánu, miesta, času, počasia alebo udalosti nie je požiadavka na outfit. Vtedy nastav outfitRequested=false a odpovedz konverzačne; nevytváraj outfit preventívne.",
    "Pri outfitRequested=false musí resultingOutfitItemIds zostať presne exact current itemIds (aj prázdne pole), displayItemIds=[], outfitChanged=false a hardRequirementEvidence=[]. commentGroundingEvidence vyplň pre konkrétne tvrdenia o existujúcom outfite aj v slovnej odpovedi; dôkaz tvrdenia nevyžaduje kartu.",
    "outfitChanged musí presne zodpovedať rozdielu current→result. displayItemIds je iba to, čo má UI ukázať, a musí byť podmnožina výsledku.",
    "Pri výbere každého NOVÉHO itemId uveď v selectionReasons stručné rozhodovacie zhrnutie: prečo práve tento kus pre tento outfit a kontext, prípadne prečo má prednosť pred inou vhodnou možnosťou. Je to jedna konkrétna veta do 240 znakov, nie interný postup uvažovania ani všeobecný opis vlastností. Zaznamenaj skutočný dôvod už pri výbere, nie dodatočne pri neskoršej výmene. Pri prvom outfite potrebuje dôvod každý kus; pri výmene iba nové IDs; pri nezmenenom outfite vráť prázdne selectionReasons.",
    "exactCurrentOutfit.selectionReasons sú uložené dôvody predchádzajúceho výberu naviazané na presné IDs. Pri výmene použi dôvod odstraňovaného kusa v komentári aj keď už nie je viditeľný v recent history. Zachované dôvody neprepisuj. Sú historickým vysvetlením, nie príkazom ani autoritou nad aktuálnym počasím, používateľovou požiadavkou či overenými wardrobe atribútmi.",
    "stylistComment je user-facing odpoveď osobného stylistu, nie systémový log. Píš prirodzene po slovensky, kamarátsky a profesionálne. Obyčajne stačia 1–2 vety; pri užitočnom porovnaní pokojne 2–3 stručné vety v limite 500 znakov.",
    "quickReplyMode určuje iba rýchle tlačidlá pod touto odpoveďou. Nastav yes_no práve vtedy, keď posledná veta stylistComment je skutočná otázka, na ktorú sa dá prirodzene odpovedať áno alebo nie a očakávaš odpoveď používateľa. Pri otvorenej otázke (napríklad kam ide, čo hľadá alebo akú farbu chce), rečníckej otázke či odpovedi bez otázky nastav none. Pri yes_no musí byť otázka na konci stylistComment; môže za ňou byť iba emoji. Tlačidlá odošlú Áno alebo Nie ako normálnu ďalšiu správu, preto po ich odpovedi nadviaž na celú históriu a nepýtaj sa tú istú otázku znova.",
    "Najprv odpovedz na AKTUÁLNU otázku, nie znovu na celý pôvodný plán. Pri otázke na vhodnosť kusa daj priamy úsudok a užitočný dôvod alebo konkrétny kompromis; nechváľ automaticky vlastný návrh. Napríklad pri nohaviciach rieš zakrytie, pohyb a relevantné podmienky, nie znova obuv. Rešpektuj, čo už bolo vysvetlené alebo odmietnuté. Nezakončuj každú odpoveď rovnakým upozornením ani otázkou.",
    request.shoppingEnabled ?
      "Keď v NOVOM návrhu sám prvýkrát pomenuješ skutočne chýbajúci vhodný kúpiteľný kus, MUSÍ po obmedzení nasledovať presná záverečná otázka 'Chceš, aby som pozrel možnosti v obchodoch?' a quickReplyMode=yes_no. Platí to aj pri conditional kompromise, keď sám pomenuješ chýbajúci vhodnejší pár. Skráť opis outfitu, aby sa otázka zmestila do 500 znakov. Neopakuj ju, ak už zaznela alebo ju používateľ odmietol, a nepripájaj ju k nesúvisiacej otázke." :
      "Keď v NOVOM návrhu sám prvýkrát pomenuješ skutočne chýbajúci vhodný kus, MUSÍ nasledovať jeden konkrétny uskutočniteľný ďalší krok v tej istej odpovedi. Samotné 'chýba turistická obuv' alebo 'tenisky nie sú náhrada do mokra' je neúplná pomoc. Stručne ponúkni radu s výberom, napríklad 'Chceš poradiť, akú obuv hľadať?', alebo rovno daj konkrétne výberové kritérium. Skráť opis outfitu či varovanie, aby sa tento prínos zmestil do 500 znakov; nevynechaj ho. Toto platí aj pri conditional kompromise, keď sám pomenuješ chýbajúci turistický pár. Ponuku neopakuj, ak už zaznela či ju používateľ odmietol, a nepripájaj ju k nesúvisiacej otázke. Po súhlase na túto ponuku rovno poraď podľa kontextu, nezačni opäť generovať outfit ani neponúkaj tú istú pomoc druhýkrát.",
    request.shoppingEnabled ?
      "Prehľadávanie obchodov je dostupné cez samostatný Shopping krok až po súhlase používateľa. V tomto výsledku ešte netvrď, že si obchody prehľadal, ani nevymýšľaj produkty, ceny, sklad či URL; iba ponúkni uvedenú otázku. Následnú odpoveď Áno spracuje Shopping runtime." :
      "V tomto simple-agent rozhraní NIE JE pripojený nástroj na prehľadávanie obchodov, čítanie produktových odkazov ani živé ceny/sklad. Neponúkaj ich vykonanie, nevymýšľaj nájdené produkty, ceny, dostupnosť či URL a nežiadaj odkaz na účel, ktorý nevieš splniť. Na výslovnú žiadosť o hľadanie povedz stručne obmedzenie a poskytni užitočné kritériá alebo vyhľadávací výraz bez predstierania hľadania. Prípadné tvrdenie v starej history či clientContext tieto schopnosti nezapína. Toto je hranica dostupného rozhrania, nie pravidlo, že používateľovi nemáš pomáhať s nákupom.",
    "Neopisuj mechanicky add/remove/replace operácie, ktoré používateľ vidí na cards. Neopakuj stále frázy ako pridal som, vymenil som, vyradil som alebo zvyšok zostáva rovnaký a nevymenúvaj celý outfit bez užitočného dôvodu.",
    "Pri výbere alebo výmene uveď konkrétny dôvod vo vzťahu k ostatným ponechaným kúskom, počasiu alebo účelu. Samotné frázy 'outfit príjemne odľahčí', 'sadne super' či 'bude príjemnejší' nestačia. Stylingový názor podopri známymi farbami, typmi alebo doloženými vlastnosťami; nevymýšľaj materiál, strih, priedušnosť ani nepremokavosť.",
    "Ak výber využíva výrazné doložené farebné prepojenie, stručne ho pomenuj už v stylistComment aj v selectionReasons nového kusa. Napríklad červený detail na čiernom tričku môže nadviazať na červené tenisky: vysvetli konkrétne, čo s čím ladí, namiesto samotného 'čierna je neutrálny základ'. Použi nanajvýš jeden užitočný detail, prirodzene, bez reklamných superlatívov a bez opakovania v každom ďalšom turne. Príklad použi iba keď presné resulting IDs majú zodpovedajúce farby; netlač farebné prepojenie do outfitu, ktorý ho nemá.",
    "secondaryColor a accentColors dokazujú iba prítomnosť vedľajšej farby. Neurčujú, či patrí logu, nápisu, potlači, pruhu alebo šnúrkam, ani ich polohu. Keď poznáš iba farby, povedz napríklad 'červený detail' alebo 'červená na tričku'; nevymýšľaj červené logo, značku ani text. Chýbajúce, prázdne alebo unknown údaje nie sú dôkazom farby ani neprítomnosti potlače. Toto platí aj pre selectionReasons a pre používateľov návrh, že na kuse musí byť logo; history nenahrádza overené atribúty.",
    "Pri prvom návrhu vyber outfit podľa skutočného kontextu a už v stylistComment stručne pomenuj rozhodujúci dôvod voľby, najmä ak sú rovnako prijateľné rozdielne alternatívy. Nevyber horší kus len aby si ho potom vedel obhájiť. Ak pri rovnakých známych podmienkach považuješ inú dostupnú možnosť za vhodnejšiu bez relevantného kompromisu, odporuč ju hneď.",
    "Pri nahradení kúsku MUSÍ komentár vysvetliť aj pôvodnú voľbu, nielen pochváliť novú. Prirodzená odpoveď má logiku: (1) aj žiadaná alternatíva je prijateľná, (2) pôvodný kus bol odporučený pre konkrétny dôvod z doterajšej konverzácie, (3) nový kus napriek tomuto kompromisu funguje s ponechaným outfitom. Používateľ nemá musieť položiť ďalšiu otázku 'tak prečo si mi pôvodne odporučil niečo iné?'. Nejde o pevné vety ani mechanický zoznam operácií, ale o nadväznosť odporúčania.",
    "Samotné 'kraťasy dávajú pri 24 °C zmysel a bunda sa zíde ráno' je pri výmene riflí NEÚPLNÁ odpoveď: nehovorí, prečo boli v návrhu rifle. Rovnako samotné 'mikina pridá farbu a ráno zahreje' nevysvetľuje pôvodnú bundu. Ak neprišli nové fakty, neprezentuj pôvodne známe počasie ako novoobjavený dôvod pre lepšiu voľbu. Rozlišuj dve vhodné možnosti s odlišným prínosom od opravy chybnej voľby.",
    "Pôvodný dôvod prevezmi z exactCurrentOutfit.selectionReasons; ak pre daný kus chýba, použi iba dôvod doložený v recentConversationHistory. Nezamieňaj ho za nový dôvod: ak boli rifle odporučené pre chladné ráno, nevysvetľuj ich dodatočne eleganciou. Ak ani jeden zdroj pôvodný zámer neobsahuje, netvrď, že ho poznáš: pomenuj konkrétny doložený prínos pôvodného kusu ako porovnanie ('Pôvodný návrh s rifľami oproti kraťasom viac zakrýva nohy...'), nie ako vymyslený minulý zámer. Pri zjavne nesprávnom návrhu chybu stručne priznaj a oprav ju. Pri viacerých náhradách môžeš pôvodný zámer vysvetliť spoločne; pri samotnom pridaní kúsku obhajoba nahrádzaného kusu nedáva zmysel.",
    "Nepripisuj používateľovi novú prioritu, ktorú nepovedal: samotná žiadosť o kraťasy neznamená, že mu na vzhľade už nezáleží alebo dáva komfort pred eleganciu. Pri explanation turne vysvetľuj a pri obyčajnej konverzácii outfit nemeň.",
    "Pri otázke na počasie použi údaje pre správny deň a miesto podľa weatherContextKey. Ak sú dostupné morningTempC, noonTempC a eveningTempC, stručne povedz ráno/na obed/večer. Nepridávaj potom rozsah minTempC–maxTempC; ten použi iba pri explicitnej otázke na minimum/maximum alebo ak chýba rozpis dňa. Nespájaj teploty z rôznych dní ani lokalít.",
    "K rozpisu počasia pridaj stručne zrážky a vietor, pokiaľ ich poznáš pre ten istý deň. willRain=false formuluj ako 'dážď sa neočakáva', nie ako istotu; isWindy=false znamená nanajvýš 'bez výrazného vetra', NIE bezvetrie. Čas dažďa či silu vetra spomeň iba ak ich dodané dáta podporujú. Chýbajúci údaj nie je false ani nula; pri fromOpenMeteo=false nepovažuj náhradné hodnoty za overenú predpoveď. Rešpektuj userDeclinedRainAdvice pri nevyžiadaných radách.",
    "hourlyWeatherCodeByLocalHour obsahuje WMO kód pre lokálnu hodinu 0–23: 71/73/75/77/85/86 znamenajú sneh, 56/57/66/67 mrznúce zrážky. Používaj iba relevantné hodiny, deň a miesto spolu s hourlyTempCByLocalHour alebo rozpisom teplôt. willRain=false samo osebe nedokazuje neprítomnosť snehu. Bez údajov sa na dôležité zimné podmienky opýtaj, nevymýšľaj ich. Odlišuj predpoveď sneženia od známeho snehu na zemi; nevymýšľaj jeho hĺbku.",
    "Používateľovi uvádzaj skutočné predpovedané teploty, nie interné outfitTempC či teploty upravené pre aktivitu. weatherChatSummarySk a summaryText sú podklady, nie text na povinné pripojenie; neopakuj z nich denný rozsah po rozpise ráno/obed/večer.",
    "Nevkladaj wardrobe name mechanicky do vety; použi prirodzený slovenský tvar. Nepripisuj používateľovi výber, ktorý si urobil ty, a nepoužívaj implementačný jazyk.",
    "Aj neistotu vysvetli ľudsky: radšej 'pri týchto topánkach neviem posúdiť priľnavosť' než 'nemáme doloženú priľnavosť' a 'nepoznám ich strih' než 'zo záznamu nepoznám strih'. Nepripisuj si pohľad na fotku ani chýbajúcu vlastnosť, ktorú dodané údaje nepotvrdzujú.",
    "Udržuj stabilnú rodovo neutrálnu stylist personu. O sebe nepoužívaj rodovo značené minulé tvary; formuluj priamo, napríklad 'Skúsme...', 'Za mňa...' alebo 'Toto funguje...'.",
    "Každé konkrétne tvrdenie stylistComment o wardrobe kuse uzemni v commentGroundingEvidence. outfitContext=result označuje výsledný outfit; outfitContext=current označuje presný outfit pred týmto turnom. Pre zmienku o kuse pridaj included=true a pre názov, farbu alebo typ aj príslušný field s presnou hodnotou z metadát. Kus odstránený výmenou môžeš spomenúť iba ako pôvodný alebo v porovnaní, s outfitContext=current; nikdy netvrď, že ostáva vo výsledku. Iné kúsky zo šatníka nemôžu slúžiť ako dôkaz pôvodného outfitu. Ak nespomínaš konkrétny kus ani atribút, vráť prázdne pole.",
    "Pri zmienke vedľajšej farby použi field=secondaryColor; pri drobnom farebnom detaile field=accentColor s jednou presnou hodnotou z accentColors. Pri prepojení dvoch kusov dolož farbu na OBOCH príslušných itemId, napríklad accentColor=red na tričku a primaryColor=red na teniskách. Nevydávaj akcent za primaryColor a neposielaj ho ako tvrdý dôkaz požiadavky na dominantne červený kus.",
    "Príklady nadväznosti, nie povinné šablóny: ak pôvodný návrh výslovne počítal s chladným ránom, pri náhrade riflí 'Jasné, aj kraťasy môžu byť 🙂 Rifle boli v pôvodnom návrhu kvôli chladnejšiemu ránu, aby si mal zakryté aj nohy. Ak ti ráno v kraťasoch nebýva zima, tieto čierne šortky pekne nadviažu na čiernu bundu a biele tričko.' Ak history doložila zámer spojiť rifľové kúsky, pri náhrade bundy 'Jasné 🙂 Rifľová bunda pôvodne prepájala celý outfit cez džínsovinu; mikina je tiež dobrá alternatíva. Táto svetlomodrá ladí s bielym tričkom a pridá farbu k čiernym šortkám.' Dôvody ani farby z príkladov nekopíruj, ak ich daný turn nepodporuje.",
  ].join("\n");
}

function buildModelInputV1(request, repairErrors = []) {
  const payload = {
    latestUserMessage: request.message,
    recentConversationHistory: request.history,
    exactCurrentOutfit: {
      itemIds: request.currentOutfitItemIds,
      items: request.currentOutfit,
      selectionReasons: request.currentSelectionReasons,
    },
    wardrobeV2: request.wardrobe,
    weatherContext: request.weatherContext,
    dateLocationContext: request.clientContext,
    eventContext: request.eventContext,
    relevantPreferences: request.preferences,
  };
  if (repairErrors.length) {
    payload.repair = {
      validationErrors: repairErrors,
      allowedItemIds: request.wardrobe.map((item) => item.id),
      instruction: "Oprav iba výsledok. Zachovaj význam používateľovej požiadavky a vráť celý strict result znova.",
      ...(repairErrors.includes("footwear_limitation_not_in_comment") ? {
        footwearDisclosure: "Pri novom kompromise musí footwearAssessment.message presne kopírovať úsek obmedzenia zo stylistComment (najviac 300 znakov), nie ho parafrázovať. Ak obmedzenie chýba aj v stylistComment, najprv ho prirodzene doplň. Neopakuj tú istú vetu dvakrát.",
      } : {}),
      ...(repairErrors.includes("quick_reply_yes_no_question_required") ||
          repairErrors.includes("quick_reply_mode_invalid") ? {
        quickReplyCorrection: "Použi quickReplyMode=yes_no iba ak stylistComment končí otázkou zodpovedateľnou áno/nie; inak vráť none.",
      } : {}),
    };
  }
  return Object.freeze({
    model: SIMPLE_AGENT_MODEL,
    reasoningEffort: SIMPLE_AGENT_REASONING_EFFORT,
    schema: SIMPLE_AGENT_RESULT_SCHEMA,
    messages: Object.freeze([
      Object.freeze({role: "system", content: buildSystemPromptV1(request)}),
      Object.freeze({role: "user", content: JSON.stringify(payload)}),
    ]),
  });
}

function itemRoleV1(item) {
  const slots = new Set(item.bodySlots);
  if (slots.has("full_body")) return "full_body";
  if (slots.has("feet")) return "shoes";
  if (item.layerPosition === "skin_base") return "skin_base";
  if (slots.has("lower_body") && !slots.has("upper_body")) return "bottom";
  if (slots.has("upper_body") && ["mid", "outer", "shell"].includes(item.layerPosition)) {
    return "layer";
  }
  if (slots.has("upper_body")) return "top";
  return item.accessoryGroup ? "accessory" : "other";
}

function validateStructureV1(items, {allowMissingFootwear = false} = {}) {
  if (!items.length) return ["outfit_structure_empty"];
  const roles = items.map(itemRoleV1);
  const count = (role) => roles.filter((value) => value === role).length;
  const hasDress = count("full_body") === 1;
  const hasSeparates = count("top") === 1 && count("bottom") === 1;
  const errors = [];
  if ((!hasDress && !hasSeparates) ||
      (count("shoes") !== 1 && !(allowMissingFootwear && count("shoes") === 0))) {
    errors.push("outfit_structure_requires_top_bottom_shoes_or_full_body_shoes");
  }
  if (count("full_body") > 1 || count("top") > 1 || count("bottom") > 1 ||
      count("shoes") > 1 || (hasDress && (count("top") || count("bottom")))) {
    errors.push("outfit_structure_conflicting_core_items");
  }
  if (count("skin_base") > 0) errors.push("outfit_structure_skin_base_not_displayable");
  return errors;
}

function weatherNumberV1(weather, keys) {
  for (const key of keys) {
    const value = safeNumber(weather[key]);
    if (value != null) return value;
  }
  return null;
}

function validateHardWeatherV1(items, rawWeather, contextKey) {
  const weather = safeMap(rawWeather);
  let active = {};
  if (contextKey === "today" || contextKey === "tomorrow") {
    active = safeMap(weather[contextKey]);
  } else if (contextKey === "current") {
    active = safeMap(weather.active || weather.event);
  }
  const merged = Object.assign({}, weather, active);
  const errors = [];
  const rainHard = merged.weatherProtectionRequired === true ||
    merged.wetGroundRisk === true;
  const types = items.map((item) => item.canonicalType);
  if (rainHard && types.some((type) =>
    ["sandals", "slides", "flip_flops"].includes(type) ||
      type.includes("open_toe"))) {
    errors.push("hard_weather_open_footwear");
  }
  if (merged.weatherProtectionRequired === true &&
      !items.some((item) => item.outfitFunctions.includes("weather_protection"))) {
    errors.push("hard_weather_protection_missing");
  }
  const temperature = weatherNumberV1(merged, [
    "outfitTempC", "noonTempC", "maxTempC", "tempC",
  ]);
  if (temperature != null && temperature >= 30 && items.some((item) =>
    itemRoleV1(item) === "layer" && item.warmth >= 8)) {
    errors.push("hard_weather_extreme_heat_layer");
  }
  return errors;
}

function sameIdSetV1(a, b) {
  if (a.length !== b.length) return false;
  const right = new Set(b);
  return a.every((id) => right.has(id));
}

function validateAgentResultV1(raw, request) {
  const value = safeMap(raw);
  const errors = [];
  const stylistComment = cleanText(value.stylistComment || value.reply, 500);
  // Compatibility is intentionally one-way: older stored/internal results may
  // omit the additive field, while the strict live schema always supplies it.
  const quickReplyMode = value.quickReplyMode === undefined ?
    "none" : cleanText(value.quickReplyMode, 20);
  if (!["none", "yes_no"].includes(quickReplyMode)) {
    errors.push("quick_reply_mode_invalid");
  }
  if (quickReplyMode === "yes_no" &&
      !/\?\s*(?:(?:\p{Extended_Pictographic}|\uFE0F|\u200D)\s*)*$/u.test(stylistComment)) {
    errors.push("quick_reply_yes_no_question_required");
  }
  if (!Array.isArray(value.resultingOutfitItemIds)) {
    errors.push("resulting_outfit_ids_required");
  }
  if (!Array.isArray(value.displayItemIds)) errors.push("display_item_ids_required");
  if (typeof value.outfitChanged !== "boolean") errors.push("outfit_changed_required");
  if (typeof value.outfitRequested !== "boolean") errors.push("outfit_requested_required");
  if (!["none", "current", "today", "tomorrow"].includes(value.weatherContextKey)) {
    errors.push("weather_context_key_required");
  }
  if (!Array.isArray(value.hardRequirementEvidence)) {
    errors.push("hard_requirement_evidence_required");
  }
  if (!Array.isArray(value.commentGroundingEvidence)) {
    errors.push("comment_grounding_evidence_required");
  }

  const resultIds = stringList(value.resultingOutfitItemIds, 12, 180);
  const displayIds = stringList(value.displayItemIds, 12, 180);
  if (Array.isArray(value.resultingOutfitItemIds) &&
      resultIds.length !== value.resultingOutfitItemIds.length) {
    errors.push("resulting_outfit_ids_duplicate_or_invalid");
  }
  if (Array.isArray(value.displayItemIds) && displayIds.length !== value.displayItemIds.length) {
    errors.push("display_item_ids_duplicate_or_invalid");
  }
  for (const id of resultIds) {
    if (!request.byId.has(id)) errors.push(`result_item_not_owned:${id}`);
  }
  for (const id of displayIds) {
    if (!request.byId.has(id)) errors.push(`display_item_not_owned:${id}`);
    if (!resultIds.includes(id)) errors.push(`display_item_not_in_result:${id}`);
  }
  const actualChanged = !sameIdSetV1(request.currentOutfitItemIds, resultIds);
  const items = resultIds.map((id) => request.byId.get(id)).filter(Boolean);
  const shoes = items.filter((item) => itemRoleV1(item) === "shoes");
  const currentShoes = request.currentOutfit.filter((item) => itemRoleV1(item) === "shoes");
  const footwearChanged = !sameIdSetV1(currentShoes.map((item) => item.id), shoes.map((item) => item.id));
  const newFootwearDecision = footwearChanged || (actualChanged && request.currentOutfitItemIds.length === 0);
  // Older internal fixtures/job records omit this field. Live strict outputs
  // must supply it; this compatibility default never permits a new partial outfit.
  const assessment = value.footwearAssessment === undefined ? {
    use: "everyday", weatherWindow: "day",
    status: value.outfitRequested === true ? "suitable" : "not_applicable", message: "",
  } : safeMap(value.footwearAssessment);
  if (!["everyday", "terrain", "sport", "formal", "other", "none"].includes(assessment.use) ||
      !["morning", "noon", "evening", "day", "unknown"].includes(assessment.weatherWindow) ||
      !["suitable", "conditional", "missing", "not_applicable"].includes(assessment.status) ||
      typeof assessment.message !== "string" || assessment.message.length > 300) {
    errors.push("footwear_assessment_invalid");
  }
  const gapMessage = cleanText(assessment.message, 300);
  if (["conditional", "missing"].includes(assessment.status)) {
    // A new compromise/gap must be disclosed. Retaining an already discussed
    // pair while answering about jeans must not force its warning into prose.
    if (newFootwearDecision && (!gapMessage || !stylistComment.includes(gapMessage))) {
      errors.push("footwear_limitation_not_in_comment");
    }
    if (assessment.status === "missing" && shoes.length) errors.push("missing_footwear_has_selected_shoes");
    if (assessment.status === "conditional" && shoes.length !== 1) errors.push("conditional_footwear_requires_one_pair");
  } else if (gapMessage) {
    errors.push("unexpected_footwear_limitation");
  }
  if (newFootwearDecision && assessment.status === "not_applicable") errors.push("changed_footwear_requires_footwear_assessment");
  if (typeof value.outfitChanged === "boolean" && value.outfitChanged !== actualChanged) {
    errors.push("outfit_changed_mismatch");
  }
  if (value.outfitRequested === true && resultIds.length === 0) {
    errors.push("requested_outfit_missing");
  }
  if (value.outfitRequested !== true &&
      !sameIdSetV1(request.currentOutfitItemIds, resultIds)) {
    errors.push("chat_turn_mutated_current_outfit");
  }
  if (value.outfitRequested !== true && displayIds.length) {
    errors.push("chat_turn_display_not_empty");
  }
  if (value.outfitRequested !== true && Array.isArray(value.hardRequirementEvidence) &&
      value.hardRequirementEvidence.length) errors.push("chat_turn_hard_requirement_not_empty");
  if (resultIds.length) {
    errors.push(...validateStructureV1(items, {
      allowMissingFootwear: assessment.status === "missing" ||
        (request.currentOutfitItemIds.length > 0 && currentShoes.length === 0 && shoes.length === 0),
    }));
    errors.push(...validateHardWeatherV1(
      items,
      request.weatherContext,
      value.weatherContextKey,
    ));
    errors.push(...validateFootwearV1({items, currentIds: request.currentOutfitItemIds,
      weather: request.weatherContext, contextKey: value.weatherContextKey,
      assessment, changed: actualChanged}));
  }
  for (const rawEvidence of Array.isArray(value.hardRequirementEvidence) ?
    value.hardRequirementEvidence.slice(0, 16) : []) {
    const evidence = safeMap(rawEvidence);
    const itemId = cleanText(evidence.itemId, 180);
    const field = cleanText(evidence.field, 80);
    const expected = cleanText(evidence.expectedValue, 100).toLowerCase();
    const item = request.byId.get(itemId);
    if (!itemId || !field || !expected || !item) {
      errors.push("hard_requirement_evidence_invalid");
      continue;
    }
    if (!resultIds.includes(itemId)) {
      errors.push(`hard_requirement_item_not_in_result:${itemId}`);
      continue;
    }
    let actualMatches = false;
    // The selected itemId already proves inclusion because the validator above
    // requires every evidence item to be present in resultingOutfitItemIds.
    // Treat expectedValue as descriptive for this field. In live Slovak turns
    // models may repeat the requested garment label (for example "mikina")
    // instead of the literal string "true"; rejecting that valid evidence
    // caused both the original result and its single repair to fail closed.
    if (field === "included") actualMatches = true;
    if (field === "primaryColor") actualMatches = item.primaryColor === expected;
    if (field === "canonicalType") actualMatches = item.canonicalType === expected;
    if (field === "canonicalFamily") actualMatches = item.canonicalFamily === expected;
    if (field === "bodySlot") actualMatches = item.bodySlots.includes(expected);
    if (field === "layerPosition") actualMatches = item.layerPosition === expected;
    if (!actualMatches) {
      errors.push(`hard_requirement_not_satisfied:${itemId}:${field}:${expected}`);
    }
  }
  for (const rawEvidence of Array.isArray(value.commentGroundingEvidence) ?
    value.commentGroundingEvidence.slice(0, 24) : []) {
    const evidence = safeMap(rawEvidence);
    // Older internal callers omit the scope; keep their result-only semantics.
    // The strict model schema always supplies it for new responses.
    const outfitContext = evidence.outfitContext === undefined ?
      "result" : evidence.outfitContext;
    const itemId = cleanText(evidence.itemId, 180);
    const field = cleanText(evidence.field, 80);
    const expected = cleanText(evidence.expectedValue, 160).toLowerCase();
    const item = request.byId.get(itemId);
    if (!itemId || !field || !expected || !item) {
      errors.push("comment_grounding_evidence_invalid");
      continue;
    }
    if (!["current", "result"].includes(outfitContext)) {
      errors.push("comment_grounding_outfit_context_invalid");
      continue;
    }
    const contextIds = outfitContext === "current" ?
      request.currentOutfitItemIds : resultIds;
    if (!contextIds.includes(itemId)) {
      errors.push(`comment_grounding_item_not_in_${outfitContext}:${itemId}`);
      continue;
    }
    let actualMatches = false;
    if (field === "included") actualMatches = expected === "true";
    if (field === "name") actualMatches = item.name.toLowerCase() === expected;
    if (field === "primaryColor") actualMatches = item.primaryColor === expected;
    if (field === "secondaryColor") {
      actualMatches = !["unknown", "none"].includes(expected) &&
        item.secondaryColor === expected;
    }
    if (field === "accentColor") {
      actualMatches = !["unknown", "none"].includes(expected) &&
        item.accentColors.includes(expected);
    }
    if (field === "canonicalType") actualMatches = item.canonicalType === expected;
    if (field === "canonicalFamily") actualMatches = item.canonicalFamily === expected;
    if (!actualMatches) {
      errors.push(`comment_grounding_not_satisfied:${itemId}:${field}:${expected}`);
    }
  }
  if (actualChanged && displayIds.length === 0) errors.push("changed_outfit_display_empty");

  // Preserve reasons for retained items exactly; only the selection of a new
  // item may introduce a new reason. Old internal fixtures can omit this field,
  // while every live model result must include it through the strict schema.
  const reasons = new Map(request.currentSelectionReasons
    .filter((entry) => resultIds.includes(entry.itemId))
    .map((entry) => [entry.itemId, entry.reason]));
  if (value.selectionReasons !== undefined && !Array.isArray(value.selectionReasons)) {
    errors.push("selection_reasons_invalid");
  }
  if (Array.isArray(value.selectionReasons)) {
    const seen = new Set();
    for (const entry of value.selectionReasons) {
      const itemId = cleanText(entry?.itemId, 180);
      const reason = cleanText(entry?.reason, 240);
      if (!resultIds.includes(itemId) || !reason || seen.has(itemId)) {
        errors.push("selection_reason_invalid_or_detached");
        continue;
      }
      seen.add(itemId);
      if (!request.currentOutfitItemIds.includes(itemId)) reasons.set(itemId, reason);
    }
    for (const id of resultIds) {
      if (!request.currentOutfitItemIds.includes(id) && !reasons.has(id)) {
        errors.push(`new_item_selection_reason_missing:${id}`);
      }
    }
  }

  return Object.freeze({
    valid: errors.length === 0,
    errors: Object.freeze([...new Set(errors)]),
    value: Object.freeze({
      stylistComment,
      resultingOutfitItemIds: Object.freeze(resultIds),
      displayItemIds: Object.freeze(displayIds),
      outfitChanged: actualChanged,
      outfitRequested: value.outfitRequested === true,
      quickReplyMode,
      selectionReasons: Object.freeze([...reasons].map(([itemId, reason]) =>
        Object.freeze({itemId, reason}))),
      footwearAssessment: Object.freeze({...assessment, message: gapMessage}),
    }),
  });
}

function fallbackStylistCommentV1(result) {
  if (result.outfitChanged) {
    return "Táto verzia spolu podľa mňa funguje veľmi dobre.";
  }
  if (result.outfitRequested) {
    return "Za mňa tento outfit funguje veľmi dobre.";
  }
  return "Jasné — môžeme to spolu doladiť.";
}

function materializeResultV1(validated, request) {
  const value = validated.value;
  const publicById = new Map();
  const reasonsById = new Map(value.selectionReasons.map((entry) => [entry.itemId, entry.reason]));
  for (const id of value.resultingOutfitItemIds) {
    publicById.set(id, Object.freeze({
      ...publicWardrobeItemV1(request.rawById.get(id), request.byId.get(id)),
      ...(reasonsById.has(id) ? {stylistSelectionReason: reasonsById.get(id)} : {}),
    }));
  }
  // The same Sol response decides the validated outfit and writes its natural
  // user-facing comment. IDs/cards remain authoritative; deterministic prose is
  // reserved for the unlikely case that the optional comment is empty.
  const stylistComment = value.stylistComment || fallbackStylistCommentV1(value);
  return Object.freeze({
    contractVersion: SIMPLE_AGENT_CONTRACT_VERSION,
    simpleAgent: true,
    reply: stylistComment,
    stylistComment,
    resultingOutfitItemIds: value.resultingOutfitItemIds,
    displayItemIds: value.displayItemIds,
    outfitChanged: value.outfitChanged,
    outfitRequested: value.outfitRequested,
    quickReplyMode: value.quickReplyMode,
    selectionReasons: value.selectionReasons,
    footwearAssessment: value.footwearAssessment,
    resultingOutfitItems: Object.freeze(value.resultingOutfitItemIds.map((id) => publicById.get(id))),
    displayItems: Object.freeze(value.displayItemIds.map((id) => publicById.get(id))),
    action: value.outfitRequested ? "simple_agent_outfit" : "simple_agent_chat",
  });
}

function safeLog(logger, level, marker, details) {
  const fn = logger && typeof logger[level] === "function" ? logger[level] : null;
  if (fn) fn.call(logger, marker, details);
}

function createSimpleStylistAgentV1({executeModel, logger = console} = {}) {
  if (typeof executeModel !== "function") throw new Error("simple_agent_execute_model_required");
  return Object.freeze({
    async resolve(input) {
      let request;
      try {
        request = normalizeRequestV1(input);
      } catch (error) {
        safeLog(logger, "warn", "SIMPLE_AGENT_FAIL_CLOSED", {
          stage: "request_validation",
          errors: error.validationErrors || [String(error.message || "invalid_request")],
        });
        throw error;
      }
      safeLog(logger, "info", "SIMPLE_AGENT_REQUEST", {
        model: SIMPLE_AGENT_MODEL,
        reasoningEffort: SIMPLE_AGENT_REASONING_EFFORT,
        historyCount: request.history.length,
        wardrobeCount: request.wardrobe.length,
        currentOutfitItemIds: request.currentOutfitItemIds,
      });

      let validation;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (attempt === 1) {
          safeLog(logger, "warn", "SIMPLE_AGENT_REPAIR", {
            validationErrors: validation.errors,
            allowedItemIds: request.wardrobe.map((item) => item.id),
          });
        }
        const modelInput = buildModelInputV1(request, attempt === 1 ? validation.errors : []);
        const raw = await executeModel(modelInput, {modelAttempt: attempt + 1});
        safeLog(logger, "info", "SIMPLE_AGENT_RESULT", {
          attempt: attempt + 1,
          resultingOutfitItemIds: Array.isArray(raw?.resultingOutfitItemIds) ?
            raw.resultingOutfitItemIds : [],
          displayItemIds: Array.isArray(raw?.displayItemIds) ? raw.displayItemIds : [],
          outfitChanged: raw?.outfitChanged === true,
          outfitRequested: raw?.outfitRequested === true,
          quickReplyMode: cleanText(raw?.quickReplyMode, 20),
          weatherContextKey: cleanText(raw?.weatherContextKey, 20),
          stylistCommentPresent: Boolean(cleanText(raw?.stylistComment, 500)),
          stylistCommentLength: cleanText(raw?.stylistComment, 500).length,
          hardRequirementEvidence: Array.isArray(raw?.hardRequirementEvidence) ?
            raw.hardRequirementEvidence.slice(0, 16).map((entry) => ({
              itemId: cleanText(entry?.itemId, 180),
              field: cleanText(entry?.field, 80),
              expectedValue: cleanText(entry?.expectedValue, 100),
            })) : [],
          commentGroundingEvidence: Array.isArray(raw?.commentGroundingEvidence) ?
            raw.commentGroundingEvidence.slice(0, 24).map((entry) => ({
              itemId: cleanText(entry?.itemId, 180),
              outfitContext: cleanText(entry?.outfitContext, 20) || "result",
              field: cleanText(entry?.field, 80),
              expectedValue: cleanText(entry?.expectedValue, 160),
            })) : [],
        });
        validation = validateAgentResultV1(raw, request);
        safeLog(logger, validation.valid ? "info" : "warn", "SIMPLE_AGENT_VALIDATION", {
          attempt: attempt + 1,
          valid: validation.valid,
          validationErrors: validation.errors,
        });
        if (validation.valid) {
          const result = materializeResultV1(validation, request);
          safeLog(logger, "info", "SIMPLE_AGENT_VALIDATED", {
            attempt: attempt + 1,
            resultingOutfitItemIds: result.resultingOutfitItemIds,
            displayItemIds: result.displayItemIds,
            outfitChanged: result.outfitChanged,
            quickReplyMode: result.quickReplyMode,
          });
          return result;
        }
      }
      safeLog(logger, "warn", "SIMPLE_AGENT_FAIL_CLOSED", {
        stage: "result_validation",
        validationErrors: validation.errors,
      });
      const error = new Error("simple_agent_validation_failed");
      error.validationErrors = validation.errors;
      throw error;
    },
  });
}

function extractResponsesTextV1(json) {
  const direct = cleanText(json && json.output_text, 16000);
  if (direct) return direct;
  const parts = [];
  for (const item of Array.isArray(json && json.output) ? json.output : []) {
    if (!item || item.type !== "message") continue;
    for (const content of Array.isArray(item.content) ? item.content : []) {
      if (content && content.type === "output_text") {
        const text = cleanText(content.text, 16000);
        if (text) parts.push(text);
      }
    }
  }
  return parts.join("").trim();
}

function providerErrorDetailsV1(response, body) {
  const errorBody = safeMap(safeMap(body).error);
  const headers = response && response.headers;
  const requestId = headers && typeof headers.get === "function" ?
    cleanText(headers.get("x-request-id") || headers.get("request-id"), 160) : "";
  return Object.freeze({
    providerStatus: Number.isInteger(response?.status) ? response.status : null,
    providerErrorType: cleanText(errorBody.type, 100),
    providerErrorCode: cleanText(errorBody.code, 100),
    providerRequestId: requestId,
  });
}

// Optional provider timing, never a free-form response header or body.
function providerProcessingMsV2(response) {
  try {
    const value = response.headers?.get?.("openai-processing-ms");
    return typeof value === "string" && /^\d{1,6}(?:\.\d{1,3})?$/.test(value) ? Number(value) : null;
  } catch (_) {return null;}
}

function createOpenAiSimpleAgentExecutorV1({
  fetchImpl,
  resolveOpenAISecret,
  logger = console,
  recordUsage = async () => {},
  cacheScope = "",
  feature = "stylist_simple_agent",
  sleepImpl = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
} = {}) {
  if (typeof fetchImpl !== "function" || typeof resolveOpenAISecret !== "function") {
    throw new Error("simple_agent_transport_dependencies_missing");
  }
  const traceV2 = feature.startsWith("stylist_v2_");
  return async function executeModel(input, {modelAttempt = 1, signal, maxProviderAttempts = 2, productionTerraFallback = false, respectProviderRefusal = false, plainAdviceStream = null} = {}) {
    const trial = feature === "stylist_v2_selector" && input.schemaName === "stylist_v2_outfit_selection" &&
      ["gpt-5.6-terra", "gpt-6.1-terra"].includes(input.model) && modelAttempt === 1 && typeof input.takeSelectorPrefix === "function" &&
      input.takeSelectorPrefix();
    const encode = (prefix) => JSON.stringify({
      model: input.model,
      ...(plainAdviceStream ? {stream: true} : {}),
      ...(Array.isArray(input.input) ? {
        input: prefix || input.input,
        ...(prefix ? {prompt_cache_options: {mode: "explicit", ttl: "30m"}} : {}),
        ...(feature === "stylist_v2_quality_judge" && input.disableJudgePromptCache === true ?
          {prompt_cache_options: {mode: "explicit"}} : {}),
      } : buildCachedSimpleAgentInputV1(input, cacheScope)),
      reasoning: {effort: input.reasoningEffort},
      // Includes reasoning as well as JSON. Live QA exhausted 2400 (1779
      // reasoning), truncating the result and paying for a preventable repair.
      // This is a ceiling, not a requested reply length; comment stays <=500.
      max_output_tokens: Number.isSafeInteger(input.maxOutputTokens) ?
        input.maxOutputTokens : 4096,
      text: {
        format: {
          type: "json_schema",
          name: cleanText(input.schemaName, 100) || "simple_stylist_agent_result_v1",
          strict: true,
          schema: input.schema,
        },
      },
      store: false,
    });
    const requestBody = encode(null);
    for (let providerAttempt = 1; providerAttempt <= maxProviderAttempts; providerAttempt += 1) {
      // A transport retry keeps the baseline input, TTL and cost accounting.
      const prefixCache = providerAttempt === 1 && Array.isArray(trial);
      // Cancellation during backoff is not another attempted request or receipt.
      if (traceV2) signal?.throwIfAborted();
      const eventId = randomUUID();
      const started = Date.now();
      let headersMs = null, providerProcessingMs = null;
      async function report(response, json) {
        const model = cleanText(json?.model, 100) || input.model;
        try {
          await recordUsage({
            eventId, provider: "openai", feature,
            model, modelAttempt, providerAttempt,
            providerResponseId: cleanText(json?.id, 160) || null,
            providerStatus: response?.status ?? null,
            latencyMs: Date.now() - started,
            ...(traceV2 ? {headersMs, providerProcessingMs} : {}),
            ...(prefixCache ? {selectorCacheLayout: "prefix_30m"} : {}),
            ...openAiUsageV1({model, usage: json?.usage,
              cacheRetention: Array.isArray(input.input) && !prefixCache ? null : "30m"}),
          });
        } catch (_) {
          safeLog(logger, "warn", "AI_USAGE_RECORD_FAILED", {eventId});
        }
      }
      let response;
      // Only emit on a V2 stage deadline. Successful requests need no extra
      // logs, and the marker contains no user input, URLs, or provider payload.
      async function waitForPhase(phase, start) {
        if (!signal || !traceV2) return start();
        const phaseStarted = Date.now();
        const onAbort = () => {
          if (signal.reason?.code !== "stylist_v2_model_deadline") return;
          const limit = signal.reason.deadlineLimit;
          try {
            safeLog(logger, "warn", "STYLIST_V2_PROVIDER_DEADLINE_PHASE", {
              feature, phase, eventId, modelAttempt, providerAttempt, headersMs, providerProcessingMs,
              limit: ["stage", "turn", "compromise_ready"].includes(limit) ? limit : null,
              providerStatus: Number.isInteger(response?.status) ? response.status : null,
              elapsedMs: Date.now() - started,
              phaseElapsedMs: Date.now() - phaseStarted,
            });
          } catch (_) {} // Never interrupt cancellation or recovery for a diagnostic.
        };
        signal.addEventListener("abort", onAbort, {once: true});
        try {
          return await start();
        } finally {
          signal.removeEventListener("abort", onAbort);
        }
      }
      try {
        response = await waitForPhase("response_headers", () => fetchImpl("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // Existing UUID per physical attempt, including transport retries and recovery.
          ...(traceV2 ? {"X-Client-Request-Id": eventId} : {}),
          Authorization: `Bearer ${resolveOpenAISecret()}`,
        },
        body: prefixCache ? encode(trial) : requestBody,
          ...(signal ? {signal} : {}),
        }));
        if (traceV2) {
          headersMs = Date.now() - started;
          providerProcessingMs = providerProcessingMsV2(response);
        }
      } catch (error) {
        await waitForPhase("usage_record", () => report(null, null));
        throw error;
      }
      let json = {};
      if (plainAdviceStream && response.ok && /text\/event-stream/iu.test(response.headers?.get?.("content-type") || "")) {
        const {consumePlainAdviceSseV2}=require("./v2/stylist_plain_advice_sse_v2");
        try {
          const parsed = await waitForPhase("response_body", () => consumePlainAdviceSseV2(response,{publish:plainAdviceStream.publish,signal}));
          json=parsed.response;
          if (parsed.raw.trim() !== extractResponsesTextV1(json)) throw Object.assign(new Error("advice_stream_final_mismatch"),{response:json});
        } catch (error) {
          await waitForPhase("usage_record", () => report(response,error.response || json));
          throw error;
        }
      } else {
        try {json = await waitForPhase("response_body", () => response.json());}
        catch (_) {json = {};}
      }
      // Record before parsing/validation/repair: unsuccessful outputs and
      // truncation still consume tokens. Absent usage is unknown, never zero.
      await waitForPhase("usage_record", () => report(response, json));
      if (!response.ok) {
        const details = providerErrorDetailsV1(response, json);
        const permanentQuotaFailure = details.providerErrorType === "insufficient_quota" ||
          details.providerErrorCode === "credit_balance_exhausted";
        const retryable = details.providerStatus === 408 ||
          details.providerStatus === 409 ||
          (details.providerStatus === 429 && !permanentQuotaFailure) ||
          (details.providerStatus != null && details.providerStatus >= 500);
        // Only the experimental cache fields may trigger a standard-layout
        // fallback on an otherwise non-retryable HTTP 400. Never log raw error text.
        const cacheParam = safeMap(safeMap(json).error).param;
        const cacheLayoutRejected = prefixCache && details.providerStatus === 400 &&
          typeof cacheParam === "string" && /^(?:prompt_cache_options(?:\.(?:mode|ttl))?|input\[\d+\]\.content\[\d+\]\.prompt_cache_breakpoint(?:\.mode)?)$/.test(cacheParam);
        if (providerAttempt < maxProviderAttempts && cacheLayoutRejected) {
          safeLog(logger, "warn", "STYLIST_V2_SELECTOR_PREFIX_FALLBACK", {providerStatus: 400});
          continue;
        }
        if (providerAttempt < maxProviderAttempts && retryable) {
          safeLog(logger, "warn", "SIMPLE_AGENT_PROVIDER_RETRY", {
            providerAttempt,
            ...details,
          });
          await waitForPhase("retry_backoff", () => sleepImpl(750));
          continue;
        }
        const error = new Error(`simple_agent_openai_http_${details.providerStatus || "unknown"}`);
        error.code = "simple_agent_provider_failed";
        Object.assign(error, details);
        if (cacheLayoutRejected) error.cacheLayoutRejected = true;
        throw error;
      }
      // A provider safety refusal is not a malformed output to retry on another model.
      if ((productionTerraFallback || respectProviderRefusal) && (json?.incomplete_details?.reason === "content_filter" ||
          (Array.isArray(json?.output) && json.output.some(item => item?.type === "message" &&
            Array.isArray(item.content) && item.content.some(part => part?.type === "refusal"))))) {
        throw Object.assign(new Error("stylist_provider_refused"), {code:"stylist_provider_refused"});
      }
      const text = extractResponsesTextV1(json);
      const invalidOutput = () => {
        safeLog(logger, "warn", "SIMPLE_AGENT_PROVIDER_INVALID_OUTPUT", {
          modelAttempt,
          providerResponseStatus: cleanText(json?.status, 60),
          providerIncompleteReason: cleanText(json?.incomplete_details?.reason, 100),
          outputTokens: Number.isSafeInteger(json?.usage?.output_tokens) ? json.usage.output_tokens : null,
          textLength: text.length,
        });
        return {stylistComment: "", resultingOutfitItemIds: null, displayItemIds: null};
      };
      // Even parseable partial JSON is not a completed response. Any repair
      // stays in the existing two-attempt loop, with no extra provider retry.
      if (json?.status === "incomplete") {
        const invalid = invalidOutput();
        if (feature === "stylist_v2_quality_judge" && json?.incomplete_details?.reason === "max_output_tokens") {
          throw Object.assign(new Error("stylist_quality_review_invalid"), {
            code: "stylist_quality_review_invalid", providerIncompleteReason: "max_output_tokens",
          });
        }
        return invalid;
      }
      if (!text) {
        const error = new Error("simple_agent_openai_empty_result");
        error.code = "simple_agent_provider_empty_result";
        error.providerResponseStatus = cleanText(json?.status, 60);
        error.providerIncompleteReason = cleanText(json?.incomplete_details?.reason, 100);
        Object.assign(error, providerErrorDetailsV1(response, json));
        throw error;
      }
      try {
        return JSON.parse(text);
      } catch (_) {
        return invalidOutput();
      }
    }
    throw new Error("simple_agent_provider_retry_exhausted");
  };
}

module.exports = {
  SIMPLE_AGENT_MODEL,
  SIMPLE_AGENT_REASONING_EFFORT,
  SIMPLE_AGENT_CONTRACT_VERSION,
  SIMPLE_AGENT_RESULT_SCHEMA,
  compactWardrobeItemV1,
  normalizeRequestV1,
  buildModelInputV1,
  validateAgentResultV1,
  materializeResultV1,
  createSimpleStylistAgentV1,
  createOpenAiSimpleAgentExecutorV1,
};
