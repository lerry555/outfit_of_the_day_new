"use strict";

// Offline only. No listener, SDK credentials, live fallback or client-selected arm.
// Each slot owns a fresh process.env, mock database, cache and identical inputs.
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {Worker, isMainThread, parentPort, workerData} = require("node:worker_threads");
const {createInterface} = require("node:readline");
const order = Object.freeze(["A", "B", "B", "A"]);
const flag = "STYLIST_V2_COMPACT_INITIAL_SELECTOR";
const question = "Co si mam dnes vecer obliect do divadla?";
const inTown = question.replace("?", " v Bratislave?");
const hash = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const bytes = x => Buffer.byteLength(JSON.stringify(x));
const instruction = "\nReturn items in outfit order, exactly one {itemId, reason} entry per selected garment. Do not output separate selectedItemIds or selectionReasons arrays.";

// Reject any unplanned difference, including schema changes. Never strip the user
// part, which contains all candidates, constraints, weather and ordered photos.
function comparable(body, compact) {
  const {SELECTOR_SCHEMA} = require("../functions/stylist/v2/openai_outfit_selector_v2");
  const copy = structuredClone(body), format = copy.text.format;
  const {selectionReasons, compromises, missingWardrobeNeeds} = SELECTOR_SCHEMA.properties;
  assert.deepEqual(format.schema, compact ? {...SELECTOR_SCHEMA,
    required: ["items", "compromises", "missingWardrobeNeeds"],
    properties: {items: selectionReasons, compromises, missingWardrobeNeeds}} : SELECTOR_SCHEMA);
  assert.equal(format.name, compact ? "stylist_v2_compact_outfit_selection" : "stylist_v2_outfit_selection");
  const prompt = copy.input[0].content[0];
  assert.equal(prompt.text.split(instruction).length, compact ? 2 : 1);
  if (compact) prompt.text = prompt.text.replace(instruction, "");
  format.name = "stylist_v2_outfit_selection";
  format.schema = SELECTOR_SCHEMA;
  return hash(copy);
}

