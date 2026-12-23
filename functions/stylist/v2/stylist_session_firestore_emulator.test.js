"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {initializeApp, deleteApp} = require("firebase-admin/app");
const {getFirestore} = require("firebase-admin/firestore");
const {createHash} = require("node:crypto");
const {createPlannerQaV2, createSelectorQaV2} = require("./stylist_planner_qa_v2");
const {
  assertFails,
  initializeTestEnvironment,
} = require("@firebase/rules-unit-testing");
const {deleteDoc, doc, getDoc, setDoc} = require("firebase/firestore");
const {createGroundedStylistChatV2Handler} = require("./stylist_production_grounding_guard_v2");
const {STYLIST_MODEL_DEADLINE_CODE_V2} = require("./stylist_model_deadline_v2");
const {clearWardrobeCacheV2, createFirestoreWardrobeToolV2} = require("./firestore_wardrobe_tool_v2");
const {verifiedCoreCoverageV2}=require("./stylist_core_coverage_v2");
const {enrichIdentity}=require("../../wardrobe_ontology_v2");
const {clone, createEmptySessionStateV2} = require("./stylist_session_state_v2");
const {
  StylistSessionRepositoryV2Error,
} = require("./stylist_session_repository_v2");
const {
  createServerOnlyFirestoreStylistSessionRepositoryV2,
  serverOnlySessionPathV2,
} = require("./server_only_stylist_session_repository_v2");

const PROJECT_ID = "demo-ootd-rules-9cr";
const RULES_PATH = path.resolve(__dirname, "../../../firestore.rules");
let environment;
let appSerial = 0;

function adminRepository() {
  const app = initializeApp({projectId: PROJECT_ID}, `stylist-v2-${appSerial++}`);
  return {
    app,
    repository: createServerOnlyFirestoreStylistSessionRepositoryV2(getFirestore(app)),
  };
}

function acceptedTurn(state, turnId, assistantText = "ok") {
  const result = {
    turnId,
    resultingSessionRevision: state.revision + 1,
    action: "chat",
    assistantText,
  };
  const next = clone(state);
  next.revision += 1;
  next.replay.turns = [...next.replay.turns, {turnId, result: clone(result)}];
  return {nextState: next, result};
}

test.before(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {rules: fs.readFileSync(RULES_PATH, "utf8")},
  });
});

test.after(async () => { await environment?.cleanup(); });
test.beforeEach(async () => { clearWardrobeCacheV2(); await environment.clearFirestore(); });

test("planner QA slots deny client writes and survive concurrent Admin attempts and restart", async (t) => {
  const runId = "a".repeat(32), uid = "owner", message = "Co si mam dnes vecer obliect do divadla?";
  const grant = JSON.stringify({runId, uid, startsAtMs: 1, expiresAtMs: 500001,
    messageSha256: createHash("sha256").update(message).digest("hex")});
  const user = environment.authenticatedContext(uid, {stylistPlannerQaRun: runId}).firestore();
  const path = `stylistPlannerQaV2Server/${runId}/slots/`;
  await assertFails(setDoc(doc(user, path + "A"), {used: true}));
  const events = [];
  function instance() {
    const {app} = adminRepository();
    t.after(() => deleteApp(app));
    return createPlannerQaV2(grant, {db: getFirestore(app), clock: () => 100,
      logger: {info: (_, e) => events.push(e.slot)}});
  }
  function request(id) {
    const sessionId = "chat" + id, turnId = "turn" + id;
    return {auth: {uid, token: {sub: uid, stylistPlannerQaRun: runId, firebase: {sign_in_provider: "google.com"}}},
      sessionId, turnId, message, data: {message, history: [], currentOutfitItemIds: [],
        chatId: sessionId, v2SessionId: sessionId, turnId, notifyJobId: turnId}};
  }
  const first = instance(), next = instance();
  assert.deepEqual(await Promise.all([first(request(1)), next(request(1))]), [false, false]);
  assert.deepEqual(events, ["A"]);
  assert.equal(await next(request(1)), false);
  await assertFails(deleteDoc(doc(user, path + "A")));
  await assertFails(getDoc(doc(user, path + "A")));
  await assertFails(setDoc(doc(user, path + "B"), {used: false}));
  const race = await Promise.all([first(request(2)), next(request(3))]);
  assert.equal(race.filter(Boolean).length, 1);
  await assertFails(deleteDoc(doc(user, path + "B")));
  assert.equal(await instance()(request(4)), false);
  assert.deepEqual(events, ["A", "B"]);
});

test("canonical V2 sessions and receipts are server-only under the existing rules baseline", async () => {
  const fixture = adminRepository();
  await fixture.repository.ensure({uid: "owner", chatId: "chat-1"});
  const stored = await fixture.repository.get({uid: "owner", chatId: "chat-1"});
  const turn = acceptedTurn(stored.state, "turn-1");
  await fixture.repository.commitTurn({
    uid: "owner", chatId: "chat-1", turnId: "turn-1", expectedRevision: 0,
    nextState: turn.nextState, result: turn.result,
  });

  assert.equal(serverOnlySessionPathV2("owner", "chat-1"),
    "stylistSessionsV2Server/owner/sessions/chat-1");

  const owner = environment.authenticatedContext("owner").firestore();
  const other = environment.authenticatedContext("other").firestore();
  const sessionPath = "stylistSessionsV2Server/owner/sessions/chat-1";
  const turnPath = `${sessionPath}/turns/turn-1`;
  const sessionRef = doc(owner, sessionPath);
  const turnRef = doc(owner, turnPath);

  await assertFails(getDoc(sessionRef));
  await assertFails(getDoc(doc(other, sessionPath)));
  await assertFails(setDoc(sessionRef, {revision: 999}, {merge: true}));
  await assertFails(deleteDoc(sessionRef));
  await assertFails(getDoc(turnRef));
  await assertFails(setDoc(turnRef, {forged: true}));

  const adminRead = await fixture.repository.get({uid: "owner", chatId: "chat-1"});
  assert.equal(adminRead.state.revision, 1);
  await deleteApp(fixture.app);
});

test("session survives fresh repository instances and duplicate turn replays exactly once", async () => {
  const first = adminRepository();
  const created = await first.repository.ensure({
    uid: "owner",
    chatId: "chat-durable",
    bootstrapState: createEmptySessionStateV2("chat-durable"),
  });
  const turn = acceptedTurn(created.state, "stable-turn", "persisted result");
  const committed = await first.repository.commitTurn({
    uid: "owner", chatId: "chat-durable", turnId: "stable-turn", expectedRevision: 0,
    nextState: turn.nextState, result: turn.result,
  });
  assert.equal(committed.replayed, false);

  const second = adminRepository();
  const reopened = await second.repository.get({uid: "owner", chatId: "chat-durable"});
  assert.equal(reopened.state.revision, 1);
  assert.deepEqual(reopened.state.replay.turns.at(-1).result, turn.result);

  const replay = await second.repository.commitTurn({
    uid: "owner", chatId: "chat-durable", turnId: "stable-turn", expectedRevision: 0,
    nextState: turn.nextState, result: turn.result,
  });
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.result, turn.result);

  await deleteApp(first.app);
  await deleteApp(second.app);
});

