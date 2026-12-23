"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {ownedPhotoUrlV2, classifyPhotoTurnV2, photoCategoryMatchesV2, runPhotoStylistTurnV2} =
  require("./photo_stylist_discussion_v2");
const {completePhotoStylistOpenAiV2} = require("./photo_stylist_openai_v2");

const bucket = "test.firebasestorage.app";
const uid = "fake-owner";
const token = "b9e50c83-63da-4633-99e9-e2791da1aa71";
const urlFor = (path, bucketName = bucket) =>
  "https://firebasestorage.googleapis.com/v0/b/" + bucketName + "/o/" +
  encodeURIComponent(path) + "?alt=media&token=" + token;
const photo = urlFor("stylist_chat_photos/fake-owner/stylist_1797535600000.jpg");
const items = [
  {id: "owned-chinos", name: "Tmavosivé chino nohavice", bodySlots: ["lower_body"], colors: ["grey"], catalogEvidenceUrl: "https://unused"},
  {id: "owned-jeans", name: "Tmavé rifle", bodySlots: ["lower_body"], colors: ["blue"]},
  {id: "owned-jacket", name: "Modrá bunda", bodySlots: ["upper_body"], layerPosition: "outer"},
  {id: "owned-hoodie", name: "Olivová mikina", bodySlots: ["upper_body"], layerPosition: "mid"},
];
function fixture({modelReply, wardrobe = items} = {}) {
  const calls = {vision: [], wardrobe: []};
  return {calls, run: (message, extra = {}) => runPhotoStylistTurnV2({
    uid, bucket, data: {imageUrl: photo, message, shoppingEnabled: true, ...extra},
    wardrobeTool: {async retrieve(query) {calls.wardrobe.push(query); return wardrobe;}},
    async complete(messages) {
      calls.vision.push(messages);
      return modelReply || {reply: "K olivovej mikine a svetlým rifliam by som zvolil krátku tmavomodrú bundu.",
        suggestedItemIds: ["wardrobe_ref_1", "outside", "owned-jacket", "wardrobe_ref_1"]};
    },
  })};
}

test("only user's generated-in-chat Storage object in configured bucket is accepted", () => {
  assert.equal(ownedPhotoUrlV2(photo, uid, bucket), photo);
  assert(ownedPhotoUrlV2(urlFor("wardrobe/fake-owner/stylist_1797535600000.jpg"), uid, bucket));
  for (const invalid of [urlFor("wardrobe/other/stylist_1797535600000.jpg"), urlFor("wardrobe/fake-owner/normal.jpg"),
    urlFor("wardrobe/fake-owner/other/stylist_1797535600000.jpg"), urlFor("wardrobe/fake-owner/stylist_1797535600000.jpg", "else.app"),
    photo.replace("firebasestorage.googleapis.com", "example.com"), photo.replace("https:", "http:"),
    photo.replace("alt=media", "alt=other"), photo.replace(token, "bad"), photo + "#extra"]) {
    assert.equal(ownedPhotoUrlV2(invalid, uid, bucket), null);
  }
  assert.equal(ownedPhotoUrlV2(photo, null, bucket), null);
});

test("vague rating asks once about the occasion without wardrobe access or model spend", async () => {
  const f = fixture();
  for (const message of ["Ohodnoť mi outfit.", "Čo si myslíš?", ""]) {
    const reply = await f.run(message, {askOccasion: true});
    assert.equal(reply.photoAwaitsOccasion, true);
    assert.match(reply.reply, /príležitosť/u);
  }
  assert.equal(f.calls.vision.length, 0);
  assert.equal(f.calls.wardrobe.length, 0);
});

