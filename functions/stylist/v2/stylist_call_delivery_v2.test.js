"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {createGroundedStylistChatV2Handler} = require("./stylist_production_grounding_guard_v2");

function fixture({failWrite = false, failPlanner = false, pause = {}, failReplay = false} = {}) {
  const repository = createMemoryStylistSessionRepositoryV2();
  const calls = {plans: 0, reads: 0, writes: [], pushes: [], logs: []};
  const token = "device-" + "a".repeat(220);
  const db = {collection() {
    return {doc: (owner) => ({
      async get() {
        await pause.tokens;
        return {data: () => ({fcmTokens: [token, token, null]})};
      },
      collection: () => ({doc: (id) => ({async create(value) {
        calls.writes.push({owner, id, value});
      }, async set(value) {
        if (failWrite) throw new Error("offline");
        await pause.save;
        calls.writes.push({owner, id, value});
      }})}),
    })};
  }};
  const log = (...args) => {calls.logs.push(JSON.stringify(args));};
  const handler = createGroundedStylistChatV2Handler({
    db, admin: {messaging: () => ({async sendEachForMulticast(value) {
      calls.pushes.push(value);
      await pause.push;
    }})},
    logger: {info: log, warn: log},
    sessionRepository: {...repository, async get(input) {
      calls.reads++;
      return repository.get(input);
    }},
    resolveOpenAISecret() {throw new Error("no credentials");},
    locationResolver: {async resolve() {throw new Error("unexpected lookup");}},
    weatherTool: {async getForecast() {throw new Error("unexpected forecast");}},
    shoppingToolFactory: () => ({}),
    wardrobeToolFactory: () => ({async retrieve() {return [];}, async materialize() {
      if (failReplay && calls.reads > 1) throw new Error("private-read-sentinel");
      return [];
    }}),
    brainFactory: ({uid, data}) => ({async brainTurn() {
      calls.plans++;
      if (failPlanner) throw new Error("private-input-sentinel");
      return {kind: "final", statePatch: {}, result: {
        action: "chat", assistantText: "private-reply-sentinel " + uid + data.v2SessionId, display: {kind: "none", itemIds: []},
      }};
    }}),
  });
  const submit = (uid = "user", chatId = "chat", overrides = {}) => handler({
    chatId, v2SessionId: chatId, turnId: "turn", notifyJobId: "job", message: "private-input-sentinel",
    ...overrides,
  }, {auth: {uid}});
  return {calls, submit, token, repository};
}

test("one grounded invocation for overlapping retries, replay without a push or planner", async () => {
  const {calls, submit, token} = fixture();
  const results = await Promise.all([submit(), submit(), submit()]);
  assert.ok(results.every((result) => result.ok && result.reply === results[0].reply));
  assert.equal(calls.plans, 1);
  assert.equal(calls.reads, 1);
  assert.equal((await submit()).reply, results[0].reply);
  assert.equal(calls.plans, 1);
  assert.equal(calls.reads, 2);
  assert.equal(calls.writes.length, 1);
  assert.equal(calls.pushes.length, 1);
  const push = calls.pushes[0];
  assert.deepEqual(push.tokens, [token]);
  assert.equal(push.data.chatId, "chat");
  assert.equal(push.data.jobId, "job");
  assert.equal(push.android.notification.tag, "stylist_reply_job");
  assert.ok(push.apns.headers["apns-collapse-id"].length <= 64);
  assert.ok(!JSON.stringify([push.notification, calls.logs]).includes("private-"));
});

test("concurrent users and saved threads with matching turn IDs remain isolated", async () => {
  const {calls, submit} = fixture();
  const responses = await Promise.all([submit("first"), submit("second"), submit("first", "other")]);
  assert.equal(new Set(responses.map((response) => response.reply)).size, 3);
  assert.equal(calls.plans, 3);
  assert.equal(calls.pushes.length, 3);
});

test("a failed job write cannot announce an unavailable result", async () => {
  const {calls, submit} = fixture({failWrite: true});
  assert.equal((await submit()).ok, true);
  assert.equal(calls.pushes.length, 0);
});

