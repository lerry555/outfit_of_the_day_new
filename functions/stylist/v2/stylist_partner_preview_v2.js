"use strict";

const {isHikingTechnicalFootwearV2, requiresHikingTechnicalFootwearV2} = require("./stylist_turn_validator_v2");

const KIND = "partner_shopping_preview";
const NEEDS = {
  hiking_shoes: {label: "turistická obuv", sizeSystem: "EU"},
  winter_shoes: {label: "zimná obuv", sizeSystem: "EU"},
  shoes: {label: "vhodná obuv", sizeSystem: "EU"},
  outerwear: {label: "vhodná bunda", sizeSystem: null},
  top: {label: "vhodný vrchný diel", sizeSystem: null},
  bottom: {label: "vhodné nohavice", sizeSystem: null},
};

function norm(value) {
  return String(value || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

function partnerNeedV2(result, state, wardrobeItems) {
  if (!["generate_outfit", "edit_outfit", "show_items"].includes(result.action)) return null;
  const activity = state.context.activity?.id;
  const seen = new Set(result.display.itemIds || []);
  if (!seen.size) return null;
  const shoes = wardrobeItems.filter((i) => seen.has(i.id) &&
    (i.category === "footwear" || i.bodySlots?.includes("feet")));
  const evidence = norm([...(result.resultingOutfit?.missingWardrobeNeeds || []),
    ...(result.resultingOutfit?.compromises || [])].join(" "));
  const footwear = /\b(?:obuv\w*|topank\w*|cizm\w*|tenisk\w*|shoes|boots|footwear)\b/u.test(evidence);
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
  if (footwear) return "shoes";
  if (/\b(?:bunda|bundu|bundy|plast\w*|kab[aá]t\w*|outerwear|jacket)\b/u.test(evidence)) return "outerwear";
  if (/\b(?:nohavic\w*|rifl\w*|pants|trousers)\b/u.test(evidence)) return "bottom";
  if (/\b(?:trick\w*|kosel\w*|mikin\w*|shirt|sweater)\b/u.test(evidence)) return "top";
  return null;
}

function partnerOfferV2(need) {
  return {
    prompt: "Chceš, aby som pozrel možnosti v partnerských obchodoch? (" + NEEDS[need].label + ")",
    quickReplies: [{actionId: "partner_preview_yes", label: "Áno"}, {actionId: "partner_preview_no", label: "Nie"}],
    pending: {type: "action", kind: KIND, actionId: "partner_preview_consent", stage: "consent",
      need, filters: {merchant: null, brand: null, size: null}},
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
  const boundary = String.raw`(?=\s+(?:a\s+|ale\s+)?(?:len\s+|iba\s+)?(?:znack[ayou]|od\s+znacky|v\s+obchode|velkost\w*|cislo|eu\s+\d)\b|\s+\d{2}\b|[,;!?]|\.(?:\s|$)|$)`;
  const grab = (prefix) => {
    const m = new RegExp(prefix + String.raw`\s+([\p{L}\p{N}][\p{L}\p{N} .&'-]{0,59}?)` + boundary, "iu").exec(text);
    return m ? normalizeName(m[1].replace(/\s+$/, "")) : null;
  };
  const merchant = grab(String.raw`\b(?:v|vo|iba\s+z|len\s+z)\s+(?:obchode|predajni|eshop[e]?|e-shop[e]?)`);
  let brand = grab(String.raw`\b(?:od\s+znacky|znack[ayou])`);
  if (!brand) {
    // "Chcem len topánky Nike" is a brand constraint, not a merchant.
    brand = grab(String.raw`\b(?:len|iba)\s+(?:turisticke\s+|zimne\s+)?(?:topanky|tenisky|obuv|bundy|nohavice|tricka)`);
  }
  const normalized = norm(raw);
  const marked = normalized.match(/\b(?:velkost\w*|cislo|eu)\s*[:=]?\s*(\d{2}(?:[.,]\d{1,2})?)\b/u);
  const bare = sizeAnswer && normalized.match(/^(?:mam\s+|nosim\s+)?(\d{2}(?:[.,]\d{1,2})?)(?:\s+eu)?[.!]?$/u);
  const n = Number((marked?.[1] || bare?.[1] || "").replace(",", "."));
  return {merchant, brand, size: n >= 15 && n <= 55 ? n : null};
}

function materializePartnerQueryV2(pending) {
  const {merchant, brand, size} = pending.filters;
  return {category: pending.need,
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
  return targets.map((p) => ({partnerId: p.id, category: query.category, brand: query.brand, size: query.size}));
}

function partnerPreviewTurnV2(pending, message, explicitAction) {
  if (pending?.kind !== KIND || !NEEDS[pending.need]) return null;
  const text = norm(message);
  const reject = explicitAction === "partner_preview_no" ||
    /^(?:nie\b|nechcem\b|netreba\b|nehladaj\b|nepozeraj\b|no thanks\b|nemusis\b|nic nehladaj\b|(?:teraz|zatial) nie\b|dakujem,?\s+(?:ale\s+)?(?:nie|netreba)\b|radsej\s+nie\b)/u.test(text) ||
    /\b(?:ale|radsej)\s+(?:nehladaj|nepozeraj|nie)\b/u.test(text);
  if (reject) return {reply: "Jasné, v obchodoch nič nehľadám. Zostávame pri tvojom šatníku.", pending: null};
  const affirm = explicitAction === "partner_preview_yes" ||
    /^(?:(?:ano|hej|jasne|kludne|prosim|mozes|yes|okay|ok|suhlasim|dobre|urcite)\b|(?:tak\s+)?(?:pozri|prehladaj|vyhladaj|skus\s+(?:pozriet|najst)|najdi|hladaj)\b)/u.test(text);
  const changed = filtersFromText(message, {sizeAnswer: pending.stage === "size"});
  const skipsSize = pending.stage === "size" && /^(?:neviem|bez velkosti|preskoc|je to jedno|hocijaka)\b/u.test(text);
  if (/\b(?:teraz\s+(?:iny|novy)\s+outfit|zmen\s+outfit|vymen\s+mi|co\s+si\s+mam\s+obliect|navrhni\s+mi\s+outfit)\b/u.test(text)) return null;
  if (pending.stage === "consent" && !affirm && !changed.merchant && !changed.brand) return null;
  if (pending.stage === "size" && !skipsSize && !changed.size && !changed.merchant && !changed.brand) {
    if (affirm || /^(?:velkost\b|cislo\b|eu\b|\d)/u.test(text)) {
      return {reply: "Akú EU veľkosť mám hľadať? Môžeš napísať aj „bez veľkosti“.", pending};
    }
    return null;
  }
  const next = {...pending, filters: {...pending.filters,
    ...Object.fromEntries(Object.entries(changed).filter(([, value]) => value != null))}};
  if (NEEDS[pending.need].sizeSystem && next.filters.size == null && !skipsSize) {
    return {reply: "Akú EU veľkosť topánok mám hľadať?", pending: {...next, stage: "size"}};
  }
  const query = materializePartnerQueryV2(next);
  const where = query.merchantScope.mode === "all" ? "vo všetkých zapojených obchodoch" :
    "iba v obchode " + nameForReply(query.merchantScope.name);
  const brand = query.brand ? ", iba značka " + nameForReply(query.brand) : "";
  const size = query.size ? ", veľkosť EU " + String(query.size.value).replace(".", ",") : "";
  return {reply: "Mám to. Hľadal by som " + where + ": " + NEEDS[pending.need].label + brand + size +
    ". Je to test, žiadny obchod som neprehľadal.", pending: null, query};
}

module.exports = {KIND, partnerNeedV2, partnerOfferV2, partnerPreviewTurnV2, planPartnerSearchTargetsV2};
