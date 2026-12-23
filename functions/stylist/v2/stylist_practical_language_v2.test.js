"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {naturalizePracticalLanguageV2: naturalize} = require("./stylist_practical_language_v2");
test("plain snow wording preserves uncertainty", () => {
  assert.equal(naturalize("Kvôli modelovanej miestnej snehovej pokrývke zvoľ uzavreté topánky."),
    "Kvôli možnej snehovej pokrývke zvoľ uzavreté topánky.");
  assert.equal(naturalize("Miestami môže ešte ležať sneh."), "Miestami môže ešte ležať sneh.");
});
test("ordinary rain: unknown jacket protection becomes actionable, conditional advice", () => {
  const c = {activity:{id:"city_walk"},weather:{snapshot:{willRain:true}}};
  assert.equal(naturalize("Bunda ladí s rifľami. Nepremokavosť tvojej bundy nie je doložená.", c),
    "Bunda ladí s rifľami. Ak tvoja bunda nie je nepremokavá, zober si dáždnik.");
  assert.equal(naturalize("Bunda ladí s rifľami. Nepremokavosť tvojej bundy nie je doložená. Zober si dáždnik.", c),
    "Bunda ladí s rifľami. Zober si dáždnik.");
});
test("do not weaken hiking risk, strong wind, confirmed lack of protection or shoe warnings", () => {
  const msg = "Nepremokavosť tvojej bundy nie je doložená.";
  assert.equal(naturalize(msg, {activity:{id:"hiking"},weather:{snapshot:{willRain:true}}}), msg);
  assert.equal(naturalize(msg, {weather:{snapshot:{willRain:true,isWindy:true}}}), msg);
  const c = {weather:{snapshot:{willRain:true}}};
  for (const t of ["Bunda nie je nepremokavá.", "Nepremokavosť topánok nie je doložená."]) assert.equal(naturalize(t,c),t);
});

test("verbal model snow phrasing is converted without claiming snowfall", () => {
  assert.equal(naturalize("Predpoveď hlási dážď a modeluje miestnu snehovú pokrývku."),
    "Predpoveď hlási dážď a miestami môže ešte ležať sneh.");
});
test("long or technical new compromise goes to normal wording rather than being cut mid-sentence", async () => {
  const {createOpenAiStylistLanguageV2} = require("./openai_stylist_language_v2");
  const selectionContext = {
    singleReplacement: {candidateIds:["new"]},
    selection: {action:"edit_outfit",intentSummary:"Chcem vymeniť tričko.",currentOutfit:{itemIds:["old"],compromises:[]}},
    candidateItems:[{id:"old",name:"Sivé tričko"},{id:"new",name:"Bordové tričko",layerPosition:"base",bodySlots:["upper_body"]}],
  };
  const frozen = {selectedItemIds:["new"],selectionReasons:[{itemId:"new",reason:"Bordová oživí outfit."}],
    compromises:["Predpoveď hlási dážď a modeluje miestnu snehovú pokrývku, no nepremokavosť bundy a čižiem ani priľnavosť podrážky nie sú doložené. Pri daždi sa zíde dáždnik a na prípadnom klzkom povrchu treba opatrnosť."],
    missingWardrobeNeeds:[]};
  let calls=0;
  const language=createOpenAiStylistLanguageV2({logger:{},executeStructured:async()=>{calls++;return {assistantText:"Mením len tričko. Bordová oživí tmavý outfit. Ak bunda nie je nepremokavá, zober dáždnik."};}});
  assert.equal(await language.render(selectionContext,frozen),"Mením len tričko. Bordová oživí tmavý outfit. Ak bunda nie je nepremokavá, zober dáždnik.");
  assert.equal(calls,1);
  // No unnecessary repeat when the same compromise was already explained.
  selectionContext.selection.currentOutfit.compromises=frozen.compromises;
  assert.match(await language.render(selectionContext,frozen),/^Mením len tento kúsok: Bordové tričko\./u);
  assert.equal(calls,1);
  selectionContext.candidateItems[1].bodySlots=['feet'];
  selectionContext.candidateItems[1].layerPosition='none';
  await language.render(selectionContext,frozen);
  assert.equal(calls,2);
});

test("compound uncertainty embedded in ordinary rain advice is natural and preserves both garment limitations", () => {
  const c={activity:{id:"restaurant"},weather:{snapshot:{willRain:true}}};
  const input="V Martine bude večer okolo 1 °C, s dažďom, a miestami môže ešte ležať sneh, preto si na cestu vezmi aj dáždnik, keďže nepremokavosť bundy ani čižiem nie je doložená. Čierne členkové čižmy sú rozumný teplý kompromis na cestu.";
  const out=naturalize(input,c);
  assert.match(out,/dáždnik, ak tvoja vrchná vrstva nie je nepremokavá\. Ak topánky prepúšťajú vodu, vyhni sa kalužiam\./u);
  assert.doesNotMatch(out,/doložená/u);
  assert.match(out,/Čierne členkové čižmy sú rozumný teplý kompromis/u);
  const severe=naturalize(input,{activity:{id:"hiking"},weather:{snapshot:{willRain:true,isWindy:true}}});
  assert.match(severe,/nie je isté, či bunda a čižmy nepremoknú/u);
  assert.doesNotMatch(severe,/vyhni sa kalužiam/u);
});

test("umbrella tip does not imply it protects shoes and clothing uses its own verb",()=>{
 const c={weather:{snapshot:{willRain:true}}};
 const msg="Cestou by som si obul čierne členkové čižmy a čiernu zimnú bundu, keďže prší. Ak bunda alebo čižmy nie sú nepremokavé, zober si dáždnik a pred cestou si over aj priľnavosť podrážky.";
 const text=naturalize(msg,c);
 assert.match(text,/obul čierne členkové čižmy a obliekol si čiernu zimnú bundu/u);
 assert.match(text,/Ak bunda nie je nepremokavá, zober si dáždnik\. Ak čižmy prepúšťajú vodu, vyhni sa kalužiam\. Pred cestou si over aj priľnavosť podrážky\./u);
});
