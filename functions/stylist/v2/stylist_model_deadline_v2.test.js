"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createOpenAiSimpleAgentExecutorV1} = require("../simple_stylist_agent_v1");
const {createGroundedStylistChatV2Handler} = require("./stylist_production_grounding_guard_v2");
const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {enrichIdentity} = require("../../wardrobe_ontology_v2");
const {guardedStylistModelFetchV2, withStylistModelDeadlineV2,
  STYLIST_MODEL_DEADLINE_CODE_V2: DEADLINE} = require("./stylist_model_deadline_v2");

const stage = "stylist_v2_selector";
const off = {info() {}, warn() {}};
const forever = () => new Promise(() => {});
const input = {model: "test-model", reasoningEffort: "medium", input: [], schema: {type: "object"}};
function defer() {
  let resolve;
  const promise = new Promise((done) => {resolve = done;});
  return {promise, resolve};
}

test("a hung model aborts its signal even if the operation ignores it; provider errors otherwise survive", async () => {
  let observed;
  const execute = withStylistModelDeadlineV2((_, options) => {
    observed = options.signal;
    return forever();
  }, {feature: stage, logger: off, turnStartedAt: Date.now(), stageBudgetsMs: {[stage]: 25}});
  await assert.rejects(execute(input), {code: DEADLINE});
  assert.equal(observed.aborted, true);
  assert.equal(observed.reason.code, DEADLINE);

  const error = Object.assign(new Error("quota"), {code: "simple_agent_provider_failed", providerStatus: 429});
  const normal = withStylistModelDeadlineV2(async () => {throw error;},
    {feature: stage, logger: off, turnStartedAt: Date.now()});
  await assert.rejects(normal(input), (thrown) => thrown === error);
});

test("whole-turn exhaustion avoids starting a later stage, and original caller cancellation is preserved", async () => {
  let calls = 0;
  let current = 1_000;
  const events = [];
  const execute = withStylistModelDeadlineV2(async () => ++calls,
    {feature: stage, logger: {warn(_, event) {events.push(event);}}, turnStartedAt: 1_000,
      turnBudgetMs: 200, stageBudgetsMs: {[stage]: 170}, now: () => current});
  assert.equal(await execute(input), 1);
  current += 211;
  await assert.rejects(execute(input), {code: DEADLINE});
  assert.deepEqual(events, [{feature: stage, limit: "turn", budgetMs: 0}]);
  const caller = new AbortController();
  const reason = new Error("caller_cancelled");
  caller.abort(reason);
  await assert.rejects(execute(input, {signal: caller.signal}), (error) => error === reason);
  assert.equal(calls, 1);
});

test("a deadline during existing provider backoff never dispatches a second provider call", async () => {
  let calls = 0;
  const receipts = [];
  const sleeping = defer();
  const resume = defer();
  const execute = createOpenAiSimpleAgentExecutorV1({
    feature: stage,
    recordUsage: async entry => receipts.push(entry),
    fetchImpl: guardedStylistModelFetchV2(async () => {
      calls++;
      return {ok: false, status: 503, json: async () => ({})};
    }),
    sleepImpl: () => {
      sleeping.resolve();
      return resume.promise;
    },
    resolveOpenAISecret: () => "fake",
    logger: off,
  });
  const timed = withStylistModelDeadlineV2(execute,
    {feature: stage, logger: off, turnStartedAt: Date.now(), stageBudgetsMs: {[stage]: 45}});
  const rejected = assert.rejects(timed(input), {code: DEADLINE});
  await sleeping.promise;
  await rejected;
  resume.resolve();
  await new Promise(setImmediate);
  assert.equal(calls, 1);
  assert.equal(receipts.length, 1, "no phantom receipt after the signal was cancelled");
});