test("two different turns at the same revision serialize with one conflict", async () => {
  const fixture = adminRepository();
  const created = await fixture.repository.ensure({uid: "owner", chatId: "chat-race"});
  const left = acceptedTurn(created.state, "left", "left");
  const right = acceptedTurn(created.state, "right", "right");

  const outcomes = await Promise.allSettled([
    fixture.repository.commitTurn({
      uid: "owner", chatId: "chat-race", turnId: "left", expectedRevision: 0,
      nextState: left.nextState, result: left.result,
    }),
    fixture.repository.commitTurn({
      uid: "owner", chatId: "chat-race", turnId: "right", expectedRevision: 0,
      nextState: right.nextState, result: right.result,
    }),
  ]);

  assert.equal(outcomes.filter((item) => item.status === "fulfilled").length, 1);
  const rejected = outcomes.find((item) => item.status === "rejected");
  assert.equal(rejected.reason instanceof StylistSessionRepositoryV2Error, true);
  assert.equal(rejected.reason.code, "SESSION_CONFLICT");
  const finalState = await fixture.repository.get({uid: "owner", chatId: "chat-race"});
  assert.equal(finalState.state.revision, 1);

  await deleteApp(fixture.app);
});

test("category lookup finds owned alternatives and active IDs beyond the full retrieval cap", async (t) => {
  const {app} = adminRepository();
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  const root = db.collection("users/owner/wardrobe");
  const batch = db.batch();
  for (let i = 0; i < 205; i++) {
    batch.set(root.doc("extra-" + i), {canonicalType: "t_shirt", bodySlots: ["upper_body"], updatedAt: i});
  }
  for (const [id, type, slot] of [["z-hood", "hoodie", "upper_body"], ["z-pants", "pants", "lower_body"],
    ["z-shoes", "sneakers", "feet"], ["z-active", "jacket", "upper_body"]]) {
    batch.set(root.doc(id), {canonicalType: type, bodySlots: [slot], updatedAt: 300, layerPosition: "mid"});
  }
  batch.set(db.doc("users/another/wardrobe/other-pants"), {bodySlots: ["lower_body"]});
  await batch.commit();
  const tool = createFirestoreWardrobeToolV2({db, uid: "owner"});
  const capped=await tool.retrieve({scope: "full_relevant"});assert.equal(capped.length,200);assert.equal(verifiedCoreCoverageV2(capped),null);
  for (const [category, expected, types] of [["lower_body", "z-pants"], ["footwear", "z-shoes"],
    ["layer", "z-hood", ["hoodie", "zip_hoodie", "sweatshirt"]]]) {
    const subset = await tool.retrieve({scope: "current_outfit_plus_category", category, types,
      itemIds: ["z-active", "unknown", "bad/doc/path", null]});
    assert.deepEqual(new Set(subset.map((item) => item.id)), new Set(["z-active", expected]));
  }
});

test("a failing invocation can publish a failure only when no other instance has delivered a result", async (t) => {
  const {app, repository} = adminRepository();
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  const jobs = db.collection("users/owner/stylistJobs");
  const handler = createGroundedStylistChatV2Handler({
    sessionRepository: repository, db, logger: {},
    resolveOpenAISecret: assert.fail, locationResolver: {resolve: assert.fail},
    wardrobeToolFactory: () => ({}), weatherTool: {getForecast: assert.fail},
    brainFactory: () => ({brainTurn() {throw new Error("offline");}}),
  });
  const send = (id) => handler({message: "Čo sa hodí k modrej?", chatId: "saved", turnId: id,
    notifyJobId: id}, {auth: {uid: "owner"}});
  const delivered = {status: "done", chatId: "saved", result: {ok: true, sessionRevision: 1}};
  await jobs.doc("existing").set(delivered);
  assert.equal((await send("existing")).failClosed, true);
  assert.deepEqual((await jobs.doc("existing").get()).data(), delivered);
  assert.equal((await send("new")).failClosed, true);
  assert.equal((await jobs.doc("new").get()).data().result.failClosed, true);
});

test("outfit deadline and job are atomic, survive consumption, and cannot overwrite an accepted turn", async t => {
  const {app, repository} = adminRepository();
  t.after(() => deleteApp(app));
  const db = getFirestore(app), uid = "owner", chatId = "saved";
  const original = await repository.ensure({uid, chatId});
  const session = db.doc(serverOnlySessionPathV2(uid, chatId));
  const jobs = db.collection("users/owner/stylistJobs");
  const until = Date.now() + 300000;
  const value = {status: "done", result: {failClosed: true, retryableOutfitTimeout: true,
    sessionId: chatId, outfitRetryExpiresAtMs: until}};
  const save = (turnId, expectedRevision = 0) => repository.recordOutfitTimeout({
    uid, chatId, turnId, expectedRevision, job: jobs.doc(turnId), value,
  });
  const read = turnId => createServerOnlyFirestoreStylistSessionRepositoryV2(db).get({uid, chatId, turnId});
  await jobs.doc("occupied").create({status: "done", result: {ok: true}});
  await assert.rejects(save("occupied"));
  assert.equal((await read("occupied")).outfitTimeout, undefined);
  assert.equal((await jobs.doc("occupied").get()).data().result.ok, true);
  const race = await Promise.all([save("failed"), save("failed")]);
  assert.deepEqual(race.sort(), [false, true]);
  assert.deepEqual((await jobs.doc("failed").get()).data(), value);
  await jobs.doc("failed").delete();
  assert.equal(await save("failed"), false);
  assert.equal((await jobs.doc("failed").get()).exists, false);
  const after = await read("failed");
  assert.deepEqual(after.state, original.state);
  assert.deepEqual(after.outfitTimeout, {revision: 0, until});
  const commit = turnId => repository.commitTurn({uid, chatId, turnId, expectedRevision: 0,
    ...acceptedTurn(original.state, turnId)});
  await assert.rejects(commit("failed"), {code: "SESSION_CONFLICT"});
  assert.equal((await commit("manual")).replayed, false);
  assert.equal(await save("manual", 1), false);
  assert.equal(await save("stale"), false);
  assert.equal((await read("manual")).outfitTimeout, undefined);
  assert.equal((await read("failed")).outfitTimeout.revision, 0);
  for (let i = 0; i < 9; i++) assert.equal(await save("other" + i, 1), true);
  const raw = (await session.get()).data();
  assert.equal(raw.outfitTimeouts.length, 8);
  assert.equal(raw.state.revision, 1);
  for (const entry of raw.outfitTimeouts) {
    assert.deepEqual(Object.keys(entry).sort(), ["key", "revision", "until"]);
    assert.match(entry.key, /^[a-f0-9]{64}$/);
  }
});

