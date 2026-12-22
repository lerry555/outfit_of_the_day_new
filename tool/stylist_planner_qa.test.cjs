"use strict";

// From repo root: node --test tool/stylist_planner_qa.test.cjs
// Same production Gen1 callable and synthetic transports as the selector harness.
const test = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {sample, simulate} = require("./stylist_compact_ab.cjs");
const {offlineDatabase} = require("./stylist_chat_benchmark.cjs");
const now = Date.parse("2026-09-10T09:30:00Z");
const sha = text => createHash("sha256").update(text).digest("hex");
const grant = {uid: "demo", runId: "a".repeat(32), startsAtMs: now - 1000, expiresAtMs: now + 550000,
  messageSha256: sha(sample("city").message)};
const token = {sub: grant.uid, firebase: {sign_in_provider: "google.com"}};
const payload = (id, name = "city") => ({...sample(name), chatId: "chat" + id, v2SessionId: "chat" + id,
  turnId: "turn" + id, notifyJobId: "turn" + id});

function fixture() {
  const events = [], planners = [], access = [];
  let db, handle;
  const server = {
    plannerQaGrant: JSON.stringify(grant), token,
    onAllocation(e) {events.push(e);},
    onPlanner(body) {planners.push({...body, model: "gpt-5.6-terra"});},
    offlineDatabase(io, rows) {
      handle = io;
      if (!db) {
        db = offlineDatabase(op => handle(op), rows);
        const collection = db.collection;
        db.collection = id => {
          if (id === "stylistPlannerQaV2Server") access.push(id);
          return collection(id);
        };
      }
      return db;
    },
  };
  return {events, planners, access, server, call: (data, extra = {}, name = "city") =>
    simulate(name, data, {...server, ...extra})};
}

test("callable: A/B only once, durable replay, then medium, same downstream models, photos, evidence and review", async () => {
  const f = fixture();
  const a = await f.call(payload(1));
  const b = await f.call(payload(2), {expectedPlannerModel: "gpt-6.1-terra"});
  const c = await f.call(payload(3));
  assert.deepEqual(f.events, [{slot: "A", allocationMs: 0}, {slot: "B", allocationMs: 0}]);
  assert.equal(f.access.length, 3); // Every simulate() also replays its committed result.
  assert.deepEqual([a, b, c].map(r => r.trace[0].model), ["gpt-5.6-terra", "gpt-6.1-terra", "gpt-5.6-terra"]);
  // Identical IDs and input on a fresh disabled server. Only the first planner model may differ.
  const control = fixture();
  const normal = await control.call(payload(2), {plannerQaGrant: undefined});
  assert.deepEqual(f.planners[1], control.planners[0]);
  assert.deepEqual(b.trace.slice(1), normal.trace.slice(1));
  assert.deepEqual(b.weather, normal.weather);
  assert.deepEqual(b.response, normal.response);
  assert.deepEqual(b.trace.map(s => [s.stage, s.images]), [
    ["one_brain_tools", 0], ["initial", 24], ["outfit_quality_judgment", 16], ["language", 0],
  ]);
  assert.equal(control.access.length, 0);
});

test("callable: unauthorized, mistimed, malformed or injected configuration never reads slots or changes calls", async () => {
  const f = fixture();
  await f.call(payload("a")); // A is spent so an authorization error would really produce the new model.
  const config = (props) => ({plannerQaGrant: JSON.stringify({...grant, ...props})});
  const variants = [
    {plannerQaGrant: undefined}, {plannerQaGrant: "true"}, {plannerQaGrant: "{"},
    config({uid: "other"}), config({startsAtMs: now + 1}), config({expiresAtMs: now - 1, startsAtMs: now - 360000}),
    config({expiresAtMs: now + 600000}), config({expiresAtMs: now + 120000}), config({expiresAtMs: "never"}),
    config({limit: 3}), config({messageSha256: "f".repeat(64)}), {token: undefined}, {token: {sub: "demo"}},
    {token: {...token, sub: "other"}}, {token: {...token, firebase: {sign_in_provider: ""}}},
    {token: {...token, firebase: null}}, {token: {...token, firebase: {sign_in_provider: "anonymous"}}},
  ];
  const injection = {auth: {uid: "demo", token}, plannerQaGrant: JSON.stringify(grant), reasoningEffort: "low",
    provider: "other", model: "other", qa: {slot: "B"}, env: {STYLIST_V2_PLANNER_QA_GRANT: JSON.stringify(grant)}};
  for (const [i, extra] of variants.entries()) {
    const data = payload(i);
    const actual = await f.call({...data, ...injection}, extra);
    const baseline = await fixture().call(data, {plannerQaGrant: null});
    assert.deepEqual(actual.trace, baseline.trace);
    assert.deepEqual(actual.response, baseline.response);
  }
  assert.equal(f.access.length, 1);
  await f.call(payload("b"), {expectedPlannerModel: "gpt-6.1-terra"});
  assert.deepEqual(f.events.map(e => e.slot), ["A", "B"]);
});

test("callable: prior session, repeated turn under another chat, bootstrap history cannot consume B", async () => {
  const f = fixture();
  await f.call(payload(1));
  await f.call({...payload(2), chatId: "chat1", v2SessionId: "chat1"}, {reuseForecast: true});
  await f.call({...payload(3), turnId: "turn1", notifyJobId: "turn1"});
  await f.call({...payload(4), history: [{role: "user", content: "demo"}]});
  await f.call(payload(5), {expectedPlannerModel: "gpt-6.1-terra"});
  assert.deepEqual(f.events.map(e => e.slot), ["A", "B"]);
  assert.equal(f.access.length, 3);
});

