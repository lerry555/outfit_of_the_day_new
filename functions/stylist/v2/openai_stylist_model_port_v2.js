"use strict";

const {hasExplicitScenarioBackreferenceV2} = require("./stylist_scenario_memory_v2");
const {knownWardrobeRatingV2} = require("./stylist_wardrobe_rating_v2");

const PLAN_MODEL = "gpt-5.6-luna";
const PLAN_REASONING = "low";
// Ordinary styling is latency-sensitive. Safety/formal turns automatically
// escalate to Terra medium.
const FINAL_MODEL = "gpt-5.6-luna";
const FINAL_REASONING = "low";
const FINAL_ESCALATED_MODEL = "gpt-5.6-terra";
const FINAL_REASONING_ESCALATED = "medium";
// Backward-compatible exports for diagnostics that previously expected one model.
const MODEL = FINAL_MODEL;
const REASONING = FINAL_REASONING;

const LOCATION_FIELDS = ["none", "currentLocationObservation", "destination", "eventLocation"];
const TERRAIN_SURFACES = ["unknown", "paved", "trail", "grass", "forest_floor", "rock"];
const TERRAIN_DIFFICULTIES = ["unknown", "easy", "moderate", "steep", "technical"];
const TERRAIN_CONDITIONS = ["unknown", "dry", "wet", "muddy", "snow", "ice"];
const TERRAIN_FIELDS = ["surface", "difficulty", "condition"];
const ENVIRONMENTS = ["unknown", "indoor", "outdoor", "mixed"];
const SCENARIO_MODES = ["current", "new", "restore"];
const WARDROBE_SCOPES = ["none", "current_outfit", "current_outfit_plus_category", "category", "full_relevant"];
const ACTIONS = ["chat", "clarify", "generate_outfit", "edit_outfit", "explain_outfit", "show_items", "stop"];
const CLARIFICATION_FIELDS = [null, "currentLocationObservation", "destination", "eventLocation", "date", "timeWindow", "terrain.surface", "terrain.difficulty", "terrain.condition"];

function nullableString() {
  return {type: ["string", "null"]};
}

const PATCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "activityId", "activityLabel", "dateKey", "timeWindowKey", "environment",
    "terrainSurface", "terrainDifficulty", "terrainCondition",
    "replaceGroundingRequirements", "weatherRequired", "weatherLocationField", "terrainRequiredFields",
  ],
  properties: {
    activityId: nullableString(),
    activityLabel: nullableString(),
    dateKey: nullableString(),
    timeWindowKey: nullableString(),
    environment: {type: "string", enum: ENVIRONMENTS},
    terrainSurface: {type: "string", enum: TERRAIN_SURFACES},
    terrainDifficulty: {type: "string", enum: TERRAIN_DIFFICULTIES},
    terrainCondition: {type: "string", enum: TERRAIN_CONDITIONS},
    replaceGroundingRequirements: {type: "boolean"},
    weatherRequired: {type: "boolean"},
    weatherLocationField: {type: "string", enum: LOCATION_FIELDS},
    terrainRequiredFields: {
      type: "array", maxItems: 3,
      items: {type: "string", enum: TERRAIN_FIELDS},
    },
  },
};

const PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "kind", "action", "assistantText", "clarificationField", "clarificationQuestion",
    "scenarioMode", "scenarioReferenceId",
    "locationQuery", "locationTargetField", "wardrobeScope", "wardrobeCategory",
    "replaceItemIds", "retainItemIds", "allowedSlots", "allowedCategories", "allowRemovalOnly",
    "selectionAction", "selectionIntentSummary", "selectionConstraints",
    "patch",
  ],
  properties: {
    kind: {type: "string", enum: ["final", "tool_request"]},
    action: {type: "string", enum: ["none", "chat", "clarify", "stop"]},
    assistantText: {type: "string"},
    clarificationField: {type: ["string", "null"], enum: CLARIFICATION_FIELDS},
    clarificationQuestion: {type: ["string", "null"]},
    scenarioMode: {type: "string", enum: SCENARIO_MODES},
    scenarioReferenceId: nullableString(),
    locationQuery: {type: ["string", "null"]},
    locationTargetField: {type: "string", enum: ["none", "destination", "eventLocation"]},
    wardrobeScope: {type: "string", enum: WARDROBE_SCOPES},
    wardrobeCategory: {type: ["string", "null"]},
    replaceItemIds: {type: "array", maxItems: 12, items: {type: "string"}},
    retainItemIds: {type: "array", maxItems: 12, items: {type: "string"}},
    allowedSlots: {type: "array", maxItems: 8, items: {type: "string"}},
    allowedCategories: {type: "array", maxItems: 8, items: {type: "string"}},
    allowRemovalOnly: {type: "boolean"},
    selectionAction: {type: "string", enum: ["none", "generate_outfit", "edit_outfit"]},
    selectionIntentSummary: {type: ["string", "null"]},
    selectionConstraints: {type: "array", maxItems: 16, items: {type: "string"}},
    patch: PATCH_SCHEMA,
  },
};