test("provider deadline logs only its blocked phase and safe metadata", async () => {
  for (const phase of ["response_headers", "response_body", "usage_record", "retry_backoff", null]) {
    const rows = [];
    const caller = new AbortController();
    const reason = Object.assign(new Error("not logged"), {code: DEADLINE, deadlineLimit: "compromise_ready"});
    let sent;
    const abort = () => { caller.abort(reason); return forever(); };
    const executor = createOpenAiSimpleAgentExecutorV1({
      feature: stage,
      logger: {warn(name, payload) {if (name === "STYLIST_V2_PROVIDER_DEADLINE_PHASE") rows.push(payload);}},
      resolveOpenAISecret: () => "not logged",
      fetchImpl: async (_, options) => {
        sent = options.headers["X-Client-Request-Id"];
        return phase === "response_headers" ? abort() : {
          ok: phase !== "retry_backoff", status: phase === "retry_backoff" ? 503 : 200,
          headers: {get: () => "not logged"},
          json: async () => phase === "response_body" ? abort() : {output_text: "{}"},
        };
      },
      recordUsage: async () => phase === "usage_record" ? abort() : undefined,
      sleepImpl: abort,
    });
    const result = executor(input, {signal: caller.signal});
    if (phase === null) {
      await result;
      caller.abort(reason);
      assert.deepEqual(rows, []);
    } else {
      await new Promise(setImmediate);
      assert.equal(rows.length, 1);
      const {elapsedMs, phaseElapsedMs, headersMs, ...fields} = rows[0];
      assert.match(sent, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
      assert.ok(phase === "response_headers" ? headersMs === null : Number.isInteger(headersMs));
      assert.deepEqual(fields, {feature: stage, phase, eventId: sent, limit: "compromise_ready",
        providerProcessingMs: null, providerAttempt: 1, modelAttempt: 1,
        providerStatus: phase === "response_headers" ? null : phase === "retry_backoff" ? 503 : 200});
      assert.ok(elapsedMs >= phaseElapsedMs && phaseElapsedMs >= 0);
    }
  }
});

test("each physical V2 attempt has its own receipt UUID, no payload or header content in timing", async (t) => {
  t.mock.timers.enable({apis: ["Date"], now: Date.UTC(2026, 11, 22)});
  const sent = [], rows = [];
  const execute = createOpenAiSimpleAgentExecutorV1({
    logger: off, feature: stage, resolveOpenAISecret: () => "private", sleepImpl: async () => {},
    recordUsage: async entry => rows.push(entry),
    fetchImpl: async (_, options) => {
      sent.push(options.headers["X-Client-Request-Id"]);
      t.mock.timers.tick(40);
      const ok = sent.length === 2;
      return {ok, status: ok ? 200 : 503, headers: {get: key =>
        key === "openai-processing-ms" ? (ok ? "31" : "private") : null},
      json: async () => ({output_text: "{}"})};
    },
  });
  await execute({...input, input: [{role: "user", content: "private"}]});
  assert.equal(new Set(sent).size, 2);
  assert.deepEqual(rows.map(r => r.eventId), sent);
  assert.deepEqual(rows.map(r => [r.providerAttempt, r.headersMs, r.providerProcessingMs]), [[1, 40, null], [2, 40, 31]]);
  assert.ok(!JSON.stringify(rows).includes("private"));
});

const wardrobe = ["dress_shirt", "trousers", "sneakers", "jeans"].map((type, i) => ({
  ...enrichIdentity(type), id: "piece" + i, name: "Clothing " + i,
}));
const chosen = [wardrobe[0].id, wardrobe[1].id, wardrobe[2].id];
const selection = (ids = chosen) => ({
  selectedItemIds: ids, selectionReasons: ids.map((itemId) => ({itemId, reason: "Dopĺňa kombináciu."})),
  compromises: [], missingWardrobeNeeds: [],
});

function fixture({hang, message, retry = false, recover = false, quota = false, heavy = false, beforeHeaders = null,
  record = async () => {}, planner = null, newTerraEnabled = false, providerStatusFor = null, newDirectPlannerEnabled = false, explicitEventQuestionFastPathEnabled = false, plannerQaGrant = null, selectorQaGrant = null, judgeQaGrant = null, stableSelection = false, writeJob = async () => {}} = {}) {
  const calls = [], events = [], requests = [], signals = [], clientIds = [];
  const reply = (value) => ({ok: true, status: 200, json: async () =>
    ({status: "completed", output_text: JSON.stringify(value)})});
  const sessionRepository = createMemoryStylistSessionRepositoryV2();
  const slotData = new Map();
  const slotDb = {collection: (collection) => ({doc: (doc) => ({collection: () => ({doc: (slot) => ({
    key: `${collection}/${doc}/${slot}`, async create(value) {
      if (slotData.has(this.key)) throw new Error("occupied");
      slotData.set(this.key, value);
    }, set: async () => {},
  })}), create: record})}), async getAll(...refs) {return refs.map(ref => ({exists: slotData.has(ref.key), data: () => slotData.get(ref.key)}));}};
  const handler = createGroundedStylistChatV2Handler({
    sessionRepository, newTerraEnabled, newDirectPlannerEnabled, explicitEventQuestionFastPathEnabled, plannerQaGrant, selectorQaGrant, judgeQaGrant, db: selectorQaGrant || judgeQaGrant ? slotDb : {collection: () => ({doc: () => ({collection: () => ({doc: () => ({
      create: writeJob, set: async () => {},
    })}), create: record})})},
    logger: {info(name, value) {events.push({name, value});}, warn(name, value) {events.push({name, value});}},
    locationResolver: {resolve: planner ? async () => ({
      label: "Martin, Slovakia", providerId: "martin-sk", lat: 49.06, lng: 18.92, granularity: "locality",
      countryCode: "SK", timezone: "Europe/Bratislava",
    }) : assert.fail},
    weatherTool: {getForecast: planner ? async ({date, location, timeWindow}) => ({
      locationProviderId: location.providerId, dateKey: date.dateKey, timeWindowKey: timeWindow.key,
      clockRangeKey: timeWindow.startMinute == null ? null : timeWindow.startMinute + ":" + timeWindow.endMinute,
      source: "open-meteo", fetchedAt: new Date().toISOString(), snapshot: {representativeTempC: 18, willRain: false},
    }) : assert.fail},
    resolveOpenAISecret: () => "offline",
    wardrobeToolFactory: () => ({retrieve: async () => wardrobe,
      materialize: async (ids) => ids.map((id) => wardrobe.find((item) => item.id === id))}),
    modelDeadlineOptions: beforeHeaders ? {} : {turnBudgetMs: 100_000, maxRecoveryMs: recover ? 40 : 0,
      minRecoveryMs: 15, stageBudgetsMs: {
      stylist_v2_selector: 25, stylist_v2_quality_judge: 25, stylist_v2_language: 25,
    }},
    async fetchImpl(url, options) {
      assert.equal(new URL(url).hostname, "api.openai.com");
      const name = JSON.parse(options.body).text.format.name;
      calls.push(name);
      clientIds.push(options.headers["X-Client-Request-Id"]);
      requests.push(options.body);
      signals.push(options.signal);
      if (quota) return {ok: false, status: 429, json: async () => ({error: {
        code: "credit_balance_exhausted", type: "insufficient_quota",
      }})};
      const nth = calls.filter((entry) => entry === name).length;
      const status = providerStatusFor?.(JSON.parse(options.body), nth);
      if (status) return {ok:false,status,json:async()=>({error:{code:status===404?"model_not_found":status===429?"credit_balance_exhausted":"server_error",type:status===429?"insufficient_quota":"server_error"}})};
      if (beforeHeaders) await beforeHeaders(name, nth, options.signal);
      if (hang(name, nth)) {
        // Model stall after headers. Neither a result nor an approval exists.
        return {ok: true, status: 200, json: forever};
      }
      if (planner && name === "stylist_v2_one_brain_tools") return reply(planner);
      if (/outfit_selection/.test(name)) {
        if (heavy && nth === 1 && JSON.parse(options.body).max_output_tokens < 1250) {
          return {ok: true, status: 200, json: async () => ({status: "incomplete",
            incomplete_details: {reason: "max_output_tokens"}, usage: {output_tokens: 1000}})};
        }
        return reply(selection(!stableSelection && nth >= 2 ? [chosen[0], wardrobe[3].id, chosen[2]] : chosen));
      }
      if (/quality_judgment/.test(name)) return reply(retry && nth === 1 ?
        {verdict: "retry", problems: ["Pants are incorrect"], retryGuidance: "Choose different pants."} :
        {verdict: "pass", problems: [], retryGuidance: null});
      if (name === "stylist_v2_language") return reply({assistantText: "Toto je upravená kombinácia zo šatníka."});
      assert.fail("Unexpected model stage: " + name);
    },
  });
  return {calls, events, requests, signals, clientIds, sendQa: (id, uid="uid") => handler({message, chatId: "qa-" + id, v2SessionId: "qa-" + id, turnId: "turn-" + id, notifyJobId: "turn-" + id, history: [], currentOutfitItemIds: [], supportsIndependentDisplayItems: true}, {auth: {uid, token: {sub: uid, firebase: {sign_in_provider: "google.com"}}}}),
    send: (options = {}) => handler({message: message || "Co si mam obliect na formalny pohovor v banke na manazersku poziciu?",
      chatId: "deadline-chat", turnId: "turn", supportsIndependentDisplayItems: true, ...options}, {auth: {uid: "uid"}}),
    read: () => sessionRepository.get({uid: "uid", chatId: "deadline-chat"}),
  };
}

test("production budgets: a no-header stall, recovery and full review have distinct traceable attempts", async (t) => {
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: Date.UTC(2026, 11, 22)});
  for (const [stage, cap] of [["outfit_selection", 26000], ["outfit_quality_judgment", 22000]]) {
    const rows = [];
    const f = fixture({hang: () => false, record: async row => rows.push(row),
      beforeHeaders: (name, n, signal) => {
        if (!name.endsWith(stage)) return;
        return n === 1 ? new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {once: true})) :
          new Promise(resolve => setTimeout(resolve, 18350));
      }});
    const pending = f.send();
    await new Promise(setImmediate);
    t.mock.timers.tick(cap);
    await new Promise(setImmediate);
    const phase = f.events.find(e => e.name === "STYLIST_V2_PROVIDER_DEADLINE_PHASE").value;
    const index = f.calls.indexOf("stylist_v2_" + stage);
    assert.equal(phase.phase, "response_headers");
    assert.equal(phase.eventId, f.clientIds[index]);
    assert.equal(phase.elapsedMs, cap);
    assert.equal(phase.limit, "stage");
    assert.equal(phase.headersMs, null);
    assert.equal(f.requests[index], f.requests[index + 1]);
    t.mock.timers.tick(18350);
    const result = await pending;
    assert.equal(result.action, "generate_outfit");
    assert.equal(f.calls.length, 4);
    assert.equal(new Set(f.clientIds).size, 4);
    assert.equal(rows.find(row => row.eventId === phase.eventId).estimatedCostUsd, null);
    assert.equal(rows.find(row => row.eventId === f.clientIds[index + 1]).headersMs, 18350);
    const latency = f.events.find(e => e.name === "STYLIST_V2_TURN_LATENCY").value;
    assert.equal(latency.usageDrainMs, 0, "provider wait must not count as a write drain");
    assert.equal(latency.totalMs, cap + 18350);
    assert.deepEqual(await f.send(), result);
    assert.equal(rows.length, 4);
    assert.equal(f.calls.length, 4);
  }
});

