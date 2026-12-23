"use strict";

const {formatTemperatureRangeSkV2} = require("./stylist_temperature_text_v2");
const {knownWardrobeRatingV2} = require("./stylist_wardrobe_rating_v2");
const {isHikingTechnicalFootwearV2, requiresHikingTechnicalFootwearV2} = require("./stylist_turn_validator_v2");
const {groundSignalV2, footwearPreferenceV2, everydayClosedFootwearV2, ordinaryColdRainFootwearV2} = require("./stylist_ground_evidence_v2");

const MID_TYPES = /(?:hoodie|sweater|cardigan|sweatshirt|fleece|pullover)/;
const OUTER_TYPES = /(?:jacket|parka|anorak|coat|shell|windbreaker)/;
const BOTTOM_SKIP_IN_COLD = /(?:shorts|swim|skirt)/;
const IMPRACTICAL_FOOTWEAR = /(?:heel|pumps|loafer|sandal|flip_flop|slipper|dress_shoe)/;

function clean(value, max = 140) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function garmentType(item) {
  return clean(item.canonicalType).toLowerCase();
}

function supportsSlot(item, slot) {
  return Array.isArray(item.bodySlots) && item.bodySlots.includes(slot);
}

function warmth(item) {
  const rating = knownWardrobeRatingV2(item.warmth);
  return rating === null ? null : Math.max(0, Math.min(5, rating));
}

function warmthFit(item, cold, mildTarget) {
  const rating = warmth(item);
  // Unknown is not a recorded low-warmth rating. Prefer evidence when
  // otherwise comparable, without excluding the only available option.
  if (rating === null) return cold ? -1 : -mildTarget - 1;
  return cold ? rating : -Math.abs(rating - mildTarget);
}

function best(items, accept, score) {
  const suitable = items.filter(accept);
  return suitable.sort((left, right) => score(right) - score(left) ||
    left.id.localeCompare(right.id))[0] || null;
}

function upperRole(item) {
  if (!supportsSlot(item, "upper_body")) return null;
  const type = garmentType(item);
  if (["outer", "shell"].includes(item.layerPosition) || OUTER_TYPES.test(type)) return "outer";
  if (item.layerPosition === "mid" || MID_TYPES.test(type)) return "mid";
  return "base";
}

// Forecast cells describe an area, not the state of a trail or the depth of
// snow on an individual hill. Missing precipitation series are never zeros.
function nearbyWeatherV2(context) {
  const w = context.weather?.snapshot;
  const location = context[context.groundingRequirements?.weatherLocationField] || context.eventLocation || context.destination;
  const name = clean(location?.label).split(",")[0];
  if (!w || !Number.isFinite(w.representativeTempC)) {
    return "Predpoveď pre toto miesto nemám. Pred odchodom si over počasie aj podmienky priamo na mieste.";
  }
  const range = formatTemperatureRangeSkV2(w.minTempC, w.maxTempC, w.representativeTempC);
  const time = w.exactLocalTime ? " na " + w.exactLocalTime : "";
  const place = name ? " (" + name + ")" : "";
  const conditions = [w.willSnow ? "sneženie" : w.willRain ? "možný dážď" : null,
    w.isWindy ? "silnejší vietor" : null].filter(Boolean);
  const forecast = "Predpoveď pre okolie" + place + time + " uvádza približne " + range +
    (conditions.length ? " a " + conditions.join(" aj ") : "") + ".";
  const rain = groundSignalV2(context) === "wet" || (context.activity?.id === "sledding" && w.recentRainMm > 0);
  const snow = w.recentSnowfallCm > 0 || w.groundHistory?.snowfallCm > 0 || w.localSnowDepthM > 0;
  if (context.activity?.id === "sledding") {
    const cover = snow ? "V okolí môže ešte ležať sneh. Či ho je na kopci dosť na sánkovanie, si over na mieste." :
      "Či je na kopci dosť snehu na sánkovanie, si over priamo na mieste.";
    return [forecast, rain ? "Po daždi z predošlých dní môže byť povrch mokrý." : "", cover]
      .filter(Boolean).join(" ");
  }
  const ground = snow ? "Miestami môže zostať sneh. Stav povrchu si over priamo na mieste." :
    rain ? context.terrain?.surface === "grass" ? "Tráva môže byť po dažďoch ešte mokrá a miestami blatistá." :
      ["trail", "forest_floor"].includes(context.terrain?.surface) ? "Nespevnený povrch môže byť po daždi ešte mokrý alebo blatistý." :
      ["wet", "muddy", "standing_water"].includes(context.terrain?.condition) ? "Po predchádzajúcich dažďoch môže mokrý povrch zostať šmykľavý." :
      "Ak budeš na tráve alebo nespevnenom povrchu, po daždi tam môže byť ešte mokro a blato." :
      groundSignalV2(context) === "unknown" ? "O predošlých zrážkach nemám úplné údaje, povrch si over na mieste." :
      "Stav povrchu sa z predpovede nedá spoľahlivo určiť.";
  return forecast + " " + ground;
}