const FINAL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "action", "assistantText", "resultingOutfitItemIds", "selectionReasons",
    "displayKind", "displayItemIds", "editReplaceItemIds", "editRetainItemIds",
    "editAllowedSlots", "editAllowedCategories", "editAllowRemovalOnly",
    "clarificationField", "clarificationQuestion", "offerShopping",
    "shoppingNeedLabel", "shoppingNeedCanonicalType", "shoppingHardConstraints",
    "shoppingSoftPreferences",
  ],
  properties: {
    action: {type: "string", enum: ACTIONS},
    assistantText: {type: "string"},
    resultingOutfitItemIds: {type: "array", maxItems: 12, items: {type: "string"}},
    selectionReasons: {
      type: "array", maxItems: 12,
      items: {
        type: "object", additionalProperties: false, required: ["itemId", "reason"],
        properties: {
          itemId: {type: "string"},
          reason: {type: "string"},
        },
      },
    },
    displayKind: {type: "string", enum: ["none", "outfit", "items"]},
    displayItemIds: {type: "array", maxItems: 12, items: {type: "string"}},
    editReplaceItemIds: {type: "array", maxItems: 12, items: {type: "string"}},
    editRetainItemIds: {type: "array", maxItems: 12, items: {type: "string"}},
    editAllowedSlots: {type: "array", maxItems: 8, items: {type: "string"}},
    editAllowedCategories: {type: "array", maxItems: 8, items: {type: "string"}},
    editAllowRemovalOnly: {type: "boolean"},
    clarificationField: {type: ["string", "null"], enum: CLARIFICATION_FIELDS},
    clarificationQuestion: {type: ["string", "null"]},
    offerShopping: {type: "boolean"},
    shoppingNeedLabel: {type: ["string", "null"]},
    shoppingNeedCanonicalType: {type: ["string", "null"]},
    shoppingHardConstraints: {type: "array", maxItems: 12, items: {type: "string"}},
    shoppingSoftPreferences: {type: "array", maxItems: 12, items: {type: "string"}},
  },
};

function clean(value, max = 900) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function list(value, max = 20) {
  return Array.isArray(value) ? [...new Set(value.map((x) => clean(String(x), 180)).filter(Boolean))].slice(0, max) : [];
}

function normalizeIntentTextV2(value) {
  return clean(value, 1200)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function finalModelRoutingForInputV2(input) {
  const terrain = input?.session?.context?.terrain || {};
  const condition = clean(terrain.condition, 40).toLowerCase();
  const difficulty = clean(terrain.difficulty, 40).toLowerCase();
  const surface = clean(terrain.surface, 40).toLowerCase();
  const latest = normalizeIntentTextV2(input?.request?.latestUserInput);
  const safetySensitive = ["wet", "muddy", "snow", "ice"].includes(condition) ||
    ["steep", "technical"].includes(difficulty) || surface === "rock";
  const formalSensitive = /\b(svadba|wedding|pohovor|interview|ples|pohreb|funeral|ceremonia)\b/.test(latest);
  if (safetySensitive || formalSensitive) {
    return {model: FINAL_ESCALATED_MODEL, reasoningEffort: FINAL_REASONING_ESCALATED};
  }
  return {model: FINAL_MODEL, reasoningEffort: FINAL_REASONING};
}

function finalReasoningForInputV2(input) {
  return finalModelRoutingForInputV2(input).reasoningEffort;
}

function compactWardrobeItemForModelV2(raw) {
  const item = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const profile = item.colorProfile && typeof item.colorProfile === "object" ? item.colorProfile : {};
  const primaryColor = clean(item.primaryColor || profile?.primary?.family || profile?.primary?.name, 80) || null;
  const secondaryColor = clean(item.secondaryColor || profile?.secondary?.family || profile?.secondary?.name, 80) || null;
  const accentColors = list(item.accentColors || (Array.isArray(profile?.accents) ? profile.accents.map((entry) => entry?.family || entry?.name) : []), 4);
  const out = {
    id: clean(item.id, 180),
    name: clean(item.name, 160) || null,
    category: clean(item.category, 80) || null,
    subCategory: clean(item.subCategory, 80) || null,
    mainGroup: clean(item.mainGroup, 80) || null,
    canonicalType: clean(item.canonicalType, 100) || null,
    canonicalFamily: clean(item.canonicalFamily, 100) || null,
    bodySlots: list(item.bodySlots, 8),
    layerPosition: clean(item.layerPosition, 80) || null,
    colors: list(item.colors, 6),
    primaryColor,
    secondaryColor,
    accentColors,
    warmth: knownWardrobeRatingV2(item.warmth),
    formality: knownWardrobeRatingV2(item.formality),
    outfitFunctions: list(item.outfitFunctions, 8),
    occasionFit: list(item.occasionFit, 8),
    seasons: list(item.seasons, 6),
    accessoryGroup: clean(item.accessoryGroup, 80) || null,
    safety: item.safety && typeof item.safety === "object" ? item.safety : null,
  };
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value != null && !(Array.isArray(value) && value.length === 0)));
}

function compactWardrobeForModelV2(items) {
  return (Array.isArray(items) ? items : []).map(compactWardrobeItemForModelV2).filter((item) => item.id);
}

function compactLocationForModelV2(value) {
  if (!value || typeof value !== "object") return value ?? null;
  return Object.fromEntries(Object.entries({
    providerId: String(value.providerId).startsWith("gps:") ? "device_gps" : clean(value.providerId, 180) || null,
    label: clean(value.label, 240) || null,
    source: clean(value.source, 80) || null,
    granularity: clean(value.granularity, 40) || null,
    countryCode: clean(value.countryCode, 12) || null,
    ...(value.nearby ? {nearby: true} : {}),
    timezone: clean(value.timezone, 80) || null,
  }).filter(([, item]) => item != null));
}

