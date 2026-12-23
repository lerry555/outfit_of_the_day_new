"use strict";

// Offline, from the repository root. Use the same Gen1 registration, replay,
// full model adapters and immutable owner ledger as the other Stylist QA tests.
const test = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {sample, simulate} = require("./stylist_compact_ab.cjs");
const {offlineDatabase} = require("./stylist_chat_benchmark.cjs");
const {createOpenAiOutfitSelectorV2} = require("../functions/stylist/v2/openai_outfit_selector_v2");
const {createOpenAiSimpleAgentExecutorV1} = require("../functions/stylist/simple_stylist_agent_v1");
const {createStylistModelRecoveryV2} = require("../functions/stylist/v2/stylist_model_deadline_v2");
const now = Date.parse("2026-09-10T09:30:00Z");
const token = {sub: "demo", firebase: {sign_in_provider: "google.com"}};
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const sha = text => createHash("sha256").update(text).digest("hex");
const payload = (name, n) => ({...sample(name), chatId: "chat" + n, v2SessionId: "chat" + n,
  turnId: "turn" + n, notifyJobId: "turn" + n});
const grant = (name, extra = {}) => JSON.stringify({uid: "demo", runId: "e".repeat(32), layout: "prefix_30m_v3_control",
  startsAtMs: now - 1000, expiresAtMs: now + 550000, messageSha256: sha(sample(name).message), ...extra});

function fixture() {
  let db, handle;
  return async (name, data, overrides = {}) => {
    const bodies = [], slots = [], usage = [], fingerprints = [], inputDigests = [], prefixDigests = [];
    const result = await simulate(name, data, {
      newDirectPlannerEnabled: true, expectedPlannerModel: "gpt-6.1-terra",
      token, selectorPrefixQaGrant: grant(name), ...overrides,
      offlineDatabase(io, rows) {
        handle = io;
        db ??= offlineDatabase(op => handle(op), rows);
        return db;
      },
      onRequest(body) {bodies.push(body);},
      onEvent(key, value) {
        if (key === "STYLIST_V2_SELECTOR_PREFIX_QA") slots.push(value.slot);
        if (key === "STYLIST_V2_SELECTOR_LATENCY" && value.qaSlot) {fingerprints.push(value.qaCandidateFingerprint); inputDigests.push(value.qaInputDigest); prefixDigests.push(value.qaPrefixDigest);}
        if (key === "AI_USAGE_V1" && value.feature === "stylist_v2_selector") usage.push(value);
      },
      syntheticUsage: {input_tokens: 10000, output_tokens: 2000,
        input_tokens_details: {cached_tokens: 6000, cache_write_tokens: 3000}},
    });
    return {result, bodies, slots, usage, fingerprints, inputDigests, prefixDigests};
  };
}

// Reverse the split, then compare the entire serialized HTTP request body.
// Do not normalize ordering, images, labels, instructions, content, schema or IDs.
function restore(body) {
  const original = structuredClone(body);
  assert.deepEqual(original.prompt_cache_options, {mode: "explicit", ttl: "30m"});
  delete original.prompt_cache_options;
  const parts = original.input[1].content;
  const {qualityFeedback, ...turn} = JSON.parse(parts.pop().text);
  const candidates = JSON.parse(parts[0].text);
  assert.deepEqual(Object.keys(candidates), ["candidateItems"]);
  assert.equal(candidates.candidateItems.length, 48);
  assert.equal(Object.hasOwn(turn, "candidateItems"), false);
  assert.equal(parts.at(-1).type, "input_image");
  assert.equal(parts.filter(p => p.type === "input_image").length, 24);
  assert.deepEqual(parts.at(-1).prompt_cache_breakpoint, {mode: "explicit"});
  delete parts.at(-1).prompt_cache_breakpoint;
  parts[0].text = JSON.stringify({...turn, ...candidates, qualityFeedback});
  return original;
}

