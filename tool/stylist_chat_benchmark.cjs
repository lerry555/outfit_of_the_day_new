"use strict";

// Offline timings through the callable handler, including real session, wardrobe,
// model request, safety, and response adapters. All transports are in memory.
// Run from the checkout being measured: node tool/stylist_chat_benchmark.cjs > timings.json
const path = require("node:path");
const {performance} = require("node:perf_hooks");
const {setTimeout: wait} = require("node:timers/promises");
const fromV2 = (file) => require(path.resolve("functions/stylist/v2", file));
const {createGroundedStylistChatV2Handler} = fromV2("stylist_production_grounding_guard_v2");
const {createServerOnlyFirestoreStylistSessionRepositoryV2} = fromV2("server_only_stylist_session_repository_v2");
const {createGuardedOpenMeteoLocationResolverV2} = fromV2("guarded_location_resolver_v2");
const {clearWardrobeCacheV2} = fromV2("firestore_wardrobe_tool_v2");

const delayMs = {database: 5, perWardrobeDoc: 0.1, model: 20, geocode: 8, weather: 12, push: 7};
const now = Date.parse("2026-09-10T16:30:00Z");
const baseIds = ["tee", "hoodie", "jacket", "pants", "shoes"];
const alternatives = ["tee2", "hoodie2", "jacket2", "pants2", "shoes2"];
const reason = "Strih necháva dosť priestoru na pohyb.";
const round = (n) => Math.round(n * 10) / 10;
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

function fixture() {
  const garments = [
    ["Tričko", "t_shirt", "upper_body", "tops", "base"],
    ["Mikina", "hoodie", "upper_body", "tops", "mid"],
    ["Bunda", "jacket", "upper_body", "outerwear", "outer"],
    ["Nohavice", "pants", "lower_body", "bottoms", "base"],
    ["Tenisky", "sneakers", "feet", "footwear", "base"],
  ];
  return Array.from({length: 80}, (_, i) => {
    const [name, canonicalType, slot, category, layerPosition] =
      garments[i < 10 ? i % 5 : 0];
    const id = baseIds[i] || alternatives[i - 5] || "extra" + i;
    return {id, name, category, bodySlots: [slot], layerPosition, canonicalType,
      updatedAt: 500 + i, warmth: 2, formality: 2, colors: [i < 5 ? "gray" : "navy"],
      styles: ["casual"], patterns: [], fit: "regular"};
  });
}

function offlineDatabase(io, wardrobe) {
  const docs = new Map(wardrobe.map((item) => ["users/demo/wardrobe/" + item.id, item]));
  docs.set("users/demo", {fcmTokens: ["test-device"]});
  const snapshot = (key) => ({exists: docs.has(key), id: key.split("/").at(-1),
    data: () => structuredClone(docs.get(key))});
  const group = (key) => key.includes("/turns/") ? "receipt" :
    key.includes("/sessions/") ? "session" : key.includes("/stylistJobs/") ? "job" :
    key.startsWith("aiUsageEventsV1/") ? "usage" : "profile";
  function ref(key, options = {}) {
    return {
      path: key, id: key.split("/").at(-1),
      doc: (id) => ref(key + "/" + id),
      collection: (id) => ref(key + "/" + id),
      limit: (limit) => ref(key, {...options, limit}),
      orderBy: (field) => ref(key, {...options, field}),
      where: (field, op, value) => ref(key, {...options, filter: {field, op, value}}),
      count: () => ({get: async () => {
        await io("count");
        return {data: () => ({count: wardrobe.length})};
      }}),
      async get() {
        if (!key.endsWith("/wardrobe")) {
          await io(group(key) + ".get");
          return snapshot(key);
        }
        let items = [...wardrobe];
        if (options.field) items.sort((a, b) => b[options.field] - a[options.field]);
        if (options.filter) {
          const {field, op, value} = options.filter;
          items = items.filter((item) => {
            if (op === "array-contains") return item[field]?.includes(value);
            if (op === "in") return value.includes(item[field]);
            if (op === "array-contains-any") return value.some((v) => item[field]?.includes(v));
            if (op === "==") return item[field] === value;
            throw new Error("unsupported offline predicate");
          });
        }
        items = items.slice(0, options.limit);
        await io(options.field ? "revision" : options.filter ? "category" : "full", items.length);
        return {docs: items.map((item) => snapshot(key + "/" + item.id))};
      },
      async set(value) {
        await io(group(key) + ".write");
        docs.set(key, structuredClone(value));
      },
      async create(value) {return this.set(value);},
    };
  }
  return {
    collection: (id) => ref(id),
    async getAll(...refs) {
      await io("exact", refs.length);
      return refs.map((item) => snapshot(item.path));
    },
    async runTransaction(work) {
      const writes = [];
      const write = (target, data) => writes.push([target.path, structuredClone(data)]);
      const outcome = await work({
        get: (target) => target.get(),
        getAll: async (...refs) => {
          await io("transaction.getAll");
          return refs.map((item) => snapshot(item.path));
        },
        set: write, create: write,
      });
      if (writes.length) await io("commit");
      for (const [key, value] of writes) docs.set(key, value);
      return outcome;
    },
  };
}