function compactWeatherForModelV2(value) {
  if (!value || typeof value !== "object") return value ?? null;
  const snapshot = value.snapshot && typeof value.snapshot === "object" ? value.snapshot : {};
  return {
    locationProviderId: String(value.locationProviderId).startsWith("gps:") ? "device_gps" : clean(value.locationProviderId, 180) || null,
    dateKey: clean(value.dateKey, 20) || null,
    timeWindowKey: clean(value.timeWindowKey, 40) || null,
    source: clean(value.source, 60) || null,
    snapshot: Object.fromEntries(Object.entries({
      representativeTempC: snapshot.representativeTempC ?? null,
      minTempC: snapshot.minTempC ?? null,
      maxTempC: snapshot.maxTempC ?? null,
      willRain: snapshot.willRain ?? null,
      willSnow: snapshot.willSnow ?? null,
      isWindy: snapshot.isWindy ?? null,
      maxWindKph: snapshot.maxWindKph ?? null,
      precipitationProbabilityMax: snapshot.precipitationProbabilityMax ?? null,
      exactLocalTime: snapshot.exactLocalTime ?? null,
      minApparentTempC: snapshot.minApparentTempC ?? null,
      maxApparentTempC: snapshot.maxApparentTempC ?? null,
      maxWindGustKph: snapshot.maxWindGustKph ?? null,
      modeledRainPreviousTwoDaysMm: snapshot.recentRainMm ?? null,
      groundHistory: snapshot.groundHistory ?? null,
      modeledSnowfallPreviousTwoDaysCm: snapshot.recentSnowfallCm ?? null,
      modeledLocalSnowDepthM: snapshot.localSnowDepthM ?? null,
    }).filter(([, item]) => item != null)),
  };
}

function compactContextForModelV2(context) {
  const source = context && typeof context === "object" ? context : {};
  return {
    currentLocationObservation: compactLocationForModelV2(source.currentLocationObservation),
    destination: compactLocationForModelV2(source.destination),
    eventLocation: compactLocationForModelV2(source.eventLocation),
    date: source.date || null,
    timeWindow: source.timeWindow || null,
    activity: source.activity || null,
    environment: source.environment ?? null,
    terrain: source.terrain || {surface: null, difficulty: null, condition: null},
    weather: compactWeatherForModelV2(source.weather),
    groundingRequirements: source.groundingRequirements || {weatherRequired: false, weatherLocationField: null, terrainRequiredFields: []},
  };
}

function compactSessionForModelV2(session, phase) {
  const source = session && typeof session === "object" ? session : {};
  const memory = source.conversationMemory && typeof source.conversationMemory === "object" ? source.conversationMemory : {};
  const compact = {
    schemaVersion: source.schemaVersion || 2,
    revision: source.revision || 0,
    context: compactContextForModelV2(source.context),
    currentOutfit: {
      itemIds: list(source.currentOutfit?.itemIds, 12),
      selectionReasonsByItemId: source.currentOutfit?.selectionReasonsByItemId || {},
      compromises: list(source.currentOutfit?.compromises, 12),
      missingWardrobeNeeds: list(source.currentOutfit?.missingWardrobeNeeds, 12),
    },
    conversationMemory: {
      pendingQuestion: memory.pendingQuestion || null,
      pendingAction: memory.pendingAction || null,
      answeredClarificationFields: memory.answeredClarificationFields || {},
      communicatedWarnings: list(memory.communicatedWarnings, 12),
      userCorrections: list(memory.userCorrections, 12),
      acceptedCompromises: list(memory.acceptedCompromises, 12),
    },
    shopping: source.shopping || null,
  };
  if (phase === "plan") {
    compact.scenarioMemory = {
      activeScenarioId: source.scenarioMemory?.activeScenarioId || null,
      snapshots: (source.scenarioMemory?.snapshots || []).slice(-8).map((snapshot) => ({
        id: snapshot.id,
        label: clean(snapshot.label, 180) || null,
        referenceSignals: list(snapshot.referenceSignals, 12),
        context: compactContextForModelV2(snapshot.context),
        outfit: {
          itemIds: list(snapshot.outfit?.itemIds, 12),
          selectionReasonsByItemId: snapshot.outfit?.selectionReasonsByItemId || {},
        },
      })),
    };
  }
  return compact;
}

function shoppingQuickReplyPromptV2(needLabel, canonicalNeed) {
  const normalized = normalizeIntentTextV2(`${needLabel || ""} ${canonicalNeed || ""}`);
  const footwear = /\b(shoe|shoes|boot|boots|sneaker|footwear|topank|obuv)\w*/.test(normalized);
  const bottoms = /\b(pant|pants|trouser|trousers|nohav|rifl|bottom|spodn)\w*/.test(normalized);
  if (footwear && bottoms) {
    return "Chceš, aby som ti pozrel vhodné turistické nohavice a topánky v obchodoch?";
  }
  if (/\b(hiking|trekking|turist)/.test(normalized) || footwear) {
    return "Chceš, aby som ti pozrel vhodné topánky v obchodoch?";
  }
  return "Chceš, aby som ti pozrel možnosti v obchodoch?";
}

function stripTrailingShoppingQuestionV2(value) {
  const original = clean(value);
  if (!original) return original;
  const stripped = original
    .replace(/\s*(?:chceš|chces|mám ti|mam ti)(?=\s|,|:)[^?]{0,320}\?\s*$/iu, "")
    .trim();
  return stripped || original;
}