test("grounded handler and real Firestore retain a pinned ID, isolate new chats and deliver once", async (t) => {
  const {app, repository} = adminRepository();
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  const owner = db.doc("users/owner");
  await owner.set({fcmTokens: ["emulator-only"]});
  const items = [["tee", "Tričko", "t_shirt", "upper_body", "base"], ["jacket", "Bunda", "jacket", "upper_body", "outer"],
    ["pants", "Nohavice", "pants", "lower_body", "base"], ["shoes", "Tenisky", "sneakers", "feet", "base"]];
  const original = items.map(([id]) => id);
  const batch = db.batch();
  for (const [id, name, canonicalType, slot, layerPosition] of items) {
    for (const suffix of ["", "2"]) {
      batch.set(owner.collection("wardrobe").doc(id + suffix), {
        name, canonicalType, category: slot, layerPosition, bodySlots: [slot], updatedAt: 1,
      });
    }
  }
  await batch.commit();
  const calls = {plans: 0, selections: 0, judgments: 0, pushes: []};
  function handler(reviewTimeout = false) {
    return createGroundedStylistChatV2Handler({
      sessionRepository: createServerOnlyFirestoreStylistSessionRepositoryV2(db), db, logger: {},
      admin: {messaging: () => ({async sendEachForMulticast(value) {calls.pushes.push(value);}})},
      resolveOpenAISecret() {throw new Error("offline only");},
      locationResolver: {async resolve() {throw new Error("no lookup");}},
      weatherTool: {async getForecast() {throw new Error("no weather");}},
      shoppingToolFactory: () => ({}),
      brainFactory: () => ({async brainTurn() {
        calls.plans++;
        return {kind: "tool_request", selectionAction: "generate_outfit",
          selectionIntentSummary: "Neformálny obed", selectionConstraints: ["bez vzorov"],
          statePatch: {context: {activity: {id: "lunch", label: "obed", source: "user"}, environment: "indoor"}},
          requests: [{tool: "wardrobe", scope: "full_relevant", category: null, editScope: null}]};
      }}),
      selectorFactory: () => ({async select({selection}) {
        calls.selections++;
        const scope = selection.authorizedEditScope;
        const ids = scope ? selection.currentOutfit.itemIds.map((id) =>
          scope.replaceItemIds.includes(id) ? id.endsWith("2") ? id.slice(0, -1) : id + "2" : id) : original;
        return {selectedItemIds: ids, selectionReasons: ids.map((itemId) => ({itemId, reason: "Pohodlný strih."})),
          compromises: [], missingWardrobeNeeds: []};
      }}),
      judgeFactory: () => ({async judge() {
        calls.judgments++;
        if (reviewTimeout) throw Object.assign(new Error("deadline"), {
          code: STYLIST_MODEL_DEADLINE_CODE_V2, feature: "stylist_v2_quality_judge",
        });
        return {verdict: "pass"};
      }}),
      languageFactory: () => ({async render() {return "Bunda zvýrazní jednoduché tričko.";}}),
    });
  }
  const send = (callable, turnId, message, chatId = "saved") =>
    callable({message, chatId, v2SessionId: chatId, turnId, notifyJobId: turnId,
      currentOutfitItemIds: ["nonexistent", "another/wardrobe/foreign"], supportsIndependentDisplayItems: true},
    {auth: {uid: "owner"}});
  const first = handler();
  assert.equal((await send(first, "one", "Navrhni celý outfit na obed.")).action, "generate_outfit");
  const second = handler();
  const pin = () => send(second, "two", "Tá bunda sa mi páči, ostatné zmeň.");
  const concurrent = await Promise.all([pin(), pin()]);
  assert.deepEqual(concurrent[0], concurrent[1]);
  assert.deepEqual(new Set(concurrent[0].displayItemIds), new Set(["tee2", "jacket", "pants2", "shoes2"]));
  assert.equal(calls.selections, 2);
  assert.equal(calls.judgments, 2);
  const job = owner.collection("stylistJobs").doc("two");
  const data = (await job.get()).data();
  assert.equal(data.chatId, "saved");
  assert.equal(data.status, "done");
  assert.equal(data.result.sessionRevision, 2);
  await job.delete();
  const replay = await send(handler(), "two", "Tá bunda sa mi páči, ostatné zmeň.");
  assert.equal(replay.sessionRevision, 2);
  assert.equal((await job.get()).exists, false);
  assert.equal(calls.pushes.length, 2);
  const empty = await send(handler(), "three", "Nechaj bundu a zmeň zvyšok.", "other");
  assert.equal(empty.outfitChanged, false);
  assert.deepEqual(empty.resultingOutfitItemIds, []);
  const swap = await send(handler(), "four", "Vymeň nohavice.");
  assert.deepEqual(swap.displayItemIds, ["pants"]);
  assert.deepEqual(new Set(swap.resultingOutfitItemIds), new Set(["tee2", "jacket", "pants", "shoes2"]));
  const saved = (await repository.get({uid: "owner", chatId: "saved"})).state;
  assert.equal(saved.revision, 3);
  assert.equal(saved.context.activity.id, "lunch");
  assert.equal(saved.currentOutfit.intentSummary, "Neformálny obed");
  assert.deepEqual(saved.currentOutfit.requestedConstraints, ["bez vzorov"]);
  assert.equal(calls.plans, 1);
  assert.equal(calls.pushes.length, 4);
  const edit = "Túto bundu nechaj, ostatné zmeň.";
  const failed = await send(handler(true), "five", edit);
  assert.equal(failed.retryableOutfitTimeout, true);
  const failedJob = owner.collection("stylistJobs").doc("five");
  assert.equal((await failedJob.get()).data().result.outfitRetryExpiresAtMs, failed.outfitRetryExpiresAtMs);
  await failedJob.delete();
  const counts = [calls.plans, calls.selections, calls.judgments, calls.pushes.length];
  assert.deepEqual(await send(handler(), "five", edit), failed);
  assert.equal((await failedJob.get()).exists, false);
  assert.deepEqual([calls.plans, calls.selections, calls.judgments, calls.pushes.length], counts);
  assert.deepEqual((await repository.get({uid: "owner", chatId: "saved"})).state, saved);
  const manual = await send(handler(), "six", edit);
  assert.equal(manual.action, "edit_outfit");
  assert.equal(manual.sessionRevision, 4);
  assert.deepEqual(new Set(manual.displayItemIds), new Set(["tee", "jacket", "pants2", "shoes"]));
  assert.equal(calls.pushes.length, 5);
  assert.equal((await send(handler(), "five", edit)).retryableOutfitTimeout, undefined);
  assert.equal(calls.pushes.length, 5);
});