function simulator({client = false} = {}) {
  let start, events, scenario, attempt, badGeo, routes, weatherHours, weatherBytes;
  const io = async (step, documents = 0, ms = delayMs.database) => {
    const event = {step, at: round(performance.now() - start), documents};
    events.push(event);
    await wait(ms + documents * delayMs.perWardrobeDoc);
    event.ms = round(performance.now() - start - event.at);
  };
  const db = offlineDatabase(io, fixture());
  const repository = createServerOnlyFirestoreStylistSessionRepositoryV2(db, {now: () => now});
  const admin = {messaging: () => ({sendEachForMulticast: () => io("push", 0, delayMs.push)})};
  const json = (body) => ({ok: true, status: 200, json: async () => body});

  function predict(stage, payload) {
    if (stage === "plain_advice") return {outcome: "answer",
      assistantText: "K sivej sa hodí tmavomodrá. Bielym tričkom kombináciu odľahčíš."};
    if (stage === "one_brain_tools") {
      const pending = payload.runtimeConstraints.pendingReplyRequired;
      const isTrip = scenario.startsWith("trip") || scenario.startsWith("strict");
      const full = !pending && !isTrip;
      return {
        kind: pending ? "final" : "tool_request", action: "chat", assistantText: "Rozumiem.",
        patch: full ? ["outfit", "retry", "pinSetup"].includes(scenario) ?
          {activityId: "office", activityLabel: "kancelária", environment: "indoor"} :
          {activityId: "city_walk", activityLabel: "prechádzka", environment: "mixed"} : {},
        scenarioMode: "current", pendingReplyDisposition: pending ? "answer" : "none",
        selectionHandoffIntent: pending ? "non_mutating" : "generate_outfit",
        selectionAction: pending ? "none" : "generate_outfit", selectionConstraints: [],
        locationQuery: null, locationTargetField: null, wardrobeScope: pending ? "none" : "full_relevant",
        replaceItemIds: [], retainItemIds: [], allowedSlots: [], allowedCategories: [],
      };
    }
    if (stage === "clarification_language") return {reply: payload.fallback};
    if (stage === "pinned_replacements") {
      const changes = Object.fromEntries(payload.pinnedEdit.groups.flatMap(({replaceItemIds, candidateIds}) =>
        replaceItemIds.map((id) => {
          const next = id.endsWith("2") ? id.slice(0, -1) : id + "2";
          const retain = scenario === "pinPartial" && !id.startsWith("pants");
          return [id, {candidateId: !retain && candidateIds.includes(next) ? next : null, reason}];
        })));
      return {changes, compromises: [], missingWardrobeNeeds: []};
    }
    if (stage === "outfit_selection") {
      const edit = payload.authorizedEditScope;
      const ids = scenario === "retry" && attempt++ === 0 ? ["unknown"] :
        edit ? payload.currentOutfit.itemIds.map((id) => !edit.replaceItemIds.includes(id) ||
          scenario === "pinPartial" && !id.startsWith("pants") ? id :
          id.endsWith("2") ? id.slice(0, -1) : id + "2") :
        scenario === "keep" ? alternatives : baseIds;
      return {selectedItemIds: ids, selectionReasons: ids.map((itemId) => ({itemId, reason})),
        compromises: [], missingWardrobeNeeds: []};
    }
    if (stage === "single_replacement") return {replacementItemId: payload.singleReplacement.candidateIds[0],
      reason, compromises: [], missingWardrobeNeeds: []};
    if (stage.endsWith("quality_judgment")) return {verdict: "pass", problems: [], retryGuidance: null};
    if (stage === "language") return {assistantText: "Mikinu si môžeš vyzliecť, keď sa pri chôdzi zahreješ."};
    throw new Error("unhandled offline schema");
  }

  async function fetchImpl(value, init) {
    const url = new URL(value);
    if (url.hostname === "api.openai.com") {
      const body = JSON.parse(init.body);
      const stage = body.text.format.name.replace(/^stylist_v2_/, "");
      const content = body.input.at(-1).content;
      const payload = JSON.parse(Array.isArray(content) ? content[0].text : content);
      routes.push({stage, model: body.model, bytes: Buffer.byteLength(init.body),
        ...(payload.candidateItems ? {candidates: payload.candidateItems.length} : {})});
      await io("model." + stage, 0, delayMs.model);
      return json({status: "completed", output_text: JSON.stringify(predict(stage, payload))});
    }
    if (url.hostname === "geocoding-api.open-meteo.com" || url.hostname === "nominatim.openstreetmap.org") {
      await io("geo", 0, delayMs.geocode);
      const name = url.searchParams.get("name");
      if (name === "Žilina") return json({results: [{id: 43, name, feature_code: "PPL",
        latitude: 49.22, longitude: 18.74, country_code: "SK", timezone: "Europe/Bratislava"}]});
      if (name !== "Melbourne" || scenario === "strict" && url.searchParams.get("countryCode") !== "AU") {
        badGeo++;
        return json(name ? {results: []} : []);
      }
      return json({results: [{id: 42, name, feature_code: "PPL", latitude: -37.8, longitude: 145,
        country_code: "AU", admin1: "Victoria", timezone: "Australia/Melbourne"}]});
    }
    if (url.hostname === "api.open-meteo.com") {
      await io("weather", 0, delayMs.weather);
      const end = Date.parse(url.searchParams.get("end_date"));
      const from = Date.parse(url.searchParams.get("start_date"));
      const time = Array.from({length: 24 + (end - from) / 3600000}, (_, i) =>
        new Date(from + i * 3600000).toISOString().slice(0, 16));
      const response = {timezone: Number(url.searchParams.get("latitude")) > 0 ?
        "Europe/Bratislava" : "Australia/Melbourne", hourly: {time,
        temperature_2m: time.map(() => 17), wind_speed_10m: time.map(() => 5),
        weather_code: time.map(() => 0), precipitation_probability: time.map(() => 10),
        rain: time.map((_, i) => i === time.length - 68 ? 8 : 0),
        showers: time.map(() => 0), snowfall: time.map(() => 0)}};
      weatherHours += time.length;
      weatherBytes += Buffer.byteLength(JSON.stringify(response));
      return json(response);
    }
    throw new Error("no network allowed");
  }
  const clock = () => now;
  const handler = createGroundedStylistChatV2Handler({
    db, admin, clock, fetchImpl, sessionRepository: repository, resolveOpenAISecret: () => "offline",
    locationResolver: createGuardedOpenMeteoLocationResolverV2({fetchImpl}),
    logger: {info() {}, warn() {}}, shoppingToolFactory: () => ({}),
  });
  const result = {};
  const previous = new Map();
  async function submit(label, payload, warm = false) {
    if (!warm) clearWardrobeCacheV2();
    events = [];
    routes = [];
    weatherHours = weatherBytes = 0;
    attempt = 0;
    badGeo = 0;
    scenario = label;
    start = performance.now();
    const response = await handler(payload, {auth: {uid: "demo"}});
    const chatId = payload.chatId;
    const ms = round(performance.now() - start);
    const count = (name) => events.filter((event) => event.step === name).length;
    const models = events.filter((event) => event.step.startsWith("model."));
    const changed = response.displayItemIds.filter((id) => !previous.get(chatId)?.includes(id)).length;
    if (response.outfitChanged) previous.set(chatId, response.displayItemIds);
    result[label] = {ms, action: response.action, models: models.length,
      retries: models.length - new Set(models.map((event) => event.step)).size,
      io: events.length - models.length, sessionGets: count("session.get"),
      wardrobeDocs: events.reduce((n, event) => n + event.documents, 0), fullReads: count("full"),
      invalidQueries: badGeo, pushes: count("push"), cards: response.displayItemIds.length,
      changed, keptJacket: response.displayItemIds.includes("jacket"), routes, weatherHours, weatherBytes, events};
    return {response, metrics: result[label]};
  }
  if (client) return submit;
  async function send(label, chatId, message, {warm = false, turnId = label} = {}) {
    return submit(label, {
      chatId, turnId, v2SessionId: chatId, message, notifyJobId: turnId,
      supportsIndependentDisplayItems: true, currentOutfitItemIds: [], history: [],
      clientContext: {todayDateKey: "2026-09-10", tomorrowDateKey: "2026-09-11", timezoneOffsetMinutes: 120},
    }, warm);
  }
  return async () => {
    await send("hello", "chat", "Ahoj!");
    await send("advice", "chat", "Aké farby sa hodia k sivej?");
    await send("outfit", "chat", "Navrhni mi outfit do kancelárie.");
    await send("thanks", "chat", "Ďakujem.");
    await send("why", "chat", "Prečo tieto nohavice?");
    await send("pants", "chat", "Vymeň nohavice.");
    await send("hoodie", "chat", "Daj mi inú mikinu.");
    await send("shoes", "chat", "Vymeň obuv.");
    await send("replay", "chat", "Vymeň obuv.", {turnId: "shoes"});
    await send("retry", "retry", "Navrhni mi celý outfit.");
    await send("warm", "retry", "Vymeň nohavice.", {warm: true});
    await send("keep", "chat", "Tá bunda sa mi páči, ostatné zmeň.");
    await send("pinSetup", "partial", "Navrhni mi outfit do kancelárie.");
    await send("pinPartial", "partial", "Nechaj bundu a zmeň zvyšok.");
    await send("walk", "walk", "Navrhni mi outfit na prechádzku po meste.");
    await send("walkTown", "walk", "Žilina");
    await send("walkTime", "walk", "Zajtra poobede");
    await send("tripOpen", "trip", "Čo si mám obliecť na huby do lesa?");
    await send("tripPlace", "trip", "Melbourne");
    await send("tripDay", "trip", "Zajtra");
    await send("tripTime", "trip", "14:00–16:00");
    await send("tripOpen2", "strict", "Čo si mám obliecť na huby do lesa?");
    await send("strict", "strict", "Bude to v lese pri Melbourne v Austrálii.");
    await send("strictDay", "strict", "Zajtra");
    await send("strictTime", "strict", "14:00–16:00");
    return result;
  };
}