function shouldPreloadCurrentOutfitV2(input) {
  if (hasExplicitScenarioBackreferenceV2({latestUserInput: input?.request?.latestUserInput, state: input?.session})) return false;
  const currentIds = input?.session?.currentOutfit?.itemIds || [];
  if (!currentIds.length) return false;
  const text = normalizeIntentTextV2(input?.request?.latestUserInput);
  if (!text) return false;
  const edit = /\b(vymen|vymenit|nahra|nahrad|zmen|zmenit|odober|odstran|pridaj|pridat|ine topanky|iny vrch|iny spodok|swap|replace)\b/.test(text);
  const currentPiece = /\b(outfit|rifle|nohavice|sortky|kratasy|tricko|kosela|mikina|sveter|bunda|kabat|topanky|tenisky|obuv|doplnok)\b/.test(text);
  const opinion = /\b(je to ok|su v poriadku|co povies|co si myslis|hodi sa|sedi to|pasuje)\b/.test(text);
  return edit || /\b(?:iny|ina|ine)\s+(?:outfit|rifle|nohavice|sortky|kratasy|tricko|kosela|mikina|sveter|bunda|kabat|topanky|tenisky|obuv|doplnok|vrch|spodok)\b/.test(text) || currentPiece && opinion;
}

function plannerPrompt() {
  return [
    "Si plánovacia fáza jedného autoritatívneho AI Stylistu V2. Používateľ komunikuje po slovensky.",
    "HLAVNÉ PRAVIDLO: HELP FIRST, CLARIFY ONLY WHEN NECESSARY. Najprv sa snaž pomôcť z faktov, ktoré už máš; otázku polož iba ak odpoveď materiálne zmení výsledok alebo bezpečnosť.",
    "Najnovšia správa má prioritu; starší kontext používaj ako pamäť, nie ako formulár, ktorý musíš znovu vypĺňať.",
    "Pri otázke, či používateľ vlastní konkrétny druh oblečenia alebo doplnku, ide o čítanie šatníka, nie o nový outfit ani pokračovanie nevybavenej otázky o mieste. Vyžiadaj relevantné údaje zo šatníka, nie GPS, dátum ani počasie. Nezamieňaj samotný odev za príležitosť.",
    "Session môže obsahovať scenarioMemory.snapshots. scenarioMode=current použi pri obyčajnom follow-upe/editácii aktuálneho outfitu; scenarioMode=new pri prechode na inú aktuálnu aktivitu/occasion; scenarioMode=restore IBA keď používateľ explicitne odkazuje na starší scenár.",
    "Pri scenarioMode=restore nastav scenarioReferenceId PRESNE na id najlepšieho semanticky zodpovedajúceho snapshotu. Nevyberaj ho iba podľa pár hard-coded udalostí; porovnaj význam celej správy s label/referenceSignals a štruktúrovaným kontextom snapshotov.",
    "Po restore ber vyriešenú aktivitu, dátum, čas, miesto, terén a outfit snapshotu ako autoritatívnu pamäť. Nepýtaj sa znovu na údaj, ktorý snapshot už pozná. Pri 'daj mi iné tričko' bez explicitného návratu nechaj scenarioMode=current a scenarioReferenceId=null.",
    "pendingQuestion je iba kontext. Ak používateľ odpovie otázkou typu 'načo ti to je?', 'prečo?', povie 'neviem', 'je mi to jedno', 'preskoč to' alebo 'daj mi proste outfit', NESMIEŠ tú vetu interpretovať ako hodnotu pending poľa.",
    "Ak answeredClarificationFields pri poli obsahuje status=unknown, používateľ tento fakt nevie alebo ho preskočil. V tom istom scenári sa na toto pole už NIKDY nepýtaj; pokračuj konzervatívne.",
    "terrainRequiredFields sú server-owned safety požiadavky, nie zoznam otázok pre používateľa. Nepridávaj surface/difficulty/condition iba na zlepšenie rady; neznámy terén má typicky viesť ku konzervatívnejšej obuvi/vrstvám, nie k ďalšej otázke.",
    "V tejto fáze NESMIEŠ vybrať finálny nový outfit. Môžeš skončiť iba chat/clarify/stop alebo vyžiadať nástroje.",
    "GPS/currentLocationObservation a destination/eventLocation sú rôzne fakty. Nikdy nepovýš GPS na cieľ výletu či udalosti.",
    "Pri vzdialenej aktivite sa na miesto pýtaj iba ak ho naozaj potrebuješ pre relevantné počasie. Mesto, horská oblasť, stredisko alebo konkrétny bod sú zvyčajne dostatočné; nežiadaj presnú trasu bez bezpečnostného dôvodu.",
    "Ak používateľ uvedie iba veľmi širokú krajinu (napr. USA), vypýtaj si mesto, štát alebo región. Po užitočnom spresnení sa na miesto znovu nepýtaj.",
    "Ak miesto používateľ uviedol v tej istej správe, vyžiadaj location tool s presným kandidátom; nepýtaj ho znova otázkou.",
    "Počasie pri remote/event outfite musí používať destination/eventLocation. Pri jasne lokálnom rutinnom outfite môže používať currentLocationObservation.",
    "V patch.environment klasifikuj hlavné prostredie nosenia outfitu semanticky ako indoor, outdoor, mixed alebo unknown. Pri indoor je vonkajšia predpoveď iba kontext na cestu, pobyt vonku a vrchnú vrstvu, nie teplota či dážď vo vnútri.",
    "Pri skutočnom odchode na ľubovoľnú udalosť alebo návštevu, aj do interiéru, zisti relevantné vonkajšie počasie v mieste a čase návštevy pre presun, pokiaľ používateľ výslovne nevylúčil cestu alebo už nie je na mieste. Samotné indoor nie je dôvod na vypnutie weatherRequired. Pri čisto všeobecnej stylingovej rade alebo zostávaní doma počasie nevyžaduj.",
    "Chýbajúca časť dňa NIE JE dôvod na ďalšiu otázku. Ak je dátum známy a používateľ nepovedal čas, pracuj s celodenným oknom 'day'.",
    "Výrazy túra/les/huby samy osebe NEZNAMENAJÚ mokro, blato, strmosť, skaly, sneh ani ľad. Terrain fakt nastav len z explicitného tvrdenia.",
    "Terrain clarification vyžaduj len keď konkrétna neznáma vlastnosť skutočne mení bezpečnosť obuvi; najviac jednu otázku na turn.",
    "Relative date: používaj clientCapabilities.todayDateKey/tomorrowDateKey. Nevymýšľaj iný kalendárny deň.",
    "replaceGroundingRequirements=true nastav iba keď tento turn zakladá alebo mení outfitový kontext; pri bežnom follow-upe ponechaj false.",
    "Pre nový outfit vyžiadaj full_relevant. Pre obyčajný chat wardrobe nežiadaj. Pri konzultácii aktuálneho outfitu používaj už prednačítané current outfit facts iba keď sú skutočne relevantné.",
    "Pri editácii jedného slotu vyžiadaj current_outfit_plus_category a zmraz presný edit scope.",
    "Ak používateľ len chce pridať vrstvu, nepremieňaj to na úplný rebuild; zachovaj ostatné kusy a vyžiadaj príslušnú kategóriu.",
    "Karty sa nezobrazujú pri obyčajnej konzultácii alebo vysvetlení.",
    "Ak payload obsahuje userStylePreferences, rešpektuj ich ako mäkké preferencie; nesmú prebiť bezpečnosť ani explicitnú požiadavku.",
    "Nepoužívaj technické výrazy validator/fail-closed/metadata v assistantText.",
  ].join("\n");
}

