"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {buildHikingWardrobeCompromiseV2} = require("./stylist_outfit_compromise_v2");
const {legacyCompatibleResponse} = require("./stylist_production_bridge_v2");
const {validateAuthoritativeTurnV2} = require("./stylist_turn_validator_v2");

function item(id, type, bodySlot, warmth, layerPosition = "") {
  return {id, name: id === "boots" ? "Zimné čižmy" : id, canonicalType: type,
    category: bodySlot === "feet" ? "footwear" : "clothes",
    bodySlots: [bodySlot], warmth, layerPosition};
}

const wardrobe = [
  item("tee", "t_shirt", "upper_body", 2, "base"),
  item("fleece", "fleece", "upper_body", 4, "mid"),
  item("outer", "winter_jacket", "upper_body", 5, "outer"),
  item("shorts", "shorts", "lower_body", 0),
  item("jeans", "jeans", "lower_body", 3),
  item("heels", "high_heels", "feet", 3),
  item("sneakers", "sneakers", "feet", 1),
  item("boots", "winter_boots", "feet", 4),
];
const state = {
  revision: 1,
  context: {
    destination: {label: "Klosterwappen, Rakúsko"}, terrain: {condition: "snow"},
    weather: {snapshot: {representativeTempC: -5, willSnow: true}},
  },
  currentOutfit: {itemIds: ["retained"], selectionReasonsByItemId: {retained: "Pôvodný outfit"}},
};

test("a risky hike shows the best available wardrobe layers and shoes without endorsing them for the hike", () => {
  const suggested = buildHikingWardrobeCompromiseV2(state, "footwear", wardrobe);
  assert.equal(suggested.action, "show_items");
  assert.deepEqual(suggested.display.itemIds, ["tee", "fleece", "outer", "jeans", "boots"]);
  assert.match(suggested.assistantText, /Zimné čižmy/);
  assert.match(suggested.assistantText, /Na Klosterwappen ju v náročných podmienkach neodporúčam/);
  assert.match(suggested.assistantText, /Dokúp vhodnú turistickú obuv/);
  assert.match(suggested.display.selectionReasonsByItemId.boots, /nemáš overenú priľnavosť/);
});

test("incomplete wardrobe shows what exists without inventing footwear, and an empty wardrobe has no cards", () => {
  const partial = buildHikingWardrobeCompromiseV2(state, "footwear", wardrobe.slice(0, 1));
  assert.deepEqual(partial.display.itemIds, ["tee"]);
  assert.match(partial.assistantText, /Obuv v šatníku chýba/);
  const empty = buildHikingWardrobeCompromiseV2(state, "footwear", []);
  assert.equal(empty.action, "stop");
  assert.deepEqual(empty.display.itemIds, []);
});

test("compromise cards reach Flutter separately and do not replace the active outfit", async () => {
  const suggested = buildHikingWardrobeCompromiseV2(state, "footwear", wardrobe);
  const validated = validateAuthoritativeTurnV2({
    rawResult: {...suggested, turnId: "test", resultingSessionRevision: 2,
      resultingOutfit: state.currentOutfit},
    previousState: state, proposedState: state, wardrobeItems: wardrobe,
  });
  const result = await legacyCompatibleResponse({result: validated, sessionId: "test-session",
    supportsIndependentDisplayItems: true,
    wardrobeTool: {async materialize(ids, reasons) {
      return ids.map((id) => ({id, stylistSelectionReason: reasons[id]}));
    }}});
  assert.equal(result.outfitChanged, false);
  assert.deepEqual(result.resultingOutfitItemIds, ["retained"]);
  assert.equal(result.resultingOutfitItems[0].stylistSelectionReason, "Pôvodný outfit");
  assert.deepEqual([...result.displayItemIds].sort(), [...suggested.display.itemIds].sort());
  assert.match(result.displayItems.find((card) => card.id === "boots").stylistSelectionReason, /priľnavosť/);
});