async function main() {
  // Model adapters also report diagnostics on stdout. Emit aggregate data only.
  console.info = () => {};
  if (process.argv[2] === "--widget-fixtures") {
    // Test-only stdin/stdout protocol. Keep the synthetic session alive across
    // real Flutter composer submissions. No sockets or external transports.
    const submit = simulator({client: true});
    const lines = require("node:readline").createInterface({input: process.stdin});
    for await (const line of lines) {
      const {label, payload} = JSON.parse(line);
      process.stdout.write(JSON.stringify(await submit(label, payload)) + "\n");
    }
    return;
  }
  const samples = [];
  await simulator()();
  const repetitions = Number(process.argv[2] || 9);
  for (let i = 0; i < repetitions; i++) samples.push(await simulator()());
  const summary = Object.fromEntries(Object.keys(samples[0]).map((key) => {
    const values = samples.map((sample) => sample[key]);
    const ms = median(values.map((value) => value.ms));
    const {events, ...row} = values.find((value) => value.ms === ms);
    return [key, {...row, min: Math.min(...values.map((value) => value.ms)),
      max: Math.max(...values.map((value) => value.ms)),
      steps: events.map((e) => e.step + "@" + e.at + "+" + e.ms).join(" ")}];
  }));
  process.stdout.write(JSON.stringify({node: process.version, repetitions, delayMs, summary, samples}, null, 2) + "\n");
}
module.exports = {offlineDatabase};
if (require.main === module) main().catch((error) => {console.error(error.name); process.exitCode = 1;});
