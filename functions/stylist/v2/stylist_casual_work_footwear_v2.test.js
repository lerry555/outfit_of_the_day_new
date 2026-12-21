"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {groundCasualWorkSneakerV2} = require("./stylist_indoor_compromise_v2");
const {createOpenAiStylistLanguageV2} = require("./openai_stylist_language_v2");

const context = {activity: {id: "work_event"}, environment: "indoor"};
const intent = "Co si mam obliect na neformalnu pracovnu veceru?";
const wardrobeItems = [{id: "shoe", canonicalType: "sneakers", bodySlots: ["feet"],
  name: "Biele tenisky", stylingVisualEvidence: "Jednoduche uzavrete tenisky"}];
const selection = {
  selectedItemIds: ["shoe"], selectionReasons: [{itemId: "shoe", reason: "Tenisky su kompromis."}],
  compromises: ["Na formalnu veceru su tenisky kompromis.", "Chyba vhodne sako."],
  missingWardrobeNeeds: ["Spolocenske topanky", "Sako"],
};
const fixture = {action: "generate_outfit", context, intent, selection, wardrobeItems};

test("verified casual work sneakers remove only the invented footwear gap", () => {
  const result = groundCasualWorkSneakerV2(fixture);
  assert.equal(result.casualWorkSneakerFit, true);
  assert.deepEqual(result.selectedItemIds, selection.selectedItemIds);
  assert.deepEqual(result.compromises, ["Chyba vhodne sako."]);
  assert.deepEqual(result.missingWardrobeNeeds, ["Sako"]);
  assert.match(result.selectionReasons[0].reason, /hodia/u);
});

test("no relaxation for strict dress, outdoor, mesh, unresolved checks or edits", () => {
  for (const change of [{intent: "Formalny pohovor"}, {intent: intent + " Povinne poltopanky."},
    {context: {...context, environment: "outdoor"}}, {action: "edit_outfit"},
    {wardrobeItems: [{...wardrobeItems[0], stylingVisualEvidence: "Uzavrete mesh tenisky"}]},
    {selection: {...selection, qualityReviewUnavailable: true}}, {selection: {...selection, qualityReviewUnresolved: true}}]) {
    const config = {...fixture, ...change};
    assert.equal(groundCasualWorkSneakerV2(config), config.selection);
  }
});

test("renderer refuses an invented stricter occasion without a second model call", async () => {
  let calls = 0;
  const renderer = createOpenAiStylistLanguageV2({async executeStructured() {
    calls++;
    return {assistantText: "Biele tenisky su len kompromis. Radsej by som volil spolocenske topanky."};
  }, logger: {}});
  const text = await renderer.render(
    {selection: {action: fixture.action, context, intentSummary: intent}, candidateItems: wardrobeItems},
    groundCasualWorkSneakerV2(fixture));
  assert.equal(calls, 1);
  assert.match(text, /hodia/u);
  assert.match(text, /Chyba vhodne sako/u);
  assert.doesNotMatch(text, /kompromis|spolocenske topanky/u);
});

test("mixed footwear and clothing gaps preserve the clothing gap without contradicting the fallback", async () => {
  const renderer = createOpenAiStylistLanguageV2({async executeStructured() {
    return {assistantText: "Tenisky sú kompromis a chýba vhodné sako."};
  }, logger: {}});
  for (const combined of ["Tenisky sú kompromis a chýba vhodné sako.",
    "Chýba vhodné sako, ale tenisky sú kompromis."]) {
    const result = groundCasualWorkSneakerV2({...fixture,
      selection: {...selection, compromises: [combined], missingWardrobeNeeds: ["Sako"]}});
    assert.deepEqual(result.compromises, ["Chýba vhodné sako"]);
    assert.deepEqual(result.missingWardrobeNeeds, ["Sako"]);
    const text = await renderer.render(
      {selection: {action: fixture.action, context, intentSummary: intent}, candidateItems: wardrobeItems}, result);
    assert.match(text, /tenisky sa.*hodia.*Chýba vhodné sako/u);
    assert.doesNotMatch(text, /kompromis/u);
  }
});

test("selection and independent review share the indoor footwear standard without weakening weather or strict dress code", () => {
  const {selectorPromptV2} = require("./openai_outfit_selector_v2");
  const {judgePromptV2} = require("./openai_outfit_quality_judge_v2");
  for (const prompt of [selectorPromptV2(), judgePromptV2()]) {
    assert.match(prompt, /dressy indoor occasion.*simple closed sneaker.*casual winter boot/u);
    assert.match(prompt, /Do not invent a cold or wet journey/u);
    assert.match(prompt, /Neither shoe satisfies a strict dress code/u);
    assert.match(prompt, /Known snow, ice, a substantive outdoor segment/u);
  }
});
