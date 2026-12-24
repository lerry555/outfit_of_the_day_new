"use strict";

const {isHikingTechnicalFootwearV2, requiresHikingTechnicalFootwearV2} = require("./stylist_turn_validator_v2");

const {ordinaryColdRainFootwearV2, groundSignalV2} = require("./stylist_ground_evidence_v2");
const {casualWorkSneakerFitV2} = require("./stylist_indoor_compromise_v2");
const {verifiedCasualOnlyFootwearV2} = require("./stylist_work_footwear_gap_v2");
const {specificStyleDetailV2}=require("./stylist_style_gap_v2");
const KIND = "partner_shopping_preview";
const FOOTWEAR = /\b(?:obuv\w*|(?:pol)?topank\w*|cizm\w*|tenisk\w*|shoes|boots|footwear)\b/u;
const NEEDS = {
  hiking_shoes: {label: "turistická obuv", sizeSystem: "EU"},
  winter_shoes: {label: "zimná obuv", sizeSystem: "EU"},
  shoes: {label: "vhodná obuv", sizeSystem: "EU"},
  outerwear: {label: "vhodná bunda", sizeSystem: null},
  formalwear: {label: "spoločenské oblečenie podľa dress codu", sizeSystem: null},
  top: {label: "vhodný vrchný diel", sizeSystem: null},
  bottom: {label: "vhodné nohavice", sizeSystem: null},
  accessory: {label: "vhodný doplnok", sizeSystem: null},
  unspecified: {label: "vhodný kúsok", sizeSystem: null},
};