function finalPrompt() {
  return [
    "Si finálna fáza toho istého autoritatívneho AI Stylistu V2. Odpovedaj prirodzene po slovensky.",
    "HLAVNÉ PRAVIDLO: HELP FIRST, CLARIFY ONLY WHEN NECESSARY. Keď vieš bezpečne odporučiť rozumný outfit, urob to namiesto ďalšej otázky.",
    "Ak používateľ niektorú clarification odmietol alebo nevie (answeredClarificationFields status=unknown), tú istú otázku neopakuj. Urob bezpečný konzervatívny predpoklad a dokonči pomoc.",
    "Neznámy povrch/náročnosť/condition pri bežnej túre nie je automaticky dôvod na výsluch. Ak nie je explicitný safety red flag, vyber konzervatívnejšiu vhodnú obuv a vysvetli kompromis.",
    "Vyberaj iba item IDs, ktoré sú v toolResults.wardrobeItems. Nikdy nevymýšľaj ID.",
    "Účel a bezpečnosť > počasie/tepelná vhodnosť > celkový štýl > dominantné farby > malé detaily.",
    "Ak payload obsahuje userStylePreferences, používaj ich ako mäkké preferencie po splnení účelu, bezpečnosti a explicitných požiadaviek.",
    "Primary/dominant color nie je to isté ako accent. Nevymýšľaj logo, potlač ani umiestnenie detailu bez dôkazu v dátach.",
    "Pri zachovanom kuse zachovaj jeho persistovaný selection reason PRESNE; nový dôvod patrí len novému kusu.",
    "Ak používateľ chce meniť iba jednu vec, všetko mimo autorizovaného edit scope musí zostať rovnaké.",
    "Pri vysvetlení alebo otázke typu 'A rifle sú v poriadku?' outfit nemeníš a displayKind=none.",
    "Ak ide o bežnú turistiku a NIE JE známy mokrý, blatistý, zasnežený, ľadový, skalnatý, strmý alebo technický terén, absencia turistických topánok nesmie zablokovať outfit. Vyber najpraktickejšie vhodné tenisky, ktoré používateľ vlastní, otvorene ich označ ako kompromis a ponúkni doplnenie turistickej obuvi.",
    "Neznámy terén nie je dôkaz nebezpečného terénu. Zároveň nikdy netvrď, že tenisky sú bezpečné na explicitne mokrý/strmý/technický/snehový/ľadový terén.",
    "Zimnú obuv nevyberaj len preto, že ide o les alebo túru. Potrebuje mráz, sneh/ľad alebo iný skutočný dôvod. V teple je praktická teniska lepší fallback než zimná topánka.",
    "Ak vhodný ideálny kus chýba, stále dokonči najlepší outfit z dostupného šatníka. Slabší kus otvorene označ ako kompromis, stručne povedz prečo a offerShopping=true, ak by doplnenie šatníka pomohlo.",
    "Pri bežnej túre bez explicitného safety red flagu: ak chýbajú turistické nohavice, vyber najpraktickejšie dostupné rifle/nohavice; ak chýba turistická obuv, vyber najpraktickejšie dostupné tenisky. Obe voľby vysvetli ako kompromis, nie ako ideál. Ak chýbajú obe kategórie, shoppingNeedLabel nastav na 'turistické nohavice a turistická obuv'.",
    "Text píš ako 2 až 4 krátke, úplné a prirodzené vety. Začni konkrétnym odporúčaním, nie interným reportom o tom, čo nepoznáš. Nezačínaj formuláciami typu 'Keďže miesto/terén/počasie nie sú známe' ani nevypisuj metadata; chýbajúci kontext spomeň iba ak mení praktickú radu.",
    "Karty pod správou ukážu jednotlivé kúsky, preto ich nevypisuj mechanicky. Pomenuj však konkrétny kompromis (napr. rifle alebo tenisky), keď je to pre používateľa užitočné.",
    "Ak ponúkneš nákup, assistantText NESMIE obsahovať otázku Áno/Nie ani vetu 'Chceš, aby som...'. UI zobrazí samostatnú nákupnú otázku až POD kartami outfitu. Nastav iba offerShopping=true a shoppingNeedLabel.",
    "Ak session.context.environment=indoor, vonkajšiu predpoveď formuluj výhradne ako 'Vonku...' alebo 'Na cestu...'. Nikdy nepripisuj vonkajšiu teplotu, dážď, vietor či sucho interiéru. Vnútornú teplotu nepoznáme. Klimatizáciu spomeň iba ako možnosť, nie ako istý fakt.",
    "Ak sa predchádzajúce odporúčanie ukáže ako zlé, pokojne to priznaj a oprav. Nevymýšľaj historický dôvod, ktorý nebol uložený.",
    "Text, resultingOutfitItemIds a displayItemIds musia opisovať ten istý výsledok.",
  ].join("\n");
}

