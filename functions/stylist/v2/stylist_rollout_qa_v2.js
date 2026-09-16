"use strict";

const assert = require("node:assert/strict");
const admin = require("firebase-admin");
const {hashValue} = require("../../costs/ai_usage_v1");
const {
  deleteQaAuthUserSelf,
  exchangeQaCustomToken,
  runQaCleanupV2,
} = require("./stylist_qa_auth_cleanup_v2");

const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || "outfitoftheday-4d401";
const API_KEY = String(process.env.FIREBASE_WEB_API_KEY || "").trim();
const MODE = String(process.env.STYLIST_QA_MODE || "smoke").trim();
const MAX_COST_USD = Number(process.env.STYLIST_QA_MAX_COST_USD || 0.5);
const NEXT_TURN_RESERVE_USD = Number(process.env.STYLIST_QA_NEXT_TURN_RESERVE_USD || 0.35);
const VALID_MODES = new Set(["smoke", "focused", "broad"]);

function item(name, canonicalType, bodySlots, extra = {}) {
  return {
    name,
    category: bodySlots.includes("feet") ? "footwear" :
      bodySlots.includes("lower_body") ? "bottoms" : "tops",
    canonicalType,
    canonicalFamily: extra.canonicalFamily || (bodySlots.includes("feet") ? "footwear" :
      bodySlots.includes("lower_body") ? "bottoms" : "tops"),
    bodySlots,
    layerPosition: extra.layerPosition || "base",
    colorProfile: {primary: {family: extra.color || "black", proportion: 1}},
    colors: [extra.color || "black"],
    warmth: extra.warmth ?? 4,
    formality: extra.formality ?? 2,
    outfitFunctions: extra.outfitFunctions || [],
    seasons: extra.seasons || ["spring", "summer", "autumn", "winter"],
    technicalProfile: extra.technicalProfile || {},
  };
}

const SMOKE_WARDROBE = new Map([
  ["shirt", item("Čierne tričko", "t_shirt", ["upper_body"], {warmth: 2})],
  ["pants", item("Sivé tepláky", "joggers", ["lower_body"], {color: "gray", warmth: 4})],
  ["sneakers", item("Športové tenisky", "running_shoes", ["feet"], {color: "white", warmth: 2})],
  ["hoodie", item("Svetlomodrá mikina", "hoodie", ["upper_body"],
    {color: "blue", warmth: 5, layerPosition: "mid"})],
]);

const RICH_WARDROBE = new Map([
  ["casual_top", item("Čierne bavlnené tričko", "t_shirt", ["upper_body"], {warmth: 2})],
  ["formal_shirt", item("Biela formálna košeľa", "dress_shirt", ["upper_body"],
    {color: "white", formality: 5, warmth: 2})],
  ["hoodie_blue", item("Modrá mikina", "hoodie", ["upper_body"],
    {color: "blue", warmth: 5, layerPosition: "mid", formality: 1})],
  ["sweater_gray", item("Sivý vlnený sveter", "sweater", ["upper_body"],
    {color: "gray", warmth: 7, layerPosition: "mid", formality: 3})],
  ["blazer_navy", item("Tmavomodré sako", "blazer", ["upper_body"],
    {color: "navy", warmth: 4, layerPosition: "outer", formality: 5})],
  ["jacket_black", item("Čierna ľahká bunda", "jacket", ["upper_body"],
    {warmth: 5, layerPosition: "outer", formality: 2})],
  ["rain_shell", item("Nepremokavá mestská bunda", "rain_jacket", ["upper_body"],
    {color: "navy", warmth: 4, layerPosition: "outer", technicalProfile: {waterproof: true}})],
  ["winter_coat", item("Teplý zimný kabát", "winter_coat", ["upper_body"],
    {warmth: 9, layerPosition: "outer", formality: 4, seasons: ["winter"]})],
  ["hiking_shell", item("Turistická nepremokavá bunda", "hiking_jacket", ["upper_body"],
    {color: "green", warmth: 6, layerPosition: "outer", outfitFunctions: ["hiking"],
      technicalProfile: {waterproof: true, windproof: true}})],
  ["jeans", item("Tmavé džínsy", "jeans", ["lower_body"], {color: "navy", warmth: 5})],
  ["formal_trousers", item("Tmavomodré spoločenské nohavice", "dress_trousers", ["lower_body"],
    {color: "navy", formality: 5, warmth: 4})],
  ["joggers", item("Sivé tepláky", "joggers", ["lower_body"], {color: "gray", formality: 1})],
  ["hiking_pants", item("Turistické nohavice", "hiking_pants", ["lower_body"],
    {color: "green", warmth: 6, outfitFunctions: ["hiking"], technicalProfile: {waterResistant: true}})],
  ["sneakers", item("Biele mestské tenisky", "sneakers", ["feet"], {color: "white", warmth: 2})],
  ["derby_black", item("Čierne kožené derby", "derby_shoes", ["feet"],
    {formality: 5, warmth: 3})],
  ["chelsea_black", item("Čierne Chelsea čižmy", "chelsea_boots", ["feet"],
    {formality: 4, warmth: 5})],
  ["winter_boots", item("Zateplené zimné topánky", "winter_boots", ["feet"],
    {warmth: 10, formality: 2, seasons: ["winter"], technicalProfile: {insulated: true}})],
  ["hiking_boots", item("Turistické topánky s pevnou podrážkou", "hiking_boots", ["feet"],
    {warmth: 6, formality: 1, outfitFunctions: ["hiking"],
      technicalProfile: {waterproof: true, ankleSupport: true, traction: true}})],
]);