function norm(value) {
  return String(value || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

// Preserve only explicit, supported visual gaps in automatic shopping offers.
// This is an offer filter, not an outfit or wardrobe classifier.
function automaticPartnerOutfitV2(outfit, state, request = null) {
  if (!outfit) return outfit;
  const original = norm([request?.latestUserInput,
    state.conversationMemory?.outfitBrief?.source === "user_request" ? state.conversationMemory.outfitBrief.summary : null,
    state.conversationMemory?.occasionStyleV2?.input].filter(Boolean).join(" "));
  const noLogos = /\b(?:bez (?:viditeln\w* )?(?:log\w*|znack\w*)|ziadn\w* (?:log\w*|znack\w*)|nechcem (?:log\w*|znack\w*)|no (?:logos?|branding))\b/u.test(original);
  const noPrint = /\b(?:bez (?:potlac\w*|vzor\w*)|ziadn\w* (?:potlac\w*|vzor\w*)|no (?:print\w*|pattern\w*))\b/u.test(original);
  const declined = /\b(?:netreba|nepotreb\w*|nechcem|nechyb\w*|not needed)\b/u;
  const brandOnly = /\b(?:bez (?:viditeln\w* )?(?:log\w*|znack\w*)|log\w*|branding|znackov\w*)\b/u;
  const printOnly = /\b(?:bez (?:potlac\w*|vzor\w*)|plain|unprinted|patternless)\b/u;
  const missing = (outfit.missingWardrobeNeeds || []).map(value => {
    let line = norm(value);
    if (declined.test(line)) return null;
    // Retain a separately supported material need (e.g. rain protection)
    // while removing an invented decorative qualifier from the shop query.
    if (!noLogos) line = line.replace(/\bbez (?:viditeln\w* )?(?:log\w*|znack\w*)\b/gu, "").trim();
    if (!noPrint) line = line.replace(/\bbez (?:potlac\w*|vzor\w*)\b/gu, "").trim();
    return line && (!brandOnly.test(line) || noLogos) && (!printOnly.test(line) || noPrint) ? line : null;
  }).filter(Boolean);
  return {...outfit, missingWardrobeNeeds: missing};
}

function partnerNeedV2(result, state, wardrobeItems, request = null) {
  if (!["generate_outfit", "edit_outfit", "show_items"].includes(result.action)) return null;
  const activity = state.context.activity?.id;
  // Styling or swapping lounge clothes at home is not a shopping request.
  // Acknowledge the tradeoff in the answer, but don't treat a preferred
  // extra as a wardrobe gap. Explicit shopping uses its own intake.
  if (["home", "stay_home"].includes(activity) && state.context.environment === "indoor" &&
      !state.context.groundingRequirements?.weatherRequired &&
      !Object.values(state.context.terrain || {}).some(Boolean)) return null;
  const seen = new Set(result.display.itemIds || []);
  if (!seen.size) return null;
  const shoes = wardrobeItems.filter((i) => seen.has(i.id) &&
    (i.category === "footwear" || i.bodySlots?.includes("feet")));
  const filteredOutfit = automaticPartnerOutfitV2(result.resultingOutfit, state, request);
  const evidence = norm([...(filteredOutfit?.missingWardrobeNeeds || []),
    ...(result.resultingOutfit?.compromises || [])].join(" "));
  const footwear = FOOTWEAR.test(evidence);
  const hasTechnical = wardrobeItems.some(isHikingTechnicalFootwearV2);
  if (result.action === "show_items") {
    // The safe fallback can also be caused by missing weather. Do not market
    // gear in response to that alone.
    if (!requiresHikingTechnicalFootwearV2(state) || hasTechnical) return null;
    return activity === "sledding" ? "winter_shoes" : "hiking_shoes";
  }
  if (["hiking", "foraging", "outdoor_terrain"].includes(activity) &&
      !shoes.some(isHikingTechnicalFootwearV2) &&
      (footwear || requiresHikingTechnicalFootwearV2(state) && !hasTechnical)) return "hiking_shoes";
  if (activity === "sledding" && footwear) return "winter_shoes";
  if (footwear && !ordinaryColdRainFootwearV2(state.context, wardrobeItems) &&
      !casualWorkSneakerFitV2({context: state.context, selected: [...seen], wardrobeItems,
        intent: [state.conversationMemory?.occasionStyleV2?.input, result.resultingOutfit?.intentSummary].join(" ")})) {
    // A remark about the selected shoes is not a shopping need. For a style
    // upgrade require both a named gap and the server's complete inventory proof.
    const detail = partnerSearchDetailV2("shoes", state.context, filteredOutfit);
    if (!detail || !shoes.length) return null;
    if (detail === "formal_shoes") {
      if (!verifiedCasualOnlyFootwearV2(wardrobeItems, wardrobeItems)) return null;
    } else {
      // Forecast alone does not turn a style comment into a weather gap.
      const condition = detail === "snow" ? /\b(?:sneh\w*|zimn\w*|zateplen\w*|snow|winter)\b/u :
        /\b(?:daz\w*|mokr\w*|nepremok\w*|vodoodol\w*|prilnav\w*|protismyk\w*|rain|wet|waterproof|grip)\b/u;
      if (!filteredOutfit?.missingWardrobeNeeds?.map(norm).some((line) =>
        FOOTWEAR.test(line) && condition.test(line))) return null;
    }
    return "shoes";
  }
  const relevant = filteredOutfit?.missingWardrobeNeeds || [];
  const roles = {
    outerwear: /\b(?:bund\w*|plast\w*|kabat\w*|sak[oa]|sako|outerwear|jacket|blazer)\b/u,
    top: /\b(?:trick\w*|kosel\w*|mikin\w*|termovrstv\w*|sweater|shirt|thermal top)\b/u,
    bottom: /\b(?:nohavic\w*|rifl\w*|pants|trousers)\b/u,
  };
  for (const [role, pattern] of Object.entries(roles)) {
    if (!relevant.some(line => pattern.test(norm(line)))) continue;
    if (partnerSearchDetailV2(role, state.context, filteredOutfit)) return role;
  }
  return null;
}

const SEARCH_DETAILS = Object.freeze({
  mud: {label: "uzavretú turistickú obuv s priľnavou podrážkou do blata",
    criteria: ["closed_toe", "trail_traction", "mud"]},
  trail: {label: "uzavretú turistickú obuv s pevnou, priľnavou podrážkou",
    criteria: ["closed_toe", "trail_traction"]},
  snow: {label: "zateplenú obuv s priľnavou podrážkou do snehu",
    criteria: ["insulated", "snow_traction"]},
  rain_shoes: {label: "uzavretú obuv odolnú voči dažďu, s priľnavou podrážkou",
    criteria: ["closed_toe", "rain_resistant", "wet_traction"]},
  wet_shoes: {label: "uzavretú obuv s priľnavou podrážkou na mokrý povrch",
    criteria: ["closed_toe", "wet_traction"]},
  formal_shoes: {label: "klasické uzavreté spoločenské poltopánky", criteria: ["closed_toe", "formal"]},
  formal_layer: {label: "jednoduché spoločenské sako, ktoré zladím s nohavicami", criteria: ["formal", "blazer"]},
  formal_top: {label: "spoločenskú košeľu, ktorá sa hodí k outfitu", criteria: ["formal", "dress_shirt"]},
  thermal_top: {label: "teplejšiu základnú alebo strednú vrstvu do chladu", criteria: ["warm_layer"]},
  thermal_bottom: {label: "teplejšie nohavice do chladu", criteria: ["warm_layer"]},
  rain_bottom: {label: "nohavice odolné voči dažďu", criteria: ["rain_protection"]},
  breathable_top: {label: "ľahký priedušný vrchný diel do tepla", criteria: ["breathable"]},
  breathable_bottom: {label: "ľahké priedušné nohavice do tepla", criteria: ["breathable"]},
  logo_free_outerwear: {label: "jednoduchú bundu bez viditeľného loga", criteria: ["no_visible_logo"]},
  logo_free_top: {label: "vrchný diel bez viditeľného loga", criteria: ["no_visible_logo"]},
  logo_free_bottom: {label: "nohavice bez viditeľného loga", criteria: ["no_visible_logo"]},
  print_free_outerwear: {label: "jednoduchú bundu bez potlače", criteria: ["no_print"]},
  print_free_top: {label: "jednoduchý vrchný diel bez potlače", criteria: ["no_print"]},
  print_free_bottom: {label: "jednoduché nohavice bez potlače", criteria: ["no_print"]},
  formal_bottom: {label: "spoločenské nohavice, ktoré sa hodia k outfitu", criteria: ["formal", "dress_trousers"]},
  black_tie: {label: "smoking so smokingovými nohavicami, bielu smokingovú košeľu, čierneho motýlika a čierne spoločenské topánky",
    criteria: ["black_tie", "tuxedo", "tuxedo_trousers", "white_dress_shirt", "black_bow_tie", "black_dress_shoes"]},
  white_tie: {label: "frak s frakovými nohavicami, bielu formálnu košeľu, bielu vestu, bieleho motýlika a čierne lakované topánky",
    criteria: ["white_tie", "tailcoat", "tailcoat_trousers", "white_formal_shirt", "white_waistcoat", "white_bow_tie", "black_patent_shoes"]},
  rain_layer: {label: "vrchnú bundu, ktorá ochráni pred dažďom", criteria: ["rain_protection"]},
  wind_layer: {label: "vetruodolnú vrchnú bundu", criteria: ["wind_protection"]},
  cold_layer: {label: "teplejšiu vrchnú bundu vhodnú do chladu", criteria: ["warm_layer"]},
});

function partnerSearchDetailV2(need, context, outfit) {
  const snapshot = context?.weather?.snapshot || {};
  const ground = groundSignalV2(context || {});
  if (need === "hiking_shoes") return context?.terrain?.condition === "muddy" ||
    ground === "wet" && ["grass", "trail", "forest_floor"].includes(context?.terrain?.surface) ? "mud" : "trail";
  if (need === "winter_shoes") return "snow";
  if (["work_event", "wedding"].includes(context?.activity?.id)) {
    // A local formal fallback already verified the gap before building this
    // offer. For automatic offers the venue alone cannot supply a dress code.
    if (need === "shoes" && !outfit) return "formal_shoes";
    if (need === "outerwear" && (!outfit || (outfit.missingWardrobeNeeds || []).map(norm).some(line => /\b(?:sako|sak[ao]|formal\w*|spolocensk\w*|blazer)\b/u.test(line)))) return "formal_layer";
  }
  // Prefer the stated wardrobe gap over a generic category when it names
  // a concrete formal item. A venue, weather or sneakers alone do not prove
  // that formal shoes are missing or needed.
  const missing = (outfit?.missingWardrobeNeeds || []).map(norm);
  if (need === "shoes") {
    const formal = /\b(?:(?:spolocensk\w*|formaln\w*) (?:kozene )?(?:(?:pol)?topank\w*|obuv\w*)|(?:formal|dress) shoes)\b/u;
    const declined = /\b(?:netreba|nepotreb\w*|nechcem|nechyb\w*|nie (?:su|je) (?:nutn\w*|potrebn\w*)|not needed)\b/u;
    if ([...missing, ...(outfit?.compromises || []).map(norm)].some((item) =>
      FOOTWEAR.test(item) && declined.test(item))) return null;
    if (missing.some((item) => formal.test(item))) return "formal_shoes";
  }
  if (need === "shoes" && context?.environment !== "indoor") {
    if (ground === "snow" || snapshot.willSnow === true) return "snow";
    if (snapshot.willRain === true) return "rain_shoes";
    if (ground === "wet" || ["wet", "muddy"].includes(context?.terrain?.condition)) return "wet_shoes";
  }
  if (["outerwear", "top", "bottom"].includes(need)) {
    const rolePattern = {outerwear: /\b(?:bund\w*|plast\w*|kabat\w*|sak[oa]|sako|outerwear|jacket|blazer)\b/u,
      top: /\b(?:trick\w*|kosel\w*|mikin\w*|termovrstv\w*|sweater|shirt|thermal top)\b/u,
      bottom: /\b(?:nohavic\w*|rifl\w*|pants|trousers)\b/u}[need];
    const matching = missing.filter(line => rolePattern.test(line));
    if ((outfit?.verifiedExplicitBusinessFormal === true || ["work_event", "wedding", "theatre", "theater"].includes(context?.activity?.id)) &&
        matching.some(line => /\b(?:formal\w*|spolocensk\w*|dress shirt|dress pants|tailored|sako|blazer)\b/u.test(line))) return {outerwear:"formal_layer",top:"formal_top",bottom:"formal_bottom"}[need];
    const has = pattern => !outfit || matching.some(line => pattern.test(line));
    const rain = /\b(?:nepremok\w*|vodoodol\w*|dazd\w*|rain|waterproof)\b/u;
    const warm = /\b(?:teplejs\w*|tepl\w*|zateplen\w*|zimn\w*|termo\w*|warm\w*|thermal|cold)\b/u;
    const mildIndoorOnly = context?.environment === "indoor" && !(context?.weather && context?.groundingRequirements?.weatherRequired);
    const cold = snapshot.willSnow === true || Number.isFinite(snapshot.representativeTempC) && snapshot.representativeTempC <= 6;
    if (!mildIndoorOnly) {
      if (snapshot.willRain === true && has(rain) && need !== "top") return need === "outerwear" ? "rain_layer" : "rain_bottom";
      if (need === "outerwear" && snapshot.isWindy === true && has(/\b(?:vetruodol\w*|vietor|vetra|wind\w*)\b/u)) return "wind_layer";
      if (cold && has(warm)) return {outerwear:"cold_layer",top:"thermal_top",bottom:"thermal_bottom"}[need];
      if (need !== "outerwear" && Number.isFinite(snapshot.representativeTempC) && snapshot.representativeTempC >= 25 &&
          has(/\b(?:priedusn\w*|lahk\w*|breathable|lightweight)\b/u)) return "breathable_" + need;
    }
    if (matching.some(line => /\b(?:bez (?:viditeln\w* )?(?:log\w*|znack\w*)|no (?:logos?|branding))\b/u.test(line))) return "logo_free_" + need;
    if (matching.some(line => /\b(?:bez (?:potlac\w*|vzor\w*)|unprinted|patternless)\b/u.test(line))) return "print_free_" + need;
  }
  return null;
}

function trustedSearchDetailV2(key) {
  return typeof key === "string" && Object.hasOwn(SEARCH_DETAILS, key) ? SEARCH_DETAILS[key] : specificStyleDetailV2(key);
}

function partnerOfferV2(need, context = null, outfit = null) {
  const detailKey = context ? partnerSearchDetailV2(need, context, outfit) : null;
  const detail = trustedSearchDetailV2(detailKey);
  return {
    prompt: detail ? "V partnerských obchodoch by som hľadal " + detail.label + ". Chceš, aby som sa pozrel?" :
      "Chceš, aby som v partnerských obchodoch hľadal tento typ kúsku: " + NEEDS[need].label + "?",
    quickReplies: [{actionId: "partner_preview_yes", label: "Áno"}, {actionId: "partner_preview_no", label: "Nie"}],
    pending: {type: "action", kind: KIND, actionId: "partner_preview_consent", stage: "consent",
      need, ...(detail ? {detailKey} : {}), filters: {merchant: null, brand: null, size: null}},
  };
}

function outfitPartnerOfferV2(need, context, displayedIds, wardrobeItems, outfit = null) {
  const offer = partnerOfferV2(need, context, outfit);
  const byId = new Map(wardrobeItems.map((item) => [item.id, item]));
  const retained = [...new Set(displayedIds)].filter((id) => {
    const item = byId.get(id);
    if (!item) return false;
    const slots = item.bodySlots || [];
    if (["shoes", "hiking_shoes", "winter_shoes"].includes(need)) {
      return item.category !== "footwear" && !slots.includes("feet") &&
        slots.some((slot) => ["upper_body", "lower_body", "full_body"].includes(slot));
    }
    if (need === "outerwear") return !["outer", "shell"].includes(item.layerPosition);
    if (need === "top") return !slots.includes("upper_body") && !slots.includes("full_body");
    if (need === "bottom") return !slots.includes("lower_body") && !slots.includes("full_body");
    return false;
  }).slice(0, 6);
  if (!retained.length) return offer;
  return {...offer, pending: {...offer.pending, referenceItemIds: retained, referenceSource: "outfit"}};
}

function specificStyleGapOfferV2(gap,context,displayedIds,wardrobeItems,outfit=null){
  const detail=trustedSearchDetailV2(gap?.detailKey);if(!detail||!NEEDS[gap.need])return null;
  const offer=outfitPartnerOfferV2(gap.need,context,displayedIds,wardrobeItems,outfit);
  return {...offer,prompt:"V partnerských obchodoch by som hľadal "+detail.label+", aby to ladilo s ostatnými kúskami. Chceš, aby som sa pozrel?",pending:{...offer.pending,detailKey:gap.detailKey}};
}
function dressCodePartnerOfferV2(code) {
  const detailKey = {"black tie": "black_tie", "white tie": "white_tie"}[code];
  if (!detailKey) return null;
  const offer = partnerOfferV2("formalwear");
  return {...offer,
    prompt: "Chceš, aby som pripravil hľadanie týchto kúskov v partnerských obchodoch? Konkrétne ponuky zatiaľ neviem overiť.",
    pending: {...offer.pending, detailKey},
  };
}

function normalizeName(value) {
  const clean = String(value || "").trim();
  return /^[\p{L}\p{N}][\p{L}\p{N} .&'-]{0,59}$/u.test(clean) ? clean : null;
}

function nameForReply(value) {
  const s = String(value || "");
  return s.toLowerCase() === s ? s[0]?.toUpperCase() + s.slice(1) : s;
}

function filtersFromText(message, {sizeAnswer = false} = {}) {
  const raw = String(message || "").trim().slice(0, 500);
  // Parse retailer and brand independently. Exclude well-known word boundaries
  // so a clause specifying a shoe size or a second filter is not part of a name.
  const text = raw.normalize("NFD").replace(/\p{M}/gu, "");
  const boundary = String.raw`(?=\s+(?:a\s+|ale\s+)?(?:len\s+|iba\s+)?(?:znack[ayou]|od\s+znacky|v\s+obchode|velkost\w*|cislo|eu\s+\d|do\s+\d|max(?:imalne)?\s+\d|rozpocet)\b|\s+(?:k|ku)\s+(?:nim|nemu|nej|tomu|tejto|tymto|tomuto|mojim|mojej|mojmu|rifliam)\b|\s+aby\b|\s+\d{2}\b|[,;!?]|\.(?:\s|$)|$)`;
  const grab = (prefix) => {
    const m = new RegExp(prefix + String.raw`\s+([\p{L}\p{N}][\p{L}\p{N} .&'-]{0,59}?)` + boundary, "iu").exec(text);
    return m ? normalizeName(m[1].replace(/\s+$/, "")) : null;
  };
  let merchant = grab(String.raw`\b(?:v|vo|iba\s+z|len\s+z)\s+(?:obchode|predajni|eshop[e]?|e-shop[e]?)`);
  // Recognize the four pilot storefront names as exact scopes in natural
  // sentences. A brand mention ("značka Nike") is not a storefront.
  const explicitStore = /(?:^|\s)(?:(?:iba|len)\s+(?:(?:v|vo|z|zo)\s+)?(?:(?:obchode|predajni|eshop[e]?|e-shop[e]?)\s+)?|(?:v|vo|z|zo)\s+(?:(?:obchode|predajni|eshop[e]?|e-shop[e]?)\s+)?)(Reserved|H&M|HM|Sportisimo|Decathlon)(?=$|\s|[,.!?;])/iu.exec(text);
  if(explicitStore)merchant=explicitStore[1];
  else if(merchant)merchant=merchant.split(/\s+(?:(?:do|max(?:imalne)?|najviac)\s+\d|(?:turistick|zimn|hned|ciern|biel|pansk|damsk|mokasin|topank|tenisk|obuv|bund|nohavic|trick)\w*)\b/iu)[0].trim();
  let brand = grab(String.raw`\b(?:od\s+znacky|znack[ayou])`);
  if (!brand) {
    // "Chcem len topánky Nike" is a brand constraint, not a merchant.
    brand = grab(String.raw`\b(?:len|iba)\s+(?:turisticke\s+|zimne\s+)?(?:topanky|tenisky|obuv|bundy|nohavice|tricka)`);
  }
  const normalized = norm(raw);
  const marked = normalized.match(/\b(?:velkost\w*|cislo|eu)\s*[:=]?\s*(\d{2}(?:[.,]\d{1,2})?)\b/u);
  const bare = sizeAnswer && normalized.match(/^(?:mam\s+|nosim\s+)?(\d{2}(?:[.,]\d{1,2})?)(?:\s+eu)?[.!]?$/u);
  const n = Number((marked?.[1] || bare?.[1] || "").replace(",", "."));
  const budgetMatch=normalized.match(/\b(?:do|max(?:imalne)?|najviac|rozpocet(?: je)?|cena do)\s*[:=]?\s*(\d{1,5}(?:[.,]\d{1,2})?)\s*(?:eur\b|€)/u);
  const maxPriceEur=Number((budgetMatch?.[1]||"").replace(",","."));
  const audience=/\b(?:pansk\w*|pre muz\w*|pre chlapa)\b/u.test(normalized)?"men":
    /\b(?:damsk\w*|pre zen\w*)\b/u.test(normalized)?"women":
      /\bunisex\b/u.test(normalized)?"unisex":null;
  const criteria=[];
  // Only explicit garment qualifiers, not free-form private text. Limit to
  // the target before a reference ("k týmto rifliam").
  const term=normalized.split(/\s+(?:k|ku|na zladenie s|aby ladil\w* s)\s+/u)[0];
  const colors={black:/\bciern\w*\b/u,white:/\bbiel\w*\b/u,red:/\bcerven\w*\b/u,blue:/\bmodr\w*\b/u,navy:/\btmavomodr\w*\b/u,green:/\bzelen\w*\b/u,beige:/\bbezov\w*\b/u,brown:/\bhned\w*\b/u,grey:/\b(?:siv\w*|sed\w*)\b/u,pink:/\bruzov\w*\b/u,yellow:/\bzlt\w*\b/u,orange:/\boranzov\w*\b/u};
  const types={loafers:/\b(?:mokasin\w*|loafer\w*)\b/u,dress_shoes:/\b(?:spolocensk\w* (?:pol)?topank\w*|poltopank\w*)\b/u,blazer:/\b(?:sak[oaue]|blejzer\w*|blazer)\b/u,polo_shirt:/\bpolo\b/u,sweater:/\b(?:svetr\w*|sveter)\b/u,chinos:/\bchinos?\b/u,dress_shirt:/\bspolocensk\w* kosel\w*\b/u,cardigan:/\b(?:kardigan\w*|cardigan)\b/u,t_shirt:/\btrick\w*\b/u,sneakers:/\btenisk\w*\b/u,hoodie:/\bmikin\w*\b/u,bag:/\b(?:task\w*|kabel\w*)\b/u,jeans:/\brifl\w*\b/u};
  const matchingColors=Object.entries(colors).filter(([,p])=>p.test(term));
  const matchingTypes=Object.entries(types).filter(([,p])=>p.test(term));
  // Ambiguous alternatives must not be encoded as mutually impossible hard
  // constraints; retain only a single unambiguous qualifier.
  if(matchingColors.length===1)criteria.push("color:"+matchingColors[0][0]);
  if(matchingTypes.length===1)criteria.push("canonical_type:"+matchingTypes[0][0]);
  return {merchant, brand, size: n >= 15 && n <= 55 ? n : null,
    ...(maxPriceEur>0&&maxPriceEur<=10000?{maxPriceEur}:{}),
    ...(audience?{audience}:{}),...(criteria.length?{criteria}:{} )};
}

function categoryFromRequestV2(text) {
  // What follows "k týmto rifliam" describes the reference, not the product.
  const term = norm(text).split(/\s+(?:k|ku|na zladenie s|aby ladil\w* s)\s+/u)[0];
  if (/\b(?:turistick\w*|trekingov\w*)\s+(?:topank\w*|obuv|bot\w*)\b/u.test(term)) return "hiking_shoes";
  if (/\bzimn\w*\s+(?:topank\w*|obuv|cizm\w*)\b/u.test(term)) return "winter_shoes";
  if (/\b(?:topank\w*|boty|obuv|tenisk\w*|cizm\w*|mokasin\w*|loafer\w*|poltopank\w*)\b/u.test(term)) return "shoes";
  if (/\b(?:bund\w*|kabat\w*|plast\w*|sak[oaue]|blejzer\w*|blazer)\b/u.test(term)) return "outerwear";
  if (/\b(?:nohavic\w*|rifl\w*|sukn\w*|kratasy|chinos?)\b/u.test(term)) return "bottom";
  if (/\b(?:trick\w*|kosel\w*|svetr\w*|sveter|mikin\w*|top|polo|kardigan\w*)\b/u.test(term)) return "top";
  if (/\b(?:dopln\w*|opas\w*|kabel\w*|task\w*|batoh\w*|satiek)\b/u.test(term)) return "accessory";
  return "unspecified";
}

function directPartnerIntakeV2(message, references = [], referenceSource = "attached") {
  const text = norm(message);
  if (!text || /\b(?:nie|nechcem|nehladaj|nepozeraj|bez nakupu|len zo satnika|v mojom satniku|zo satnika)\b/u.test(text)) return null;
  const wantsSearch = /\b(?:potrebujem|chcem|chcel by som|chcela by som|vies mi|pomoz mi)\s+(?:mi\s+)?(?:najst|vyhladat|pohladat|hladat|zohnat)\b/u.test(text) ||
    /^(?:prosim,?\s+)?(?:najdi|vyhladaj|pohladaj|hladaj)\b/u.test(text);
  const storeWords = /\b(?:obchod\w*|eshop\w*|e-shop\w*|predajn\w*)\b/u.test(text);
  const requested=filtersFromText(message);
  const shopping = Boolean(requested.merchant && wantsSearch) || /\b(?:kde|chcem|potrebujem|chcel by som|chcela by som|rad by som|rada by som|da sa)\s+(?:si\s+|sa\s+)?(?:kupit|kupim|nakupit|objednat)\b/u.test(text) ||
    /\b(?:kupim kde|kde to kupim)\b/u.test(text) ||
    storeWords && (wantsSearch || /\b(?:pozri|prehladaj|skus pozriet|zhanam|potrebujem|chcem)\b/u.test(text) &&
      !/\b(?:kupil\w*|videl\w*|nosil\w*)\b/u.test(text));
  if (!shopping && !wantsSearch) return null;
  if (!shopping && /\b(?:miesto|mesto|pocasie|cas|kde som|trasu|v historii|moj outfit|stary outfit)\b/u.test(text)) return null;
  const need = categoryFromRequestV2(text);
  const offer = partnerOfferV2(need);
  const referenceItemIds = references.map((item) => item.id);
  const pending = {...offer.pending, referenceItemIds, referenceSource: references.length?referenceSource:null,
    filters:{...offer.pending.filters,...Object.fromEntries(Object.entries(requested).filter(([,value])=>value!=null))}};
  if (shopping) {
    return partnerPreviewTurnV2({...pending, stage: need === "unspecified" ? "category" : "consent"},
      message, "partner_preview_yes");
  }
  if (need === "unspecified") {
    return {reply: references.length ?
      (referenceSource==="outfit"?"Čo chceš k outfitu doladiť? Mám hľadať v tvojom šatníku alebo v partnerských obchodoch?":"Čo chceš k priloženým kúskom doladiť? A mám hľadať v tvojom šatníku alebo v partnerských obchodoch?") :
      "Čo presne hľadáš? Mám pozrieť tvoj šatník alebo partnerské obchody?", pending};
  }
  return {reply: references.length ?
    (referenceSource==="outfit"?"Rozumiem, má to ladiť s aktuálnym outfitom.":"Rozumiem, má to ladiť s priloženými kúskami.") : "Jasné, môžem pozrieť možnosti.",
    pending, quickReplies: offer.quickReplies, quickReplyPrompt: offer.prompt};
}

function materializePartnerQueryV2(pending) {
  const {merchant, brand, size, maxPriceEur, audience, criteria} = pending.filters;
  const detail = trustedSearchDetailV2(pending.detailKey);
  return {category: pending.need,
    ...((detail?.criteria?.length || criteria?.length) ? {criteria:[...new Set([...(detail?.criteria||[]), ...(criteria||[])])]} : {}),
    ...(maxPriceEur?{maxPriceEur}:{}), ...(audience?{audience}:{}),
    ...(pending.referenceItemIds?.length ? {referenceItemIds: pending.referenceItemIds} : {}),
    merchantScope: merchant ? {mode: "only", name: merchant} : {mode: "all"},
    brand: brand || null,
    size: size == null ? null : {system: "EU", value: size}};
}

// Future adapter boundary: call only the named partner (exact alias, no fuzzy
// expansion) or all enabled partners. Product brand is a separate constraint
// passed to every selected adapter. Preview never calls any adapter.
function planPartnerSearchTargetsV2(query, registry) {
  const enabled = registry.filter((partner) => partner.enabled === true);
  const targets = query.merchantScope.mode === "all" ? enabled :
    enabled.filter((p) => [p.name, ...(p.aliases || [])].some((n) => norm(n) === norm(query.merchantScope.name)));
  if (query.merchantScope.mode === "only" && targets.length !== 1) return [];
  return targets.map((p) => ({partnerId: p.id, category: query.category, brand: query.brand, size: query.size,
    ...(query.criteria?.length ? {criteria: [...query.criteria]} : {})}));
}

function partnerPreviewTurnV2(pending, message, explicitAction) {
  if (pending?.kind !== KIND || !NEEDS[pending.need]) return null;
  const text = norm(message);
  const reject = explicitAction === "partner_preview_no" ||
    /^(?:nie\b|nechcem\b|netreba\b|nehladaj\b|nepozeraj\b|no thanks\b|nemusis\b|nic nehladaj\b|(?:teraz|zatial) nie\b|dakujem,?\s+(?:ale\s+)?(?:nie|netreba)\b|radsej\s+nie\b)/u.test(text) ||
    /\b(?:ale|radsej)\s+(?:nehladaj|nepozeraj|nie)\b/u.test(text);
  if (reject) return {reply: pending.need === "formalwear" ?
    "Jasné, nič nehľadám." :
    "Jasné, v obchodoch nič nehľadám. Zostávame pri tvojom šatníku.", pending: null};
  const affirm = explicitAction === "partner_preview_yes" ||
    /^(?:(?:ano|hej|jasne|kludne|prosim|mozes|yes|okay|ok|suhlasim|dobre|urcite)\b|(?:tak\s+)?(?:pozri|prehladaj|vyhladaj|skus\s+(?:pozriet|najst)|najdi|hladaj)\b)/u.test(text);
  const changed = filtersFromText(message, {sizeAnswer: pending.stage === "size"});
  const skipsSize = pending.stage === "size" && /^(?:neviem|bez velkosti|preskoc|je to jedno|hocijaka)\b/u.test(text);
  if (/\b(?:teraz\s+(?:iny|novy)\s+outfit|zmen\s+outfit|vymen\s+mi|co\s+si\s+mam\s+obliect|navrhni\s+mi\s+outfit)\b/u.test(text)) return null;
  const sourceIsWardrobe = /\b(?:v|z|zo|len|iba)\s+(?:mojom\s+|mojho\s+|moj\s+)?satnik\w*\b/u.test(text);
  if (sourceIsWardrobe) return null;
  const sourceIsPartner = /\b(?:obchod\w*|eshop\w*|e-shop\w*)\b/u.test(text) &&
    /^(?:(?:radsej|len|iba)\s+)?(?:v|vo|z|zo|obchod\w*|partnersk\w*|eshop\w*)\b/u.test(text);
  if (pending.stage === "consent" && !affirm && !sourceIsPartner && !changed.merchant && !changed.brand) {
    const need = pending.need === "unspecified" ? categoryFromRequestV2(text) : "unspecified";
    if (need !== "unspecified" && text.length < 45 && !/\b(?:outfit|satnik\w*|vymen\w*|zmen\w*)\b/u.test(text)) {
      const offer = partnerOfferV2(need);
      return {reply: "Jasné. Mám pozrieť partnerské obchody alebo to skombinovať z tvojho šatníka?",
        pending: {...pending, need}, quickReplies: offer.quickReplies, quickReplyPrompt: offer.prompt};
    }
    return null;
  }
  if (pending.stage === "size" && !skipsSize && !changed.size && !changed.merchant && !changed.brand && !changed.maxPriceEur && !changed.criteria && !changed.audience) {
    if (affirm || /^(?:velkost\b|cislo\b|eu\b|\d)/u.test(text)) {
      return {reply: "Akú EU veľkosť mám hľadať? Môžeš napísať aj „bez veľkosti“.", pending};
    }
    return null;
  }
  const previousCriteria=pending.filters.criteria||[];
  const newCriteria=changed.criteria||[];
  const replaceFamilies=new Set(newCriteria.map(v=>v.split(":")[0]));
  const mergedCriteria=[...new Set([...previousCriteria.filter(v=>!replaceFamilies.has(v.split(":")[0])),...newCriteria])];
  let next = {...pending, filters: {...pending.filters,
    ...Object.fromEntries(Object.entries(changed).filter(([, value]) => value != null)),
    ...(mergedCriteria.length?{criteria:mergedCriteria}:{})}};
  if (pending.need === "unspecified") {
    const category = categoryFromRequestV2(text);
    if (category === "unspecified") {
      return {reply: "Čo mám v obchodoch hľadať? Napríklad topánky, vrchný diel alebo doplnok.",
        pending: {...next, stage: "category"}};
    }
    next = {...next, need: category};
  }
  if (NEEDS[next.need].sizeSystem && next.filters.size == null && !skipsSize) {
    return {reply: "Akú EU veľkosť topánok mám hľadať?", pending: {...next, stage: "size"}};
  }
  const query = materializePartnerQueryV2(next);
  const where = query.merchantScope.mode === "all" ? "vo všetkých zapojených obchodoch" :
    "iba v obchode " + nameForReply(query.merchantScope.name);
  const brand = query.brand ? ", iba značka " + nameForReply(query.brand) : "";
  const size = query.size ? ", veľkosť EU " + String(query.size.value).replace(".", ",") : "";
  const budget=query.maxPriceEur ? ", do "+String(query.maxPriceEur).replace(".",",")+" €":"";
  const target = trustedSearchDetailV2(next.detailKey)?.label || NEEDS[query.category].label;
  return {reply: "Mám to. Hľadal by som " + where + ": " + target + brand + size + budget +
    (query.referenceItemIds?.length ? next.referenceSource === "outfit" ?
      ", aby to ladilo s ostatnými kúskami z outfitu" : ", aby to ladilo s priloženými kúskami" : "") +
    ". Je to test, žiadny obchod som neprehľadal.", pending: null, query};
}

module.exports = {specificStyleGapOfferV2,KIND, partnerNeedV2, automaticPartnerOutfitV2, partnerOfferV2, outfitPartnerOfferV2, dressCodePartnerOfferV2,
  partnerPreviewTurnV2, planPartnerSearchTargetsV2, directPartnerIntakeV2};
