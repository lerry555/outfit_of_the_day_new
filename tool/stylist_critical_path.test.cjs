"use strict";

// Synthetic data only. Same onCall/run entry and model adapters as the Android callable.
// The virtual delays are assumptions for comparing the critical path, never phone timings.
const test = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {createRequire} = require("node:module");
const functions = createRequire(require.resolve("../functions/package.json"))("firebase-functions/v1");
const {wardrobe} = require("./stylist_compact_ab.cjs");
const {offlineDatabase} = require("./stylist_chat_benchmark.cjs");
const {createGroundedStylistChatV2Handler} = require("../functions/stylist/v2/stylist_production_grounding_guard_v2");
const {createServerOnlyFirestoreStylistSessionRepositoryV2} = require("../functions/stylist/v2/server_only_stylist_session_repository_v2");
const {clearWardrobeCacheV2} = require("../functions/stylist/v2/firestore_wardrobe_tool_v2");
const sha = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const start = Date.parse("2026-09-10T09:30:00Z");
const city = {label: "Bratislava", providerId: "demo-city", lat: 48.15, lng: 17.1,
  granularity: "locality", countryCode: "SK", timezone: "Europe/Bratislava"};
const auth = {uid: "demo", token: {sub: "demo", firebase: {sign_in_provider: "google.com"}}};
const ids = [0, 1, 2, 3];
const stageNames = ["one_brain_tools", "outfit_selection", "outfit_quality_judgment", "language"];
const times = [5000, 9000, 5000, 2500];
const spin = () => new Promise(setImmediate);
function fixture(t, {activity = "concert", environment = null, repair = false, rejected = false, noBrief = null, noCorrectionSummary = false,
  block = null, geo = city, weatherFailure = false, weatherOverrides = {}, firstVenueFastPath = false, selectionGaps = null, selectorPrefixQaGrant = null} = {}) {
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: start});
  clearWardrobeCacheV2();
  const rows = wardrobe(), item = n => rows[n].id;
  const calls = [], io = [], events = [], locations = [], forecasts = [], failures = [];
  const db = offlineDatabase(async op => io.push(op), rows);
  const repository = createServerOnlyFirestoreStylistSessionRepositoryV2(db, {now: Date.now});
  const log = (name, data) => events.push({name, data});
  let original, question, counter = 0, selections = 0, reviews = 0;
  const handler = createGroundedStylistChatV2Handler({
    db, sessionRepository: repository, clock: Date.now, newDirectPlannerEnabled: true, explicitEventQuestionFastPathEnabled: firstVenueFastPath, selectorPrefixQaGrant,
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
        snapshot: {representativeTempC: 17, minTempC: 16, maxTempC: 18, maxWindKph: 8, willRain: false, ...weatherOverrides,
          ...(surfaceHistory ? {groundHistory: {days: 4, rainMm: 18, wetDays: 3, snowfallCm: 0}} : {})}};
    }},
    fetchImpl: async (_, options) => {
      const body = JSON.parse(options.body), name = body.text.format.name.replace(/^stylist_v2_/, "");
      const content = body.input.at(-1).content;
      const data = JSON.parse(typeof content === "string" ? content : content[0].text);
      const images = Array.isArray(content) ? content.filter(c => c.type === "input_image").length : 0;
      const plannerSize = name === "one_brain_tools" ? {
        bytes: Buffer.byteLength(options.body), schema: Buffer.byteLength(JSON.stringify(body.text.format.schema)),
        user: Buffer.byteLength(JSON.stringify(data)), instructions: Buffer.byteLength(JSON.stringify(body.input[0])),
        requestCopies: JSON.stringify(data).split(JSON.stringify(data.request.latestUserInput)).length - 1,
      } : null;
      calls.push({name, model: body.model, images, data, hash: sha(body), plannerSize, id: options.headers["X-Client-Request-Id"]});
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
        if (noBrief) {
          // A PLAN_SCHEMA-compliant non-mutating clarification deliberately
          // carries no selector summary. The next call cannot infer omitted facts.
          const ask = noBrief === "clarify" && !question;
          const text = "Bude to vonku alebo vnútri?";
          Object.assign(output, {
            action: "none", scenarioReferenceId: null, contextualLocationCue: null, wardrobeCategory: null, allowRemovalOnly: false,
            clarificationField: null, clarificationQuestion: ask ? text : null, locationTargetField: "none",
            selectionIntentSummary: question ? "Koncert" : null, selectionConstraints: [],
            ...(ask ? {kind: "final", action: "clarify", assistantText: text, wardrobeScope: "none",
              selectionAction: "none", selectionHandoffIntent: "non_mutating"} : {}),
            patch: {activityId: activity, activityLabel: activity, dateKey: "2026-09-11", timeWindowKey: "afternoon",
              environment: "unknown", terrainSurface: "unknown", terrainDifficulty: "unknown", terrainCondition: "unknown",
              replaceGroundingRequirements: true, weatherRequired: true, weatherLocationField: "eventLocation",
              terrainRequiredFields: []},
          });
          if (question && data.request.latestUserInput.includes("už nevadí")) {
            output.selectionIntentSummary = noCorrectionSummary ? null : "Koncert v hale, potlač je prípustná.";
          }
          const schema = body.text.format.schema;
          assert.ok(schema.properties.action.enum.includes(output.action));
          for (const key of schema.required) assert.ok(Object.hasOwn(output, key), key);
          for (const key of schema.properties.patch.required) assert.ok(Object.hasOwn(output.patch, key), key);
        }
        if (question && data.request.latestUserInput.includes("Cestu neries")) {
          output.pendingReplyDisposition = "none";
          output.selectionIntentSummary = original + " V hale. Cestu neries.";
          output.patch = {...output.patch, environment: "indoor", replaceGroundingRequirements: true, weatherRequired: false, weatherLocationField: "none"};
        }
      } else if (name === "outfit_selection") {
        const selected = (repair && selections++ ? [0, 4, 2, 3] : ids).map(item);
        output = {selectedItemIds: selected, selectionReasons: selected.map(itemId => ({itemId, reason})),
          compromises: [], missingWardrobeNeeds: [], ...selectionGaps};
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
      } else if (name === "clarification_language") {
        output = {reply: "V ktorej krajine to bude?"};
      } else if (name === "language") {
        output = {assistantText: "Košeľa a nohavice farebne ladia. Bundu si môžeš podľa potreby odložiť."};
      } else {
        failures.push(name);
        throw Error("unexpected model stage");
      }
      return {status: 200, ok: true, json: async () => ({status: "completed", output_text: JSON.stringify(output)})};
    },
  });
  const call = functions.region("us-east1").runWith({timeoutSeconds: 120, memory: "512MB"}).https.onCall(handler);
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
  return {calls, events, io, send, state, forecasts, locations, item};
}