test("first-photo print question reads only the visible words, not wardrobe or shops", async () => {
  const f = fixture({modelReply: {
    reply: "Vidím „MAKE IT COUNT“, teda približne „Nech to stojí za to.“ Zvyšok nápisu je rozmazaný.",
    suggestedItemIds: ["owned-chinos"],
  }});
  for (const message of ["Čo znamená potlač na tomto tričku?", "Prelož mi nápis na tričku, čo znamená?"]) {
    assert.deepEqual(classifyPhotoTurnV2({message, askOccasion: true}), {kind: "print", target: null});
    const result = await f.run(message, {askOccasion: true, wardrobeAccess: true});
    assert.equal(result.photoAwaitsOccasion, undefined);
    assert.deepEqual(result.suggestedItems, []);
    assert.match(result.reply, /MAKE IT COUNT.*rozmazaný/u);
  }
  assert.equal(f.calls.wardrobe.length, 0);
  assert.equal(f.calls.vision.length, 2);
  const [system, input] = f.calls.vision[0];
  assert.match(system.content, /len to, čo je skutočne čitateľné/u);
  assert.match(system.content, /Nevymýšľaj chýbajúce písmená/u);
  assert.deepEqual(Object.keys(JSON.parse(input.content[0].text)), ["message"]);
  assert.deepEqual(input.content[1].image_url, {url: photo, detail: "high"});
});

