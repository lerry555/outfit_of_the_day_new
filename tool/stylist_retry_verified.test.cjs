"use strict";

// Synthetic data only. Same onCall/run entry and model adapters as the Android callable.
// The virtual delays are assumptions for comparing the critical path, never phone timings.
const test = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {createRequire} = require("node:module");
const app = createRequire(require("node:path").resolve("tool/stylist_chat_benchmark.cjs"));
const functions = createRequire(app.resolve("../functions/package.json"))("firebase-functions/v1");
function wardrobe() {
  const {enrichIdentity} = app("../functions/wardrobe_ontology_v2");
  const types = ["dress_shirt", "trousers", "sneakers", "denim_jacket", "chinos", "t_shirt", "jeans", "hoodie"];
  const names = ["Košeľa", "Nohavice", "Tenisky", "Bunda", "Chinos", "Tričko", "Džínsy", "Mikina"];
  return Array.from({length: 48}, (_, i) => {
    const id = "demo-garment-" + String(i).padStart(6, "0"), k = i % types.length;
    const meta = enrichIdentity(types[k]);
    const category = ({upper_body: "tops", lower_body: "bottoms", feet: "footwear"})[meta.bodySlots[0]];
    const storagePath = "wardrobe/demo/" + id + ".jpg";
    const path = "wardrobe_ai_candidates/demo/" + id + "/approved/cutout.png";
    return {id, ...meta, category, mainGroup: category, subCategory: types[k], name: names[k] + " " + i,
      updatedAt: 100 + i, colors: [["white", "navy", "gray", "blue"][i % 4]], warmth: 2,
      formality: [0, 1, 4].includes(k) ? 6 : 2, styles: ["classic"], seasons: ["spring", "autumn"], storagePath,
      catalogPhoto: {state: "APPROVED", displayEligible: true, sourceOwnerId: "demo", sourceStoragePath: storagePath,
        sourceSha256: "1".repeat(64), candidateStoragePath: path, candidateSha256: "2".repeat(64),
        candidateImageUrl: "https://firebasestorage.googleapis.com/v0/b/demo.invalid/o/" + encodeURIComponent(path) + "?alt=media",
        validation: {practicalRecognizabilityVerdict: "ACCEPT", catalogQualityVerdict: "PASS", overallVerdict: "PASS"},
        cutoutVersion: "contrast-v2", catalogInputSha256: "3".repeat(64)}};
  });
}


const {offlineDatabase} = app("./stylist_chat_benchmark.cjs");
const {createGroundedStylistChatV2Handler} = app("../functions/stylist/v2/stylist_production_grounding_guard_v2");
const {createServerOnlyFirestoreStylistSessionRepositoryV2} = app("../functions/stylist/v2/server_only_stylist_session_repository_v2");
const {clearWardrobeCacheV2} = app("../functions/stylist/v2/firestore_wardrobe_tool_v2");
const sha = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const start = Date.parse("2026-09-10T09:30:00Z");
const city = {label: "Bratislava", providerId: "demo-city", lat: 48.15, lng: 17.1,
  granularity: "locality", countryCode: "SK", timezone: "Europe/Bratislava"};