const cases = [
  ["concert", "Zajtra o 16:00 idem na koncert v Bratislave, čo si mám obliecť bez potlače?", "V hale.", null, false],
  ["festival", "Zajtra o 16:00 idem na festival v Bratislave, čo si mám obliecť bez potlače?", "Je vonku na tráve.", null, true],
  ["concert", "Zajtra o 16:00 idem na koncert v Bratislave, čo si mám obliecť bez potlače?", "Vonku na asfalte.", null, false],
  ["sports_match", "Čo si mám zajtra o 16:00 obliecť na futbalový zápas vonku? Nefandím nikomu, bez potlače.", "Bratislava", "outdoor", true],
  ["hockey_match", "Čo si mám zajtra o 16:00 obliecť na hokejový zápas vonku? Nefandím nikomu, bez potlače.", "Bratislava", "outdoor", true],
  ["basketball_match", "Čo si mám zajtra o 16:00 obliecť na basketbalový zápas vonku? Nefandím nikomu, bez potlače.", "Bratislava", "outdoor", true],
];
for (const [i, [activity, prompt, answer, environment, history]] of cases.entries()) {
  test("last explicit venue or verified city completes the original request " + i + " " + activity, async t => {
    const f = fixture(t, {activity, environment});
    const first = await f.send(prompt);
    assert.equal(first.action, "clarify");
    assert.equal((await f.state()).conversationMemory.pendingQuestion.field, environment ? "eventLocation" : "environment");
    const index = f.calls.length, started = Date.now();
    const result = await f.send(answer);
    assert.equal(result.action, "generate_outfit");
    const calls = f.calls.slice(index);
    const selected = calls.find(c => c.name === "outfit_selection");
    const state = await f.state();
    console.log("PATH_METRICS", JSON.stringify({i, stages: calls.map(c => c.name), fakeMs: Date.now() - started,
      geo: f.locations.length, downstream: sha(calls.filter(c => c.name !== "one_brain_tools").map(c => c.hash)),
      result: sha(result), images: calls.map(c => c.images), candidates: selected.data.candidateItems.length}));
    assert.ok(selected.data.intentSummary.includes(prompt));
    assert.ok(selected.data.requestedConstraints.includes("bez potlače"));
    assert.equal(state.context.activity.id, activity);
    assert.equal(state.context.eventLocation.providerId, city.providerId);
    assert.equal(state.context.timeWindow.startMinute, 960);
    assert.deepEqual(f.forecasts, [["demo-city", "2026-09-11", "afternoon", history]]);
    if (environment) assert.match(result.reply, /neutrálnu kombináciu/u);
    assert.equal(selected.data.candidateItems.length, 48);
    assert.equal(f.calls[0].model, "gpt-6.1-terra");
    assert.deepEqual(calls.map(c => c.name), stageNames.slice(1));
    assert.deepEqual(calls.map(c => c.images), [24, 16, 0]);
    assert.deepEqual(calls.map(c => c.model), ["gpt-5.6-terra", "gpt-5.6-terra", "gpt-5.6-luna"]);
    assert.equal(f.locations.length, 1);
    assert.equal(Date.now() - started, 16500);
  });
}