const prefix = body => [body.input[0], {role: body.input[1].role, content: body.input[1].content.slice(0, -1)}];
for (const name of ["city", "matched", "repair", "unknown-id", "forecast-outage"]) {
  test("lossless initial selector and byte-identical downstream requests: " + name, async t => {
    t.mock.timers.enable({apis: ["Date"], now: Date.UTC(2026, 11, 22)});
    const data = payload(name, 1);
    const run = fixture();
    const control = await run(name, payload(name, 0));
    assert.deepEqual(control.slots, ["C"]);
    const normal = await fixture()(name, data, {selectorPrefixQaGrant: null});
    const trial = await run(name, data);
    assert.equal(control.inputDigests[0], trial.inputDigests[0]);
    assert.deepEqual(restore(trial.bodies[1]), control.bodies[1]);
    assert.deepEqual(trial.slots, ["A"]);
    const first = trial.bodies[1];
    assert.equal(first.model, "gpt-5.6-terra");
    const restored = trial.bodies.with(1, restore(first));
    assert.equal(sha(JSON.stringify(restored)), sha(JSON.stringify(normal.bodies)));
    assert.deepEqual(trial.result.response, normal.result.response);
    assert.deepEqual(trial.result.weather, normal.result.weather);
    assert.equal(trial.usage[0].selectorCacheLayout, "prefix_30m");
    assert.equal(trial.usage[0].estimatedCostUsd, 0.0347);
    assert.equal(normal.usage[0].estimatedCostUsd, null);
    assert.equal(normal.usage[0].estimatedCostUsdMax, 0.0422);
    assert.ok(trial.usage.slice(1).every(row => !row.selectorCacheLayout));
    console.log("PREFIX_METRICS", JSON.stringify({name, originalBytes: bytes(normal.bodies[1]),
      trialBytes: bytes(first), prefixInputBytes: bytes(prefix(first)), inputBytes: bytes(first.input),
      suffixBytes: bytes(first.input[1].content.at(-1)), calls: restored.length,
      images: restored.map(r => r.input.flatMap(m => m.content).filter(p => p.type === "input_image").length)}));
  });
}

test("control followed by two identical server inputs only, no model switch or fourth attempt", async () => {
  const call = fixture(), one = payload("city", 1), two = payload("city", 2);
  const control = await call("city", payload("city", 0));
  assert.deepEqual(control.slots, ["C"]);
  assert.equal(control.bodies[1].prompt_cache_options, undefined);
  const a = await call("city", one);
  const changed = await call("city", {...payload("city", 4), userStylePreferences: {favoriteColors: ["navy"]},
    selectorInputDigest: "a".repeat(64)});
  assert.deepEqual(changed.slots, []);
  assert.equal(changed.bodies[1].prompt_cache_options, undefined);
  const b = await call("city", two);
  const c = await call("city", payload("city", 3));
  assert.deepEqual([...a.slots, ...b.slots, ...c.slots], ["A", "B"]);
  assert.ok([a, b, c].every(({bodies}) => bodies[1].model === "gpt-5.6-terra"));
  assert.equal(c.bodies[1].prompt_cache_options, undefined);
  assert.equal(a.fingerprints.length, 1);
  assert.deepEqual(a.fingerprints, b.fingerprints);
  assert.deepEqual(control.inputDigests, a.inputDigests);
  assert.deepEqual(a.inputDigests, b.inputDigests);
  assert.deepEqual(prefix(a.bodies[1]), prefix(b.bodies[1]));
  assert.equal(JSON.stringify(a.bodies[1]), JSON.stringify(b.bodies[1]));
});

test("same ranked visuals remain identical with an explicit town, local weather or forecast outage", async () => {
  const inputs = [];
  for (const name of ["city", "matched", "forecast-outage"]) {
    const run = fixture();
    await run(name, payload(name, 0));
    inputs.push((await run(name, payload(name, 1))).bodies[1]);
  }
  assert.equal(new Set(inputs.map(body => sha(JSON.stringify(prefix(body))))).size, 1);
  assert.equal(new Set(inputs.map(body => sha(body.input[1].content.at(-1).text))).size, 3);
});