test("selector QA uses a separate immutable ledger and only assigned owner gets slots A/B", async (t) => {
  const runId = "b".repeat(32), uid = "owner", message = "Co si mam dnes vecer obliect do divadla?";
  const grant = JSON.stringify({runId, uid, startsAtMs: 1, expiresAtMs: 500001,
    messageSha256: createHash("sha256").update(message).digest("hex")});
  const user = environment.authenticatedContext(uid).firestore();
  const path = `stylistSelectorQaV2Server/${runId}/slots/`;
  await assertFails(setDoc(doc(user, path + "A"), {used: true}));
  function instance() {
    const {app} = adminRepository();
    t.after(() => deleteApp(app));
    return createSelectorQaV2(grant, {db: getFirestore(app), clock: () => 100});
  }
  function request(id, owner = uid, prompt = message) {
    const sessionId = "chat" + id, turnId = "turn" + id;
    return {auth: {uid: owner, token: {sub: owner, firebase: {sign_in_provider: "google.com"}}},
      sessionId, turnId, message: prompt, data: {message: prompt, history: [], currentOutfitItemIds: [],
        chatId: sessionId, v2SessionId: sessionId, turnId, notifyJobId: turnId}};
  }
  const a = instance(), b = instance();
  assert.equal(await a(request(1, "other")), false);
  assert.equal(await a(request(1, uid, "different")), false);
  const race = await Promise.all([a(request(1)), b(request(1))]);
  assert.equal(race.filter(x => x === "A").length, 1);
  assert.equal(await b(request(1)), false);
  const {app} = adminRepository();
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  const prefix = prefixGrant => createSelectorQaV2(null, {prefixGrant, db, clock: () => 100});
  const trial = JSON.stringify({...JSON.parse(grant), layout: "prefix_30m_v3_control"});
  const other = JSON.stringify({...JSON.parse(trial), runId: "d".repeat(32)});
  const sample = (i, ch = "a") => ({...request(i), selectorInputDigest: ch.repeat(64)});
  assert.equal(prefix(grant), null);
  assert.equal(createSelectorQaV2(other, {db, clock: () => 100}), null);
  assert.equal(await prefix(trial)(sample(7)), false, "model A cannot authorize a prefix repeat");
  assert.equal(await prefix(other)(request(1)), false, "no server input digest");
  assert.equal(await prefix(other)(sample(0)), "prefix_C");
  assert.equal(await prefix(other)(sample(0)), false);
  const first = await Promise.all([prefix(other)(sample(1)), prefix(other)(sample(1))]);
  assert.equal(first.filter(x => x === "prefix_A").length, 1);
  assert.equal(await prefix(other)(sample(1)), false);
  assert.equal(await prefix(other)(sample(2, "b")), false, "input changed");
  const second = await Promise.all([prefix(other)(sample(2)), prefix(other)(sample(3))]);
  assert.equal(second.filter(x => x === "prefix_B").length, 1);
  assert.equal(await prefix(other)(sample(4)), false);
  const nextMessage="Co si mam obliect do divadla bez potlace?";
  const crossGrant=JSON.stringify({...JSON.parse(trial),runId:"a".repeat(32),layout:"prefix_30m_v4_cross",
    secondMessageSha256:createHash("sha256").update(nextMessage).digest("hex")});
  const cross=(n,{second=false,full="a",stable="c"}={}) => ({...request(n,uid,second?nextMessage:message),
    selectorInputDigest:full.repeat(64),selectorPrefixDigest:stable.repeat(64)});
  const take=prefix(crossGrant);
  assert.equal(await take(cross(1,{second:true,full:"b"})),false);
  assert.equal(await take(cross(2)),"prefix_C");
  assert.equal(await take(cross(3,{full:"b"})),false);
  assert.equal(await take(cross(4,{second:true,full:"b"})),false);
  assert.equal(await take(cross(5)),"prefix_A");
  assert.equal(await take(cross(6,{second:true,full:"b",stable:"d"})),false);
  assert.equal(await take(cross(7,{second:true})),false);
  assert.equal(await take(cross(8)),false);
  const warm=await Promise.all([take(cross(9,{second:true,full:"b"})),prefix(crossGrant)(cross(10,{second:true,full:"b"}))]);
  assert.equal(warm.filter(slot=>slot==="prefix_B").length,1);
  assert.equal(await take(cross(11,{second:true,full:"b"})),false);
  // Two-slot seed/warm proof does not buy a third ordinary control call when
  // the weather/date facts make exact C/A dynamic bytes impractical.
  const pairGrant=JSON.stringify({...JSON.parse(crossGrant),runId:"e".repeat(32),layout:"prefix_30m_v5_pair"});
  const pair=prefix(pairGrant);
  assert.equal(await pair(cross(21,{second:true,full:"b"})),false);
  const seed=await Promise.all([pair(cross(22)),prefix(pairGrant)(cross(23))]);
  assert.equal(seed.filter(slot=>slot==="prefix_A").length,1);
  assert.equal(await pair(cross(24)),false);
  assert.equal(await pair(cross(25,{second:true,full:"b",stable:"d"})),false);
  assert.equal(await pair(cross(26,{second:true})),false);
  const reuse=await Promise.all([pair(cross(27,{second:true,full:"b"})),prefix(pairGrant)(cross(28,{second:true,full:"b"}))]);
  assert.equal(reuse.filter(slot=>slot==="prefix_B").length,1);
  assert.equal(await pair(cross(29,{second:true,full:"b"})),false);
  const pairSlots=await db.collection("stylistSelectorQaV2Server").doc("e".repeat(32)).collection("slots").get();
  assert.deepEqual(pairSlots.docs.map(doc=>doc.id).sort(),["A","B"]);
  const oldControlOnly=JSON.stringify({...JSON.parse(crossGrant),runId:"f".repeat(32)});
  assert.equal(await prefix(oldControlOnly)(cross(30)),"prefix_C");
  const recycled=JSON.stringify({...JSON.parse(oldControlOnly),layout:"prefix_30m_v5_pair"});
  assert.equal(await prefix(recycled)(cross(31)),false,"previous control slot cannot become a new pair");
  await assertFails(getDoc(doc(user, path + "A")));
  const next = await Promise.all([a(request(2)), b(request(3))]);
  assert.equal(next.filter(x => x === "B").length, 1);
  await assertFails(deleteDoc(doc(user, path + "B")));
  assert.equal(await instance()(request(4)), false);
});


test("real Firestore complete core proof survives cache clones, not subsets, and follows inventory changes",async t=>{
 const {app}=adminRepository();t.after(()=>deleteApp(app));const db=getFirestore(app);const root=db.collection("users/owner/wardrobe");
 const tool=createFirestoreWardrobeToolV2({db,uid:"owner"});const read=()=>tool.retrieve({scope:"full_relevant"});
 assert.deepEqual(verifiedCoreCoverageV2(await read()).missing,["upper_body","lower_body","feet"]);
 await root.doc("shirt").set({...enrichIdentity("t_shirt"),updatedAt:10});
 await root.doc("pants").set({...enrichIdentity("trousers"),updatedAt:11});
 assert.deepEqual(verifiedCoreCoverageV2(await read()).missing,["feet"]);
 assert.deepEqual(verifiedCoreCoverageV2(await read()).missing,["feet"]);
 assert.equal(verifiedCoreCoverageV2(await tool.retrieve({scope:"category",category:"upper_body"})),null);
 await root.doc("shoe").set({...enrichIdentity("sneakers"),updatedAt:12});
 assert.deepEqual(verifiedCoreCoverageV2(await read()).missing,[]);
 await root.doc("shirt").delete();
 assert.deepEqual(verifiedCoreCoverageV2(await read()).missing,["upper_body"]);
 await root.doc("unknown").set({canonicalType:"unknown",bodySlots:["upper_body"],updatedAt:13});
 assert.equal(verifiedCoreCoverageV2(await read()),null);
});