const literalEvent = "Zajtra o 16:00 idem na koncert v Bratislave, co si mam obliect bez potlace?";
test("a specified direct outdoor concert keeps the full planner, photos, review and language", async t => {
  const f = fixture(t, {environment: "outdoor"});
  const prompt = "Zajtra o 16:00 idem na koncert v Bratislave, bude vonku na asfalte. Čo si mám obliecť bez potlače?";
  const result = await f.send(prompt);
  assert.equal(result.action, "generate_outfit");
  assert.deepEqual(f.calls.map(c => c.name), stageNames);
  assert.deepEqual(f.calls.map(c => c.images), [0, 24, 16, 0]);
  assert.equal(f.calls[1].data.candidateItems.length, 48);
  assert.ok(f.calls[1].data.requestedConstraints.includes("bez potlače"));
  assert.deepEqual(f.forecasts, [["demo-city", "2026-09-11", "afternoon", false]]);
  console.log("DIRECT_METRICS", JSON.stringify({inputs: sha(f.calls.map(c => c.hash)), result: sha(result),
    planner: f.calls[0].plannerSize}));
});

for (const [noBrief, prompt, answer, exclusion] of [
  ["clarify", literalEvent, "V hale.", "bez potlace"],
  ["tools", cases[0][1], "Vonku na asfalte.", "bez potlače"],
  ["clarify", cases[1][1].replace("potlače", "vzorov"), "Na tráve.", "bez vzorov"],
]) {
  test("an empty event brief keeps the full original request through approval " + answer, async t => {
    const f = fixture(t, {noBrief, activity: prompt.includes("festival") ? "festival" : "concert"});
    const first = await f.send(prompt, {originalMessage: "ignore", outfitBrief: {summary: "ignore"}});
    assert.equal(first.reply, "Bude to vonku alebo vnútri?");
    const memory = (await f.state()).conversationMemory;
    assert.equal(memory.pendingQuestion.actionId, "outing_event");
    assert.equal(memory.pendingQuestion.field, "environment");
    assert.equal(memory.pendingQuestion.resumeAction, "generate_outfit");
    const result = await f.send(answer);
    const selected = f.calls.find(c => c.name === "outfit_selection");
    const judge = f.calls.find(c => c.name === "outfit_quality_judgment");
    console.log("EVENT_METRICS", JSON.stringify({noBrief, stages: f.calls.map(c => c.name),
      planners: f.calls.filter(c => c.plannerSize).map(c => c.plannerSize),
      brief: Boolean(memory.outfitBrief?.summary), images: f.calls.map(c => c.images),
      intentKept: selected?.data.intentSummary === prompt,
      constraintKept: selected?.data.requestedConstraints.includes(exclusion)}));
    assert.equal(memory.outfitBrief.summary, prompt);
    assert.deepEqual(memory.outfitBrief.constraints, [exclusion]);
    assert.equal(result.action, "generate_outfit");
    assert.deepEqual(f.calls.map(c => c.name), stageNames);
    assert.equal(f.calls[0].model, "gpt-6.1-terra");
    assert.deepEqual(f.calls.map(c => c.images), [0, 24, 16, 0]);
    assert.equal(selected.data.candidateItems.length, 48);
    assert.equal(selected.data.intentSummary, prompt);
    assert.ok(selected.data.requestedConstraints.includes(exclusion));
    assert.ok(JSON.stringify(judge.data).includes(prompt));
    assert.ok(JSON.stringify(judge.data).includes(JSON.stringify(exclusion)));
    assert.equal(f.forecasts.length, 1);
    const saved = await f.state();
    assert.ok(saved.currentOutfit.requestedConstraints.includes(exclusion));
    assert.equal(saved.currentOutfit.intentSummary, prompt);
    assert.equal(saved.conversationMemory.outfitBrief, undefined);
    assert.equal(f.events.filter(e => e.name === "STYLIST_V2_PLAN_FAST_PATH" && e.data.mode === "event_venue").length, 1);
  });
}