test("wrong owner, bad or expired grant, mixed pilots, earlier session and client settings cannot activate prefix", async () => {
  const call = fixture();
  const injected = {selectorPrefixQaGrant: grant("city"), selectorPrefixCache: true,
    env: {STYLIST_V2_SELECTOR_PREFIX_QA_GRANT: grant("city")}, prompt_cache_options: {mode: "explicit"}};
  for (const [i, config] of [{selectorPrefixQaGrant: undefined}, {selectorPrefixQaGrant: "true"},
    {selectorPrefixQaGrant: grant("city", {uid: "other"})}, {token: {...token, sub: "other"}},
    {token: {...token, firebase: {sign_in_provider: "anonymous"}}},
    {selectorPrefixQaGrant: grant("city", {layout: undefined})},
    {selectorPrefixQaGrant: grant("matched")}, {selectorPrefixQaGrant: grant("city", {expiresAtMs: now - 1, startsAtMs: now - 400000})},
    {selectorQaGrant: grant("city")}, {plannerQaGrant: "invalid", expectedPlannerModel: "gpt-5.6-terra"}].entries()) {
    const result = await call("city", {...payload("city", i), ...injected}, config);
    assert.deepEqual(result.slots, []);
    assert.equal(result.bodies[1].prompt_cache_options, undefined);
    assert.equal(result.bodies[1].model, "gpt-5.6-terra");
  }
  const saved = await call("city", {...payload("city", 9), chatId: "chat0", v2SessionId: "chat0"},
    {reuseForecast: true});
  assert.deepEqual(saved.slots, []);
  assert.equal(saved.bodies[1].prompt_cache_options, undefined);
});

function fullContext() {
  return {selection: {action: "generate_outfit",
    intentSummary: "Outfit", requestedConstraints: ["dark"], context: {weather: {willRain: true}},
    candidateItems: Array.from({length: 48}, (_, i) => ({id: "i" + i, warmth: 3}))},
    visualEvidence: Array.from({length: 24}, (_, i) => ({id: "i" + i, imageUrl: "https://demo.invalid/" + i}))};
}

for (const failure of ["503", "deadline", "cache400"]) {
  test("only the first physical attempt can use the trial layout on " + failure, async () => {
    const feature = "stylist_v2_selector";
    async function run(slot) {
      const bodies = [], receipts = [];
      const execute = createOpenAiSimpleAgentExecutorV1({
        feature, resolveOpenAISecret: () => "offline", logger: {}, sleepImpl: async () => {},
        recordUsage: async row => receipts.push(row),
        fetchImpl: async (_, {body, signal}) => {
          bodies.push(JSON.parse(body));
          if (bodies.length === 1 && failure === "deadline") {
            return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), {once: true}));
          }
          const ok = bodies.length > 1 || (failure === "cache400" && !slot);
          return {ok, status: ok ? 200 : failure === "cache400" ? 400 : 503,
            json: async () => ok ? {output_text: "{}"} : failure === "cache400" ?
              {error: {type: "invalid_request_error", code: "unsupported_parameter", param: "input[1].content[24].prompt_cache_breakpoint"}} : {}};
        },
      });
      const options = {feature, logger: {}, turnStartedAt: Date.now(), firstSelectorBudgetMs: 40};
      const executeStructured = createStylistModelRecoveryV2(options)(execute, options);
      await createOpenAiOutfitSelectorV2({env: {}, logger: {}, takeSelectorQa: () => slot, executeStructured})
        .select(fullContext());
      assert.equal(bodies.length, failure === "cache400" && !slot ? 1 : 2);
      assert.equal(receipts.length, bodies.length);
      assert.equal(receipts.filter(row => row.selectorCacheLayout === "prefix_30m").length, slot ? 1 : 0);
      return bodies;
    }
    const control = await run(null);
    const trial = await run("prefix_B");
    assert.deepEqual(restore(trial[0]), control[0]);
    assert.equal(JSON.stringify(trial[1]), JSON.stringify(control[failure === "cache400" ? 0 : 1]));
  });
}