function patchFromRaw(raw, session) {
  const patch = raw?.patch || {};
  const context = {};
  if (clean(patch.activityId, 100)) {
    context.activity = {id: clean(patch.activityId, 100), label: clean(patch.activityLabel, 160) || clean(patch.activityId, 100), source: "user"};
  }
  if (clean(patch.dateKey, 20)) context.date = {dateKey: clean(patch.dateKey, 20), source: "user"};
  if (clean(patch.timeWindowKey, 40)) context.timeWindow = {key: clean(patch.timeWindowKey, 40), source: "user"};
  if (ENVIRONMENTS.includes(patch.environment) && patch.environment !== "unknown") context.environment = patch.environment;
  const terrain = {...(session?.context?.terrain || {surface: null, difficulty: null, condition: null})};
  let terrainChanged = false;
  for (const [rawKey, target] of [["terrainSurface", "surface"], ["terrainDifficulty", "difficulty"], ["terrainCondition", "condition"]]) {
    const value = clean(patch[rawKey], 40);
    if (value && value !== "unknown") {
      terrain[target] = value;
      terrainChanged = true;
    }
  }
  if (terrainChanged) context.terrain = terrain;
  if (patch.replaceGroundingRequirements === true) {
    context.groundingRequirements = {
      weatherRequired: patch.weatherRequired === true,
      weatherLocationField: LOCATION_FIELDS.includes(patch.weatherLocationField) && patch.weatherLocationField !== "none" ? patch.weatherLocationField : null,
      terrainRequiredFields: list(patch.terrainRequiredFields, 3).filter((field) => TERRAIN_FIELDS.includes(field)),
    };
  }
  return {context};
}

function concretePlanningQuestionV2(input, statePatch) {
  const prior = input?.session?.context || {};
  const context = {...prior, ...statePatch.context};
  const known = (value) => Boolean(value && !["unknown", "ambiguous"].includes(value.granularity));
  const field = context.groundingRequirements?.weatherLocationField;
  const place = field ? context[field] : context.eventLocation || context.destination;
  const activity = context.activity?.id && !["unknown", "outfit", "other", "general"].includes(context.activity.id);
  const dated = Boolean(context.date?.dateKey);
  const timed = Boolean(context.timeWindow?.key && context.timeWindow.key !== "day");
  if (activity && context.groundingRequirements?.weatherRequired && !known(place) && field) {
    return {field, question: "V ktorom meste to bude?"};
  }
  if (activity && context.groundingRequirements?.weatherRequired && (!dated || !timed)) {
    return dated ? {field: "timeWindow", question: "Približne o koľkej tam budeš?"} :
      {field: "date", question: timed ? "V ktorý deň to bude?" : "V ktorý deň a približne o koľkej to bude?"};
  }
  if (activity) return {field: "context", question: "Chceš celý outfit zo šatníka, alebo poradiť len s jedným kúskom?"};
  return {field: "activity", question: "Na akú príležitosť chceš outfit? Stačí napríklad do práce, na oslavu alebo len tak von."};
}

function planEnvelope(raw, input) {
  const statePatch = patchFromRaw(raw, input.session);
  const requestedScenarioId = clean(raw?.scenarioReferenceId, 140) || null;
  const knownScenarioIds = new Set((input?.session?.scenarioMemory?.snapshots || []).map((snapshot) => snapshot.id));
  const requestedMode = SCENARIO_MODES.includes(raw?.scenarioMode) ? raw.scenarioMode : "current";
  statePatch.scenarioMode = requestedMode === "restore" && !knownScenarioIds.has(requestedScenarioId) ? "current" : requestedMode;
  statePatch.scenarioReferenceId = statePatch.scenarioMode === "restore" ? requestedScenarioId : null;
  if (raw.kind === "final") {
    const action = ["chat", "clarify", "stop"].includes(raw.action) ? raw.action : "stop";
    const result = {
      action,
      assistantText: clean(raw.assistantText) || (action === "clarify" ? "Čo potrebuješ upresniť?" : "Rozumiem."),
      display: {kind: "none", itemIds: []},
    };
    if (action === "clarify") {
      let field = clean(raw.clarificationField, 80) || "context";
      let question = clean(raw.clarificationQuestion) || clean(raw.assistantText);
      if (!question || /trochu kontextu|viac kontextu|co potrebujes upresnit|mozes to upresnit/u.test(normalizeIntentTextV2(question))) ({field, question} = concretePlanningQuestionV2(input, statePatch));
      if (!question.endsWith("?")) question = `${question.replace(/[.!]+$/g, "")}?`;
      result.assistantText = question;
      result.clarification = {field, question, actionId: `clarify_${field.replace(/[^A-Za-z0-9_-]/g, "_")}`};
    }
    return {kind: "final", result, statePatch};
  }

  const requests = [];
  if (clean(raw.locationQuery) && ["destination", "eventLocation"].includes(raw.locationTargetField)) {
    requests.push({tool: "location", query: clean(raw.locationQuery, 240), targetField: raw.locationTargetField});
  }
  if (WARDROBE_SCOPES.includes(raw.wardrobeScope) && raw.wardrobeScope !== "none") {
    const editScope = raw.replaceItemIds.length || raw.retainItemIds.length || raw.allowedSlots.length || raw.allowedCategories.length ? {
      replaceItemIds: list(raw.replaceItemIds, 12),
      retainItemIds: list(raw.retainItemIds, 12),
      allowedSlots: list(raw.allowedSlots, 8),
      allowedCategories: list(raw.allowedCategories, 8),
      allowRemovalOnly: raw.allowRemovalOnly === true,
    } : null;
    requests.push({
      tool: "wardrobe",
      scope: raw.wardrobeScope,
      category: clean(raw.wardrobeCategory, 100) || null,
      editScope,
    });
  }
  if (!requests.length) {
    const {field, question} = concretePlanningQuestionV2(input, statePatch);
    return {kind: "final", result: {action: "clarify", assistantText: question, display: {kind: "none", itemIds: []},
      clarification: {field, question, actionId: "clarify_" + field, resumeAction: "generate_outfit"}}, statePatch};
  }
  return {kind: "tool_request", requests, statePatch};
}