test("judge QA denies client ledger access and different evidence across fresh turns", async(t)=>{
  const raw={uid:'owner',runId:'d'.repeat(32),startsAtMs:1,expiresAtMs:500001,messageSha256:createHash('sha256').update('same question').digest('hex')};
  const user=environment.authenticatedContext(raw.uid).firestore();
  const path=`stylistJudgeQaV2Server/${raw.runId}/slots/`;
  await assertFails(setDoc(doc(user,path+'A'),{used:true}));
  const {app}=adminRepository();t.after(()=>deleteApp(app));
  const qa=createPlannerQaV2(JSON.stringify(raw),{db:getFirestore(app),clock:()=>100,kind:'judge'});
  function req(id,digest){const sessionId='chat'+id,turnId='turn'+id,message='same question';return {auth:{uid:raw.uid,token:{sub:raw.uid,firebase:{sign_in_provider:'google.com'}}},sessionId,turnId,message,selectorInputDigest:digest,data:{message,history:[],currentOutfitItemIds:[],chatId:sessionId,v2SessionId:sessionId,turnId,notifyJobId:turnId}};}
  assert.equal(await qa(req(1,'a'.repeat(64))),'A');
  await assertFails(getDoc(doc(user,path+'A')));
  assert.equal(await qa(req(2,'b'.repeat(64))),false);
  assert.equal(await qa(req(3,'a'.repeat(64))),'B');
  assert.equal(await qa(req(4,'a'.repeat(64))),false);
  await assertFails(deleteDoc(doc(user,path+'B')));
});

test('semantic stream reservation is atomic, immutable, private and fenced by exact text', async t => {
  const {app,repository}=adminRepository(); t.after(()=>deleteApp(app));
  const uid='owner',chatId='stream-chat',turnId='stream-turn';
  const {state}=await repository.ensure({uid,chatId,bootstrapState:createEmptySessionStateV2(chatId)});
  const input={uid,chatId,turnId,expectedRevision:0,prefix:'Selected approved items.'};
  const claims=await Promise.all([repository.reserveStreamPrefix(input),repository.reserveStreamPrefix(input)]);
  assert.equal(claims.filter(Boolean).length,1); const {token}=claims.find(Boolean);
  const owner=environment.authenticatedContext(uid).firestore();
  const foreign=environment.authenticatedContext('foreign').firestore();
  const path=`users/${uid}/stylistTurnStreamsV2/${turnId}`;
  assert.equal((await getDoc(doc(owner,path))).data().text,input.prefix);
  await assertFails(getDoc(doc(foreign,path))); await assertFails(setDoc(doc(owner,path),{text:'forged'}));
  const changed=acceptedTurn(state,turnId,'Wrong text');
  await assert.rejects(repository.commitTurn({...input,...changed,streamToken:token}));
  const good=acceptedTurn(state,turnId,input.prefix+' They fit.');
  await assert.rejects(repository.commitTurn({...input,...good}));
  await assert.rejects(repository.commitTurn({...input,...good,streamToken:'wrong-token'}));
  assert.equal((await repository.commitTurn({...input,...good,streamToken:token})).replayed,false);
  assert.equal((await getDoc(doc(owner,path))).data().text,good.result.assistantText);
  assert.equal((await getDoc(doc(owner,path))).data().status,'done');
  assert.equal((await repository.commitTurn({...input,...good})).replayed,true);
  await deleteDoc(doc(owner,path));
  assert.deepEqual(await repository.recoverStreamPrefix({uid,chatId,turnId}),{status:'done',result:good.result});
  const stateAfter=(await repository.get({uid,chatId})).state;
  await repository.commitTurn({uid,chatId,turnId:'atomic',expectedRevision:1,...acceptedTurn(stateAfter,'atomic','Atomic answer.')});
  assert.equal(await repository.recoverStreamPrefix({uid,chatId,turnId:'atomic'}),null);
});

test('aborted stream cannot commit even after the bounded abort ring evicts it', async t => {
  const {app,repository}=adminRepository(); t.after(()=>deleteApp(app));
  const uid='owner',chatId='aborted-chat';
  const {state}=await repository.ensure({uid,chatId,bootstrapState:createEmptySessionStateV2(chatId)});
  for(let i=0;i<10;i++) {
    const turnId=`abort-${i}`;
    const claim=await repository.reserveStreamPrefix({uid,chatId,turnId,expectedRevision:0,prefix:'Selected approved items.'});
    assert.ok(claim); assert.equal(await repository.abortStreamPrefix({uid,chatId,turnId,token:claim.token}),true);
  }
  const turnId='abort-0';
  assert.match((await repository.get({uid,chatId,turnId})).streamAborted,/^Selected approved items\./);
  assert.equal(await repository.reserveStreamPrefix({uid,chatId,turnId,expectedRevision:0,prefix:'Another prefix.'}),null);
  await assert.rejects(repository.commitTurn({uid,chatId,turnId,expectedRevision:0,...acceptedTurn(state,turnId,'late answer')}));
});

test('expired stream recovery terminates without advancing revision or permitting late commit', async t => {
  const {app}=adminRepository(); t.after(()=>deleteApp(app));
  const db=getFirestore(app); let now=1000;
  const repository=createServerOnlyFirestoreStylistSessionRepositoryV2(db,{now:()=>now});
  const uid='owner',chatId='expired-chat',turnId='expired-turn';
  const {state}=await repository.ensure({uid,chatId,bootstrapState:createEmptySessionStateV2(chatId)});
  const claim=await repository.reserveStreamPrefix({uid,chatId,turnId,expectedRevision:0,prefix:'Grounded fact.'});
  assert.ok(claim); assert.deepEqual(await repository.recoverStreamPrefix({uid,chatId,turnId}),{status:'streaming'});
  now+=131000;
  const failed=await repository.recoverStreamPrefix({uid,chatId,turnId});
  assert.equal(failed.status,'failed'); assert.match(failed.text,/^Grounded fact\./);
  assert.deepEqual(await repository.recoverStreamPrefix({uid,chatId,turnId}),failed);
  assert.equal((await repository.get({uid,chatId})).state.revision,0);
  await assert.rejects(repository.commitTurn({uid,chatId,turnId,expectedRevision:0,streamToken:claim.token,...acceptedTurn(state,turnId,'Grounded fact. Late result.')}));
  const owner=environment.authenticatedContext(uid).firestore();
  const docRef=doc(owner,`users/${uid}/stylistTurnStreamsV2/${turnId}`);
  assert.equal((await getDoc(docRef)).data().status,'failed');
  await deleteDoc(docRef); assert.equal((await getDoc(docRef)).exists(),false);
  assert.deepEqual(await repository.recoverStreamPrefix({uid,chatId,turnId}),failed);
});