const auth = {uid: "demo", token: {sub: "demo", firebase: {sign_in_provider: "google.com"}}};
const ids = [0, 1, 2, 3];
const stageNames = ["one_brain_tools", "outfit_selection", "outfit_quality_judgment", "language"];
const times = [5000, 9000, 5000, 2500];
const spin = () => new Promise(setImmediate);
function fixture(t, {activity = "concert", environment = null, repair = false, rejected = false,
  block = null, geo = city, weatherFailure = false} = {}) {
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: start});
  clearWardrobeCacheV2();
  const rows = wardrobe(), item = n => rows[n].id;
  const calls = [], io = [], events = [], locations = [], forecasts = [], failures = [];
  const db = offlineDatabase(async op => io.push(op), rows);
  const repository = createServerOnlyFirestoreStylistSessionRepositoryV2(db, {now: Date.now});
  const log = (name, data) => events.push({name, data});
  let original, question, counter = 0, selections = 0, reviews = 0;
  const create = () => createGroundedStylistChatV2Handler({
    db, sessionRepository: repository, clock: Date.now, newDirectPlannerEnabled: true,
    admin: {messaging: () => ({sendEachForMulticast: async () => io.push("push")})},
    logger: {info: log, warn: log}, resolveOpenAISecret: () => "offline",
    locationResolver: {resolve: async q => {
      locations.push(q);
      if (!/^Bratislav[ae]$/u.test(q)) return null;
      return geo;
    }},
    weatherTool: {getForecast: async ({location, date, timeWindow, surfaceHistory}) => {
      forecasts.push([location.providerId, date.dateKey, timeWindow.key, !!surfaceHistory]);
      if (weatherFailure) throw Error("offline fixture");
      return {locationProviderId: location.providerId, dateKey: date.dateKey,
        clockRangeKey: timeWindow.startMinute == null ? null : timeWindow.startMinute + ":" + timeWindow.endMinute,
        timeWindowKey: timeWindow.key, source: "open-meteo", fetchedAt: new Date().toISOString(),
        snapshot: {representativeTempC: 17, minTempC: 16, maxTempC: 18, maxWindKph: 8, willRain: false,
          ...(surfaceHistory ? {groundHistory: {days: 4, rainMm: 18, wetDays: 3, snowfallCm: 0}} : {})}};
    }},
    fetchImpl: async (_, options) => {
      const body = JSON.parse(options.body), name = body.text.format.name.replace(/^stylist_v2_/, "");
      const content = body.input.at(-1).content;
      const data = JSON.parse(typeof content === "string" ? content : content[0].text);
      const images = Array.isArray(content) ? content.filter(c => c.type === "input_image").length : 0;
      calls.push({name, model: body.model, images, data, hash: sha(body), id: options.headers["X-Client-Request-Id"]});
      if (block?.(name, reviews)) return new Promise((_, reject) =>
        options.signal.addEventListener("abort", () => reject(options.signal.reason), {once: true}));
      t.mock.timers.tick(times[stageNames.indexOf(name)] || 0);
      const reason = "Tmavý odtieň ladí so zvyškom outfitu.";
      let output;
      if (name === "one_brain_tools") {
        output = {kind: "tool_request", action: "chat", assistantText: "Rozumiem.", scenarioMode: "current",
          pendingReplyDisposition: question ? "answer" : "none", selectionHandoffIntent: "generate_outfit",
          selectionAction: "generate_outfit", selectionIntentSummary: original, selectionConstraints: ["bez potlače"],
          wardrobeScope: "full_relevant", locationQuery: null, locationTargetField: null,
          replaceItemIds: [], retainItemIds: [], allowedSlots: [], allowedCategories: [],
          patch: question ? {} : {activityId: activity, activityLabel: activity, environment,
            replaceGroundingRequirements: true, weatherRequired: true, weatherLocationField: "eventLocation"}};
      } else if (name === "outfit_selection") {
        const selected = (repair && selections++ ? [0, 4, 2, 3] : ids).map(item);
        output = {selectedItemIds: selected, selectionReasons: selected.map(itemId => ({itemId, reason})),
          compromises: [], missingWardrobeNeeds: []};
      } else if (name === "single_replacement") {
        output = {replacementItemId: data.singleReplacement.candidateIds[0], reason,
          compromises: [], missingWardrobeNeeds: []};
      } else if (name === "pinned_replacements") {
        const changes = {};
        for (const group of data.pinnedEdit.groups) for (const id of group.replaceItemIds) {
          changes[id] = {candidateId: group.candidateIds[0] || null, reason};
        }
        output = {changes, compromises: [], missingWardrobeNeeds: []};
      } else if (name.endsWith("quality_judgment")) {
        reviews++;
        output = rejected || (repair && reviews === 1) ?
          {verdict: "retry", problems: ["Strih spodnej časti."], retryGuidance: "Zvoľ iné nohavice."} :
          {verdict: "pass", problems: [], retryGuidance: null};
      } else if (name === "language") {
        output = {assistantText: "Košeľa a nohavice farebne ladia. Bundu si môžeš podľa potreby odložiť."};
      } else {
        failures.push(name);
        throw Error("unexpected model stage");
      }
      return {status: 200, ok: true, json: async () => ({status: "completed", output_text: JSON.stringify(output)})};
    },
  });
  const build = () => functions.region("us-east1").runWith({timeoutSeconds: 120, memory: "512MB"}).https.onCall(create());
  let call = build();
  const state = async () => (await repository.get({uid: "demo", chatId: "demo-session"}))?.state;
  const send = async (message, extra = {}) => {
    original ||= message;
    const turnId = "job-" + ++counter;
    const result = await call.run({chatId: "demo-session", v2SessionId: "demo-session", turnId,
      notifyJobId: turnId, message, history: [], currentOutfitItemIds: [], supportsIndependentDisplayItems: true,
      shoppingEnabled: true, clientContext: {todayDateKey: "2026-09-10", tomorrowDateKey: "2026-09-11",
        timezoneOffsetMinutes: 120}, ...extra}, {auth});
    question = (await state())?.conversationMemory.pendingQuestion;
    assert.deepEqual(failures, []);
    return result;
  };
  return {calls, events, io, send, state, forecasts, locations, item, restart: () => {call = build();}};
}