test("the delivery deadline never skips a usage receipt or bills a replay after a judged repair", async (t) => {
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: Date.UTC(2026, 8, 1)});
  const receipts = [];
  const flush = defer();
  const f = fixture({retry: true, hang: () => false, record: (event) => {
    receipts.push(event.feature);
    return flush.promise;
  }});
  let response;
  f.send().then((value) => {response = value;});
  await new Promise(setImmediate);
  assert.deepEqual(receipts, [stage, "stylist_v2_quality_judge", stage, "stylist_v2_quality_judge",
    "stylist_v2_language"]);
  assert.equal(response, undefined);
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  assert.equal(response, undefined);
  flush.resolve();
  await new Promise(setImmediate);
  assert.equal(response?.ok, true);
  assert.deepEqual(new Set(response.displayItemIds), new Set([chosen[0], wardrobe[3].id, chosen[2]]));
  assert.deepEqual(await f.send(), response);
  assert.equal(f.calls.length, 5);
  assert.equal(receipts.length, 5);
  assert.equal(f.events.some((e) => e.name === "STYLIST_V2_COMPLETION_DEADLINE"), false);
  const timing = f.events.find((e) => e.name === "STYLIST_V2_TURN_LATENCY").value;
  assert.equal(timing.totalMs, 5000);
  assert.equal(timing.usageDrainMs, 5000, "overlapping receipts count only once at the end");
});

test("real callable fails closed without saving an outfit, for selector, first judge, and replacement judge timeout", async () => {
  for (const [hung, retry, expected] of [
    ["outfit_selection", false, ["outfit_selection"]],
    ["outfit_quality_judgment", false, ["outfit_selection", "outfit_quality_judgment"]],
    ["outfit_quality_judgment", true, ["outfit_selection", "outfit_quality_judgment", "outfit_selection", "outfit_quality_judgment"]],
  ]) {
    const f = fixture({retry, hang: (name, nth) => name === "stylist_v2_" + hung && nth === (retry ? 2 : 1)});
    const result = await f.send();
    assert.equal(result.failClosed, true);
    assert.equal(result.retryableOutfitTimeout, true);
    assert.ok(result.outfitRetryExpiresAtMs > Date.now());
    assert.ok(result.outfitRetryExpiresAtMs <= Date.now() + 300_000);
    assert.deepEqual(result.displayItemIds, []);
    assert.deepEqual(f.calls, expected.map((name) => "stylist_v2_" + name));
    assert.equal(f.events.filter((event) => event.name === "STYLIST_V2_MODEL_DEADLINE").length, 1);
    assert.equal(f.events.some((event) => event.name === "STYLIST_V2_SELECTION_FROZEN"), false);
    const stored = await f.read();
    assert.deepEqual(stored.state.currentOutfit.itemIds, []);
    assert.equal(stored.state.revision, 0);
    assert.deepEqual(stored.state.replay.turns, []);
  }
});