test("photo Luna transport uses the same image and structured reply without old-model parameters", async () => {
  const messages = [{role: "user", content: [
    {type: "text", text: "Prelož nápis, odpovedz v JSON."},
    {type: "image_url", image_url: {url: photo, detail: "high"}},
  ]}];
  let calls = 0;
  const expected = {reply: "Vidím MAKE IT COUNT.", suggestedItemIds: []};
  const actual = await completePhotoStylistOpenAiV2({
    messages, uid, apiKey: "not-a-live-secret",
    async meteredFetch(url, options, accounting) {
      calls++;
      assert.equal(url, "https://api.openai.com/v1/chat/completions");
      assert.deepEqual(JSON.parse(options.body), {
        model: "gpt-6-luna", messages, reasoning_effort: "none", max_completion_tokens: 540,
        response_format: {type: "json_object"},
      });
      assert.deepEqual(accounting, {uid, feature: "stylist_photo_discussion_v2", model: "gpt-6-luna"});
      assert.equal(options.signal.aborted, false);
      return {ok: true, async json() {
        return {choices: [{finish_reason: "stop", message: {content: JSON.stringify(expected)}}]};
      }};
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(actual, expected);
});

test("photo provider failure or truncated output does not silently become advice", async () => {
  const run = (response) => completePhotoStylistOpenAiV2({
    messages: [], uid, apiKey: "not-a-live-secret", meteredFetch: async () => response,
  });
  await assert.rejects(run({ok: false, status: 404}), /stylist_photo_provider_404/u);
  await assert.rejects(run({ok: true, async json() {
    return {choices: [{finish_reason: "length", message: {content: "{\"reply\":\"unfinished"}}]};
  }}), /stylist_photo_response_incomplete/u);
});

test("given occasion or a specific improvement gets a grounded answer directly", async () => {
  const f = fixture();
  for (const message of ["Zhodnoť outfit na rande.", "Ohodnoť to do práce.", "Čo by si zlepšil?", "Len ohodnoť ako to vyzerá."]) {
    const reply = await f.run(message, {askOccasion: true});
    assert.equal(reply.photoAwaitsOccasion, undefined);
    assert.match(reply.reply, /olivovej/u);
  }
  assert.equal(f.calls.vision.length, 4);
  assert.equal(f.calls.wardrobe.length, 0);
});

test("occasion reply and later improvement reuse the same photo and preserve the occasion", async () => {
  const f = fixture();
  const history = [{role: "user", content: "Ohodnoť outfit."},
    {role: "assistant", content: "Na čo ho máš?"}, {role: "user", content: "Na neformálne rande."}];
  await f.run("Na neformálne rande.", {history});
  await f.run("A čo by si vylepšil?", {history});
  for (const messages of f.calls.vision) {
    assert.equal(messages[1].content[1].image_url.url, photo);
    assert.equal(JSON.parse(messages[1].content[0].text).history.at(-1).content, "Na neformálne rande.");
  }
});

test("pants follow-up loads only lower body, rejects invented IDs and does not serialize image token", async () => {
  const f = fixture();
  for (const message of ["Ktoré gate by boli lepšie?", "Ktoré nohavice z môjho šatníka?", "Vyber mi iné rifle."]) {
    const result = await f.run(message);
    assert.deepEqual(result.suggestedItems.map((item) => item.id), ["owned-chinos"]);
    assert.equal(result.suggestedItems[0].catalogEvidenceUrl, undefined);
  }
  assert(f.calls.wardrobe.every((req) => req.scope === "category" && req.category === "lower_body"));
});

test("empty owned category is honestly acknowledged even with invented model output", async () => {
  const f = fixture({wardrobe: []});
  const result = await f.run("Ktoré gate z môjho šatníka by boli lepšie?");
  assert.deepEqual(result.suggestedItems, []);
  assert.match(result.reply, /nenašiel/u);
});

test("shopping can start at upload or during feedback, always visual advice and preview, never wardrobe lookup", async () => {
  const f = fixture();
  for (const message of ["Vedel by si nájsť nejakú bundu v obchodoch, ktorá sa k tomu hodí?",
    "Nájdi bundu k tejto fotke iba v obchode Nike.", "Chcem kúpiť iba bundy Nike k tomu."]) {
    const result = await f.run(message, {askOccasion: true});
    assert.match(result.reply, /tmavomodrú bundu/u);
    assert.match(result.reply, /neprehľadal/u);
    assert.deepEqual(result.suggestedItems, []);
  }
  assert.match((await f.run("Nájdi bundu iba v obchode Nike.")).reply, /iba v obchode Nike/u);
  assert.equal(f.calls.wardrobe.length, 0);
});

test("shopping negation and historical shopping language never become consent", () => {
  for (const message of ["Nehľadaj nič v obchodoch, len povedz farbu.",
    "Mikinu som kúpil v obchode, čo na ňu hovoríš?", "Aká bunda by sa hodila?"]) {
    assert.equal(classifyPhotoTurnV2({message, shoppingEnabled: true}).kind, "advice");
  }
  assert.equal(classifyPhotoTurnV2({message:"Nechcem v obchodoch, vyber gate z môjho šatníka.", shoppingEnabled:true}).kind, "owned");
  assert.equal(classifyPhotoTurnV2({message:"Nájdi bundu v obchodoch.", shoppingEnabled:false}).kind, "shop_off");
});

test("foreign and broken URLs do not reach the vision provider or wardrobe", async () => {
  const f = fixture();
  for (const imageUrl of [urlFor("wardrobe/other/stylist_1797535600000.jpg"), "file:///etc/whatever", ""]) {
    assert.match((await f.run("Nájdi gate zo šatníka", {imageUrl})).reply, /priložiť znova/u);
  }
  assert.equal(f.calls.vision.length + f.calls.wardrobe.length, 0);
});

test("a jacket is not a mid layer and one requested item role cannot leak another", () => {
  assert(photoCategoryMatchesV2(items[2], "outerwear"));
  assert(!photoCategoryMatchesV2(items[3], "outerwear"));
  assert(!photoCategoryMatchesV2(items[2], "bottom"));
});

test("photo wardrobe recommendation can resolve an owned pair after the legacy first 60", async () => {
  const wardrobe = Array.from({length: 70}, (_, i) => ({
    id: 'real-' + i, name: "Rifle " + i, bodySlots: ["lower_body"],
  }));
  const f = fixture({wardrobe, modelReply: {reply: "Tieto rifle.", suggestedItemIds: ["wardrobe_ref_69"]}});
  const r = await f.run("Ktoré gate z môjho šatníka?");
  assert.deepEqual(r.suggestedItems.map((i) => i.id), ["real-68"]);
});

test("photo model receives the supportive style brief and original context in a single call", async () => {
  const f = fixture();
  const previous = {role: "assistant", content: "Zlaď dĺžku nohavíc."};
  await f.run("Ktoré nohavice by si vybral do divadla?", {history: [previous]});
  assert.equal(f.calls.vision.length, 1);
  const [system, input] = f.calls.vision[0];
  assert.match(system.content, /konkrétne to pochváľ/u);
  assert.match(system.content, /čo na fotke skutočne vidíš/u);
  assert.match(system.content, /neopakuj pochvalu alebo radu/u);
  assert.doesNotMatch(system.content, /olivov|svetlých rifl|rande v kaviarni/u);
  const payload = JSON.parse(input.content[0].text);
  assert.deepEqual(payload.history, [previous]);
  assert.equal(payload.plan.target, "bottom");
  assert.equal(input.content[1].image_url.url, photo);
});
test("an answer to the occasion question is a rating, but its follow-up can request a change", async () => {
  const f = fixture();
  const question = {role: "assistant", content: "Na akú príležitosť je ten outfit? Stačí napríklad oslava."};
  await f.run("Idem do kancelárie.", {history: [question]});
  await f.run("Čo by si zlepšil na nohaviciach?", {history: [question]});
  await f.run("Ktoré gate z môjho šatníka?", {history: [question]});
  const prompts = f.calls.vision.map((request) => request[0].content);
  assert.match(prompts[0], /IBA HODNOTENIE/u);
  assert.doesNotMatch(prompts[0], /JEDNA ÚPRAVA/u);
  assert.match(prompts[1], /JEDNA ÚPRAVA/u);
  assert.doesNotMatch(prompts[1], /IBA HODNOTENIE/u);
  assert.match(prompts[2], /VÝBER ZO ŠATNÍKA/u);
});


test("photo selected item reference never reaches visible reply, and model never gets the real document ID",async()=>{
 const wardrobe=[{id:"FakeTestItemA2B3C4D5E",name:"Cierne kratasy",bodySlots:["lower_body"]}];
 const f=fixture({wardrobe,modelReply:{reply:"Vybral by som cierne kratasy (wardrobe_ref_1). Ladia farbou. (ID: FakeTestItemA2B3C4D5E)",suggestedItemIds:["wardrobe_ref_1"]}});
 const result=await f.run("Ktore kratasy z mojho satnika?",{history:[{role:"assistant",content:"Cierne kratasy (FakeTestItemA2B3C4D5E)"}]});
 assert.equal(result.suggestedItems[0].id,wardrobe[0].id);assert.doesNotMatch(result.reply,/wardrobe_ref|FakeTestItemA2B3C4D5E/);assert.match(result.reply,/Ladia farbou/);
 const payload=JSON.parse(f.calls.vision[0][1].content[0].text);assert.equal(payload.wardrobe[0].id,"wardrobe_ref_1");assert.doesNotMatch(JSON.stringify(payload),/FakeTestItemA2B3C4D5E/);
});


test("natural conjugated shopping question preserves the store-only constraint with no false search",async()=>{
 const message="Ak by som chcel k tomu bundu na vecer, najdes mi nieco iba v obchode Nike?";
 assert.equal(classifyPhotoTurnV2({message,shoppingEnabled:true}).kind,"shop_preview");
 const f=fixture({modelReply:{reply:"Hodila by sa cierna vetrovka.",suggestedItemIds:[]}});
 const result=await f.run(message);assert.match(result.reply,/Nike/);assert.match(result.reply,/neprehľadal/);assert.equal(f.calls.wardrobe.length,0);
});


test("explicit novel occasion or a concrete improvement request never asks occasion again",async()=>{
 for(const message of ["Idem vecer na vianocne trhy, je minus 2 stupne a trochu snezi. Co by si na tomto outfite vylepsil?","Ideme na korculovanie, co povies na outfit?","Chystam sa na jarmok, ohodnot mi outfit.","Co by si na tomto outfite vylepsil?"]){
  assert.equal(classifyPhotoTurnV2({message,askOccasion:true}).kind,"advice");
  const f=fixture();assert.equal((await f.run(message,{askOccasion:true})).photoAwaitsOccasion,undefined);assert.equal(f.calls.vision.length,1);
 }
 assert.equal(classifyPhotoTurnV2({message:"Co povies na moj outfit?",askOccasion:true}).kind,"occasion");
});


test("photo styling brief distinguishes a same-role replacement from incompatible layering",async()=>{
 const f=fixture();await f.run("Najdi bundu k tejto fotke iba v obchode Nike.");const prompt=f.calls.vision[0][0].content;
 assert.match(prompt,/náhradu existujúceho kúsku, nie ako druhú rovnakú vrstvu/u);
 assert.match(prompt,/nevymýšľaj chybu/u);assert.match(prompt,/neovereného materiálu/u);assert.match(prompt,/aplikácia pridá presný nákupný náhľad/u);
});


test("purchase advice clarifies bag purpose, then recommends and offers consent without wardrobe access",async()=>{
 const message="Aku muzsku kabelku by som si mal kupit ku tomuto outfitu?";
 assert.equal(classifyPhotoTurnV2({message,askOccasion:true,shoppingEnabled:true}).kind,"purchase_advice");
 const f=fixture({modelReply:{reply:"Hodila by sa cierna crossbody taska v mensom formate.",suggestedItemIds:[]}});
 const question=await f.run(message,{askOccasion:true});assert.match(question.reply,/mobil.*notebook/);assert.equal(question.quickReplyMode,undefined);assert.equal(f.calls.vision.length,0);
 const use="Malu, len mobil a penazenku.";
 const baseHistory=[{role:"user",content:message},{role:"assistant",content:question.reply}];
 const result=await f.run(use,{history:baseHistory});assert.match(result.reply,/cierna crossbody/);assert.match(result.reply,/partnerských obchodoch\?/);assert.equal(result.quickReplyMode,"photo_yes_no");assert.equal(f.calls.wardrobe.length,0);
 const history=[...baseHistory,{role:"user",content:use},{role:"assistant",content:result.reply}];
 const yes=await f.run("Ano, ale iba v obchode Nike.",{history});assert.match(yes.reply,/iba v obchode Nike/);assert.match(yes.reply,/neprehľadal/);assert.equal(f.calls.vision.length,1);
 const no=await f.run("Nie dakujem.",{history});assert.match(no.reply,/nič.*nehľadám/);assert.equal(f.calls.vision.length,1);
 assert.equal(classifyPhotoTurnV2({message:"Ktore gate z mojho satnika?",shoppingEnabled:true}).kind,"owned");
 const known=await f.run("Aku tasku na notebook by som si mal kupit ku tomuto outfitu?",{askOccasion:true});assert.equal(known.quickReplyMode,"photo_yes_no");
});
test("other purchase advice can ask a material question once before offering shopping",async()=>{
 const message="Ake topanky by som si mal kupit k tomuto outfitu?";const f=fixture({modelReply:{reply:"Budete ich nosit skor na prechadzky alebo do prace?",suggestedItemIds:[],purchaseNeedsClarification:true}});
 const question=await f.run(message,{askOccasion:true});assert.equal(question.quickReplyMode,undefined);assert.match(question.reply,/prace\?/);assert.equal(f.calls.wardrobe.length,0);
});


test("work alone does not establish a bag's use or capacity; ask specifically before recommending",async()=>{
 const message="Aku muzsku kabelku by som si mal kupit ku tomuto outfitu?";const f=fixture({modelReply:{reply:"Volil by som tmavohnedu tasku na notebook.",suggestedItemIds:[]}});
 const q1=await f.run(message,{askOccasion:true});assert.match(q1.reply,/univerzálnu/);
 const h1=[{role:"user",content:message},{role:"assistant",content:q1.reply}];
 const q2=await f.run("Do prace.",{history:h1});assert.match(q2.reply,/notebook.*dokumenty/);assert.notEqual(q2.reply,q1.reply);assert.equal(f.calls.vision.length,0);
 const h2=[...h1,{role:"user",content:"Do prace."},{role:"assistant",content:q2.reply}];
 const done=await f.run("Na notebook a knihy, chcem univerzalnu.",{history:h2});assert.match(done.reply,/tmavohnedu tasku/);assert.equal(done.quickReplyMode,"photo_yes_no");assert.equal(f.calls.wardrobe.length,0);assert.equal(f.calls.vision.length,1);
 const consent=await f.run("Ano, ale iba v obchode Nike.",{history:[...h2,{role:"user",content:"Na notebook a knihy, chcem univerzalnu."},{role:"assistant",content:done.reply}]});
 assert.match(consent.reply,/Nike/);assert.match(consent.reply,/notebook/);assert.match(consent.reply,/knihy/);assert.match(consent.reply,/univerzálny dizajn/);assert.equal(consent.photoPartnerQuery.itemKind,"bag");assert.equal(consent.photoPartnerQuery.merchantScope.mode,"only");assert.equal(consent.photoPartnerQuery.merchantScope.name,"Nike");assert.equal(consent.photoPartnerQuery.criteria.length,3);
});

test("stylist photo prose removes semicolons without altering the grounded result",async()=>{const f=fixture({modelReply:{reply:"Biela k modrej ladi; ciapka je prakticka.",suggestedItemIds:[]}});const r=await f.run("Zhodnot outfit.");assert.doesNotMatch(r.reply,/;/);assert.match(r.reply,/ladi\. Ciapka/);});