test("changes to candidate metadata, ranking, image URL, pair order invalidate the prefix; partial samples stay standard", async () => {
  const ctx = fullContext();
  const request = async (adjust, opts = {}, env = {}) => {
    const x = structuredClone(ctx);
    adjust(x);
    let body;
    const selector = createOpenAiOutfitSelectorV2({env, logger: {}, takeSelectorQa: async () => "prefix_A",
      executeStructured: async spec => {
        const trial = spec.takeSelectorPrefix?.();
        body = {...spec, input: trial || spec.input};
        return {};
      }});
    await selector.select(x, opts);
    return body;
  };
  const unchanged = await request(() => {});
  for (const alter of [x => x.selection.candidateItems[0].warmth++, x => x.selection.candidateItems.reverse(),
    x => x.visualEvidence[0].imageUrl += "?v=2", x => x.visualEvidence.reverse()]) {
    assert.notDeepEqual(prefix(unchanged), prefix(await request(alter)));
  }
  const changed = await request(x => {
    x.selection.context.weather.willRain = false;
    x.selection.intentSummary = "New intent";
    x.selection.requestedConstraints = ["light"];
  });
  assert.deepEqual(prefix(unchanged), prefix(changed));
  assert.notDeepEqual(unchanged.input[1].content.at(-1), changed.input[1].content.at(-1));
  for (const spec of [await request(x => x.visualEvidence = []),
    await request(x => x.visualEvidence.pop()), await request(x => x.selection.candidateItems.pop()),
    await request(x => x.selection.action = "edit_outfit"),
    await request(() => {}, {attempt: 2, feedback: {source: "quality_judge"}}),
    await request(() => {}, {}, {STYLIST_V2_COMPACT_INITIAL_SELECTOR: "true"})]) {
    assert.equal(spec.takeSelectorPrefix, undefined);
    assert.ok(!JSON.stringify(spec.input).includes("prompt_cache_breakpoint"));
  }
});

test("other HTTP 400 and permanent quota never retry the prefix experiment", async () => {
  for (const [status,error] of [[400,{type:"invalid_request_error",param:"input[1].content[0].text"}],
    [429,{type:"insufficient_quota",code:"credit_balance_exhausted"}]]) {
    const bodies=[];
    const executeStructured=createOpenAiSimpleAgentExecutorV1({feature:"stylist_v2_selector",logger:{},
      resolveOpenAISecret:()=>"offline",fetchImpl:async (_,req)=>{bodies.push(JSON.parse(req.body));
        return {ok:false,status,json:async()=>({error})};}});
    const selector=createOpenAiOutfitSelectorV2({env:{},logger:{},takeSelectorQa:()=>"prefix_A",executeStructured});
    await assert.rejects(selector.select(fullContext()),{code:"simple_agent_provider_failed"});
    assert.equal(bodies.length,1);
    assert.equal(bodies[0].prompt_cache_options.mode,"explicit");
  }
});


test("cross-intent warm slot needs a different approved suffix and an identical full prefix", async () => {
  const run=fixture(), config={selectorPrefixQaGrant:grant("city",{layout:"prefix_30m_v4_cross",secondMessageSha256:sha(sample("matched").message)})};
  const early=await run("matched",payload("matched",0),config);
  assert.deepEqual(early.slots,[]);
  const c=await run("city",payload("city",1),config);
  assert.deepEqual(c.slots,["C"]);
  const beforeA=await run("matched",payload("matched",2),config);
  assert.deepEqual(beforeA.slots,[]);
  const changed=await run("city",{...payload("city",3),userStylePreferences:{favoriteColors:["navy"]}},config);
  assert.deepEqual(changed.slots,[]);
  const a=await run("city",payload("city",4),config);
  assert.deepEqual(a.slots,["A"]);
  const wrong=await run("city",payload("city",5),config);
  assert.deepEqual(wrong.slots,[]);
  const b=await run("matched",payload("matched",6),config);
  assert.deepEqual(b.slots,["B"]);
  assert.deepEqual(c.inputDigests,a.inputDigests);
  assert.notDeepEqual(a.inputDigests,b.inputDigests);
  assert.deepEqual(c.prefixDigests,a.prefixDigests);
  assert.deepEqual(a.prefixDigests,b.prefixDigests);
  assert.deepEqual(prefix(a.bodies[1]),prefix(b.bodies[1]));
  assert.notDeepEqual(a.bodies[1].input[1].content.at(-1),b.bodies[1].input[1].content.at(-1));
  const denied=await run("matched",payload("matched",7),config);
  assert.deepEqual(denied.slots,[]);
});