test("retry invitation is only exposed when the failed terminal job can be recorded", async () => {
  for (const conflict of [false, true]) {
    const jobs = [];
    const f = fixture({hang: (name) => name.endsWith("outfit_selection"),
      writeJob: async (value) => {
        if (conflict) throw new Error("already exists");
        jobs.push(value);
      }});
    const result = await f.send({notifyJobId: "real-job"});
    assert.equal(result.failClosed, true);
    assert.equal(result.retryableOutfitTimeout, conflict ? undefined : true);
    assert.equal(jobs.length, conflict ? 0 : 1);
    if (!conflict) assert.equal(jobs[0].result.retryableOutfitTimeout, true);
    assert.deepEqual((await f.read()).state.currentOutfit.itemIds, []);
  }
});

test("the approved selection is still delivered using deterministic wording if only the language stage stalls", async () => {
  const f = fixture({hang: (name) => name === "stylist_v2_language"});
  const result = await f.send();
  assert.equal(result.failClosed, false);
  assert.deepEqual(result.displayItemIds.toSorted(), chosen.toSorted());
  assert.deepEqual(f.calls, ["stylist_v2_outfit_selection", "stylist_v2_outfit_quality_judgment", "stylist_v2_language"]);
  assert.equal(f.events.some((event) => event.name === "STYLIST_V2_SELECTION_FROZEN" && event.value.judgeVerdict === "pass"), true);
});

function focusedTheatreContext() {
  const candidates = wardrobe.map((item) => ({...item, catalogEvidenceUrl: "https://fixture.invalid/" + item.id}));
  return {candidateItems: candidates, visualEvidence: [], selection: {
    action: "generate_outfit", context: {activity: {id: "theatre"}, environment: "indoor"},
    candidateItems: candidates, requestedConstraints: [],
  }};
}