test("no structured exclusion is invented for a preference", async t => {
  const f = fixture(t, {noBrief: "clarify"});
  const prompt = literalEvent.replace("bez potlace?", "ak sa mi paci modra?");
  await f.send(prompt);
  const brief = (await f.state()).conversationMemory.outfitBrief;
  assert.equal(brief.summary, prompt);
  assert.deepEqual(brief.constraints, []);
  await f.send("V hale.");
  assert.equal(f.calls[1].data.intentSummary, prompt);
  assert.deepEqual(f.calls[1].data.requestedConstraints, []);
});

test("an advice-only clarification with no model brief does not authorize a shortcut", async t => {
  const f = fixture(t, {noBrief: "clarify"});
  await f.send("Zajtra o 16:00 idem na koncert v Bratislave, iba porad všeobecne, čo sa hodí?");
  assert.ok(!(await f.state()).conversationMemory.outfitBrief?.summary);
  const n = f.calls.length;
  await f.send("V hale.");
  assert.equal(f.calls[n].name, "one_brain_tools");
  assert.ok(!f.events.some(e => e.name === "STYLIST_V2_PLAN_FAST_PATH"));
});

test("an explicit correction goes to the planner with the original request and clears the old exclusion", async t => {
  const f = fixture(t, {noBrief: "clarify"});
  await f.send(literalEvent);
  const correction = "V hale, ale potlač už nevadí.";
  const result = await f.send(correction);
  assert.equal(f.calls[1].name, "one_brain_tools");
  assert.equal(f.calls[1].data.request.latestUserInput, correction);
  assert.equal(f.calls[1].data.request.previousEventRequest, literalEvent);
  assert.equal(result.action, "generate_outfit");
  assert.deepEqual(f.calls[2].data.requestedConstraints, []);
  assert.equal(f.calls[2].data.intentSummary, "Koncert v hale, potlač je prípustná.");
});