function normalizedEventText(value) {
  return String(value || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim();
}

// Stable club palettes from the clubs' own home-kit descriptions.
// Man United: manutd.com/en/news/adidas-and-manchester-united-unveil-new-red-home-kit-for-2016-17
// Chelsea: chelseafc.com/en/news/article/lion-takes-pride-of-place-as-new-chelsea-home-kit-set-loose
const STADIUM_CLUBS = Object.freeze([
  {name: "Manchester United", short: "United", aliases: /\b(?:manchester(?:u|i)? united|man united|man utd|manutd)\b/u,
    contextAlias: /\b(?:na|za|fandim(?: timu)?) united\b/u, place: /\bmanchester\w*\b/u, colors: /\b(?:red|cerven\w*)\b/u,
    accent: "červený", mark: /\b(?:manchester united|man united|man utd|manutd)\b/u},
  {name: "Chelsea FC", short: "Chelsea", aliases: /\bchelsea\b/u, colors: /\b(?:blue|modr\w*)\b/u,
    accent: "modrý", mark: /\bchelsea\b/u},
]);

function homeClubPaletteV2(intentSummary, context) {
  const intent = normalizedEventText(intentSummary);
  const event = normalizedEventText([intent, context?.activity?.id, context?.activity?.label].join(" "));
  if (!/\b(?:zapas\w*|stadion\w*|futbal\w*|football\w*|match|fanusik\w*)\b/u.test(event) ||
      /\b(?:hrat|hram|trening\w*)\b/u.test(intent)) return null;
  const place = normalizedEventText([context?.eventLocation?.label, context?.destination?.label].join(" "));
  if (/\b(?:nefandim|nikomu|neutraln\w*|bez klubov\w*)\b/u.test(intent)) return null;
  const explicit = intent.match(/\b(?:fandim(?: timu)?|drzim palce)\s+(.+)$/u)?.[1];
  const preference = explicit || intent;
  if (!explicit && /\b(?:proti|vs|versus)\b/u.test(intent)) return null;
  const matches = STADIUM_CLUBS.filter((club) => club.aliases.test(preference) ||
    club.contextAlias?.test(intent) && club.place?.test(intent + " " + place));
  return matches.length === 1 ? matches[0] : null;
}

function clubWardrobeContextV2({action, intentSummary, context, wardrobeItems}) {
  const club = action === "generate_outfit" ? homeClubPaletteV2(intentSummary, context) : null;
  const event = normalizedEventText([intentSummary, context?.activity?.id, context?.activity?.label].join(" "));
  const stadium = action === "generate_outfit" && /\b(?:zapas\w*|stadion\w*|futbal\w*|football\w*|hokej\w*|sports match|match)\b/u.test(event) &&
    !/\b(?:hrat|hram|trening\w*)\b/u.test(event);
  if (!stadium && !club) return {wardrobeItems, preference: null};
  if (!club) {
    return {wardrobeItems: wardrobeItems.filter((item) => {
      const description = normalizedEventText([item.name, item.stylingVisualEvidence].join(" "));
      return !STADIUM_CLUBS.some((known) => known.mark.test(description) && !/\bchelsea boots\b/u.test(description)) &&
        !/\b(?:klubov\w+ (?:znak\w*|log\w*|erb\w*|dres\w*)|futbalov\w+ dres\w*|club crest|team logo)\b/u.test(description);
    }), preference: "Bez potvrdeného tímu zvoľ neutrálne kúsky bez výrazných klubových znakov. Nepripisuj divákovi klubové fanúšikovstvo."};
  }
  const filtered = wardrobeItems.filter((item) => {
    if (!supportsSlot(item, "upper_body")) return true;
    const markText = normalizedEventText([item.name, item.stylingVisualEvidence].join(" "));
    return !STADIUM_CLUBS.some((another) => another !== club && another.mark.test(markText));
  });
  return {wardrobeItems: filtered, preference: `Na zápas ${club.name} môžeš dať prednosť dostupnému klubovému kúsku alebo kúsku v klubovej farbe (${club.accent} akcent), ak sa hodí k outfitu a počasiu. Nie je to povinné.`};
}

function colorMatchesClubV2(item, club) {
  if (!supportsSlot(item, "upper_body")) return false;
  const palette = normalizedEventText([item.name, ...(Array.isArray(item.colors) ? item.colors : [])].join(" "));
  return club.colors.test(palette);
}

// Give the occasion its own sentence, independent of the model's weather copy.
// Only call a garment fanwear if evidence for the selected item names that club.
function spectatorStylingLineV2({action, context, intentSummary, wardrobeItems, selectedIds}) {
  if (action !== "generate_outfit") return "";
  const intent = normalizedEventText([intentSummary, context.activity?.id, context.activity?.label].join(" "));
  if (/\b(?:hrat|hram|trening\w*|training)\b/u.test(intent)) return "";
  const match = /\b(?:zapas\w*|stadion\w*|match|kickoff|fanusik\w*|spectator\w*)\b/u.test(intent);
  const sports = /\b(?:futbal\w*|football\w*|soccer|hokej\w*|hockey|basketbal\w*|rugby)\b/u.test(intent);
  if (!match && !sports) return "";
  if (/\b(?:nefandim|nikomu|neutraln\w*|bez klubov\w*)\b/u.test(intent)) {
    return "Na zápas som zvolil neutrálnu kombináciu bez klubových znakov.";
  }

  for (const id of selectedIds) {
    const item = wardrobeItems.find((candidate) => candidate.id === id);
    if (!item || !supportsSlot(item, "upper_body")) continue;
    const evidence = clean(item.stylingVisualEvidence, 380);
    const marks = [...evidence.matchAll(/\b(?:log\p{L}*|znak\p{L}*|nápis\p{L}*|erb\p{L}*)\s+(?:klubu\s+)?((?:\p{Lu}[\p{L}0-9.-]*)(?:[ \t]+\p{Lu}[\p{L}0-9.-]*){0,3})/gu)];
    const club = marks.map((mark) => mark[1].replace(/[.-]+$/u, "")).find((value) => {
      const phrase = normalizedEventText(value).replace(/\s+(?:fc|cf|sc|hc)$/u, "");
      return phrase.length >= 4 && (" " + intent + " ").includes(" " + phrase + " ");
    });
    if (club) {
      const garment = clean(item.name, 85);
      const label = garment ? garment[0].toLowerCase() + garment.slice(1) : "klubový kúsok";
      return `Na zápas by som postavil outfit okolo klubového kúsku: ${label} s označením ${club}.`;
    }
  }
  const palette = homeClubPaletteV2(intentSummary, context);
  const accent = palette && selectedIds.map((id) => wardrobeItems.find((item) => item.id === id))
    .find((item) => item && colorMatchesClubV2(item, palette));
  const name = clean(accent?.name, 85);
  if (name) return `Na zápas by som dal ${name[0].toLowerCase() + name.slice(1)}. Farebne ladí s ${palette.short}, aj keď to nie je dres.`;
  return match ? "Na zápas by som zvolil túto kombináciu zo šatníka." : "";
}

function ordinaryBootChoiceLineV2(shoe, wardrobeItems, context, signal) {
  if (!shoe || !ordinaryColdRainFootwearV2(context, wardrobeItems) || !/boot/u.test(garmentType(shoe))) return "";
  const closedSneakers = wardrobeItems.find((item) => item.id !== shoe.id &&
    /sneaker|trainer/u.test(garmentType(item)) && supportsSlot(item, "feet") && everydayClosedFootwearV2(item));
  const rating = warmth(shoe);
  const warmBoots = /winter|snow/u.test(garmentType(shoe)) || (rating !== null && rating >= 4);
  const name = clean(shoe.name, 70);
  const label = name ? name[0].toLowerCase() + name.slice(1) : "čižmy";
  const detail = `Vybral som ${label}, lebo sú uzavreté` +
    (signal === "wet" ? " a povrch môže byť po daždi ešte mokrý." : ".");
  const warmthNote = warmBoots ? " Pri tejto teplote zateplenie nie je nutné." : "";
  const alternative = closedSneakers ?
    " Ak pôjdeš najmä po chodníkoch, uzavreté tenisky zo šatníka sú ľahšia alternatíva, pokiaľ sa na mokrom nešmýkajú." : "";
  return detail + warmthNote + alternative;
}

// If every generated sentence mixes style with unverified surface or
// weather claims, keep the safe weather copy and explain the actual cut.
function hotWeatherStylingV2(context, wardrobeItems, selectedIds) {
  const temperature = context.weather?.snapshot?.representativeTempC;
  if (!Number.isFinite(temperature) || temperature < 28) return "";
  const worn = wardrobeItems.filter((item) => selectedIds.includes(item.id));
  const shortBottom = worn.some((item) => supportsSlot(item, "lower_body") && /(?:^|_)shorts(?:_|$)/.test(garmentType(item)));
  const lightCut = worn.find((item) => supportsSlot(item, "upper_body") &&
    /^(?:tank_top|sleeveless_top|muscle_tank|t_shirt|short_sleeve_t_shirt)$/.test(garmentType(item)));
  if (!shortBottom || !lightCut || worn.some((item) => ["mid", "outer"].includes(upperRole(item)))) return "";
  const top = /tank|sleeveless/.test(garmentType(lightCut)) ? "tielko" : "tri\u010dko";
  return "Do tak\u00e9ho tepla by som si dal " + top + " a kra\u0165asy.";
}

// If the safety filter removes every sentence, provide a concrete explanation
// from the actual selected layers, not a second unreviewed model call.
function groundedLayerStylingV2(context, wardrobeItems, selectedIds) {
  const worn = wardrobeItems.filter(item => selectedIds.includes(item.id));
  const layers = new Set(worn.map(upperRole).filter(Boolean));
  const temp = context.weather?.snapshot?.representativeTempC;
  const cold = Number.isFinite(temp) && temp <= 10 || context.weather?.snapshot?.willSnow === true;
  if (cold && layers.has("base") && layers.has("mid") && layers.has("outer")) {
    return "Tri vrstvy ti pomôžu udržať teplo. Pri pohybe môžeš vrchnú vrstvu podľa potreby rozopnúť alebo odložiť.";
  }
  if (cold && layers.has("base") && layers.has("outer")) {
    return "Spodná a vrchná vrstva sa dobre dopĺňajú, vrchnú môžeš podľa potreby odložiť.";
  }
  if (layers.has("base") && layers.has("mid")) {
    return "Dve vrstvy ti dávajú možnosť prispôsobiť oblečenie tomu, ako intenzívne sa budeš hýbať.";
  }
  return "";
}

function outdoorRecommendationV2({rendered, action, state, wardrobeItems, selectedIds}) {
  const {context} = state;
  const signal = groundSignalV2(context);
  const classic = ["foraging", "outdoor_terrain", "sledding"].includes(context.activity?.id);
  const shoe = wardrobeItems.find((item) => selectedIds.includes(item.id) && supportsSlot(item, "feet"));
  const ordinaryBootChoice = action === "generate_outfit" ? ordinaryBootChoiceLineV2(shoe, wardrobeItems, context, signal) : "";
  const hikingRisk = context.activity?.id === "hiking" &&
    (["snow", "wet"].includes(signal) || context.weather?.snapshot?.willSnow === true ||
      requiresHikingTechnicalFootwearV2({context: {...context, terrain: context.terrain || {}}}));
  if (!signal && !hikingRisk) {
    const sentences = String(rendered || "").split(/(?<=[.!?])\s+/u);
    const safeText = sentences.filter((s) => !/(?:\bnebez\.|blat(?:o|ist)|rozmočen)/iu.test(s))
      .filter((s) => !ordinaryBootChoice || !/(?:obuv|topán|tenis[k]|čižm|kompromis)/iu.test(s)).join(" ");
    return [safeText, ordinaryBootChoice].filter(Boolean).join(" ") ||
      "Vybral som kúsky podľa tvojho plánu.";
  }
  const editing = action === "edit_outfit";
  const changedShoes = editing && shoe && !state.currentOutfit.itemIds.includes(shoe.id);
  // Keep the styling explanation. Own the weather and footwear claims here
  // even if the language model tries to guarantee safety or snow cover.
  let styling = String(rendered || "").split(/(?<=[.!?])\s+/u)
    .map((s) => s.trim()).filter((s) => s && !/[?°]/u.test(s) && !/\bnebez\.$/iu.test(s) &&
      !/(?:terén|chodník|blat|mokr|such[ýáéo]|sneh|snež|ľad|povrch|svah|kopci|bezpeč|zaruč|šmyk|priľnav|obuv|topán|tenis[k]|čižm|počas|predpove|teplot|dážď|daž[ďd]|prš|vietor|vet[re]|nepremok)/iu.test(s))
    .slice(0, 2).join(" ");
  if (!styling && !editing && !hikingRisk) styling = groundedLayerStylingV2(context, wardrobeItems, selectedIds);
  if (editing && !changedShoes && !hikingRisk) return styling || "Vymenil som len vybrané kúsky. Zvyšok zostáva.";
  // Snow or rain data do not prove the exact trail state. For a mountain
  // hike, however, warmth alone never proves a casual boot can handle it.
  // Rebuild the safety explanation removed by the prose filter, independently
  // of whether ordinary city-boot preference scored the selected shoe highly.
  if (hikingRisk) {
    const worn = wardrobeItems.filter(item => selectedIds.includes(item.id));
    const layers = worn.some(item => upperRole(item) === "base") &&
      worn.some(item => upperRole(item) === "mid") && worn.some(item => upperRole(item) === "outer");
    const cold = context.weather?.snapshot?.representativeTempC <= 8 || context.weather?.snapshot?.willSnow === true;
    const explanation = styling || (!editing && cold && layers ?
      "Tri vrstvy ti pomôžu regulovať teplo pri pohybe aj pri prestávkach." : "");
    const snow = signal === "snow" || context.weather?.snapshot?.willSnow === true ||
      ["snow", "ice"].includes(context.terrain?.condition);
    const condition = snow ? "zasnežený alebo zľadovatený terén" : "mokrý alebo náročný terén";
    const caution = !shoe ? "V šatníku chýba obuv. Na túru si zabezpeč vhodnú turistickú obuv." :
      isHikingTechnicalFootwearV2(shoe) ?
        "Aj pri turistickej obuvi si pred odchodom over priľnavosť, odolnosť a výbavu podľa skutočného stavu trasy." :
        `Zobrazené topánky sú len kompromis na bezpečný presun, nie na ${condition}. Nemám potvrdenú ich priľnavosť ani odolnosť voči vode. Na takú trasu zvoľ vhodnú turistickú obuv a výbavu podľa podmienok.`;
    return [explanation, editing ? "" : nearbyWeatherV2(context), caution].filter(Boolean).join(" ");
  }
  if (!classic) {
    const clothing = styling || (!editing ? hotWeatherStylingV2(context, wardrobeItems, selectedIds) : "");
    if (ordinaryBootChoice) return [clothing, nearbyWeatherV2(context), ordinaryBootChoice].filter(Boolean).join(" ");
    // History describes an area, not proof of an unpaved venue. An unknown
    // surface warrants a conditional caution, not a definitive compromise.
    const conditionalWetRisk = signal === "wet" && !context.terrain?.surface &&
      !["wet", "muddy", "standing_water", "snow", "ice"].includes(context.terrain?.condition) &&
      !["hiking", "foraging", "outdoor_terrain", "sledding"].includes(context.activity?.id);
    const footwear = !shoe ? "V šatníku chýba obuv. Zvoľ uzavreté topánky podľa povrchu." :
      ["snow", "wet"].includes(signal) && footwearPreferenceV2(shoe, context) <= 0 ?
        conditionalWetRisk ? "Ak pôjdeš mimo spevnených chodníkov, pri týchto topánkach si over priľnavosť a odolnosť voči vode." :
          "Táto obuv je kompromis: zo šatníka neviem potvrdiť, že podrážka drží na mokrom povrchu alebo že topánky neprepustia vodu." : "";
    const w = context.weather?.snapshot;
    const warmWetIdeal = footwear && context.terrain?.surface === "grass" && signal === "wet" &&
      Number.isFinite(w?.representativeTempC) && w.representativeTempC >= 22 &&
      Number.isFinite(w.minTempC) && w.minTempC >= 18 && w.willSnow === false ?
      "Na teplý deň na tráve po daždi by som volil ľahké uzavreté topánky s priľnavou podrážkou, nie zateplenú obuv." : "";
    return [warmWetIdeal, clothing, nearbyWeatherV2(context), footwear].filter(Boolean).join(" ");
  }
  const caution = !shoe ? "Obuv v šatníku chýba. Na túto aktivitu si zabezpeč vhodné topánky." :
    isHikingTechnicalFootwearV2(shoe) ? "Priľnavosť podrážky si over podľa skutočného povrchu." :
      context.activity.id === "sledding" && /winter_boots|snow_boots/.test(garmentType(shoe)) ?
        "Pri zimnej obuvi si ešte over priľnavosť a odolnosť voči vode." :
        context.activity.id === "sledding" ?
          "Zobrazená obuv je kompromis na presun. Na sneh ju neodporúčam, zvoľ zateplenú obuv s priľnavou podrážkou." :
          "Túto obuv ber len ako kompromis na suchý, ľahký úsek. Do blata zvoľ pevnú obuv s priľnavou podrážkou.";
  return [editing && !styling ? "Mením obuv." : styling, editing ? "" : nearbyWeatherV2(context), caution]
    .filter(Boolean).join(" ");
}

function buildHikingWardrobeCompromiseV2(state, field, wardrobeItems) {
  const items = (Array.isArray(wardrobeItems) ? wardrobeItems : [])
    .filter((item) => item?.id && Array.isArray(item.bodySlots));
  const weather = state.context.weather?.snapshot || {};
  const temp = weather.representativeTempC;
  const cold = (Number.isFinite(temp) && temp < 12) || weather.willSnow === true ||
    ["snow", "ice"].includes(state.context.terrain?.condition);
  const wet = weather.willRain === true || ["wet", "muddy"].includes(state.context.terrain?.condition);
  const upper = best(items, (item) => upperRole(item) === "base", (item) => warmthFit(item, cold, 1));
  const mid = cold || !upper ? best(items, (item) => upperRole(item) === "mid",
    (item) => warmthFit(item, cold, 2)) : null;
  const outer = cold || wet || !upper && !mid ? best(items, (item) => upperRole(item) === "outer",
    (item) => warmthFit(item, cold, 1) + (wet &&
      /(?:rain|waterproof|shell)/.test(garmentType(item)) ? 5 : 0)) : null;
  const bottom = best(items, (item) => supportsSlot(item, "lower_body"),
    (item) => warmthFit(item, cold, 1) - (cold && BOTTOM_SKIP_IN_COLD.test(garmentType(item)) ? 10 : 0));
  const whole = !upper || !bottom ? best(items, (item) => supportsSlot(item, "full_body"),
    (item) => warmthFit(item, cold, 1)) : null;
  const footwear = best(items, (item) => supportsSlot(item, "feet"), (item) => {
    const type = garmentType(item);
    const technical = isHikingTechnicalFootwearV2(item) ? 30 : 0;
    const closed = /(?:boots?|trail|trekking|hiking|sneakers)/.test(type) ? 5 : 0;
    const impractical = IMPRACTICAL_FOOTWEAR.test(type) ? 18 : 0;
    return technical + closed + warmthFit(item, cold, 1) - impractical;
  });

  const cards = new Map();
  const add = (item, reason) => { if (item && !cards.has(item.id)) cards.set(item.id, reason); };
  add(whole || upper, whole ? "Dostupný jednodielny základ zostavy." : "Najvhodnejšia dostupná základná vrstva.");
  add(mid, "Dostupná stredná vrstva, ak bude chladno.");
  add(outer, "Najvhodnejšia dostupná vrchná vrstva, nie overená výbava do hôr.");
  if (!whole) add(bottom, "Najvhodnejší dostupný spodný diel.");
  add(footwear, field === "footwear" ?
    "Najbližšia voľba zo šatníka. Na tento terén nemáš overenú priľnavosť." :
    "Dostupná obuv. Bez overených podmienok ju neber ako odporúčanie na túto trasu.");
  const target = clean(state.context.destination?.label).split(",")[0] || "túto trasu";
  const shoeName = clean(footwear?.name);
  if (!cards.size) {
    return {action: "stop", assistantText: "V šatníku zatiaľ nemám kúsky, z ktorých by som vedel poskladať outfit. Nechcem si žiadne vymýšľať.", display: {kind: "none", itemIds: []}};
  }

  let reply;
  if (["foraging", "outdoor_terrain", "sledding"].includes(state.context.activity?.id)) {
    reply = "Toto je najbližšia dostupná kombinácia zo šatníka. " +
      (footwear ? "Zobrazenú obuv na tento náročný povrch neodporúčam." : "Obuv vhodná na tento povrch ti chýba.") +
      " " + nearbyWeatherV2(state.context);
  } else if (field === "footwear") {
    const shoes = shoeName ? `Z obuvi je najbližšia voľba: ${shoeName}. ` :
      footwear ? "Priložená obuv je najbližšia dostupná voľba. " : "Obuv v šatníku chýba. ";
    const upgrade = footwear && isHikingTechnicalFootwearV2(footwear) ?
      "Pred túrou si over, či tvoja turistická obuv zvládne podmienky. Ak nie, zvoľ vhodnejšiu." :
      "Dokúp vhodnú turistickú obuv s priľnavou podrážkou podľa terénu.";
    reply = `Z toho, čo máš v šatníku, by som ti poskladal toto. Je to kompromis, nie výbava do náročného terénu. ${shoes}` +
      `Na ${target} ju v náročných podmienkach neodporúčam. ${upgrade}`;
  } else {
    reply = `Ukazujem najbližšiu dostupnú zostavu zo šatníka. Pre ${target} nemám overenú predpoveď, takže ju neber ako odporúčanie na túto trasu. Pred odchodom si over podmienky a podľa nich doplň výbavu.`;
  }
  return {
    action: "show_items",
    assistantText: reply,
    display: {kind: "items", itemIds: [...cards.keys()], selectionReasonsByItemId: Object.fromEntries(cards)},
  };
}

module.exports = {buildHikingWardrobeCompromiseV2, outdoorRecommendationV2, spectatorStylingLineV2, clubWardrobeContextV2};