test("a focused review deadline does not start a full review", async () => {
  const {createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");
  const calls = [];
  const executeStructured = withStylistModelDeadlineV2((request) => {
    calls.push(request.schemaName);
    return forever();
  }, {feature: "stylist_v2_quality_judge", logger: off, turnStartedAt: Date.now(),
    stageBudgetsMs: {stylist_v2_quality_judge: 25}});
  const judge = createOpenAiOutfitQualityJudgeV2({executeStructured, logger: off});
  await assert.rejects(judge.judge(focusedTheatreContext(), selection()), {code: DEADLINE});
  assert.deepEqual(calls, ["stylist_v2_focused_quality_judgment"]);
});

test("a permanent provider quota error stops review without approval, transient limits can recover", async () => {
  const {createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");
  for (const [error, permanent] of [[{type: "insufficient_quota"}, true],
    [{code: "credit_balance_exhausted"}, true], [{type: "rate_limit_error"}, false]]) {
    const schemas = [];
    const executeStructured = createOpenAiSimpleAgentExecutorV1({
      feature: "stylist_v2_quality_judge", logger: off, sleepImpl: async () => {}, resolveOpenAISecret: () => "offline",
      async fetchImpl(_, request) {
        schemas.push(JSON.parse(request.body).text.format.name);
        if (schemas.length === 1) return {ok: false, status: 429, json: async () => ({error})};
        return {ok: true, status: 200, json: async () => ({output_text: JSON.stringify({
          verdict: "pass", problems: [], retryGuidance: null,
        })})};
      },
    });
    const review = createOpenAiOutfitQualityJudgeV2({executeStructured, logger: off})
      .judge(focusedTheatreContext(), selection());
    if (permanent) await assert.rejects(review, {code: "simple_agent_provider_failed", providerStatus: 429});
    else assert.equal((await review).verdict, "pass");
    assert.deepEqual(schemas, Array(permanent ? 1 : 2).fill("stylist_v2_focused_quality_judgment"));
  }
});

test("configured callable automatically recovers stalled selection and reviews before commit", async () => {
  const f = fixture({recover: true, hang: (name, nth) => name.endsWith("outfit_selection") && nth === 1});
  const result = await f.send();
  assert.equal(result.failClosed, false);
  assert.deepEqual(result.displayItemIds.toSorted(), [chosen[0], wardrobe[3].id, chosen[2]].toSorted());
  assert.deepEqual(f.calls, ["outfit_selection", "outfit_selection", "outfit_quality_judgment", "language"]
    .map((name) => "stylist_v2_" + name));
  assert.equal(f.requests[0], f.requests[1]);
  assert.equal(new Set(f.clientIds).size, f.calls.length);
  assert.equal(f.events.find(e => e.name === "STYLIST_V2_PROVIDER_DEADLINE_PHASE").value.eventId, f.clientIds[0]);
  assert.equal(f.signals[0].aborted, true);
  assert.equal(f.signals[1].aborted, false);
  assert.equal((await f.read()).state.revision, 1);
  const replay = await f.send();
  assert.deepEqual(replay.displayItemIds, result.displayItemIds);
  assert.equal(f.calls.length, 4);
  assert.equal((await f.read()).state.revision, 1);
});

test("stalled full review is retried with the same evidence and approval is still required", async () => {
  const f = fixture({recover: true, hang: (name, nth) => name.endsWith("outfit_quality_judgment") && nth === 1});
  const result = await f.send();
  assert.equal(result.failClosed, false);
  assert.deepEqual(result.displayItemIds.toSorted(), chosen.toSorted());
  assert.equal(f.requests[1], f.requests[2]);
  assert.notEqual(f.clientIds[1], f.clientIds[2]);
  assert.equal(f.events.find(e => e.name === "STYLIST_V2_PROVIDER_DEADLINE_PHASE").value.eventId, f.clientIds[1]);
  assert.equal(f.signals[1].aborted, true);
  assert.equal((await f.read()).state.revision, 1);
});

test("a stalled second selection can recover and its change still receives a full second review", async () => {
  const f = fixture({recover: true, retry: true, hang: (name, nth) => name.endsWith("outfit_selection") && nth === 2});
  const result = await f.send();
  assert.equal(result.failClosed, false);
  assert.equal(f.calls.filter((name) => name.endsWith("outfit_selection")).length, 3);
  assert.equal(f.calls.filter((name) => name.endsWith("outfit_quality_judgment")).length, 2);
  assert.equal(f.requests[2], f.requests[3]);
  assert.equal((await f.read()).state.revision, 1);
});

test("a persistent stall gets one extra call for the whole turn; no unreviewed outfit or shopping action", async () => {
  for (const hang of [
    (name) => name.endsWith("outfit_selection"),
    (name, nth) => (name.endsWith("outfit_selection") && nth === 1) || name.endsWith("outfit_quality_judgment"),
  ]) {
    const f = fixture({recover: true, hang});
    const result = await f.send();
    assert.equal(result.failClosed, true);
    assert.deepEqual(result.displayItemIds, []);
    assert.deepEqual((await f.read()).state.currentOutfit.itemIds, []);
    assert.equal(f.events.filter((e) => e.name === "STYLIST_V2_MODEL_RECOVERY" && e.value.outcome === "started").length, 1);
  }
});

test("a permanent provider quota rejection does not trigger a recovery attempt", async () => {
  const f = fixture({recover: true, quota: true, hang: () => false});
  const result = await f.send();
  assert.equal(result.failClosed, true);
  assert.equal(result.retryableOutfitTimeout, undefined);
  assert.equal(f.calls.length, 1);
  assert.equal(f.events.filter((e) => e.name === "STYLIST_V2_MODEL_RECOVERY").length, 0);
});

test("a late stage timeout cannot spend the time reserved for independent review", async () => {
  const {createStylistModelRecoveryV2} = require("./stylist_model_deadline_v2");
  const now = () => 85_000;
  const options = {feature: stage, logger: off, turnStartedAt: 0, now, stageBudgetsMs: {[stage]: 20}};
  const wrap = createStylistModelRecoveryV2(options);
  let calls = 0;
  const run = wrap(async () => { calls++; return forever(); }, options);
  await assert.rejects(run(input), {code: DEADLINE, deadlineLimit: "stage"});
  assert.equal(calls, 1);
});

test("an isolated second-selection stall leaves time to recover and review", async () => {
  const {createStylistModelRecoveryV2} = require("./stylist_model_deadline_v2");
  const events = [];
  const logger = {warn(name, value) {events.push({name, value});}, info() {}};
  const options = {feature: stage, logger, turnStartedAt: Date.now(), stageBudgetsMs: {[stage]: 150}};
  const wrap = createStylistModelRecoveryV2({...options, repairSelectionBudgetMs: 25,
    minRecoveryMs: 15, maxRecoveryMs: 45});
  let calls = 0;
  const run = wrap(async () => ++calls === 1 ? forever() : "completed", options);
  assert.equal(await run(input, {modelAttempt: 2}), "completed");
  assert.equal(calls, 2);
  assert.equal(events[0].value.budgetMs, 25);
});

test("an ordinary complete outfit has enough headroom to avoid the observed truncated first selection", async () => {
  const f = fixture({heavy: true, hang: () => false});
  const result = await f.send();
  assert.equal(result.failClosed, false);
  assert.deepEqual(result.displayItemIds.toSorted(), chosen.toSorted());
  assert.equal(f.calls.filter((name) => name.endsWith("outfit_selection")).length, 1);
  assert.equal(f.calls.filter((name) => name.endsWith("outfit_quality_judgment")).length, 1);
  assert.equal(JSON.parse(f.requests[0]).max_output_tokens, 1600);
  assert.equal((await f.read()).state.revision, 1);
});

test("production bridge routes only server-enabled first direct planning and keeps selector and reviewer unchanged", async () => {
  const planner = {kind:"tool_request",action:"none",wardrobeScope:"full_relevant",selectionAction:"generate_outfit",
    selectionHandoffIntent:"generate_outfit",pendingReplyDisposition:"none",selectionIntentSummary:null,selectionConstraints:[],
    replaceItemIds:[],retainItemIds:[],allowedSlots:[],allowedCategories:[],allowRemovalOnly:false,
    locationQuery:"Martin, Slovakia",locationTargetField:"eventLocation",wardrobeCategory:null,scenarioMode:"new",
    patch:{activityId:"theatre",activityLabel:"divadlo",environment:"indoor",weatherRequired:false,weatherLocationField:"none",
      terrainRequiredFields:[]}};
  const opts={planner,hang:()=>false,message:"Co si mam dnes o 19:00 obliect do divadla v Martine na Slovensku?"};
  const normal=fixture(opts), enabled=fixture({...opts,newDirectPlannerEnabled:true}),
    protectedQa=fixture({...opts,newDirectPlannerEnabled:true,plannerQaGrant:"invalid-grant"});
  const {createHash}=require("node:crypto");const now=Date.now();
  const grant=(uid,message)=>JSON.stringify({uid,runId:"a".repeat(32),startsAtMs:now,expiresAtMs:now+600000,messageSha256:createHash("sha256").update(message).digest("hex")});
  const otherOwner=fixture({...opts,newDirectPlannerEnabled:true,plannerQaGrant:grant("other",opts.message)});
  const otherText=fixture({...opts,newDirectPlannerEnabled:true,plannerQaGrant:grant("uid","Another message")});
  for(const f of [normal,enabled,protectedQa]){
    const result=await f.send();
    assert.equal(result.failClosed,false,JSON.stringify({result,calls:f.calls,events:f.events}));
    assert.deepEqual(result.displayItemIds.toSorted(),chosen.toSorted(),JSON.stringify({result,calls:f.calls}));
    assert.equal(f.calls[0],"stylist_v2_one_brain_tools");
    assert.equal(f.calls.filter(x=>x==="stylist_v2_outfit_selection").length,1);
    assert.equal(f.calls.filter(x=>x==="stylist_v2_outfit_quality_judgment").length,1);
    assert.equal(result.resolvedContext.weatherAvailable,true);
    assert.equal(result.resolvedContext.weatherSource,"open-meteo");
  }
  const models=f=>f.requests.map(x=>JSON.parse(x).model);
  assert.deepEqual(models(normal),["gpt-5.6-terra","gpt-5.6-terra","gpt-5.6-terra","gpt-5.6-luna"]);
  assert.deepEqual(models(enabled),["gpt-6.1-terra",...models(normal).slice(1)]);
  assert.deepEqual(models(protectedQa),models(normal));
  for(const [f,id] of [[otherOwner,"foreign"],[otherText,"different"]]){
    const result=await f.sendQa(id);
    assert.equal(result.failClosed,false);
    assert.deepEqual(models(f),models(enabled));
    assert.equal(f.events.some(e=>e.name==="STYLIST_V2_PLANNER_QA"),false);
  }
});


test("selector B falls back only once on model unavailable, not on exhausted quota", async () => {
  const {createStylistModelRecoveryV2} = require("./stylist_model_deadline_v2");
  for (const status of [404, 429]) {
    const calls = [];
    const recovery = createStylistModelRecoveryV2({turnStartedAt: Date.now(), logger: off});
    const run = recovery(async (request) => {
      calls.push(request.model);
      if (request.model === "gpt-6.1-terra") throw Object.assign(new Error("model failed"), {
        code: "simple_agent_provider_failed", providerStatus: status,
        providerErrorCode: status === 404 ? "model_not_found" : "credit_balance_exhausted",
      });
      return {ok: true};
    }, {feature: stage, logger: off, turnStartedAt: Date.now()});
    const promise = run({...input, model: "gpt-6.1-terra"}, {directSelectorQaFallback: true, modelAttempt: 1});
    if (status === 404) {
      assert.deepEqual(await promise, {ok: true});
      assert.deepEqual(calls, ["gpt-6.1-terra", "gpt-5.6-terra"]);
    } else {
      await assert.rejects(promise, {providerStatus: 429});
      assert.deepEqual(calls, ["gpt-6.1-terra"]);
    }
  }
});

test("selector pilot in real callable routes exactly two fresh owner turns while judge and all others stay unchanged", async () => {
  const {createHash} = require("node:crypto");
  const message = "Co si mam obliect na formalny pohovor v banke na manazersku poziciu?";
  const now = Date.now();
  const selectorQaGrant = JSON.stringify({uid: "uid", runId: "c".repeat(32), startsAtMs: now - 1000,
    expiresAtMs: now + 300000, messageSha256: createHash("sha256").update(message).digest("hex")});
  const f = fixture({message, selectorQaGrant, newDirectPlannerEnabled: true, hang: () => false});
  for (const [id, uid] of [["other", "other"], ["a", "uid"], ["b", "uid"], ["c", "uid"]]) {
    const result = await f.sendQa(id, uid);
    assert.equal(result.failClosed, false, JSON.stringify(result));
    assert.equal(result.action, "generate_outfit");
  }
  const requests = f.requests.map(JSON.parse);
  assert.deepEqual(requests.filter(x => x.text.format.name === "stylist_v2_outfit_selection").map(x => x.model),
    ["gpt-5.6-terra", "gpt-5.6-terra", "gpt-6.1-terra", "gpt-5.6-terra"]);
  assert.equal(requests.filter(x => x.text.format.name === "stylist_v2_outfit_quality_judgment").length, 4);
  assert.ok(requests.filter(x => x.text.format.name === "stylist_v2_outfit_quality_judgment").every(x => x.model === "gpt-5.6-terra"));
  assert.deepEqual(f.events.filter(x => x.name === "STYLIST_V2_SELECTOR_QA").map(x => x.value.slot), ["A", "B"]);
});

test("measured first-stage caps preserve normal slower successes and recover a stall earlier", async (t) => {
  const {createStylistModelRecoveryV2} = require("./stylist_model_deadline_v2");
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: Date.UTC(2026, 11, 22)});
  for (const [feature, successMs, capMs] of [["stylist_v2_selector", 22870, 26000],
    ["stylist_v2_quality_judge", 16932, 22000]]) {
    const events = [];
    const logger = {warn(name, value) {events.push({name, value});}, info(name, value) {events.push({name, value});}};
    let calls = 0;
    let start = Date.now();
    let wrap = createStylistModelRecoveryV2({turnStartedAt: start, logger});
    let run = wrap(async () => {calls++; return new Promise(resolve => setTimeout(() => resolve("success"), successMs));},
      {feature, turnStartedAt: start, logger});
    let result = run(input, {modelAttempt: 1});
    await new Promise(setImmediate);
    t.mock.timers.tick(successMs);
    assert.equal(await result, "success");
    assert.equal(calls, 1);
    assert.equal(events.length, 0);
    start = Date.now(); calls = 0;
    wrap = createStylistModelRecoveryV2({turnStartedAt: start, logger});
    run = wrap(async () => ++calls === 1 ? forever() : "recovered", {feature, turnStartedAt: start, logger});
    result = run(input, {modelAttempt: 1});
    await new Promise(setImmediate);
    t.mock.timers.tick(capMs);
    assert.equal(await result, "recovered");
    assert.equal(calls, 2);
    assert.equal(events.find(x => x.name === "STYLIST_V2_MODEL_DEADLINE").value.budgetMs, capMs);
    assert.equal(events.find(x => x.name === "STYLIST_V2_MODEL_RECOVERY").value.budgetMs, 20000);
  }
});