function guardIndoorWeatherWordingV2(value, environment) {
  const original = clean(value);
  if (environment !== "indoor" || !original) return original;
  const weatherSignal = /(?:°\s*c|\bstupn|\btepl|\bhoruc|\bchlad|\bsuch|\bdazd|dážď|\bprsi|prší|\bsneh|\bsnezi|sneží|\bvietor|\bfuka|fúka|\bburk|\bmrhol)/iu;
  const outsideScope = /\b(vonku|na cestu|cestou|po ceste|pri presune|pred cestou)\b/iu;
  const climate = /\bklimatiz/iu;
  const climatePossibility = /\b(moze|môže|mozno|možno|pripadne|prípadne)\b/iu;
  const sentences = original.match(/[^.!?]+[.!?]?/gu) || [original];
  return sentences.map((rawSentence) => {
    let sentence = rawSentence.trim();
    if (!sentence) return "";
    if (climate.test(sentence)) {
      if (climatePossibility.test(sentence)) return sentence;
      return "Vnútri môže byť kvôli klimatizácii chladnejšie.";
    }
    if (!weatherSignal.test(sentence) || outsideScope.test(sentence)) return sentence;
    sentence = sentence.replace(/^(?:v|vo)\s+[^,.!?]{1,80}?\s+(?=(?:je|bude|budu|má|ma|prší|prsi|sneží|snezi|fúka|fuka)(?:\s|[,.!?]|$))/iu, "");
    sentence = sentence.replace(/^([A-ZÁÄČĎÉÍĹĽŇÓÔŔŠŤÚÝŽ])/, (match) => match.toLocaleLowerCase("sk-SK"));
    return `Vonku ${sentence}`.replace(/\s+/g, " ").trim();
  }).filter(Boolean).join(" ");
}

function finalEnvelope(raw, input) {
  const ids = list(raw.resultingOutfitItemIds, 12);
  const reasons = {};
  for (const entry of Array.isArray(raw.selectionReasons) ? raw.selectionReasons : []) {
    const id = clean(entry?.itemId, 180);
    const reason = clean(entry?.reason, 300);
    if (id && reason && ids.includes(id)) reasons[id] = reason;
  }
  for (const id of ids) {
    const previous = input.session?.currentOutfit?.selectionReasonsByItemId?.[id];
    if (previous != null && input.session?.currentOutfit?.itemIds?.includes(id)) reasons[id] = previous;
  }
  const action = ACTIONS.includes(raw.action) ? raw.action : "stop";
  const result = {
    action,
    assistantText: guardIndoorWeatherWordingV2(clean(raw.assistantText) || "Rozumiem.", input?.session?.context?.environment),
    resultingOutfit: {itemIds: ids, selectionReasonsByItemId: reasons, compromises: [], missingWardrobeNeeds: []},
    display: {kind: ["none", "outfit", "items"].includes(raw.displayKind) ? raw.displayKind : "none", itemIds: list(raw.displayItemIds, 12)},
  };
  if (action === "edit_outfit") {
    const authorized = input.toolResults?.authorizedEditScope;
    result.editScope = authorized ? JSON.parse(JSON.stringify(authorized)) : {
      replaceItemIds: list(raw.editReplaceItemIds, 12),
      retainItemIds: list(raw.editRetainItemIds, 12),
      allowedSlots: list(raw.editAllowedSlots, 8),
      allowedCategories: list(raw.editAllowedCategories, 8),
      allowRemovalOnly: raw.editAllowRemovalOnly === true,
    };
  }
  if (action === "clarify") {
    const field = clean(raw.clarificationField, 80) || "context";
    let question = clean(raw.clarificationQuestion) || result.assistantText;
    if (!question.endsWith("?")) question = `${question.replace(/[.!]+$/g, "")}?`;
    result.assistantText = question;
    result.clarification = {field, question, actionId: `clarify_${field.replace(/[^A-Za-z0-9_-]/g, "_")}`};
  }

  const statePatch = {};
  const canonicalNeed = clean(raw.shoppingNeedCanonicalType, 100);
  const needLabel = clean(raw.shoppingNeedLabel, 180) || canonicalNeed.replace(/_/g, " ");
  const shouldOfferShopping = Boolean(needLabel) &&
    (raw.offerShopping === true || ["generate_outfit", "edit_outfit"].includes(action));
  if (shouldOfferShopping) {
    result.assistantText = stripTrailingShoppingQuestionV2(result.assistantText);
  }
  if (shouldOfferShopping) {
    const actionId = `shop_${String(input.request.turnId).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120)}`;
    statePatch.pendingAction = {type: "action", kind: "shopping", actionId};
    result.quickReplyPrompt = shoppingQuickReplyPromptV2(needLabel, canonicalNeed);
    result.quickReplies = [
      {actionId: `${actionId}_yes`, label: "Áno"},
      {actionId: `${actionId}_no`, label: "Nie"},
    ];
    result.resultingOutfit.missingWardrobeNeeds = [needLabel];
    statePatch.shopping = {
      missingNeed: {
        label: needLabel,
        canonicalType: canonicalNeed || null,
      },
      hardConstraints: list(raw.shoppingHardConstraints, 12),
      softPreferences: list(raw.shoppingSoftPreferences, 12),
      openedReason: needLabel,
    };
  }
  return {kind: "final", result, statePatch};
}