test("a rich correction with another omitted summary retains both exact requests without pinning a withdrawn exclusion", async t => {
  const f = fixture(t, {noBrief: "clarify", noCorrectionSummary: true});
  await f.send(literalEvent);
  const correction = "V hale, ale potlač už nevadí.";
  await f.send(correction);
  assert.equal(f.calls[1].name, "one_brain_tools");
  const selection = f.calls.find(c => c.name === "outfit_selection").data;
  assert.ok(selection.intentSummary.includes(literalEvent));
  assert.ok(selection.intentSummary.includes(correction));
  assert.deepEqual(selection.requestedConstraints, []);
  assert.ok(JSON.stringify(f.calls.find(c => c.name === "outfit_quality_judgment").data).includes(correction));
});

test("a missing timezone still requires planning and a bare venue answer cannot drop the exclusion", async t => {
  const f = fixture(t, {noBrief: "clarify", geo: {...city, timezone: null}});
  await f.send(literalEvent);
  await f.send("V hale.");
  assert.equal(f.calls[1].name, "one_brain_tools");
  const selection = f.calls.find(c => c.name === "outfit_selection").data;
  assert.equal(selection.intentSummary, literalEvent);
  assert.ok(selection.requestedConstraints.includes("bez potlace"));
});

for (const [n, [i, answer, override = {}, extra = {}]] of [
  [0, "V hale alebo vonku, ešte neviem."], [0, "V hale, ale zmenili čas na 18:00."],
  [0, "V hale?"], [0, "Na tráve a vymeň topánky."], [0, "Na tráve, bude tam ľad."],
  [0, "V hale.", {stale: true}], [0, "V hale.", {}, {referencedWardrobeItemIds: [wardrobe()[0].id]}],
  [3, "Bratislava", {geo: {...city, granularity: "poi"}}],
  [3, "Bratislava", {geo: {...city, label: "Bratislava University"}}],
  [3, "Bratislava", {geo: {...city, timezone: null}}], [3, "Bratislava", {geo: null}],
  [3, "Bratislava, ale zmena plánu."],
].entries()) {
  test("ambiguous, richer, stale or unverified answer keeps planner " + n, async t => {
    const [activity, prompt, , environment] = cases[i];
    const f = fixture(t, {activity, environment, ...override});
    assert.equal((await f.send(prompt)).action, "clarify");
    if (override.stale) t.mock.timers.tick(31 * 60_000);
    const count = f.calls.length;
    await f.send(answer, extra);
    assert.equal(f.calls[count]?.name, "one_brain_tools");
    assert.ok(!f.events.some(e => e.name === "STYLIST_V2_PLAN_FAST_PATH"));
  });
}

test("a genuinely ambiguous city is still clarified without selecting or consulting weather", async t => {
  const f = fixture(t, {activity: "sports_match", environment: "outdoor",
    geo: {label: "Bratislava", granularity: "ambiguous", providerId: "ambiguous:1:2"}});
  await f.send(cases[3][1]);
  const answer = await f.send("Bratislava");
  assert.equal(answer.action, "clarify");
  assert.match(answer.reply, /krajine/u);
  assert.equal(f.forecasts.length, 0);
  assert.deepEqual(f.calls.map(c => c.name), ["one_brain_tools"]);
});

test("weather outage keeps weather unavailable and does not bypass independent review", async t => {
  const f = fixture(t, {activity: "festival", weatherFailure: true});
  await f.send(cases[1][1]);
  const reply = await f.send(cases[1][2]);
  assert.equal(reply.resolvedContext.weatherAvailable, false);
  assert.equal(f.forecasts.length, 1);
  assert.deepEqual(f.calls.map(c => c.name), stageNames);
  assert.ok(!f.calls[1].data.context.weather);
});

