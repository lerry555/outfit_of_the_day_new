"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {enrichIdentity} = require("../../wardrobe_ontology_v2");
const {createStylistSelectionPipelineV2} = require("./stylist_selection_pipeline_v2");

const marker = "PRIVATE-123456";
const inventory = ["t_shirt", "jeans", "sneakers", "trousers", "hiking_shoes"].map((type, i) =>
  ({...enrichIdentity(type), id: marker + i, name: marker, catalogEvidenceUrl: "https://fixture.invalid/" + marker + i}));
const look = (indices, reason = marker) => {
  const selectedItemIds = indices.map((i) => inventory[i]?.id || marker + "-unknown");
  return {selectedItemIds, selectionReasons: selectedItemIds.map((itemId) => ({itemId, reason})),
    compromises: [], missingWardrobeNeeds: []};
};
const first = look([0, 1, 2]);
const repaired = look([0, 3, 4]);
const retry = {verdict: "retry", problems: ["Príliš teplé. " + marker], retryGuidance: marker};
const pass = {verdict: "pass", problems: [], retryGuidance: null};
const event = "STYLIST_V2_SELECTION_RETRY";

async function simulate({picks = [first, repaired], judgments = [retry, pass], log} = {}) {
  const events = [], selections = [], reviews = [];
  const pipeline = createStylistSelectionPipelineV2({
    selector: {async select(context, options) {
      selections.push({context, options});
      const value = picks[selections.length - 1];
      if (value instanceof Error) throw value;
      return value;
    }},
    judge: {async judge(context, selection, options) {
      reviews.push({context, selection, options});
      const value = judgments[reviews.length - 1];
      if (value instanceof Error) throw value;
      return value;
    }},
    logger: {info(name, data) {
      if (name === event) {events.push(data); return log?.();}
    }},
  });
  const result = await pipeline.resolve({action: "generate_outfit", wardrobeItems: inventory,
    request: {latestUserInput: marker}, session: {context: {activity: {id: "festival"}, environment: "outdoor"}}})
    .catch((error) => ({error}));
  return {...result, events, selections, reviews};
}

function summary(run, source, reasonCategory, sameGarmentIds, outcome) {
  assert.equal(run.events.length, 1);
  const [data] = run.events;
  assert.deepEqual(Object.keys(data).sort(), ["changedReasonCount", "outcome", "proposalDelta", "reasonCategories", "reasonCategory", "reviewMs", "sameGarmentIds", "selectorMs", "source"]);
  const {selectorMs, reviewMs, reasonCategories, proposalDelta, changedReasonCount} = data;
  assert.deepEqual(data, {source, reasonCategory, reasonCategories, sameGarmentIds, proposalDelta, changedReasonCount, outcome, selectorMs, reviewMs});
  assert.ok(["item_changes","unknown","not_available","claims_changed","order_changed","reasons_only","unchanged"].includes(proposalDelta));
  if (changedReasonCount != null) assert.ok(Number.isInteger(changedReasonCount) && changedReasonCount >= 0 && changedReasonCount <= 12);
  assert.ok(reasonCategories.length > 0 && reasonCategories.length <= 7);
  if (reasonCategory === "mixed") assert.ok(reasonCategories.length > 1);
  else assert.deepEqual(reasonCategories, [reasonCategory]);
  const bounded = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 600000;
  assert.ok(bounded(selectorMs));
  if (["approved", "rejected", "review_error", "unknown_review"].includes(outcome)) assert.ok(bounded(reviewMs));
  else assert.equal(reviewMs, null);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE|https|sneaker|teplé|invalid\./i);
}

test("a full two-piece repair still gets the original candidates and a full independent recheck", async () => {
  const run = await simulate({judgments: [{...retry, repairRole: "feet"}, pass]});
  assert.deepEqual(run.selection, repaired);
  assert.equal(run.selections.length, 2);
  assert.equal(run.reviews.length, 2);
  assert.equal(run.selections[1].context, run.selections[0].context);
  assert.equal(run.selections[1].context.candidateItems.length, inventory.length);
  assert.deepEqual(run.selections[1].options, {attempt: 2, feedback: {
    source: "quality_judge", problems: retry.problems, guidance: retry.retryGuidance,
    previousProposal: {selectedItemIds: first.selectedItemIds, selectionReasons: first.selectionReasons,
      compromises: first.compromises}}});
  assert.deepEqual(run.reviews[1].options, {forceFull: true});
  assert.equal(run.reviews[1].context, run.selections[0].context);
  summary(run, "quality_judge", "weather_thermal", false, "approved");
});

test("same IDs compare as a set even when order, reasons or approval change", async () => {
  for (const [second, verdict, outcome] of [
    [first, pass, "identical"], [look([2, 0, 1]), pass, "approved"],
    [look([0, 1, 2], "Nový dôvod"), retry, "rejected"],
  ]) {
    const run = await simulate({picks: [first, second], judgments: [retry, verdict]});
    assert.equal(run.reviews.length, outcome === "identical" ? 1 : 2);
    assert.equal(!!run.selection.qualityReviewUnresolved, outcome !== "approved");
    summary(run, "quality_judge", "weather_thermal", true, outcome);
  }
});

test("normal pass emits no retry event and logging failure cannot change a repaired result", async () => {
  const normal = await simulate({judgments: [pass]});
  assert.deepEqual(normal.events, []);
  assert.equal(normal.selections.length, 1);
  assert.equal(normal.reviews.length, 1);
  for (const log of [() => {throw new Error(marker);}, async () => {throw new Error(marker); }]) {
    const run = await simulate({log});
    assert.deepEqual(run.selection, repaired);
    assert.equal(run.events.length, 1);
  }
});