function bratislavaDateKeys() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Bratislava", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.filter((part) => part.type !== "literal")
    .map((part) => [part.type, part.value]));
  const base = new Date(Date.UTC(Number(value.year), Number(value.month) - 1, Number(value.day)));
  const key = (offset) => new Date(base.getTime() + offset * 86400000).toISOString().slice(0, 10);
  return {todayDateKey: key(0), tomorrowDateKey: key(1)};
}

function safeError(error) {
  return String(error?.message || error || "unknown")
    .replace(/https?:\/\/\S+/gi, "[REDACTED_URL]")
    .replace(/(token|authorization|key)=?[^\s:]*/gi, "$1=[REDACTED]")
    .slice(0, 500);
}

function sorted(value) {
  return [...new Set(Array.isArray(value) ? value.map(String) : [])].sort();
}

function replyText(result) {
  return String(result?.stylistComment || result?.reply || "").trim();
}

function assertNaturalSlovak(result) {
  const text = replyText(result);
  assert.ok(text.length >= 15 && text.length <= 900, `language_length:${text.length}`);
  assert.doesNotMatch(text, /[–—]/u, "forbidden_dash_punctuation");
  assert.doesNotMatch(text, /by som zvolil/i, "forbidden_first_person_phrase");
  assert.doesNotMatch(text, /validator|candidateId|toolResults|fail-closed|grounding/i,
    "implementation_jargon");
}

async function callCallable(idToken, data) {
  const started = Date.now();
  const response = await fetch(`https://us-east1-${PROJECT_ID}.cloudfunctions.net/stylistChatV2`, {
    method: "POST",
    headers: {"Content-Type": "application/json", Authorization: `Bearer ${idToken}`},
    body: JSON.stringify({data}),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || !json.result) {
    throw new Error(`callable_failed:${response.status}:${String(json?.error?.status || "unknown")}`);
  }
  return {result: json.result, latencyMs: Date.now() - started};
}

function usageCost(data) {
  const exact = Number(data.estimatedCostUsd);
  if (Number.isFinite(exact)) return exact;
  const max = Number(data.estimatedCostUsdMax);
  return Number.isFinite(max) ? max : 0;
}

function summarizeUsage(docs) {
  const events = docs.map((doc) => ({id: doc.id, ...doc.data()}));
  events.sort((a, b) => {
    const am = typeof a.recordedAt?.toMillis === "function" ? a.recordedAt.toMillis() : 0;
    const bm = typeof b.recordedAt?.toMillis === "function" ? b.recordedAt.toMillis() : 0;
    return am - bm;
  });
  const byStageModel = {};
  const latencyByStage = {};
  let estimatedCostUsd = 0;
  let providerRetries = 0;
  let judgeRetries = 0;
  let deterministicRetries = 0;
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    estimatedCostUsd += usageCost(event);
    const key = `${event.feature || "unknown"}|${event.model || "unknown"}`;
    byStageModel[key] = (byStageModel[key] || 0) + 1;
    const stage = String(event.feature || "unknown");
    if (!latencyByStage[stage]) latencyByStage[stage] = [];
    if (Number.isFinite(Number(event.latencyMs))) latencyByStage[stage].push(Number(event.latencyMs));
    if (Number(event.providerAttempt) > 1) providerRetries += 1;
    if (stage === "stylist_v2_selector" && Number(event.modelAttempt) === 2) {
      const priorSelector = [...events.slice(0, i)].reverse()
        .find((candidate) => candidate.feature === "stylist_v2_selector" &&
          Number(candidate.modelAttempt) === 1);
      const priorJudge = [...events.slice(0, i)].reverse()
        .find((candidate) => candidate.feature === "stylist_v2_quality_judge");
      const selectorTime = priorSelector?.recordedAt?.toMillis?.() || 0;
      const judgeTime = priorJudge?.recordedAt?.toMillis?.() || 0;
      if (judgeTime > selectorTime) judgeRetries += 1;
      else deterministicRetries += 1;
    }
  }
  const latencyStats = Object.fromEntries(Object.entries(latencyByStage).map(([stage, values]) => [stage, {
    calls: values.length,
    totalMs: values.reduce((sum, value) => sum + value, 0),
    maxMs: values.length ? Math.max(...values) : 0,
    valuesMs: values,
  }]));
  return {
    totalModelCalls: events.length,
    byStageModel,
    providerRetries,
    judgeRetries,
    deterministicRetries,
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(9)),
    latencyByStage: latencyStats,
  };
}