function wardrobe() {
  const {enrichIdentity} = require("../functions/wardrobe_ontology_v2");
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

function sample(name) {
  const city = name === "city";
  const force = name === "force-on";
  return {chatId: "chat", v2SessionId: "chat", turnId: "first", notifyJobId: "first",
    history: [], currentOutfitItemIds: [], supportsIndependentDisplayItems: true, shoppingEnabled: false,
    message: city ? inTown : question, weatherContext: {},
    clientContext: {todayDateKey: "2026-09-10", tomorrowDateKey: "2026-09-11", timezoneOffsetMinutes: 120,
      ...(["city", "ambiguous"].includes(name) ? {} : {userGpsLocation: "Bratislava", latitude: 48.15, longitude: 17.1})},
    ...(name.startsWith("force-") ? {provider: "unsupported", model: "unsupported", compactInitialSelector: force,
      [flag]: String(force), env: {[flag]: String(force)}, diagnostics: {compact: force}, qa: true} : {})};
}

async function simulate(name, incoming, server = {}) {
  const load = f => require("../functions/stylist/v2/" + f);
  const functions = require("node:module").createRequire(require.resolve("../functions/package.json"))("firebase-functions/v1");
  const {createGroundedStylistChatV2Handler} = load("stylist_production_grounding_guard_v2");
  const {createServerOnlyFirestoreStylistSessionRepositoryV2} = load("server_only_stylist_session_repository_v2");
  const {offlineDatabase} = require("./stylist_chat_benchmark.cjs");
  load("firestore_wardrobe_tool_v2").clearWardrobeCacheV2();
  const compact = process.env[flag] === "true";
  const payload = incoming || sample(name);
  const {todayDateKey, timezoneOffsetMinutes} = payload.clientContext;
  const now = Date.parse(todayDateKey + "T11:30:00Z") - timezoneOffsetMinutes * 60000;
  const trace = [], events = [], weather = [], io = [], errors = [];
  const rows = wardrobe(), ids = indices => indices.map(i => rows[i].id);
  const db = (server.offlineDatabase || offlineDatabase)(async op => {io.push(op);}, rows);
  const clock = () => now;
  const sessionRepository = createServerOnlyFirestoreStylistSessionRepositoryV2(db, {now: clock});
  const admin = {messaging: () => ({sendEachForMulticast: async () => {io.push("push");}})};
  const log = (key, value) => {
    server.onEvent?.(key, value);
    if (key === "STYLIST_V2_PLANNER_QA") server.onAllocation?.(value);
    if (key === "STYLIST_V2_SELECTOR_LATENCY") events.push(!!value.compactInitialSelector);
  };
  let firstInput, firstOutput, selected = 0, judged = 0;
  const reason = "Farba ladí s košeľou.";
  const fetchImpl = async (url, init) => {
    // Synthetic transport, even when the caller has valid credentials.
    try {
      assert.equal(new URL(url).hostname, "api.openai.com");
      const body = JSON.parse(init.body);
      server.onRequest?.(body);
      const stage = body.text.format.name.replace(/^stylist_v2_/, "");
      const content = body.input.at(-1).content;
      const data = JSON.parse(typeof content === "string" ? content : content[0].text);
      if (stage === "outfit_selection" && content.at(-2)?.prompt_cache_breakpoint) {
        Object.assign(data, JSON.parse(content.at(-1).text));
      }
      const images = Array.isArray(content) ? content.filter(x => x.type === "input_image").length : 0;
      const selection = ["outfit_selection", "compact_outfit_selection"].includes(stage);
      const first = selection && ++selected === 1;
      const entry = {stage: first ? "initial" : stage, model: body.model, effort: body.reasoning.effort, images,
        hash: first ? comparable(body, compact) : hash(body)};
      trace.push(entry);
      let output;
      if (stage === "one_brain_tools") {
        server.onPlanner?.(body);
        const city = name === "city";
        output = {kind: "tool_request", action: "chat", assistantText: "Rozumiem.", scenarioMode: "current",
          pendingReplyDisposition: "none", selectionHandoffIntent: "generate_outfit", selectionAction: "generate_outfit",
          selectionIntentSummary: payload.message, selectionConstraints: [], wardrobeScope: "full_relevant",
          locationQuery: city ? "Bratislave" : null, locationTargetField: city ? "eventLocation" : null,
          replaceItemIds: [], retainItemIds: [], allowedSlots: [], allowedCategories: [],
          patch: {activityId: "theatre", activityLabel: "divadlo", environment: "indoor", timeWindowKey: "evening",
            replaceGroundingRequirements: true, weatherRequired: true,
            weatherLocationField: city || name === "ambiguous" ? "eventLocation" : "currentLocationObservation"}};
      } else if (selection) {
        const short = stage === "compact_outfit_selection";
        assert.equal(short, compact && first);
        assert.equal(body.model, "gpt-5.6-terra");
        assert.equal(body.reasoning.effort, "medium");
        assert.equal(body.max_output_tokens, 1600);
        assert.equal(images, 24);
        assert.equal(data.candidateItems.length, 48);
        if (first) {
          firstInput = bytes(body);
          entry.candidates = data.candidateItems.length;
          entry.evidence = hash(content);
          assert.equal(!!data.context.weather, name !== "forecast-outage");
        }
        const next = ids([0, !first && name === "repair" ? 4 : 1, 2, 3]);
        if (first && name === "unknown-id") next[1] = "not-owned";
        const items = next.map(itemId => ({itemId, reason}));
        output = {...(short ? {items} : {selectedItemIds: next, selectionReasons: items}),
          compromises: ["Tenisky sú menej spoločenské."], missingWardrobeNeeds: []};
        if (first) firstOutput = bytes(output);
      } else if (stage.endsWith("quality_judgment")) {
        judged++;
        if (stage === "outfit_quality_judgment") {
          assert.ok(data.selection.selectedItemIds.every(id => rows.some(r => r.id === id)));
          if (name === "repair" && judged === 2) assert.deepEqual(data.selection.selectedItemIds, ids([0, 4, 2, 3]));
        }
        output = name === "repair" && judged === 1 ?
          {verdict: "retry", problems: ["Strih nohavíc."], retryGuidance: "Zmeň nohavice."} :
          {verdict: "pass", problems: [], retryGuidance: null};
      } else if (stage === "language") {
        output = {assistantText: "Košeľa dodá outfitu eleganciu. Tenisky sú menej spoločenské."};
      } else throw new Error("unexpected stage");
      return {status: 200, ok: true, json: async () => ({status: "completed", output_text: JSON.stringify(output),
        ...(server.syntheticUsage ? {usage: server.syntheticUsage} : {})})};
    } catch (error) {
      errors.push(error);
      throw error;
    }
  };
  const locationResolver = {resolve: async query => {
    if (name !== "city" || query !== "Bratislave") errors.push(new Error("unexpected place"));
    return {label: "Bratislava", providerId: "local", lat: 48.15, lng: 17.1, granularity: "locality",
      countryCode: "SK", timezone: "Europe/Bratislava"};
  }};
  const weatherTool = {async getForecast({location, date, timeWindow}) {
    weather.push(hash([location, date, timeWindow]));
    if (name === "forecast-outage") throw Error("simulated weather outage");
    return {locationProviderId: location.providerId, dateKey: date.dateKey, timeWindowKey: timeWindow.key,
      clockRangeKey: null, source: "open-meteo", fetchedAt: new Date(now).toISOString(),
      snapshot: {representativeTempC: 12, minTempC: 10, maxTempC: 14, willRain: true, willSnow: false, maxWindKph: 10}};
  }};
  // Same Gen1 registration boundary and handler as functions/index_v2.js, without
  // importing the legacy production triggers, auth network or a real secret.
  const callable = functions.region("us-east1").runWith({timeoutSeconds: 120, memory: "512MB"})
    .https.onCall(createGroundedStylistChatV2Handler({db, admin, clock, sessionRepository, fetchImpl,
      plannerQaGrant: server.plannerQaGrant,
      selectorQaGrant: server.selectorQaGrant, selectorPrefixQaGrant: server.selectorPrefixQaGrant,
      newDirectPlannerEnabled: server.newDirectPlannerEnabled,
      resolveOpenAISecret: () => "offline", locationResolver, weatherTool, logger: {info: log, warn: log}}));
  const invoke = () => callable.run(payload, {auth: {uid: "demo", token: server.token}});
  const response = await invoke();
  if (errors.length) throw errors[0];
  const ambiguous = name === "ambiguous";
  assert.equal(response.action, ambiguous ? "clarify" : "generate_outfit");
  assert.equal(trace[0].stage, "one_brain_tools");
  assert.equal(trace[0].model, server.expectedPlannerModel || "gpt-5.6-terra");
  assert.equal(trace[0].effort, "medium");
  if (ambiguous) {
    assert.equal(trace.length, 1);
    assert.equal(response.displayItemIds.length, 0);
    assert.equal((await sessionRepository.get({uid: "demo", chatId: payload.chatId}))
      .state.conversationMemory.pendingQuestion.field, "eventLocation");
  }
  assert.deepEqual(events, ambiguous ? [] : ["repair", "unknown-id"].includes(name) ? [compact, false] : [compact]);
  assert.equal(weather.length, ambiguous || server.reuseForecast ? 0 : 1);
  assert.equal(response.resolvedContext.weatherAvailable, !ambiguous && name !== "forecast-outage");
  assert.equal(judged, ambiguous ? 0 : name === "repair" ? 2 : 1);
  if (!ambiguous) {
    assert.deepEqual([...response.displayItemIds].sort(), ids([0, name === "repair" ? 4 : 1, 2, 3]).sort());
    if (name !== "forecast-outage") {
      const reviews = trace.filter(t => t.stage === "outfit_quality_judgment");
      assert.equal(reviews.length, judged);
      assert.ok(reviews.every(t => t.images === 16 && t.model === "gpt-5.6-terra" && t.effort === "medium"));
    }
  }
  const attempts = trace.length;
  assert.equal(io.filter(x => x === "usage.write").length, attempts);
  assert.deepEqual(await invoke(), response);
  assert.equal(trace.length, attempts);
  assert.equal(io.filter(x => x === "usage.write").length, attempts);
  assert.equal(io.filter(x => x === "push").length, 1);
  assert.equal(io.filter(x => x === "job.write").length, 1);
  return {name, firstInput, firstOutput, trace, weather, result: hash(response),
    ...(incoming ? {response} : {})};
}

async function slot(payload) {
  // Only fake adapters are installed. Fail rather than use an ambient HTTP client.
  global.fetch = async () => {throw Error("external network disabled");};
  // This assertion is worker-local, including for transports other than fetch.
  require("node:net").Socket.prototype.connect = () => {throw Error("external network disabled");};
  console.info = () => {};
  if (payload) {
    assert.equal(payload.message, inTown);
    assert.equal(payload.shoppingEnabled, false);
    assert.equal(payload.v2SessionId, payload.chatId);
    assert.equal(payload.notifyJobId, payload.turnId);
    assert.equal(payload.currentOutfitItemIds.length, 0);
    assert.deepEqual(payload.weatherContext, {});
    assert.ok(!Object.hasOwn(payload, flag));
    return [await simulate("city", payload)];
  }
  const samples = [];
  for (const name of ["matched", "city", "ambiguous", "repair", "unknown-id", "forecast-outage", "force-on", "force-off"]) {
    samples.push(await simulate(name));
    if (name.startsWith("force-")) assert.deepEqual(samples.at(-1), {...samples[0], name});
  }
  return samples;
}

function runWorker(arm, payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, {
      workerData: payload, env: {METADATA_SERVER_DETECTION: "none", [flag]: String(arm === "B")},
    });
    let rows;
    worker.once("message", result => {rows = result;});
    worker.once("error", reject);
    worker.once("exit", code => !code && rows ? resolve(rows) : reject(new Error("offline worker failed")));
  });
}