test("forced repair review retains original stage limit, not the initial-response cap", async (t) => {
  const {createStylistModelRecoveryV2} = require("./stylist_model_deadline_v2");
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: Date.UTC(2026, 11, 22)});
  const feature = "stylist_v2_quality_judge", start = Date.now();
  const events = [];
  const logger = {warn(name, value) {events.push({name, value});}, info() {}};
  const run = createStylistModelRecoveryV2({turnStartedAt: start, logger})(async () => forever(),
    {feature, turnStartedAt: start, logger});
  const rejected = assert.rejects(run(input, {modelAttempt: 1, repairReview: true,
    signal: AbortSignal.timeout(100_000)}), {code: DEADLINE});
  await new Promise(setImmediate);
  t.mock.timers.tick(22_000);
  assert.equal(events.length, 0);
  t.mock.timers.tick(18_000);
  await new Promise(setImmediate);
  assert.equal(events[0].value.budgetMs, 40_000);
  t.mock.timers.tick(20_000);
  await rejected;
});


test("unrelated valid QA grants do not suppress a normal fast event venue question",async()=>{
 const {createHash}=require("node:crypto");const time=Date.now();
 const message="Dnes o 19:00 idem na koncert v Martine, co si mam obliect?";
 const hash=x=>createHash("sha256").update(x).digest("hex");
 const grant=(uid,text)=>JSON.stringify({uid,runId:"a".repeat(32),startsAtMs:time,expiresAtMs:time+600000,messageSha256:hash(text)});
 for(const extra of [{},{plannerQaGrant:grant("other",message)},{plannerQaGrant:grant("uid","Other message")},{selectorQaGrant:grant("other",message)},{selectorQaGrant:grant("uid","Other message")}]){
   const f=fixture({message,hang:()=>false,planner:{kind:"final",action:"chat",assistantText:"Planner should not run"},explicitEventQuestionFastPathEnabled:true,...extra});
   const result=await f.sendQa("venue");
   assert.equal(result.action,"clarify",JSON.stringify(result));assert.match(result.reply,/vonku|vn\u00fatri/iu);
   assert.equal(f.calls.length,0);
 }
});