test("a failed replay still checks wardrobe access but cannot overwrite the original result", async () => {
  const {calls, submit} = fixture({failReplay: true});
  const approved = await submit();
  assert.equal(approved.ok, true);
  assert.equal((await submit()).failClosed, true);
  assert.equal(calls.plans, 1);
  assert.equal(calls.pushes.length, 1);
  assert.deepEqual(calls.writes.map(({value}) => value.result), [approved]);
  assert.ok(!calls.logs.join(" ").includes("private-"));
});

const drain = () => new Promise(setImmediate);
for (const stage of ["tokens", "save", "push"]) {
  test(`stalled delivery (${stage}) cannot trap a committed turn and its overlapping retry`, async (t) => {
    t.mock.timers.enable({apis: ["Date", "setTimeout"], now: Date.UTC(2026, 8, 1)});
    const gate = Promise.withResolvers();
    const {calls, submit} = fixture({pause: {[stage]: gate.promise}});
    let replies;
    const pair = Promise.all([submit(), submit()]).then((response) => {replies = response;});
    await drain();
    assert.equal(calls.writes.length, stage === "save" ? 0 : 1);
    assert.equal(calls.pushes.length, stage === "push" ? 1 : 0);
    t.mock.timers.tick(5000);
    await drain();
    assert.equal(replies?.[0].ok, true);
    assert.deepEqual(replies[0], replies[1]);
    assert.deepEqual(await submit(), replies[0]);
    gate.resolve();
    await pair;
    await drain();
    assert.equal(calls.plans, 1);
    assert.equal(calls.writes.length, 1);
    assert.equal(calls.pushes.length, stage === "push" ? 1 : 0);
    assert.ok(calls.logs.some((line) => line.includes("STYLIST_V2_COMPLETION_DEADLINE") && line.includes(stage)));
    assert.ok(!calls.logs.join(" ").includes("private-"));
  });
}

test("job write and token lookup share a single post-validation deadline", async (t) => {
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: Date.UTC(2026, 8, 1)});
  const save = Promise.withResolvers();
  const {submit, calls} = fixture({pause: {save: save.promise, tokens: new Promise(() => {})}});
  let response;
  submit().then((value) => {response = value;});
  await drain();
  t.mock.timers.tick(4500);
  save.resolve();
  await drain();
  assert.equal(calls.writes.length, 1);
  assert.equal(response, undefined);
  t.mock.timers.tick(500);
  await drain();
  assert.equal(response?.ok, true);
  assert.equal(calls.pushes.length, 0);
});

test("provider details and input never leak through a caught exception", async () => {
  const {calls, submit} = fixture({failPlanner: true});
  assert.ok((await submit()).failClosed);
  assert.equal(calls.writes[0].value.result.failClosed, true);
  assert.ok(!calls.logs.join(" ").includes("private-"));
  assert.equal(calls.pushes.length, 0);
});

test("a job resolves to the authoritative session even with a stale client chat field", async () => {
  const {calls, submit} = fixture();
  const response = await submit("owner", "real", {chatId: "stale", initialRecord: {record: {state: {revision: 99}}}});
  assert.equal(response.sessionRevision, 1);
  assert.equal(calls.pushes[0].data.chatId, "real");
  assert.equal(calls.writes[0].value.chatId, "real");
  assert.equal(calls.writes[0].value.result.sessionId, "real");
});

test("a provisional conversation migrates once and new chats never inherit it by default", async () => {
  const {submit, repository} = fixture();
  await submit("owner", "draft");
  await submit("owner", "saved", {previousV2SessionId: "draft", turnId: "continue", notifyJobId: "next"});
  await submit("owner", "new");
  const saved = await repository.get({uid: "owner", chatId: "saved"});
  const fresh = await repository.get({uid: "owner", chatId: "new"});
  assert.deepEqual(saved.state.replay.turns.map((entry) => entry.turnId), ["turn", "continue"]);
  assert.deepEqual(fresh.state.replay.turns.map((entry) => entry.turnId), ["turn"]);
});
