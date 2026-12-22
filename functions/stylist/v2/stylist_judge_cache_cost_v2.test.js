"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createOpenAiSimpleAgentExecutorV1} = require("../simple_stylist_agent_v1");
const {createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");

const pass = {verdict: "pass", problems: [], retryGuidance: null};
const candidateItems = [
  {id: "top", canonicalType: "t_shirt", bodySlots: ["upper_body"],
    catalogEvidenceUrl: "https://example.test/catalog/top.png"},
  {id: "shoe", canonicalType: "sneaker", bodySlots: ["feet"],
    catalogEvidenceUrl: "https://example.test/catalog/shoe.png"},
];
const context = {candidateItems, selection: {candidateItems, action: "generate_outfit",
  context: {weather: {temperature: 2}, groundingRequirements: {weatherRequired: true}},
  requestedConstraints: [{type: "dress_code", value: "formal"}]},
visualEvidence: candidateItems.map(({id, catalogEvidenceUrl}) => ({id, imageUrl: catalogEvidenceUrl}))};
const selection = {selectedItemIds: ["top", "shoe"], selectionReasons: [
  {itemId: "top", reason: "Test shirt"}, {itemId: "shoe", reason: "Test shoes"},
]};

function executor(feature, captures, result = pass) {
  return createOpenAiSimpleAgentExecutorV1({feature, logger: {}, resolveOpenAISecret: () => "fake",
    fetchImpl: async (url, request) => {
      captures.push(JSON.parse(request.body));
      return {ok: true, status: 200, json: async () => ({output_text: JSON.stringify(result)})};
    }});
}

test("judge cache opt-out alters only cache policy; all pictures, hard constraints and model are identical", async () => {
  const calls = [];
  for (const enabled of [false, true]) {
    const judge = createOpenAiOutfitQualityJudgeV2({
      executeStructured: executor("stylist_v2_quality_judge", calls), logger: {},
      env: enabled ? {} : {STYLIST_V2_JUDGE_DISABLE_PROMPT_CACHE: "false"},
    });
    assert.deepEqual(await judge.judge(context, selection, {forceFull: true}), pass);
  }
  assert.equal(calls.length, 2);
  const {prompt_cache_options, ...candidate} = calls[1];
  assert.deepEqual(prompt_cache_options, {mode: "explicit"});
  assert.deepEqual(candidate, calls[0]);
  assert.ok(calls[0].input[1].content.some(({type}) => type === "input_image"));
  assert.equal(JSON.stringify(candidate.input).includes("prompt_cache_breakpoint"), false);
});

test("non-judge stage never disables cache, even if passed the switch", async () => {
  const calls = [];
  const execute = executor("stylist_v2_selector", calls);
  await execute({model: "gpt-5.6-terra", schema: {}, input: [], disableJudgePromptCache: true});
  assert.equal(Object.hasOwn(calls[0], "prompt_cache_options"), false);
});

test("judge still rejects incomplete decisions with caching switched off", async () => {
  const calls = [];
  const judge = createOpenAiOutfitQualityJudgeV2({
    executeStructured: executor("stylist_v2_quality_judge", calls, {verdict: "pass"}), logger: {},
    env: {STYLIST_V2_JUDGE_DISABLE_PROMPT_CACHE: "true"},
  });
  await assert.rejects(judge.judge(context, selection, {forceFull: true}),
    {code: "stylist_quality_review_invalid"});
  assert.deepEqual(calls[0].prompt_cache_options, {mode: "explicit"});
});


test("full weather-grounded review can finish beyond the former 700-token cap", async () => {
  const calls = [];
  const executeStructured = createOpenAiSimpleAgentExecutorV1({feature: "stylist_v2_quality_judge", logger: {},
    resolveOpenAISecret: () => "fake", fetchImpl: async (_, request) => {
      const body = JSON.parse(request.body); calls.push(body);
      const completed = body.max_output_tokens >= 1000;
      return {ok: true, status: 200, json: async () => completed ?
        {status: "completed", output_text: JSON.stringify(pass)} :
        {status: "incomplete", incomplete_details: {reason: "max_output_tokens"}, output_text: JSON.stringify(pass)}};
    }});
  const judge = createOpenAiOutfitQualityJudgeV2({executeStructured, logger: {}, env: {}});
  assert.deepEqual(await judge.judge(context, selection, {forceFull: true}), pass);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].max_output_tokens, 1200);
  assert.equal(calls[0].reasoning.effort, "medium");
  assert.ok(calls[0].input[1].content.some(({type}) => type === "input_image"));
});

test("a truncated full review remains unavailable even if partial verdict looks valid", async () => {
  const executeStructured = createOpenAiSimpleAgentExecutorV1({feature: "stylist_v2_quality_judge", logger: {},
    resolveOpenAISecret: () => "fake", fetchImpl: async () => ({ok: true, status: 200, json: async () => ({
      status: "incomplete", incomplete_details: {reason: "max_output_tokens"}, output_text: JSON.stringify(pass)})})});
  const judge = createOpenAiOutfitQualityJudgeV2({executeStructured, logger: {}, env: {}});
  await assert.rejects(judge.judge(context, selection, {forceFull: true}), {code: "stylist_quality_review_invalid"});
});


test("only a full review truncated by the provider may use the existing single recovery slot", async () => {
  const {createStylistModelRecoveryV2} = require("./stylist_model_deadline_v2");
  const feature = "stylist_v2_quality_judge";
  for (const [retryReason, expectedCalls] of [["max_output_tokens", 2], ["content_filter", 1]]) {
    const calls = [];
    const execute = createOpenAiSimpleAgentExecutorV1({feature, logger: {}, resolveOpenAISecret: () => "fake",
      fetchImpl: async (_, request) => {
        const body = JSON.parse(request.body); calls.push(body);
        return {ok: true, status: 200, json: async () => body.max_output_tokens >= 1800 ?
          {status: "completed", output_text: JSON.stringify(pass)} : {status: "incomplete",
            incomplete_details: {reason: retryReason}, output_text: JSON.stringify(pass)}};
      }});
    const now = Date.now();
    const recovery = createStylistModelRecoveryV2({turnStartedAt: now, logger: {}});
    const judge = createOpenAiOutfitQualityJudgeV2({executeStructured: recovery(execute, {feature, turnStartedAt: now, logger: {}}), logger: {}, env: {}});
    if (expectedCalls === 2) {
      assert.deepEqual(await judge.judge(context, selection, {forceFull: true}), pass);
      assert.equal(calls[0].max_output_tokens, 1200);
      assert.equal(calls[1].max_output_tokens, 1800);
      const {max_output_tokens: a, ...first} = calls[0];
      const {max_output_tokens: b, ...second} = calls[1];
      assert.deepEqual(first, second);
    } else await assert.rejects(judge.judge(context, selection, {forceFull: true}), {code: "stylist_quality_review_invalid"});
    assert.equal(calls.length, expectedCalls);
  }
});