test("older clients get the compromise explanation without incompatible separate card IDs", async () => {
  const suggested = buildHikingWardrobeCompromiseV2(state, "footwear", wardrobe);
  const result = await legacyCompatibleResponse({
    result: {...suggested, resultingSessionRevision: 2, resultingOutfit: state.currentOutfit},
    sessionId: "old-client",
    wardrobeTool: {async materialize(ids) { return ids.map((id) => ({id})); }},
  });
  assert.match(result.reply, /Dokúp vhodnú turistickú obuv/);
  assert.equal(result.outfitChanged, false);
  assert.deepEqual(result.resultingOutfitItemIds, ["retained"]);
  assert.deepEqual(result.displayItemIds, []);
});

test("club details come only from the selected wardrobe item and its observed mark", () => {
  const {spectatorStylingLineV2} = require("./stylist_outfit_compromise_v2");
  const {projectWardrobeItemV2, materializeStylistCardItemV2} = require("./firestore_wardrobe_tool_v2");
  const hoodie = projectWardrobeItemV2("hoodie", {name: "Čierna mikina", bodySlots: ["upper_body"],
    visual_description: "Mikina s ružovým logom Chelsea FC na hrudi."});
  const boots = projectWardrobeItemV2("boots", {name: "Chelsea boots", bodySlots: ["feet"],
    visual_description: "Čierne Chelsea čižmy."});
  const args = {action: "generate_outfit", context: {activity: {id: "football_match"}},
    intentSummary: "Idem na futbal do Londýna na Chelsea.", wardrobeItems: [hoodie, boots], selectedIds: ["hoodie", "boots"]};
  assert.match(spectatorStylingLineV2(args), /zápas.+čierna mikina.+Chelsea FC/u);
  assert.doesNotMatch(spectatorStylingLineV2({...args, selectedIds: ["boots"]}), /Chelsea|klubov/u);
  assert.doesNotMatch(spectatorStylingLineV2({...args, intentSummary: "Idem na zápas Liverpoolu."}), /Chelsea/u);
  assert.equal(spectatorStylingLineV2({...args, intentSummary: "Idem hrať futbal."}), "");
  assert.equal(spectatorStylingLineV2({...args, action: "edit_outfit"}), "");
  assert.equal(materializeStylistCardItemV2(hoodie).stylingVisualEvidence, undefined);
});
test("wet city match explains why boots were chosen and offers owned sneakers instead of stores", () => {
  const {outdoorRecommendationV2} = require("./stylist_outfit_compromise_v2");
  const {partnerNeedV2} = require("./stylist_partner_preview_v2");
  const candidateShoes = [
    {...item("boots", "winter_boots", "feet", 5), name: "Čierne členkové čižmy"},
    {...item("trainers", "sneakers", "feet", 2), name: "Biele uzavreté tenisky"},
  ];
  const city = {context: {activity: {id: "sports_match"}, environment: "outdoor",
    groundingRequirements: {weatherLocationField: "eventLocation"}, eventLocation: {label: "Londýn"},
    weather: {snapshot: {representativeTempC: 9, groundHistory: {rainMm: 17, wetDays: 3, snowfallCm: 0}}}}};
  const action = "generate_outfit";
  const result = {action, display: {itemIds: ["boots"]},
    resultingOutfit: {missingWardrobeNeeds: ["vhodná obuv"], compromises: []}};
  const reply = outdoorRecommendationV2({rendered: "Zobrazená obuv je kompromis.", action,
    state: city, wardrobeItems: candidateShoes, selectedIds: ["boots"]});
  assert.match(reply, /čižmy, lebo sú uzavreté/u);
  assert.match(reply, /zateplenie nie je nutné/u);
  assert.match(reply, /uzavreté tenisky zo šatníka/u);
  assert.doesNotMatch(reply, /obuv je kompromis|sú nepremokavé/u);
  assert.equal(partnerNeedV2(result, city, candidateShoes), null);
  const trail = structuredClone(city);
  trail.context.activity.id = "hiking";
  trail.context.terrain = {surface: "trail", condition: "muddy"};
  assert.equal(partnerNeedV2(result, trail, candidateShoes), "hiking_shoes");
  assert.doesNotMatch(outdoorRecommendationV2({rendered: "", action, state: trail,
    wardrobeItems: candidateShoes, selectedIds: ["boots"]}), /uzavreté tenisky zo šatníka/u);
});
test("United uses selected red clothing as a nod to the club, never a Chelsea mark", () => {
  const {spectatorStylingLineV2, clubWardrobeContextV2} = require("./stylist_outfit_compromise_v2");
  const red = {...item("red", "t_shirt", "upper_body", 2), name: "Červené tričko", colors: ["red"]};
  const blue = {...item("blue", "hoodie", "upper_body", 3), name: "Čierna mikina",
    stylingVisualEvidence: "Čierna mikina s ružovým logom Chelsea FC na hrudi."};
  const args = {action: "generate_outfit",
    context: {activity: {id: "sports_match"}, eventLocation: {label: "Manchester"}},
    intentSummary: "Idem na zápas do Manchesteru v Anglicku na United.", wardrobeItems: [red, blue], selectedIds: ["red"]};
  assert.match(spectatorStylingLineV2(args), /červené tričko.*ladí s United/u);
  assert.deepEqual(clubWardrobeContextV2(args).wardrobeItems.map((i) => i.id), ["red"]);
  assert.match(clubWardrobeContextV2(args).preference, /Nie je to povinné/u);
  assert.doesNotMatch(spectatorStylingLineV2({...args, selectedIds: []}), /červené tričko|ladí s United/u);
  assert.match(clubWardrobeContextV2({...args, context: {}, intentSummary: "Idem na zápas na United v Newcastli."}).preference, /neutrálne/u);
  assert.match(clubWardrobeContextV2({...args, context: {}, intentSummary: "Idem na zápas Manchester City."}).preference, /neutrálne/u);
  assert.equal(clubWardrobeContextV2({...args, intentSummary: "Idem hrať futbal v Manchestri."}).preference, null);
});
test("an ordinary hot outdoor outfit keeps a grounded styling explanation without guaranteeing the surface", () => {
  const {outdoorRecommendationV2} = require("./stylist_outfit_compromise_v2");
  const context = {environment: "outdoor", activity: {id: "festival"},
    groundingRequirements: {weatherRequired: true, weatherLocationField: "eventLocation"},
    eventLocation: {label: "Melbourne, Victoria, Australia"},
    weather: {snapshot: {representativeTempC: 38, minTempC: 38, maxTempC: 38, willRain: false,
      willSnow: false, willWind: false}}};
  const items = [item("tank", "tank_top", "upper_body", 0), item("shorts", "shorts", "lower_body", 0),
    item("shoes", "sneakers", "feet", 0)];
  const given = {action: "generate_outfit", state: {context, currentOutfit: {itemIds: []}},
    wardrobeItems: items, selectedIds: ["tank", "shorts", "shoes"]};
  const copy = outdoorRecommendationV2({...given, rendered: "Povrch je ur\u010dite bezpe\u010dn\u00fd."});
  assert.match(copy, /tielko a kra/u);
  assert.match(copy, /38/u);
  assert.doesNotMatch(copy, /urcite bezpecny/u);
  assert.doesNotMatch(outdoorRecommendationV2({...given, selectedIds: ["shorts", "shoes"], rendered: ""}), /tielko/u);
});