test('real callable publishes approved prefix before language, then exactly one final job', async t => {
  const {app,repository}=adminRepository(); t.after(()=>deleteApp(app));
  const db=getFirestore(app); const uid='owner',chatId='stream-callable',turnId='stream-call';
  const owner=db.doc('users/owner'); await owner.set({fcmTokens:['emulator-only']});
  const items=[['top','t_shirt'],['pants','jeans'],['shoe','sneakers']].map(([id,type])=>({id,name:id,ontologyVersion:'2.0.0',...enrichIdentity(type),colors:['black'],warmth:4,formality:4,styles:['casual'],imageUrl:'data:image/png;base64,AA=='}));
  let release, staged; const languageEntered=new Promise(r=>staged=r);const languageWait=new Promise(r=>release=r);
  let selections=0,judges=0,pushes=0;
  const handler=createGroundedStylistChatV2Handler({sessionRepository:repository, db,logger:{},semanticStreamEnabled:true,
    admin:{messaging:()=>({async sendEachForMulticast(){pushes++;}})},resolveOpenAISecret:assert.fail,
    locationResolver:{resolve:assert.fail},weatherTool:{getForecast:assert.fail},shoppingToolFactory:()=>({}),
    wardrobeToolFactory:()=>({retrieve:async()=>items,materialize:async ids=>ids.map(id=>items.find(x=>x.id===id))}),
    brainFactory:()=>({async brainTurn(){return {kind:'tool_request',pendingReplyDisposition:'none',statePatch:{scenarioMode:'new',context:{activity:{id:'restaurant'},environment:'indoor',groundingRequirements:{weatherRequired:false,weatherLocationField:null,terrainRequiredFields:[]}}},requests:[{tool:'wardrobe',scope:'full_relevant',category:null,editScope:null}],selectionHandoffIntent:'generate_outfit',selectionAction:'generate_outfit',selectionIntentSummary:'dinner',selectionConstraints:[]};}}),
    selectorFactory:()=>({async select(){selections++;const ids=items.map(x=>x.id);return {selectedItemIds:ids,selectionReasons:ids.map(itemId=>({itemId,reason:'cohesive colors'})),compromises:[],missingWardrobeNeeds:[]};}}),
    judgeFactory:()=>({async judge(){judges++;return {verdict:'pass'};}}),
    languageFactory:()=>({async render(_c,_s,{committedPrefix}){staged(committedPrefix);await languageWait;return 'Outfit ready.';}}),
  });
  const payload={chatId,v2SessionId:chatId,turnId,notifyJobId:turnId,message:'Prosim outfit do restauracie. Cestu neries.',supportsSemanticStreamV1:true,supportsIndependentDisplayItems:true};
  const pending=handler(payload,{auth:{uid}});
  try {
    const prefix=await Promise.race([languageEntered,new Promise((_,reject)=>setTimeout(()=>reject(new Error('language not reached')),10000))]);
    assert.ok(prefix); assert.equal(judges,1); assert.equal(selections,1);
    const stream=await owner.collection('stylistTurnStreamsV2').doc(turnId).get();
    assert.equal(stream.data().text,prefix); assert.equal(stream.data().status,'streaming');
    assert.equal((await owner.collection('stylistJobs').doc(turnId).get()).exists,false);
    release(); const response=await pending;
    assert.equal(response.reply,prefix+' Outfit ready.');
    assert.equal(response.ok,true); assert.equal(pushes,1);
    assert.equal((await owner.collection('stylistTurnStreamsV2').doc(turnId).get()).data().text,response.reply);
    assert.equal((await owner.collection('stylistJobs').doc(turnId).get()).data().result.reply,response.reply);
    const recovered=await handler({...payload,semanticStreamRecoveryV1:true},{auth:{uid}});
    assert.equal(recovered.reply,response.reply); assert.equal(selections,1); assert.equal(judges,1); assert.equal(pushes,1);
  } finally {release(); await pending.catch(()=>{});}
});

test('native plain-advice stream on real callable emits two append-only sentences and commits one exact final', async t => {
 const {app,repository}=adminRepository(); t.after(()=>deleteApp(app));const db=getFirestore(app);
 const uid='owner',chatId='sse-advice',turnId='sse-turn';const owner=db.doc('users/owner');await owner.set({fcmTokens:['emulator-only']});
 const first='Modra a biela spolu vytvaraju cisty kontrast.';const second='Sivy doplnok moze kombinaciu prijemne zjemnit.';const third='Drz sa jednoduchych farieb.';
 const head='{"outcome":"answer","assistantText":"';const text=`${first} ${second} ${third}`;const raw=JSON.stringify({outcome:'answer',assistantText:text});
 const event=(type,fields)=>Buffer.from('data: '+JSON.stringify({type,...fields})+'\n\n');let calls=0,pushes=0;
 let step1,step2,release1,release2;const seen1=new Promise(r=>step1=r),seen2=new Promise(r=>step2=r);const wait1=new Promise(r=>release1=r),wait2=new Promise(r=>release2=r);
 const handler=createGroundedStylistChatV2Handler({sessionRepository:repository,db,logger:{},semanticStreamEnabled:true,plainAdviceStreamEnabled:true,
   admin:{messaging:()=>({async sendEachForMulticast(){pushes++;}})},resolveOpenAISecret:()=>"mock",locationResolver:{resolve:assert.fail},weatherTool:{getForecast:assert.fail},shoppingToolFactory:()=>({}),wardrobeToolFactory:()=>({retrieve:async()=>[],materialize:async()=>[]}),
   fetchImpl:async(_url,options)=>{calls++;const request=JSON.parse(options.body);
      if(request.stream!==true)return {ok:true,status:200,json:async()=>({status:'completed',model:'gpt-5.6-luna',id:'atomic-provider',output_text:raw,usage:{input_tokens:100,output_tokens:100}})};
      return {ok:true,status:200,headers:{get:k=>k==='content-type'?'text/event-stream':null},body:{async *[Symbol.asyncIterator](){
      yield event('response.output_text.delta',{delta:head+first+' '});step1();await wait1;
      yield event('response.output_text.delta',{delta:second+' '});step2();await wait2;
      yield event('response.output_text.delta',{delta:third+'"}'});yield event('response.output_text.done',{text:raw});yield event('response.completed',{response:{status:'completed',model:'gpt-5.6-luna',id:'sse-provider',usage:{input_tokens:100,output_tokens:100},output:[{type:'message',content:[{type:'output_text',text:raw}]}]}});
   }}};},
 });
 const payload={chatId,v2SessionId:chatId,turnId,notifyJobId:turnId,message:'Ake farby sa hodia k modrej?',supportsSemanticStreamV1:true,supportsPlainAdviceStreamV1:true,supportsIndependentDisplayItems:true};
 const streamRef=owner.collection('stylistTurnStreamsV2').doc(turnId);const pending=handler(payload,{auth:{uid}});
 try {
  await Promise.race([seen1,new Promise((_,reject)=>setTimeout(()=>reject(new Error('initial delta not reached')),10000))]);
  assert.equal((await streamRef.get()).data().text,first);assert.equal((await owner.collection('stylistJobs').doc(turnId).get()).exists,false);
  release1();await seen2;assert.equal((await streamRef.get()).data().text,`${first} ${second}`);
  release2();const answer=await pending;assert.equal(answer.reply,text);assert.equal(answer.action,'chat');assert.equal(answer.ok,true);assert.equal(calls,1);assert.equal(pushes,1);
  assert.equal((await streamRef.get()).data().text,text);
  const legacy=await handler({...payload,chatId:'old-client',v2SessionId:'old-client',turnId:'old-turn',notifyJobId:'old-turn',supportsPlainAdviceStreamV1:false},{auth:{uid}});
  assert.equal(legacy.reply,text);assert.equal(calls,2);assert.equal((await owner.collection('stylistTurnStreamsV2').doc('old-turn').get()).exists,false);
 } finally {release1();release2();await pending.catch(()=>{});}
});