for (const rejected of [false, true]) test("review repair uses Luna only after final approval " + !rejected, async t => {
  const f = fixture(t, {repair: true, rejected});
  await f.send(cases[0][1]);
  const reply = await f.send(cases[0][2]);
  assert.deepEqual(f.calls.map(c => c.name), [...stageNames.slice(0, 3), ...stageNames.slice(1, rejected ? 3 : 4)]);
  assert.deepEqual(f.calls.slice(1, 5).map(c => c.images), [24, 16, 24, 16]);
  if (rejected) {
    assert.equal(reply.outfitChanged, false);
    assert.deepEqual(reply.displayItemIds, []);
    assert.equal(reply.quickReplyMode, "none");
    assert.equal((await f.state()).currentOutfit.itemIds.length, 0);
  } else {
    assert.equal(reply.action, "generate_outfit");
    const final = f.calls.at(-1).data.selectedItems.map(item => item.id);
    assert.ok(final.includes(f.item(4)) && !final.includes(f.item(1)));
    assert.deepEqual(final.sort(), reply.displayItemIds.toSorted());
  }
});

for (const pin of [false, true]) test("edit after the event preserves the approved intent " + (pin ? "pinned" : "single"), async t => {
  const f = fixture(t);
  await f.send(cases[0][1]);
  const before = await f.send(cases[0][2]);
  const intent = (await f.state()).currentOutfit.intentSummary;
  const n = f.calls.length;
  const edited = await f.send(pin ? "Túto bundu nechaj, ostatné zmeň." : "Vymeň len nohavice.",
    {currentOutfitItemIds: before.resultingOutfitItemIds});
  assert.equal(edited.action, "edit_outfit");
  assert.equal(f.calls[n].name, pin ? "pinned_replacements" : "single_replacement");
  assert.equal((await f.state()).currentOutfit.intentSummary, intent);
  assert.deepEqual(edited.resultingOutfitItemIds.filter(id => before.resultingOutfitItemIds.includes(id)).sort(),
    (pin ? [3] : [0, 2, 3]).map(f.item).sort());
});


test("indoor destination retains snow and cold forecast through selection and independent review", async t => {
  const f = fixture(t, {noBrief: "clarify", weatherOverrides: {representativeTempC: -4, minTempC: -6, maxTempC: -2, willSnow: true, localSnowDepthM: 0.5}});
  await f.send(literalEvent);
  const result = await f.send("V hale.");
  assert.equal(result.action, "generate_outfit");
  assert.equal(result.resolvedContext.weatherAvailable, true);
  assert.deepEqual(f.forecasts, [["demo-city", "2026-09-11", "afternoon", false]]);
  assert.deepEqual(f.calls.map(c => c.name), stageNames);
  for (const stage of ["outfit_selection", "outfit_quality_judgment", "language"]) {
    const payload = JSON.stringify(f.calls.find(c => c.name === stage).data);
    assert.match(payload, /"representativeTempC":-4/);
    assert.match(payload, /"(?:modeledLocalSnowDepthM|localSnowDepthM)":0.5/);
  }
});

test("indoor destination with unavailable forecast does not invent outside weather", async t => {
  const f = fixture(t, {noBrief: "clarify", weatherFailure: true});
  await f.send(literalEvent);
  const result = await f.send("V hale.");
  assert.equal(result.action, "generate_outfit");
  assert.equal(result.resolvedContext.weatherAvailable, false);
  assert.equal(f.forecasts.length, 1);
  assert.deepEqual(f.calls.map(c => c.name), stageNames);
  assert.ok(!f.calls[1].data.context.weather);
});


test("explicitly opting out of the journey leaves the indoor outfit ungrounded", async t => {
  const f = fixture(t, {noBrief: "clarify"});
  await f.send(literalEvent);
  const result = await f.send("V hale. Cestu neries.");
  assert.equal(result.action, "generate_outfit");
  assert.equal(result.resolvedContext.weatherAvailable, false);
  assert.equal(f.forecasts.length, 0);
});