const cases = [
  ["concert", "Zajtra o 16:00 idem na koncert v Bratislave, čo si mám obliecť bez potlače?", "V hale.", null, false],
];
for (const pin of [false, true]) for (const judge of [false, true]) {
  test("two header deadlines " + (pin ? "pinned" : "trousers") + (judge ? " review" : " selector"), async t => {
    let blocked = false;
    const selector = pin ? "pinned_replacements" : "single_replacement";
    const f = fixture(t, {block: name => blocked && (judge ? name.endsWith("quality_judgment") : name === selector)});
    await f.send(cases[0][1]);
    const before = await f.send(cases[0][2]);
    const saved = await f.state();
    assert.equal(before.action, "generate_outfit");
    assert.deepEqual(f.calls.filter(c => ["outfit_selection","outfit_quality_judgment"].includes(c.name)).map(c => c.images), [24, 16]);
    const edit = pin ? "Túto bundu nechaj, ostatné zmeň." : "Vymeň len nohavice.";
    const payload = {currentOutfitItemIds: before.resultingOutfitItemIds};
    const n = f.calls.length;
    blocked = true;
    const pending = f.send(edit, payload);
    await spin();
    for (const ms of [judge ? 22000 : 26000, 20000]) {
      t.mock.timers.tick(ms);
      await spin();
    }
    const failed = await pending;
    const after = await f.state();
    const attempts = f.calls.slice(n);
    const phases = f.events.filter(e => e.name === "STYLIST_V2_PROVIDER_DEADLINE_PHASE").map(e => e.data.phase);
    console.log("RETRY_METRICS", JSON.stringify({pin, judge, phases, stages: attempts.map(a=>a.name),
      result:failed.action, retry:failed.retryableOutfitTimeout === true, delta:after.revision-saved.revision,
      cards:failed.displayItemIds.length, changed:failed.outfitChanged}));
    assert.deepEqual(phases, ["response_headers", "response_headers"]);
    assert.equal(attempts.at(-2).hash, attempts.at(-1).hash);
    assert.notEqual(attempts.at(-2).id, attempts.at(-1).id);
    assert.equal(failed.retryableOutfitTimeout, true);
    assert.equal(failed.outfitRetryExpiresAtMs, Date.now() + 300000);
    assert.equal(failed.failClosed, true);
    assert.equal(failed.outfitChanged, false);
    assert.equal(failed.quickReplyMode, "none");
    assert.deepEqual(failed.displayItemIds, []);
    assert.deepEqual(after, saved);
    const m = f.calls.length;
    blocked = false;
    const replay = await f.send(edit, {...payload, turnId:"job-3", notifyJobId:"job-3"});
    assert.deepEqual(replay, failed);
    assert.equal(f.calls.length, m);
    const done = await f.send(edit, payload);
    assert.equal(done.action, "edit_outfit");
    assert.equal(f.calls[m].hash, f.calls[n].hash);
    assert.deepEqual(done.resultingOutfitItemIds.filter(id => before.resultingOutfitItemIds.includes(id)).sort(),
      (pin ? [3] : [0, 2, 3]).map(f.item).sort());
    assert.equal((await f.state()).currentOutfit.intentSummary, saved.currentOutfit.intentSummary);
    assert.equal((await f.state()).revision, saved.revision + 1);
  });
}
for (const cold of [true,false]) test("terminal job redelivery " + (cold?"fresh instance":"after 91s"), async t => {
  let blocked=false;
  const f=fixture(t,{block: name => blocked && name === "single_replacement"});
  await f.send(cases[0][1]);
  const first=await f.send(cases[0][2]);
  const original=await f.state();
  const msg="Vymeň len nohavice.";
  const opts={turnId:"job-3",notifyJobId:"job-3",currentOutfitItemIds:first.resultingOutfitItemIds};
  blocked=true;
  const pending=f.send(msg,opts);
  await spin();
  for(const ms of [26000,20000]) {t.mock.timers.tick(ms);await spin();}
  const failure=await pending;
  assert.equal(failure.retryableOutfitTimeout,true);
  assert.deepEqual(await f.state(),original);
  const n=f.calls.length;
  blocked=false;
  if (cold) f.restart(); else t.mock.timers.tick(91000);
  const duplicate=await f.send(msg,opts);
  console.log("REPLAY_METRICS",JSON.stringify({cold, stages:f.calls.slice(n).map(c=>c.name),result:duplicate.action,
    changed:duplicate.outfitChanged,delta:(await f.state()).revision-original.revision}));
  assert.equal(f.calls.length,n);
  assert.deepEqual(await f.state(),original);
  assert.deepEqual(duplicate,failure);
});