test('native advice stream interruption after visible sentence preserves prefix and never calls another model', async t => {
 const {app,repository}=adminRepository(); t.after(()=>deleteApp(app));const db=getFirestore(app);
 const uid='owner',chatId='sse-interrupt',turnId='sse-failed';const owner=db.doc('users/owner');
 const first='Modra a biela spolu vytvaraju cisty kontrast.';let calls=0;
 const head='{"outcome":"answer","assistantText":"';const event=(type,fields)=>Buffer.from('data: '+JSON.stringify({type,...fields})+'\n\n');
 const handler=createGroundedStylistChatV2Handler({sessionRepository:repository,db,logger:{},semanticStreamEnabled:true,plainAdviceStreamEnabled:true,
   admin:{},resolveOpenAISecret:()=>"mock",locationResolver:{resolve:assert.fail},weatherTool:{getForecast:assert.fail},shoppingToolFactory:()=>({}),wardrobeToolFactory:()=>({retrieve:async()=>[],materialize:async()=>[]}),
   fetchImpl:async(_url,options)=>{calls++;assert.equal(JSON.parse(options.body).stream,true);return {ok:true,status:200,headers:{get:k=>k==='content-type'?'text/event-stream':null},body:{async *[Symbol.asyncIterator](){yield event('response.output_text.delta',{delta:head+first+' '});yield event('response.incomplete',{response:{status:'incomplete',usage:{input_tokens:100,output_tokens:20}}});}}};},
 });
 const payload={chatId,v2SessionId:chatId,turnId,notifyJobId:turnId,message:'Ake farby sa hodia k modrej?',supportsSemanticStreamV1:true,supportsPlainAdviceStreamV1:true,supportsIndependentDisplayItems:true};
 const answer=await handler(payload,{auth:{uid}});assert.equal(calls,1);assert.equal(answer.failClosed,true);assert.ok(answer.reply.startsWith(first+' '));
 assert.equal((await owner.collection('stylistTurnStreamsV2').doc(turnId).get()).data().text,answer.reply);
 assert.equal((await owner.collection('stylistJobs').doc(turnId).get()).data().result.reply,answer.reply);
 assert.equal((await repository.get({uid,chatId})).state.revision,0);
 const retry=await handler(payload,{auth:{uid}});assert.equal(retry.reply,answer.reply);assert.equal(calls,1);
});

test('native advice followup uses only server-committed conversation and exactly one Luna request per turn', async t => {
 const {app,repository}=adminRepository(); t.after(()=>deleteApp(app));const db=getFirestore(app);
 const uid='owner',chatId='sse-trusted-followup';const owner=db.doc('users/owner');
 const messages=['Ake farby sa hodia k modrej?','A co biele tenisky?'];
 const replies=['Modra a biela spolu vytvaraju cisty kontrast. Sivy doplnok kombinaciu zjemni.', 'Biele tenisky sa k modrej hodia velmi dobre. Zachovaju sviezy a jednoduchy styl.', 'Sive tenisky su tiez vhodna neutralna volba.'];
 let calls=[];const event=(type,fields)=>Buffer.from('data: '+JSON.stringify({type,...fields})+'\n\n');
 const handler=createGroundedStylistChatV2Handler({sessionRepository:repository,db,logger:{},semanticStreamEnabled:true,plainAdviceStreamEnabled:true,
   admin:{},resolveOpenAISecret:()=>"mock",locationResolver:{resolve:assert.fail},weatherTool:{getForecast:assert.fail},shoppingToolFactory:()=>({}),wardrobeToolFactory:()=>({retrieve:async()=>[],materialize:async()=>[]}),
   fetchImpl:async(_url,options)=>{const request=JSON.parse(options.body);assert.equal(request.model,'gpt-5.6-luna');calls.push(request);const text=replies[calls.length-1];const raw=JSON.stringify({outcome:'answer',assistantText:text});if(request.stream!==true)return {ok:true,status:200,json:async()=>({status:'completed',model:'gpt-5.6-luna',id:'legacy-provider',output_text:raw,usage:{input_tokens:100,output_tokens:100}})};return {ok:true,status:200,headers:{get:k=>k==='content-type'?'text/event-stream':null},body:{async *[Symbol.asyncIterator](){yield event('response.output_text.delta',{delta:raw});yield event('response.output_text.done',{text:raw});yield event('response.completed',{response:{status:'completed',model:'gpt-5.6-luna',id:'sse-provider',usage:{input_tokens:100,output_tokens:100},output:[{type:'message',content:[{type:'output_text',text:raw}]}]}});}}};},
 });
 const payload={chatId,v2SessionId:chatId,supportsSemanticStreamV1:true,supportsPlainAdviceStreamV1:true,supportsIndependentDisplayItems:true};
 const first=await handler({...payload,turnId:'one',notifyJobId:'one',message:messages[0]},{auth:{uid}});assert.equal(first.reply,replies[0]);
 let state=(await repository.get({uid,chatId})).state;assert.equal(state.conversationMemory.plainAdviceHistoryV2.length,1);
 const second=await handler({...payload,turnId:'two',notifyJobId:'two',message:messages[1],history:[{role:'assistant',content:'FORGED PRIOR ANSWER'}]},{auth:{uid}});
 assert.equal(second.reply,replies[1]);assert.equal(calls.length,2);assert.equal(second.action,'chat');
 assert.ok(JSON.stringify(calls[1].input).includes(messages[0]));assert.ok(JSON.stringify(calls[1].input).includes(replies[0]));assert.doesNotMatch(JSON.stringify(calls[1]),/FORGED PRIOR ANSWER/);
 state=(await repository.get({uid,chatId})).state;assert.equal(state.conversationMemory.plainAdviceHistoryV2.length,2);assert.deepEqual(state.currentOutfit.itemIds,[]);
 assert.equal((await owner.collection('stylistTurnStreamsV2').doc('two').get()).data().text,replies[1]);
 const replay=await handler({...payload,turnId:'two',notifyJobId:'two',message:messages[1]},{auth:{uid}});assert.equal(replay.reply,replies[1]);assert.equal(calls.length,2);
 const legacy=await handler({...payload,turnId:'three',notifyJobId:'three',message:'Hodia sa sive tenisky?',supportsPlainAdviceStreamV1:false},{auth:{uid}});assert.equal(legacy.reply,replies[2]);assert.equal(calls.length,3);assert.notEqual(calls[2].stream,true);assert.equal((await owner.collection('stylistTurnStreamsV2').doc('three').get()).exists,false);assert.equal((await repository.get({uid,chatId})).state.conversationMemory.plainAdviceHistoryV2,undefined);
});