test("callable: new planner model preserves full repair, second independent judge, language and validation", async () => {
  const f = fixture();
  const plannerQaGrant = JSON.stringify({...grant, messageSha256: sha(sample("repair").message)});
  await f.call(payload(1, "repair"), {plannerQaGrant}, "repair");
  const second = payload(2, "repair");
  const result = await f.call(second, {plannerQaGrant, expectedPlannerModel: "gpt-6.1-terra"}, "repair");
  const normal = await fixture().call(second, {plannerQaGrant: null}, "repair");
  assert.deepEqual(result.trace.slice(1), normal.trace.slice(1));
  assert.deepEqual(result.response, normal.response);
  assert.deepEqual(result.trace.slice(1).map(s => [s.stage, s.images]), [
    ["initial", 24], ["outfit_quality_judgment", 16], ["outfit_selection", 24],
    ["outfit_quality_judgment", 16], ["language", 0],
  ]);
});

test("denied or uncertain Firestore outcomes do not release B, including a hanging read or late commit", async () => {
  const {createPlannerQaV2} = require("../functions/stylist/v2/stylist_planner_qa_v2");
  const f = fixture();
  const authorize = (db, clock = () => now) => createPlannerQaV2(f.server.plannerQaGrant, {db, clock});
  const request = id => ({auth: {uid: "demo", token}, data: payload(id), sessionId: "chat" + id, turnId: "turn" + id,
    message: sample("city").message});
  const db = offlineDatabase(async () => {}, []);
  const slots = db.collection("stylistPlannerQaV2Server").doc(grant.runId).collection("slots");
  const before = slots.doc("A");
  assert.equal(await authorize(db)(request(1)), false);
  const record = (await before.get()).data();
  assert.deepEqual(Object.keys(record).sort(), ["binding", "chat", "turn"]);
  assert.ok(Object.values(record).every(s => /^[0-9a-f]{64}$/.test(s)));
  for (const invalid of [null, {}, {...record, binding: "f".repeat(64)}, {...record, turn: "unknown"},
    {...record, chat: "not-a-hash"}, {...record, slot: "B"}]) {
    await before.set(invalid);
    assert.equal(await authorize(db)(request(2)), false);
    assert.equal((await slots.doc("B").get()).exists, false);
  }
  await before.set(record);
  const spoofed = {...request(2), auth: {uid: "another-user", token: {...token, sub: grant.uid}}};
  assert.equal(await authorize(db)(spoofed), false);
  assert.equal((await slots.doc("B").get()).exists, false);
  for (const read of [async () => {throw Error("offline");}, () => new Promise(() => {})]) {
    assert.equal(await authorize({...db, getAll: read})(request(2)), false);
  }
  for (const finish of ["unknown", now + 1200, grant.expiresAtMs]) {
    let time = now;
    let writingB = false;
    const slow = offlineDatabase(async op => {
      if (!writingB || !op.endsWith(".write")) return;
      if (finish === "unknown") throw Error("unknown commit");
      time = finish;
    }, []);
    await slow.collection("stylistPlannerQaV2Server").doc(grant.runId).collection("slots").doc("A").set(record);
    writingB = true;
    assert.equal(await authorize(slow, () => time)(request(2)), false);
  }
  let reads = 0;
  const warm = authorize({...db, getAll: (...refs) => {reads++; return db.getAll(...refs);}});
  assert.equal(await warm(request(2)), true);
  assert.equal(await warm(request(3)), false);
  assert.equal(reads, 1);
  assert.equal(await authorize(db)(request(4)), false);
});

test("only a first personal outfit plan takes the hook, never answer, pending, edit or structural repair", async () => {
  const {createOpenAiOneBrainModelPortV2} = require("../functions/stylist/v2/openai_one_brain_model_port_v2");
  const calls = [];
  let probes = 0;
  const brain = createOpenAiOneBrainModelPortV2({
    async takePlannerQa() {probes++; return true;},
    async executeStructured(spec) {calls.push([spec.schemaName, spec.reasoningEffort, spec.model]); throw Error("stop at transport");},
  });
  const input = {stage: "tools", request: {latestUserInput: sample("city").message},
    session: {context: {}, currentOutfit: {itemIds: []}, conversationMemory: {}}, toolResults: {}};
  for (const change of [{}, {stage: "answer"}, {runtimeConstraints: {structuralRepair: {attempt: 1}}},
    {runtimeConstraints: {pendingReplyRequired: true}}, {request: {latestUserInput: "Nechaj bundu a vymeň nohavice."}}]) {
    await assert.rejects(brain.brainTurn({...input, ...change}), /stop at transport/);
  }
  assert.equal(probes, 1);
  assert.deepEqual(calls.map(([stage, effort, model]) => [stage.split("_").at(-1), effort, model]), [
    ["tools", "medium", "gpt-6.1-terra"], ["answer", "medium", "gpt-5.6-terra"], ["tools", "medium", "gpt-5.6-terra"], ["tools", "medium", "gpt-5.6-terra"], ["tools", "medium", "gpt-5.6-terra"],
  ]);
});