test("wet history is conditional for unknown venue surfaces, not muddy sidewalks or an automatic sneaker compromise", () => {
  const {outdoorRecommendationV2} = require("./stylist_outfit_compromise_v2");
  const shoe = item("shoes", "sneakers", "feet", 2);
  const state = {context: {environment: "outdoor", activity: {id: "sports_match"},
    groundingRequirements: {weatherLocationField: "eventLocation"},
    weather: {snapshot: {representativeTempC: 11, willRain: false,
      groundHistory: {rainMm: 17, wetDays: 3, snowfallCm: 0}}}}};
  const get = () => outdoorRecommendationV2({rendered: "Pohodlná kombinácia.", action: "generate_outfit",
    state, wardrobeItems: [shoe], selectedIds: [shoe.id]});
  for (const activity of ["sports_match", "festival", "outdoor_concert"]) {
    state.context.activity.id = activity;
    const unknown = get();
    assert.match(unknown, /Ak budeš na tráve alebo nespevnenom povrchu/u);
    assert.doesNotMatch(unknown, /chodníky.*blatisté|obuv je kompromis/u);
    assert.match(unknown, /priľnavosť/u);
  }
  state.context.terrain = {surface: "grass"};
  assert.match(get(), /Tráva.*blatistá/u);
  assert.match(get(), /obuv je kompromis/u);
  state.context.terrain = {surface: "trail"};
  assert.match(get(), /Nespevnený povrch.*blatistý/u);
  assert.match(get(), /obuv je kompromis/u);
  state.context.terrain = {surface: "paved"};
  assert.doesNotMatch(get(), /blat|kompromis/u);
  state.context.terrain = {condition: "muddy"};
  assert.match(get(), /obuv je kompromis/u);
});