test("judge QA routes only two matching, fresh full reviews and keeps the original selector", async () => {
  const {createHash}=require('node:crypto');
  const message='Co si mam obliect na veceru v restauracii? Smart casual. Cestu neries.';
  const now=Date.now();
  const judgeQaGrant=JSON.stringify({uid:'uid',runId:'d'.repeat(32),startsAtMs:now-1000,expiresAtMs:now+300000,messageSha256:createHash('sha256').update(message).digest('hex')});
  const planner={kind:"tool_request",action:"none",wardrobeScope:"full_relevant",selectionAction:"generate_outfit",selectionHandoffIntent:"generate_outfit",pendingReplyDisposition:"none",selectionIntentSummary:null,selectionConstraints:[],replaceItemIds:[],retainItemIds:[],allowedSlots:[],allowedCategories:[],allowRemovalOnly:false,locationQuery:null,locationTargetField:"none",wardrobeCategory:null,scenarioMode:"new",patch:{activityId:"restaurant",activityLabel:"restaurant",environment:"indoor",weatherRequired:false,weatherLocationField:"none",terrainRequiredFields:[]}};
  const f=fixture({message,planner,judgeQaGrant,stableSelection:true,newDirectPlannerEnabled:true,hang:()=>false});
  for(const [id,uid] of [['other','other'],['a','uid'],['b','uid'],['c','uid']]){
    const result=await f.sendQa(id,uid);assert.equal(result.failClosed,false,JSON.stringify(result));assert.equal(result.action,'generate_outfit');
  }
  const requests=f.requests.map(JSON.parse);
  assert.deepEqual(requests.filter(x=>x.text.format.name==='stylist_v2_outfit_selection').map(x=>x.model),Array(4).fill('gpt-5.6-terra'));
  assert.deepEqual(requests.filter(x=>x.text.format.name==='stylist_v2_outfit_quality_judgment').map(x=>x.model),['gpt-5.6-terra','gpt-5.6-terra','gpt-6.1-terra','gpt-5.6-terra']);
  assert.deepEqual(f.events.filter(x=>x.name==='STYLIST_V2_JUDGE_QA').map(x=>x.value.slot),['A','B']);
  const mismatch=fixture({message,planner,judgeQaGrant,stableSelection:false,newDirectPlannerEnabled:true,hang:()=>false});
  for(const id of ['a','b']) assert.equal((await mismatch.sendQa(id)).failClosed,false);
  assert.deepEqual(mismatch.requests.map(JSON.parse).filter(x=>x.text.format.name==='stylist_v2_outfit_quality_judgment').map(x=>x.model),['gpt-5.6-terra','gpt-5.6-terra']);
  assert.deepEqual(mismatch.events.filter(x=>x.name==='STYLIST_V2_JUDGE_QA').map(x=>x.value.slot),['A']);
});

test("judge B unavailable falls back once to full old review, not on quota", async()=>{
  const {createStylistModelRecoveryV2}=require('./stylist_model_deadline_v2');
  for(const status of [404,429]){
    const calls=[];
    const recovery=createStylistModelRecoveryV2({turnStartedAt:Date.now(),logger:off});
    const run=recovery(async(spec)=>{calls.push(spec);if(spec.model==='gpt-6.1-terra')throw Object.assign(new Error('failed'),{code:'simple_agent_provider_failed',providerStatus:status,providerErrorCode:status===404?'model_not_found':'credit_balance_exhausted'});return {verdict:'pass',problems:[],retryGuidance:null};},{feature:'stylist_v2_quality_judge',logger:off,turnStartedAt:Date.now()});
    const spec={...input,model:'gpt-6.1-terra',schemaName:'stylist_v2_outfit_quality_judgment'};
    const promise=run(spec,{modelAttempt:1,directJudgeQaFallback:true});
    if(status===404){assert.equal((await promise).verdict,'pass');assert.deepEqual(calls,[spec,{...spec,model:'gpt-5.6-terra'}]);}
    else{await assert.rejects(promise,{providerStatus:429});assert.deepEqual(calls,[spec]);}
  }
});