async function main() {
  assert.ok(VALID_MODES.has(MODE), `invalid_mode:${MODE}`);
  assert.ok(Number.isFinite(MAX_COST_USD) && MAX_COST_USD > 0 && MAX_COST_USD <= 5,
    "invalid_cost_guard");
  if (!admin.apps.length) admin.initializeApp({projectId: PROJECT_ID});
  const db = admin.firestore();
  const auth = admin.auth();
  const stamp = Date.now();
  const uid = `stylist_qa54_${MODE}_${stamp}`;
  const userRef = db.collection("users").doc(uid);
  const serverRoot = db.collection("stylistSessionsV2Server").doc(uid);
  const wardrobe = new Map(MODE === "smoke" ? SMOKE_WARDROBE : RICH_WARDROBE);
  const dates = bratislavaDateKeys();
  const userKey = hashValue(uid);
  const turns = [];
  const scenarios = [];
  let usageSummary = null;
  let cleanupSummary = null;
  let failure = null;
  let tokenExchangeStarted = false;
  let authTokens = null;

  const collectUsage = async () => {
    const snap = await db.collection("aiUsageEventsV1").where("userKey", "==", userKey).get();
    return snap;
  };

  const spendGuard = async () => {
    const snap = await collectUsage();
    const current = summarizeUsage(snap.docs).estimatedCostUsd;
    if (current + NEXT_TURN_RESERVE_USD >= MAX_COST_USD) {
      throw new Error(`qa_cost_guard_stop:${current.toFixed(9)}:${MAX_COST_USD}`);
    }
  };

  const baseRequest = (sessionId, turnId, message, extra = {}) => ({
    v2SessionId: sessionId,
    turnId,
    message,
    history: [],
    currentOutfitItemIds: [],
    clientContext: {...dates, timezoneOffsetMinutes: -new Date().getTimezoneOffset()},
    ...extra,
  });

  const liveTurn = async (scenarioName, sessionId, message, extra = {}) => {
    await spendGuard();
    const turnId = `${scenarioName}_${turns.length + 1}_${stamp}`.replace(/[^A-Za-z0-9_-]/g, "_");
    const called = await callCallable(authTokens.idToken, baseRequest(sessionId, turnId, message, extra));
    assert.ok(called.latencyMs < 120000, `call_timeout_guard:${scenarioName}:${called.latencyMs}`);
    assert.equal(called.result.failClosed, false, `fail_closed:${scenarioName}`);
    turns.push({scenario: scenarioName, action: called.result.action,
      latencyMs: called.latencyMs, selectedIds: sorted(called.result.resultingOutfitItemIds)});
    return called.result;
  };

  const assertAuthorized = (result) => {
    const ids = sorted(result.resultingOutfitItemIds);
    for (const id of ids) assert.ok(wardrobe.has(id), `unauthorized_candidate:${id}`);
    const itemIds = sorted((result.resultingOutfitItems || []).map((entry) => entry.id));
    assert.deepEqual(itemIds, ids, "frozen_id_materialization_mismatch");
  };

  const assertComplete = (result) => {
    assert.equal(result.action, "generate_outfit");
    assertAuthorized(result);
    const selected = sorted(result.resultingOutfitItemIds).map((id) => wardrobe.get(id));
    const canCover = (slot, collection) => collection.some((entry) => {
      const slots = new Set(entry?.bodySlots || []);
      return slots.has(slot) || (["upper_body", "lower_body"].includes(slot) && slots.has("full_body"));
    });
    for (const slot of ["upper_body", "lower_body", "feet"]) {
      if (canCover(slot, [...wardrobe.values()])) {
        assert.ok(canCover(slot, selected), `missing_available_core_coverage:${slot}`);
      }
    }
    assertNaturalSlovak(result);
  };

  const currentPayload = (ids) => ({
    currentOutfitItemIds: ids,
    currentSelectionReasons: ids.map((itemId) => ({itemId, reason: `QA dôvod pre ${itemId}`})),
  });

  const scenario = async (name, fn) => {
    const started = Date.now();
    try {
      const detail = await fn();
      scenarios.push({name, status: "PASS", durationMs: Date.now() - started, ...detail});
    } catch (error) {
      scenarios.push({name, status: "FAIL", durationMs: Date.now() - started,
        error: safeError(error)});
      throw error;
    }
  };

  const generate = async (name, message, clarificationAnswer = null) => {
    const session = `${name}_${stamp}`;
    let result = await liveTurn(name, session, message);
    if (result.action === "clarify" && clarificationAnswer) {
      result = await liveTurn(name, session, clarificationAnswer);
    }
    assertComplete(result);
    return {session, result};
  };

  async function runSmoke() {
    const session = `smoke_${stamp}`;
    const first = await liveTurn("smoke", session, "zajtra idem na túru potrebujem outfit");
    assert.equal(first.action, "clarify");
    const why = await liveTurn("smoke", session, "načo ti to je");
    assert.equal(why.action, "chat");
    assert.equal(why.outfitChanged, false);
    const outfit = await liveTurn("smoke", session, "do Tatier");
    assertComplete(outfit);
    assert.ok(outfit.resultingOutfitItemIds.includes("sneakers"));
    scenarios.push({name: "minimal_smoke", status: "PASS",
      selectedIds: sorted(outfit.resultingOutfitItemIds), completeness: "upper_lower_feet"});
  }

  async function runFocused() {
    await scenario("formal_september", async () => {
      const {result} = await generate("formal_september",
        "Zajtra o 18:00 idem na formálnu svadbu v hoteli Carlton v Bratislave, najmä v interiéri. Vyber mi celý outfit.",
        "Bratislava, hotel Carlton, formálna svadba v interiéri.");
      const ids = sorted(result.resultingOutfitItemIds);
      assert.ok(ids.includes("derby_black") || ids.includes("chelsea_black"), "formal_footwear_missing");
      assert.ok(!ids.includes("winter_boots"), "misleading_winter_only_choice");
      return {selectedIds: ids};
    });
    await scenario("actual_cold_winter", async () => {
      const {result} = await generate("actual_cold_winter",
        "Dnes idem na dve hodiny pešo po meste. Vonku je -5 až 1 °C a sneží. Vyber mi celý teplý outfit.",
        "Bratislava, mestská prechádzka pri -5 až 1 °C a snežení.");
      assert.ok(result.resultingOutfitItemIds.includes("winter_boots"), "winter_boots_missing");
      return {selectedIds: sorted(result.resultingOutfitItemIds)};
    });
    await scenario("rainy_cool_city", async () => {
      const {result} = await generate("rainy_cool_city",
        "Dnes idem pešo po Bratislave, je 8 až 11 °C, prší a fúka. Vyber mi celý praktický outfit.",
        "Bratislava, mestská chôdza v daždi.");
      assert.ok(result.resultingOutfitItemIds.includes("rain_shell"), "rain_shell_missing");
      return {selectedIds: sorted(result.resultingOutfitItemIds)};
    });
    await scenario("normal_hike", async () => {
      const {result} = await generate("normal_hike",
        "Zajtra idem na bežnú turistiku po značenom chodníku pri Štrbskom Plese vo Vysokých Tatrách. Vyber celý outfit.",
        "Štrbské Pleso, značený turistický chodník.");
      assert.ok(result.resultingOutfitItemIds.includes("hiking_boots"), "hiking_boots_missing");
      return {selectedIds: sorted(result.resultingOutfitItemIds)};
    });
    await scenario("one_item_edit", async () => {
      const before = ["casual_top", "jeans", "sneakers", "jacket_black"];
      const result = await liveTurn("one_item_edit", `one_item_edit_${stamp}`,
        "Vymeň iba čierne tričko za bielu košeľu. Ostatné kúsky nechaj presne rovnaké.",
        currentPayload(before));
      assert.equal(result.action, "edit_outfit");
      const ids = sorted(result.resultingOutfitItemIds);
      for (const retained of ["jeans", "sneakers", "jacket_black"]) assert.ok(ids.includes(retained));
      assert.ok(ids.includes("formal_shirt"));
      assert.ok(!ids.includes("casual_top"));
      assertAuthorized(result);
      return {selectedIds: ids};
    });
    await scenario("explain_current_outfit", async () => {
      const before = ["casual_top", "jeans", "sneakers", "jacket_black"];
      const result = await liveTurn("explain_current_outfit", `explain_${stamp}`,
        "Prečo tento aktuálny outfit funguje? Nič nemeň.", currentPayload(before));
      assert.notEqual(result.action, "edit_outfit");
      assert.notEqual(result.action, "generate_outfit");
      assert.equal(result.outfitChanged, false);
      assert.deepEqual(sorted(result.resultingOutfitItemIds), sorted(before));
      return {selectedIds: sorted(result.resultingOutfitItemIds)};
    });
    await scenario("alternatives_non_mutating", async () => {
      const before = ["casual_top", "jeans", "sneakers", "jacket_black"];
      const result = await liveTurn("alternatives_non_mutating", `alternatives_${stamp}`,
        "Aké alternatívy mám k teniskám? Zatiaľ outfit nemeň.", currentPayload(before));
      assert.notEqual(result.action, "edit_outfit");
      assert.notEqual(result.action, "generate_outfit");
      assert.equal(result.outfitChanged, false);
      assert.deepEqual(sorted(result.resultingOutfitItemIds), sorted(before));
      return {selectedIds: sorted(result.resultingOutfitItemIds)};
    });
    await scenario("slovak_language_quality", async () => {
      const {result} = await generate("slovak_language_quality",
        "Vyber mi celý zimný outfit na mestskú prechádzku pri -5 až 1 °C. V komentári prirodzene uveď tento teplotný rozsah.",
        "Bratislava, mestská prechádzka pri -5 až 1 °C.");
      assertNaturalSlovak(result);
      assert.match(replyText(result), /-5\s+až\s+1\s*°C/u, "negative_temperature_range_not_preserved");
      return {selectedIds: sorted(result.resultingOutfitItemIds)};
    });
  }

  async function runBroad() {
    await scenario("usa_country_then_colorado", async () => {
      const session = `usa_${stamp}`;
      const first = await liveTurn("usa_country_then_colorado", session,
        "O dva týždne idem do USA na mestský výlet a potrebujem outfit.");
      assert.equal(first.action, "clarify");
      const second = await liveTurn("usa_country_then_colorado", session,
        "Denver v Colorade, prechádzka po meste.");
      assert.ok(["generate_outfit", "clarify"].includes(second.action));
      if (second.action === "generate_outfit") assertComplete(second);
      assert.doesNotMatch(String(second.resolvedContext?.weatherLocationLabel || ""), /Paris|Texas/i);
      return {action: second.action, selectedIds: sorted(second.resultingOutfitItemIds)};
    });
    for (const entry of [
      ["swiss_alps_zermatt", "Zajtra idem na nenáročnú turistiku pri Zermatte vo Švajčiarsku. Vyber celý outfit.", /Zermatt|Švaj/i],
      ["andorra_pyrenees", "Zajtra idem na turistiku v Pyrenejach pri Andorra la Vella v Andorre. Vyber celý outfit.", /Andorra/i],
      ["paris_france_not_texas", "Zajtra idem na celodennú prechádzku po Paríži vo Francúzsku. Vyber celý outfit.", /Paris|Paríž|France|Francúz/i],
    ]) {
      await scenario(entry[0], async () => {
        const {result} = await generate(entry[0], entry[1], entry[1]);
        assert.match(String(result.resolvedContext?.weatherLocationLabel || ""), entry[2]);
        if (entry[0] === "paris_france_not_texas") {
          assert.doesNotMatch(String(result.resolvedContext?.weatherLocationLabel || ""), /Texas/i);
        }
        return {selectedIds: sorted(result.resultingOutfitItemIds)};
      });
    }
    for (const entry of [
      ["wedding_lyon_formality", "Zajtra idem na formálnu svadbu v Lyone vo Francúzsku. Vyber celý outfit."],
      ["interview_berlin_formality", "Zajtra idem na formálny pracovný pohovor v Berlíne v Nemecku. Vyber celý outfit."],
    ]) {
      await scenario(entry[0], async () => {
        const {result} = await generate(entry[0], entry[1], entry[1]);
        const ids = sorted(result.resultingOutfitItemIds);
        assert.ok(ids.includes("formal_shirt"));
        assert.ok(ids.includes("formal_trousers"));
        assert.ok(ids.includes("derby_black") || ids.includes("chelsea_black"));
        return {selectedIds: ids};
      });
    }
    await scenario("festival_france_requires_narrowing", async () => {
      const result = await liveTurn("festival_france_requires_narrowing", `festival_${stamp}`,
        "Zajtra idem do Francúzska na hudobný festival a potrebujem outfit.");
      assert.equal(result.action, "clarify");
      assert.equal(result.outfitChanged, false);
      return {action: result.action};
    });
    await scenario("hoodie_edit_preserves_jacket_and_rest", async () => {
      const before = ["casual_top", "hoodie_blue", "jeans", "sneakers", "jacket_black"];
      const result = await liveTurn("hoodie_edit_preserves_jacket_and_rest", `hoodie_edit_${stamp}`,
        "Vymeň iba modrú mikinu za sivý sveter. Bundu a všetko ostatné zachovaj.", currentPayload(before));
      assert.equal(result.action, "edit_outfit");
      const ids = sorted(result.resultingOutfitItemIds);
      for (const retained of ["casual_top", "jeans", "sneakers", "jacket_black"]) assert.ok(ids.includes(retained));
      assert.ok(ids.includes("sweater_gray"));
      assert.ok(!ids.includes("hoodie_blue"));
      return {selectedIds: ids};
    });
    await scenario("bottom_edit_preserves_other_slots", async () => {
      const before = ["casual_top", "jeans", "sneakers", "jacket_black"];
      const result = await liveTurn("bottom_edit_preserves_other_slots", `bottom_edit_${stamp}`,
        "Vymeň iba džínsy za sivé tepláky. Ostatné kúsky nemeň.", currentPayload(before));
      assert.equal(result.action, "edit_outfit");
      const ids = sorted(result.resultingOutfitItemIds);
      for (const retained of ["casual_top", "sneakers", "jacket_black"]) assert.ok(ids.includes(retained));
      assert.ok(ids.includes("joggers"));
      assert.ok(!ids.includes("jeans"));
      return {selectedIds: ids};
    });
    await scenario("sneaker_alternatives_question_is_not_edit", async () => {
      const before = ["casual_top", "jeans", "sneakers", "jacket_black"];
      const result = await liveTurn("sneaker_alternatives_question_is_not_edit", `alt_${stamp}`,
        "Aké alternatívy by sa hodili namiesto tenisiek? Len mi ich opíš, outfit zatiaľ nemeň.", currentPayload(before));
      assert.notEqual(result.action, "edit_outfit");
      assert.equal(result.outfitChanged, false);
      assert.deepEqual(sorted(result.resultingOutfitItemIds), sorted(before));
      return {selectedIds: sorted(result.resultingOutfitItemIds)};
    });
    await scenario("shopping_decline_keeps_outfit", async () => {
      await userRef.collection("wardrobe").doc("hiking_boots").delete();
      wardrobe.delete("hiking_boots");
      const session = `shop_decline_${stamp}`;
      let generated = await liveTurn("shopping_decline_keeps_outfit", session,
        "Zajtra idem na túru pri Štrbskom Plese. Vyber celý outfit.");
      if (generated.action === "clarify") {
        generated = await liveTurn("shopping_decline_keeps_outfit", session,
          "Štrbské Pleso, bežný značený chodník.");
      }
      assertComplete(generated);
      const before = sorted(generated.resultingOutfitItemIds);
      assert.equal(generated.quickReplyMode, "yes_no");
      const declined = await liveTurn("shopping_decline_keeps_outfit", session, "Nie");
      assert.equal(declined.outfitChanged, false);
      assert.deepEqual(sorted(declined.resultingOutfitItemIds), before);
      return {selectedIds: before};
    });
    await scenario("new_chat_isolation", async () => {
      const result = await liveTurn("new_chat_isolation", `new_chat_${stamp}`, "Ahoj");
      assert.deepEqual(sorted(result.resultingOutfitItemIds), []);
      assert.equal(result.outfitChanged, false);
      return {selectedIds: []};
    });
    await scenario("pending_skip_proceeds_without_fake_location", async () => {
      const session = `skip_${stamp}`;
      const first = await liveTurn("pending_skip_proceeds_without_fake_location", session,
        "Zajtra idem na túru a potrebujem outfit.");
      assert.equal(first.action, "clarify");
      const second = await liveTurn("pending_skip_proceeds_without_fake_location", session,
        "Preskoč počasie a pokračuj bez lokality.");
      assertComplete(second);
      assert.ok(!second.resolvedContext?.weatherLocationLabel);
      return {selectedIds: sorted(second.resultingOutfitItemIds)};
    });
    await scenario("pending_unrelated_does_not_become_location", async () => {
      const session = `unrelated_${stamp}`;
      const first = await liveTurn("pending_unrelated_does_not_become_location", session,
        "Zajtra idem na túru a potrebujem outfit.");
      assert.equal(first.action, "clarify");
      const second = await liveTurn("pending_unrelated_does_not_become_location", session,
        "Zmenil som plán, idem na večeru doma.");
      assert.doesNotMatch(String(second.resolvedContext?.weatherLocationLabel || ""), /Zmenil|večeru doma/i);
      return {action: second.action, selectedIds: sorted(second.resultingOutfitItemIds)};
    });
    await scenario("telemetry_uses_only_terra_and_luna", async () => {
      await new Promise((resolve) => setTimeout(resolve, 1800));
      const snap = await collectUsage();
      const events = snap.docs.map((doc) => doc.data());
      assert.ok(events.length > 0, "usage_events_missing");
      const expected = {
        stylist_v2_one_brain: "gpt-5.6-terra",
        stylist_v2_selector: "gpt-5.6-terra",
        stylist_v2_quality_judge: "gpt-5.6-terra",
        stylist_v2_language: "gpt-5.6-luna",
      };
      for (const event of events) {
        assert.equal(event.model, expected[event.feature], `unexpected_routing:${event.feature}:${event.model}`);
      }
      return {usageEvents: events.length};
    });
  }

  try {
    await userRef.set({_qaStylistRollout: true, qaMode: MODE,
      createdAt: admin.firestore.FieldValue.serverTimestamp()});
    const batch = db.batch();
    for (const [id, data] of wardrobe) {
      batch.set(userRef.collection("wardrobe").doc(id), {
        ...data, updatedAt: admin.firestore.Timestamp.now(), wardrobeItemRevision: 1,
      });
    }
    await batch.commit();
    tokenExchangeStarted = true;
    authTokens = await exchangeQaCustomToken({
      apiKey: API_KEY,
      customToken: await auth.createCustomToken(uid),
    });
    assert.equal(authTokens.localId, uid, "qa_auth_uid_mismatch");
    if (MODE === "smoke") await runSmoke();
    if (MODE === "focused") await runFocused();
    if (MODE === "broad") await runBroad();
  } catch (error) {
    failure = safeError(error);
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 2200));
    const usageSnap = await collectUsage().catch(() => null);
    usageSummary = usageSnap ? summarizeUsage(usageSnap.docs) : null;
    try {
      const cleanup = await runQaCleanupV2({
        firestoreCleanup: async () => {
          const cleanupUsage = await collectUsage();
          for (let i = 0; i < cleanupUsage.docs.length; i += 400) {
            const cleanupBatch = db.batch();
            for (const doc of cleanupUsage.docs.slice(i, i + 400)) cleanupBatch.delete(doc.ref);
            await cleanupBatch.commit();
          }
          await db.recursiveDelete(serverRoot);
          await db.recursiveDelete(userRef);
          const [remainingUsage, remainingUser, remainingServerSessions] = await Promise.all([
            collectUsage(),
            userRef.get(),
            serverRoot.collection("sessions").limit(1).get(),
          ]);
          cleanupSummary = {
            deletedUsageDocuments: cleanupUsage.size,
            remainingUsageDocuments: remainingUsage.size,
            userDocumentExists: remainingUser.exists,
            serverSessionDocuments: remainingServerSessions.size,
          };
          assert.equal(remainingUsage.empty, true, "qa_usage_cleanup_incomplete");
          assert.equal(remainingUser.exists, false, "qa_user_cleanup_incomplete");
          assert.equal(remainingServerSessions.empty, true, "qa_server_session_cleanup_incomplete");
        },
        authCleanup: async () => {
          if (!tokenExchangeStarted) return {deleted: false, accountCreated: false};
          assert.ok(authTokens, "qa_auth_tokens_unavailable_for_cleanup");
          return deleteQaAuthUserSelf({apiKey: API_KEY, authTokens});
        },
      });
      cleanupSummary = {
        ...cleanupSummary,
        authSelfDelete: cleanup.auth,
        ok: true,
      };
    } catch (error) {
      cleanupSummary = {...cleanupSummary, ok: false};
      failure = failure || safeError(error);
    }
  }

  if (!failure) {
    try {
      const expectedScenarioCount = MODE === "smoke" ? 1 : MODE === "focused" ? 8 : 15;
      assert.equal(scenarios.length, expectedScenarioCount, "scenario_count_mismatch");
      assert.equal(scenarios.filter((entry) => entry.status === "PASS").length,
        expectedScenarioCount, "scenario_failure_present");
      assert.ok(usageSummary && usageSummary.totalModelCalls > 0, "usage_summary_missing");
      assert.ok(usageSummary.estimatedCostUsd < MAX_COST_USD, "qa_cost_limit_reached");
      const expectedModels = {
        stylist_v2_one_brain: "gpt-5.6-terra",
        stylist_v2_selector: "gpt-5.6-terra",
        stylist_v2_quality_judge: "gpt-5.6-terra",
        stylist_v2_language: "gpt-5.6-luna",
      };
      for (const key of Object.keys(usageSummary.byStageModel)) {
        const [stage, model] = key.split("|");
        assert.equal(model, expectedModels[stage], `unexpected_stage_model:${key}`);
      }
      if (MODE === "smoke") {
        const stageCalls = (stage) => Object.entries(usageSummary.byStageModel)
          .filter(([key]) => key.startsWith(`${stage}|`))
          .reduce((sum, [, count]) => sum + count, 0);
        assert.ok(stageCalls("stylist_v2_selector") >= 1 &&
          stageCalls("stylist_v2_selector") <= 2, "smoke_selector_call_bound");
        assert.equal(stageCalls("stylist_v2_quality_judge"), 1, "smoke_judge_not_reached");
        assert.equal(stageCalls("stylist_v2_language"), 1, "smoke_language_not_reached");
        assert.ok(usageSummary.totalModelCalls <= 8, "smoke_model_calls_unbounded");
      }
    } catch (error) {
      failure = safeError(error);
    }
  }

  const totalTurnLatencyMs = turns.reduce((sum, turn) => sum + turn.latencyMs, 0);
  const result = {
    ok: !failure,
    mode: MODE,
    expectedScenarioCount: MODE === "smoke" ? 1 : MODE === "focused" ? 8 : 15,
    passedScenarios: scenarios.filter((entry) => entry.status === "PASS").length,
    scenarios,
    usage: usageSummary,
    turnLatency: {totalMs: totalTurnLatencyMs, values: turns.map((turn) => ({
      scenario: turn.scenario, action: turn.action, latencyMs: turn.latencyMs,
    }))},
    cleanup: cleanupSummary,
    configuredCostGuardUsd: MAX_COST_USD,
    failure,
  };
  console.log(`QA_RESULT ${JSON.stringify(result)}`);
  if (failure) throw new Error(failure);
}

main().catch((error) => {
  console.error(`STYLIST_ROLLOUT_QA_FAILED ${safeError(error)}`);
  process.exitCode = 1;
});