test("snow forecast on a hike preserves the material footwear compromise even with warm casual boots",()=>{
 const {outdoorRecommendationV2}=require("./stylist_outfit_compromise_v2");
 const state={context:{activity:{id:"hiking"},environment:"outdoor",terrain:{},destination:{label:"Klosterwappen"},weather:{snapshot:{representativeTempC:-3,minTempC:-5,maxTempC:-2,willSnow:true,recentSnowfallCm:2}}},currentOutfit:{itemIds:[]}};
 const args={rendered:"Topanky su vhodne do snehu.",action:"generate_outfit",state,wardrobeItems:wardrobe,selectedIds:["tee","fleece","outer","jeans","boots"]};
 const text=outdoorRecommendationV2(args);
 assert.match(text,/Tri vrstvy/u);assert.match(text,/kompromis/u);assert.match(text,/nie na zasne/u);assert.match(text,/Nemám potvrdenú/u);assert.match(text,/turistick/u);
 const verified=wardrobe.map(i=>i.id==='boots'?{...i,safety:{hikingTechnical:true}}:i);
 assert.doesNotMatch(outdoorRecommendationV2({...args,wardrobeItems:verified}),/len kompromis/u);
 const city={...state,context:{...state.context,activity:{id:"city_walk"}}};
 assert.doesNotMatch(outdoorRecommendationV2({...args,state:city}),/nie na zasne/u);
});

test("outdoor safety filter preserves grounded styling when every generated sentence mixes weather with clothing", () => {
  const {outdoorRecommendationV2} = require("./stylist_outfit_compromise_v2");
  const items = [item("tee","t_shirt","upper_body",1),item("hoodie","hoodie","upper_body",3),item("outer","winter_jacket","upper_body",5),item("bottom","joggers","lower_body",3),item("boots","winter_boots","feet",5)];
  for (const id of ["ice_skating","festival","city_walk","sledding","foraging"]) {
    const state={context:{activity:{id},environment:"outdoor",groundingRequirements:{weatherLocationField:"eventLocation"},eventLocation:{label:"Martin"},weather:{snapshot:{representativeTempC:1,minTempC:-1,maxTempC:3,willSnow:false,localSnowDepthM:0.02}}},currentOutfit:{itemIds:[]}};
    const args={rendered:"Pri 1 °C si daj všetky tri vrstvy. Čižmy sú zaručene bezpečné na ľade.",action:"generate_outfit",state,wardrobeItems:items,selectedIds:items.map(x=>x.id)};
    const reply=outdoorRecommendationV2(args);
    assert.match(reply,/Tri vrstvy ti pomôžu/u);
    assert.doesNotMatch(reply,/zaručene bezpečné/u);
    assert.doesNotMatch(outdoorRecommendationV2({...args,selectedIds:["tee","bottom","boots"]}),/Tri vrstvy/u);
  }
});