const terraAllPlanner={kind:'tool_request',action:'none',wardrobeScope:'full_relevant',selectionAction:'generate_outfit',selectionHandoffIntent:'generate_outfit',pendingReplyDisposition:'none',selectionIntentSummary:null,selectionConstraints:[],replaceItemIds:[],retainItemIds:[],allowedSlots:[],allowedCategories:[],allowRemovalOnly:false,locationQuery:null,locationTargetField:'none',wardrobeCategory:null,scenarioMode:'new',patch:{activityId:'restaurant',activityLabel:'restaurant',environment:'indoor',weatherRequired:false,weatherLocationField:'none',terrainRequiredFields:[]}};
const terraAllMessage='Co si mam obliect na veceru v restauracii? Smart casual. Cestu neries.';
test('all Terra server flag changes planner selector judge and retries, not Luna or independent review',async()=>{
 const opts={message:terraAllMessage,planner:terraAllPlanner,hang:()=>false};
 const baseline=fixture(opts),global=fixture({...opts,newTerraEnabled:true});
 for(const f of [baseline,global])assert.equal((await f.sendQa('a')).action,'generate_outfit');
 const b=baseline.requests.map(JSON.parse),g=global.requests.map(JSON.parse);
 assert.deepEqual(b.map(x=>x.model),['gpt-5.6-terra','gpt-5.6-terra','gpt-5.6-terra','gpt-5.6-luna']);
 assert.deepEqual(g.map(x=>x.model),['gpt-6.1-terra','gpt-6.1-terra','gpt-6.1-terra','gpt-5.6-luna']);
 assert.deepEqual(g.map(x=>({...x,model:undefined})),b.map(x=>({...x,model:undefined})));
 const repairs=fixture({...opts,newTerraEnabled:true,retry:true});
 assert.equal((await repairs.sendQa('a')).action,'generate_outfit');
 const requests=repairs.requests.map(JSON.parse);
 assert.equal(requests.filter(x=>x.text.format.name==='stylist_v2_outfit_quality_judgment').length,2);
 assert.ok(requests.filter(x=>x.model!=='gpt-5.6-luna').every(x=>x.model==='gpt-6.1-terra'));
});
test('one global 6.1 outage downgrades remaining Terra stages for that turn, not other turns or exhausted quota',async()=>{
 const opts={message:terraAllMessage,planner:terraAllPlanner,hang:()=>false,newTerraEnabled:true,recover:true};
 const f=fixture({...opts,providerStatusFor:spec=>spec.model==='gpt-6.1-terra'?404:null});
 assert.equal((await f.sendQa('a')).action,'generate_outfit');
 assert.deepEqual(f.requests.map(JSON.parse).map(x=>x.model),['gpt-6.1-terra','gpt-5.6-terra','gpt-5.6-terra','gpt-5.6-terra','gpt-5.6-luna']);
 assert.equal(f.events.filter(x=>x.name==='STYLIST_V2_TERRA_ROLLOUT_FALLBACK').length,1);
 assert.equal((await f.sendQa('b')).action,'generate_outfit');
 assert.equal(f.requests.map(JSON.parse).filter(x=>x.model==='gpt-6.1-terra').length,2);
 const quota=fixture({...opts,providerStatusFor:()=>429});await quota.sendQa('a');assert.equal(quota.requests.length,1);
});

test('all Terra switch does not invalidate owner-scoped A/B comparisons or change unrelated turn routing',async()=>{
 const {createHash}=require('node:crypto');const now=Date.now();const grant=JSON.stringify({uid:'uid',runId:'f'.repeat(32),startsAtMs:now-1000,expiresAtMs:now+300000,messageSha256:createHash('sha256').update(terraAllMessage).digest('hex')});
 for(const field of ['selectorQaGrant','judgeQaGrant']){
   const f=fixture({message:terraAllMessage,planner:terraAllPlanner,hang:()=>false,newTerraEnabled:true,stableSelection:true,[field]:grant});
   for(const [id,uid] of [['foreign','other'],['a','uid'],['b','uid']])assert.equal((await f.sendQa(id,uid)).action,'generate_outfit');
   const req=f.requests.map(JSON.parse);
   const selected=req.filter(x=>x.text.format.name==='stylist_v2_outfit_selection').map(x=>x.model),judged=req.filter(x=>x.text.format.name==='stylist_v2_outfit_quality_judgment').map(x=>x.model);
   assert.deepEqual(selected,field==='selectorQaGrant'?['gpt-6.1-terra','gpt-5.6-terra','gpt-6.1-terra']:['gpt-6.1-terra','gpt-5.6-terra','gpt-5.6-terra']);
   assert.deepEqual(judged,field==='judgeQaGrant'?['gpt-6.1-terra','gpt-5.6-terra','gpt-6.1-terra']:['gpt-6.1-terra','gpt-5.6-terra','gpt-5.6-terra']);
 }
});

test('all Terra safety refusal or content filter stays terminal, never retries the old model',async()=>{
 const {createOpenAiSimpleAgentExecutorV1}=require('../simple_stylist_agent_v1');const {createStylistModelRecoveryV2}=require('./stylist_model_deadline_v2');
 for(const body of [{status:'incomplete',incomplete_details:{reason:'content_filter'}},{status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'no'}]}]}]){
  let requests=0,down=0;const exec=createOpenAiSimpleAgentExecutorV1({feature:'stylist_v2_quality_judge',logger:off,resolveOpenAISecret:()=>"fake",fetchImpl:async()=>{requests++;return {ok:true,status:200,json:async()=>body};}});
  const wrapped=createStylistModelRecoveryV2({turnStartedAt:Date.now(),logger:off,onProductionTerraDowngrade:()=>down++})(exec,{feature:'stylist_v2_quality_judge',turnStartedAt:Date.now(),logger:off});
  await assert.rejects(wrapped({...input,model:'gpt-6.1-terra',schemaName:'stylist_v2_outfit_quality_judgment'},{productionTerraFallback:true,maxProviderAttempts:1}),{code:'stylist_provider_refused'});assert.equal(requests,1);assert.equal(down,0);
 }
});