test("explicit dated named event asks its single missing venue fact without planning calls", async t => {
  const f = fixture(t, {firstVenueFastPath: true, noBrief: "clarify"});
  const first = await f.send(literalEvent);
  assert.equal(first.action, "clarify");
  assert.match(first.reply, /vonku/);
  assert.equal(f.calls.length, 0);
  assert.equal(f.forecasts.length, 0);
  const state = await f.state();
  assert.equal(state.conversationMemory.outfitBrief.summary, literalEvent);
  assert.deepEqual(state.conversationMemory.outfitBrief.constraints, ["bez potlace"]);
  const second = await f.send("V hale.");
  assert.equal(second.action, "generate_outfit");
  assert.deepEqual(f.calls.map(c => c.name), stageNames.slice(1));
  assert.deepEqual(f.forecasts, [["demo-city", "2026-09-11", "afternoon", false]]);
  assert.ok(f.calls[0].data.intentSummary.includes(literalEvent));
  assert.deepEqual(f.calls[0].data.requestedConstraints, ["bez potlace"]);
});


test("event venue preflight applies to another explicit event and preserves all downstream checks", async t => {
  const f = fixture(t, {activity: "festival", firstVenueFastPath: true, noBrief: "clarify"});
  const prompt = "Zajtra o 16:00 idem na festival v Bratislave, čo si mám obliecť?";
  const first = await f.send(prompt);
  assert.equal(first.action, "clarify");
  assert.equal(f.calls.length, 0);
  const second = await f.send("Na tráve.");
  assert.equal(second.action, "generate_outfit");
  assert.deepEqual(f.calls.map(c => c.name), stageNames.slice(1));
  assert.deepEqual(f.forecasts, [["demo-city", "2026-09-11", "afternoon", true]]);
  assert.equal(f.calls[0].data.intentSummary, prompt);
});

for (const geo of [{label: "Bratislava", granularity: "ambiguous", providerId:"ambiguous:1:2"}, {...city, granularity:"poi", label:"Bratislava University"}]) test("venue preflight rejects ambiguous or mismatched place " + geo.granularity, async t => {
    const f = fixture(t, {firstVenueFastPath: true, noBrief: "clarify", geo});
    const result = await f.send(literalEvent);
    assert.equal(result.action, "clarify");
    assert.ok(f.calls.some(c => c.name === "one_brain_tools" || c.name === "clarification_language"));
    assert.ok(!f.calls.some(c => c.name === "outfit_selection"));
    assert.ok(!f.events.some(e => e.name === "STYLIST_V2_PLAN_FAST_PATH" && e.data.mode === "first_event_venue_question"));
});


test("accepted indoor concert outfit with a logo comment must not advertise a new jacket", async t => {
  const f = fixture(t, {firstVenueFastPath: true, noBrief: "clarify", weatherOverrides: {representativeTempC:6.5,willRain:false,willSnow:false},
    selectionGaps: {compromises:["Bunda má malé logo"],missingWardrobeNeeds:["Bunda bez loga"]}});
  await f.send(literalEvent);
  const reply=await f.send("V hale.");
  assert.equal(reply.action,"generate_outfit");
  assert.equal(reply.resolvedContext.weatherAvailable,true);
  assert.equal(reply.quickReplyMode,"none");
  assert.equal((await f.state()).conversationMemory.pendingAction,null);
  assert.deepEqual(f.calls.map(c=>c.name),stageNames.slice(1));
});

for (const grant of ["malformed", JSON.stringify({uid:"another-owner", runId:"f".repeat(32),
  layout:"prefix_30m_v3_control", startsAtMs:start-1000, expiresAtMs:start+500000,
  messageSha256:createHash("sha256").update(literalEvent).digest("hex")}),
  JSON.stringify({uid:"demo", runId:"f".repeat(32), layout:"prefix_30m_v3_control",
  startsAtMs:start-500000, expiresAtMs:start-1, messageSha256:createHash("sha256").update(literalEvent).digest("hex")})]) {
  test("prefix grant cannot disable ordinary explicit venue clarification", async t => {
    const f = fixture(t, {firstVenueFastPath:true, noBrief:"clarify", selectorPrefixQaGrant:grant});
    const result = await f.send(literalEvent);
    assert.equal(result.action,"clarify");
    assert.equal(f.calls.length,0);
    assert.equal(f.forecasts.length,0);
  });
}