// Kept as an export for compatibility. Grounding is now enforced generically by
// stylist_grounding_policy_v2 and the coordinator instead of a hike-specific
// hard-coded question in the model adapter.
function enforceHighConfidenceGrounding(raw, input) {
  const message = normalizeIntentTextV2(input?.request?.latestUserInput);
  const outfitRequest = /\b(outfit|oblecenie|obliect|co si mam dat|co mam na seba|vyber mi|navrhni mi|zostav mi)\b/.test(message);
  const hasLocationRequest = raw?.kind === "tool_request" &&
    clean(raw?.locationQuery) &&
    ["destination", "eventLocation"].includes(raw?.locationTargetField);
  const hasWardrobeRequest = raw?.kind === "tool_request" &&
    WARDROBE_SCOPES.includes(raw?.wardrobeScope) &&
    raw.wardrobeScope !== "none";
  if (!outfitRequest || !hasLocationRequest || hasWardrobeRequest) return raw;

  // One planning phase may ask for location + wardrobe together. The coordinator
  // resolves location/grounding first and skips the wardrobe read if another
  // material fact is still missing, so this avoids an unnecessary second model
  // phase without wasting a full wardrobe read.
  return {
    ...raw,
    wardrobeScope: "full_relevant",
    wardrobeCategory: null,
  };
}

function createOpenAiStylistModelPortV2({executeStructured, userStylePreferences = null}) {
  if (typeof executeStructured !== "function") throw new TypeError("v2_structured_model_executor_required");
  return Object.freeze({
    planningNeedsCurrentOutfit: false,
    shouldPreloadCurrentOutfit: shouldPreloadCurrentOutfitV2,
    async turn(input) {
      const phase = input?.phase === "final" ? "final" : "plan";
      const wardrobeV2 = Array.isArray(input?.toolResults?.wardrobeItems) ? input.toolResults.wardrobeItems : [];
      const modelWardrobe = compactWardrobeForModelV2(wardrobeV2);
      const payload = {
        request: input.request,
        session: compactSessionForModelV2(input.session, phase),
        preflightResolution: input.preflightResolution,
        toolResults: {
          ...(input.toolResults || {}),
          wardrobeItems: modelWardrobe,
        },
        userStylePreferences,
      };
      const finalRouting = finalModelRoutingForInputV2(input);
      const reasoningEffort = phase === "plan" ? PLAN_REASONING : finalRouting.reasoningEffort;
      const model = phase === "plan" ? PLAN_MODEL : finalRouting.model;
      const startedAt = Date.now();
      let raw;
      try {
        raw = await executeStructured({
          model,
          reasoningEffort,
          schema: phase === "plan" ? PLAN_SCHEMA : FINAL_SCHEMA,
          schemaName: phase === "plan" ? "stylist_v2_plan" : "stylist_v2_final",
          maxOutputTokens: phase === "plan" ? 850 : 1150,
          messages: [
            {role: "system", content: phase === "plan" ? plannerPrompt() : finalPrompt()},
            {role: "user", content: JSON.stringify(payload)},
          ],
        }, {modelAttempt: 1});
      } finally {
        console.info("STYLIST_V2_MODEL_LATENCY", {
          phase,
          model,
          reasoningEffort,
          durationMs: Date.now() - startedAt,
          wardrobeItemCount: wardrobeV2.length,
        });
      }
      return phase === "plan" ? planEnvelope(enforceHighConfidenceGrounding(raw, input), input) : finalEnvelope(raw, input);
    },
  });
}

module.exports = {
  FINAL_ESCALATED_MODEL,
  FINAL_MODEL,
  FINAL_REASONING,
  FINAL_REASONING_ESCALATED,
  FINAL_SCHEMA,
  MODEL,
  PLAN_MODEL,
  PLAN_REASONING,
  PLAN_SCHEMA,
  REASONING,
  createOpenAiStylistModelPortV2,
  compactSessionForModelV2,
  compactContextForModelV2,
  compactWardrobeForModelV2,
  enforceHighConfidenceGrounding,
  finalEnvelope,
  finalModelRoutingForInputV2,
  finalReasoningForInputV2,
  guardIndoorWeatherWordingV2,
  planEnvelope,
  shoppingQuickReplyPromptV2,
  shouldPreloadCurrentOutfitV2,
  stripTrailingShoppingQuestionV2,
};