test("decline, invalid ID, unavailable providers and rejected full recheck retain the production fallback", async () => {
  for (const [pick, review, outcome, same] of [
    [look([]), pass, "invalid", false], [look([0, 3, 99]), pass, "invalid", false],
    [new Error(marker), pass, "selector_error", null], [repaired, new Error(marker), "review_error", false],
    [repaired, retry, "rejected", false], [repaired, {verdict: marker}, "unknown_review", false],
  ]) {
    const run = await simulate({picks: [first, pick], judgments: [retry, review]});
    assert.deepEqual(run.selection, {...first, qualityReviewUnresolved: true,
      ...(outcome === "review_error" ? {qualityReviewUnavailable: true, qualityReviewRejected: true} : {})});
    assert.equal(run.selections.length, 2);
    assert.equal(run.reviews.length, pick === repaired ? 2 : 1);
    summary(run, "quality_judge", "weather_thermal", same, outcome);
  }
});

test("structural repairs retain exact validation and fail-closed behavior, including terminal errors", async () => {
  const unavailable = new Error(marker);
  for (const [bad, next, review, reason, outcome, same] of [
    [look([]), repaired, pass, "empty", "approved", false],
    [look([0, 1]), repaired, retry, "core_coverage", "rejected", false],
    [look([0, 1, 99]), repaired, unavailable, "unknown_item", "review_error", false],
    [{...first, selectionReasons: []}, first, pass, "reason", "approved", true],
    [look([]), look([]), pass, "empty", "invalid", true],
    [look([]), unavailable, pass, "empty", "selector_error", null],
  ]) {
    const run = await simulate({picks: [bad, next], judgments: [review]});
    assert.equal(run.selections.length, 2);
    if (outcome === "invalid") assert.equal(run.error.code, "selector_validation_failed");
    else if (outcome === "selector_error") assert.equal(run.error, unavailable);
    else assert.deepEqual(run.selection.selectedItemIds, next.selectedItemIds);
    summary(run, "deterministic_contract", reason, same, outcome);
  }
});

test("bounded reason families never forward text, identifiers, URLs or unrecognized categories", async () => {
  for (const [text, reason] of [
    ["Neoverená priľnavosť.", "terrain_safety"], ["Unsafe terrain", "terrain_safety"],
    ["Na mokrej tráve.", "terrain_safety"], ["Po daždi na mokrej tráve.", "mixed"], ["weather_mismatch", "weather_thermal"],
    ["Wrong dress code", "occasion_formality"], ["Zlé vrstvenie.", "coverage_layering"],
    ["Paleta farieb", "visual"], ["Dôvod nesedí.", "reason"], ["Porušené obmedzenie.", "constraint"],
    ["Cold, rain and grip", "mixed"], ["https://fixture.invalid/" + marker.repeat(3000), "other"],
  ]) {
    const run = await simulate({judgments: [{...retry, problems: [text]}, pass]});
    summary(run, "quality_judge", reason, false, "approved");
  }
});

test("only retry stages are timed and unknown signals never become new labels", async (t) => {
  const {observeRetryV2} = require("./stylist_retry_observation_v2");
  let time = 1000;
  t.mock.method(Date, "now", () => time);
  const events = [];
  const logger = {info(name, data) {events.push(data);}};
  const observe = observeRetryV2(logger, first, {source: "quality_judge", problems: [marker], guidance: "Cold"});
  time += 125;
  observe.selected(repaired);
  time += 72;
  observe.reviewed(pass);
  assert.deepEqual(events[0], {source: "quality_judge", reasonCategory: "weather_thermal", reasonCategories: ["weather_thermal"],
    sameGarmentIds: false, proposalDelta: "item_changes", changedReasonCount: null, outcome: "approved", selectorMs: 125, reviewMs: 72});
  const clipped = observeRetryV2(logger, first, {source: "quality_judge", problems: [marker]});
  time -= 200;
  clipped.selected(first);
  time += 800000;
  clipped.reviewed({verdict: marker});
  assert.deepEqual(events[1], {source: "quality_judge", reasonCategory: "other", reasonCategories: ["other"],
    sameGarmentIds: true, proposalDelta: "unchanged", changedReasonCount: 0, outcome: "unknown_review", selectorMs: 0, reviewMs: 600000});
});


test("mixed review reasons retain only the individual fixed categories", async () => {
  const run = await simulate({judgments: [{...retry, problems: ["Wrong color, unsuitable for cold weather and dress code."]}, pass]});
  assert.deepEqual(run.events[0].reasonCategories, ["weather_thermal", "occasion_formality", "visual"]);
  assert.equal(run.events[0].reasonCategory, "mixed");
  assert.doesNotMatch(JSON.stringify(run.events[0]), /Wrong color|unsuitable/);
});


test("same-IDs retry delta differentiates reason changes, reordered items and claims without leaking text",async()=>{
 for(const [next,delta,count] of [
   [look([0,1,2],"different private reason"),"reasons_only",3],
   [look([2,0,1]),"order_changed",0],
   [{...first,compromises:["private compromise"]},"claims_changed",0],
   [{...first,missingWardrobeNeeds:["private missing item"]},"claims_changed",0],
   [first,"unchanged",0],
   [repaired,"item_changes",null],
 ]){
   const run=await simulate({picks:[first,next],judgments:[retry,pass]});
   assert.equal(run.events[0].proposalDelta,delta);
   assert.equal(run.events[0].changedReasonCount,count);
   assert.doesNotMatch(JSON.stringify(run.events[0]),/private|fixture|PRIVATE|https|different/i);
 }
});