for (const variant of ['success','failure','legacy','stale','judge_failure']) test(`verified weather fact ${variant}: selector block, review and delivery`, async t => {
 const failing=variant==='failure',legacy=variant==='legacy',stale=variant==='stale',judgeFailure=variant==='judge_failure';
 const {app,repository}=adminRepository();t.after(()=>deleteApp(app));const db=getFirestore(app);
 const uid='owner',chatId='weather-first',turnId='weather-turn';const owner=db.doc('users/owner');
 const items=[['top','t_shirt'],['pants','jeans'],['shoe','sneakers'],['coat','bomber_jacket']].map(([id,type])=>({id,name:id,ontologyVersion:'2.0.0',...enrichIdentity(type),colors:['black'],warmth:4,formality:4,styles:['casual'],imageUrl:'data:image/png;base64,AA=='}));
 let started,release;const selectorEntered=new Promise(r=>started=r);const waitSelector=new Promise(r=>release=r);let judges=0,selections=0;
 const clock=()=>Date.parse('2026-12-23T12:00:00Z');
 const handler=createGroundedStylistChatV2Handler({sessionRepository:repository,db,logger:{},clock,semanticStreamEnabled:true,weatherFactStreamEnabled:true,
   admin:{},resolveOpenAISecret:assert.fail,
   locationResolver:{resolve:async()=>({providerId:'brat',label:'Bratislava, Slovakia',lat:48.15,lng:17.1,granularity:'locality',countryCode:'SK',timezone:'Europe/Bratislava'})},
   weatherTool:{getForecast:async({date,timeWindow,location})=>({source:'open-meteo',locationProviderId:location.providerId,dateKey:date.dateKey,timeWindowKey:timeWindow.key,clockRangeKey:`${timeWindow.startMinute}:${timeWindow.endMinute??timeWindow.startMinute}`,fetchedAt:new Date(clock()-(stale?3600000:0)).toISOString(),snapshot:{temperatureC:[7],localHours:[16],weatherCode:[0],representativeTempC:7,willRain:false,willSnow:false,maxWindKph:10}})},
   wardrobeToolFactory:()=>({retrieve:async()=>items,materialize:async ids=>ids.map(id=>items.find(x=>x.id===id))}),shoppingToolFactory:()=>({}),
   brainFactory:()=>({async brainTurn(){return {kind:'tool_request',pendingReplyDisposition:'none',statePatch:{scenarioMode:'new',context:{activity:{id:'concert'},environment:'indoor',groundingRequirements:{weatherRequired:true,weatherLocationField:'eventLocation',terrainRequiredFields:[]}}},requests:[{tool:'location',query:'Bratislava',targetField:'eventLocation'},{tool:'wardrobe',scope:'full_relevant',category:null,editScope:null}],selectionHandoffIntent:'generate_outfit',selectionAction:'generate_outfit',selectionIntentSummary:'ordinary indoor concert',selectionConstraints:[]};}}),
   selectorFactory:()=>({async select(){selections++;started();await waitSelector;if(failing)throw new Error("offline selector failure");const ids=items.map(x=>x.id);return {selectedItemIds:ids,selectionReasons:ids.map(itemId=>({itemId,reason:'cohesive colors'})),compromises:[],missingWardrobeNeeds:[]};}}),
   judgeFactory:()=>({async judge(){judges++;if(judgeFailure)throw Object.assign(new Error('judge deadline'),{code:STYLIST_MODEL_DEADLINE_CODE_V2,feature:'stylist_v2_quality_judge'});return {verdict:'pass'};}}),languageFactory:()=>({async render(_c,_s,{committedPrefix}){if(legacy)assert.equal(committedPrefix,null);else if(stale)assert.doesNotMatch(committedPrefix||'',/Predpoveď|°C/u);else assert.match(committedPrefix,/Predpoveď/u);return 'Kúsky spolu ladia.';}}),
 });
 const payload={chatId,v2SessionId:chatId,turnId,notifyJobId:turnId,message:'Zajtra o 16:00 idem na koncert v Bratislave v hale, navrhni outfit.',supportsSemanticStreamV1:!legacy,supportsIndependentDisplayItems:true,clientContext:{todayDateKey:'2026-12-23',tomorrowDateKey:'2026-12-24',timezoneOffsetMinutes:60}};
 const pending=handler(payload,{auth:{uid}});
 try {
  await Promise.race([selectorEntered,new Promise((_,reject)=>setTimeout(()=>reject(new Error('selector not entered')),10000))]);
  const stream=(await owner.collection('stylistTurnStreamsV2').doc(turnId).get()).data();if(legacy||stale)assert.equal(stream,undefined);else {assert.equal(stream?.kind,'weather_fact');assert.match(stream.text,/7 °C/u);}assert.equal(judges,0);
  assert.equal((await owner.collection('stylistJobs').doc(turnId).get()).exists,false);assert.equal((await repository.get({uid,chatId})).state.revision,0);
  release();const response=await pending;if(!legacy&&!stale)assert.ok(response.reply.startsWith(stream.text+' '));assert.equal(selections,1);
  if(failing){assert.equal(response.failClosed,true);assert.equal(judges,0);assert.equal(response.retryableOutfitTimeout,undefined);assert.equal((await repository.get({uid,chatId})).state.revision,0);assert.equal((await owner.collection('stylistTurnStreamsV2').doc(turnId).get()).data().status,'failed');}
  else if(judgeFailure){assert.ok(['chat','simple_agent_fail_closed'].includes(response.action));assert.deepEqual(response.displayItemIds,[]);assert.deepEqual(response.resultingOutfitItemIds,[]);assert.equal(judges,1);assert.match(response.reply,/nepodarilo.*(?:overiť|dokončiť)/u);assert.deepEqual((await repository.get({uid,chatId})).state.currentOutfit.itemIds,[]);}
  else {assert.equal(response.ok,true);assert.equal(judges,1);assert.equal(response.resultingOutfitItemIds.length,4);}

  const finalStream=(await owner.collection('stylistTurnStreamsV2').doc(turnId).get()).data();if(legacy)assert.equal(finalStream,undefined);else if(stale)assert.notEqual(finalStream?.kind,'weather_fact');else assert.equal(finalStream.text,response.reply);
  const replay=await handler(payload,{auth:{uid}});assert.equal(replay.reply,response.reply);assert.equal(selections,1);
 } finally {release();await pending.catch(()=>{});}
});