function invariant({firstInput, firstOutput, response, ...rest}) {
  return rest;
}

async function run(widget) {
  const previous = process.env[flag];
  const stream = widget ? createInterface({input: process.stdin})[Symbol.asyncIterator]() : null;
  let reference;
  for (const [i, arm] of order.entries()) {
    const payload = stream && JSON.parse((await stream.next()).value);
    const rows = await runWorker(arm, payload);
    const stable = rows.map(invariant);
    if (!reference) reference = stable;
    else assert.deepEqual(stable, reference, "different candidates, images, weather, models, review, actions or results");
    assert.equal(process.env[flag], previous);
    if (widget) {
      process.stdout.write(JSON.stringify(rows[0].response) + "\n");
    } else {
      for (const {name, trace, weather, result, firstInput, firstOutput} of rows) {
        const first = trace.find(x => x.stage === "initial");
        console.log(JSON.stringify({slot: i + 1, arm, name, stages: trace.map(t => t.stage),
          candidates: first?.candidates, images: trace.map(t => t.images), weatherCalls: weather.length,
          firstInput, firstOutput, evidence: first?.evidence, allExceptFormat: hash(trace),
          result, weatherInput: hash(weather)}));
      }
    }
  }
  if (stream) await stream.return();
}

function fail(error) {
  // A failed comparison must not print a prompt, credential, photo URL or ID.
  const line = error.stack?.split("\n").find(s => s.includes("stylist_compact_ab.cjs:"))?.match(/\.cjs:(\d+)/)?.[1];
  console.error("offline AB failed", error.code || error.name, line || "");
  process.exitCode = 1;
}
if (!isMainThread) slot(workerData).then(rows => parentPort.postMessage(rows)).catch(fail);
else if (require.main === module) {
  if (process.argv.length > 2 && (process.argv.length !== 3 || process.argv[2] !== "--widget")) {
    throw Error("only the offline CLI and --widget are supported");
  }
  run(process.argv[2] === "--widget").catch(fail);
}

// The debug-only loopback harness reuses these exact worker and equality checks.
module.exports = {runWorker, order, invariant, sample, simulate, wardrobe};