test("approved two-turn outfit uses one planner overall and keeps the full selection and review", async t => {
  const f=fixture(t);
  await f.send(cases[0][1]);
  assert.deepEqual(f.calls.map(c=>c.name),["one_brain_tools"]);
  const result=await f.send(cases[0][2]);
  const calls=f.calls;
  console.log("NORMAL_METRICS",JSON.stringify({stages:calls.map(c=>c.name),images:calls.map(c=>c.images),
    candidates:calls.find(c=>c.name==="outfit_selection").data.candidateItems.length,
    inputs:sha(calls.map(c=>c.hash)), reply:sha(result), operations:f.io}));
  assert.equal(result.outfitChanged,true);
  assert.deepEqual(calls.map(c=>c.name),stageNames);
  assert.deepEqual(calls.map(c=>c.images),[0,24,16,0]);
});

for (const newer of [false,true]) test("old delivery cannot revive an expired offer or supersede a later turn " + newer, async t => {
  let blocked=false;
  const f=fixture(t,{block: name => blocked && name === "pinned_replacements"});
  await f.send(cases[0][1]);
  const first=await f.send(cases[0][2]);
  const msg="Nechaj bundu a zmeň zvyšok.";
  const opts={turnId:"job-3",notifyJobId:"job-3",currentOutfitItemIds:first.resultingOutfitItemIds};
  blocked=true;
  const pending=f.send(msg,opts);
  await spin();
  for(const ms of [26000,20000]) {t.mock.timers.tick(ms);await spin();}
  const failure=await pending;
  assert.equal(failure.retryableOutfitTimeout,true);
  blocked=false;
  if (newer) {
    const explicit=await f.send(msg,{currentOutfitItemIds:first.resultingOutfitItemIds});
    assert.equal(explicit.action,"edit_outfit");
  } else t.mock.timers.tick(300001);
  const original=await f.state(), n=f.calls.length, pushes=f.io.filter(x=>x==="push").length;
  for (const fresh of [false,true]) {
    if (fresh) f.restart();
    const stale=await f.send(msg,opts);
    assert.equal(stale.failClosed,true);
    assert.equal(stale.retryableOutfitTimeout,undefined);
    assert.equal(stale.outfitRetryExpiresAtMs,undefined);
    assert.deepEqual(stale.displayItemIds,[]);
    assert.deepEqual(await f.state(),original);
    assert.equal(f.calls.length,n);
    assert.equal(f.io.filter(x=>x==="push").length,pushes);
  }
});
