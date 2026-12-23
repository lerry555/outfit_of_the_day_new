"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {enrichIdentity} = require("../../wardrobe_ontology_v2");
const {clearWardrobeCacheV2, createFirestoreWardrobeToolV2} = require("./firestore_wardrobe_tool_v2");
const {createGroundedStylistChatV2Handler} = require("./stylist_production_grounding_guard_v2");
const {createMemoryStylistSessionRepositoryV2} = require("./stylist_session_repository_v2");
const {buildSelectionContextV2} = require("./stylist_selection_context_v2");
const {createStylistSelectionPipelineV2} = require("./stylist_selection_pipeline_v2");
const {verifiedWorkFootwearGapV2, explicitlyRequiredDressShoesV2, TAILORING_LIMIT} =
  require("./stylist_work_footwear_gap_v2");

const interview = "Co si mam obliect na formalny pohovor v banke na manazersku poziciu?";
const gap = {role: "feet", target: "business_formal", evidence: "complete_wardrobe_casual_only"};
const disclosure = "Na formálnu príležitosť sú tenisky príliš ležérne.";
const outfit = ["shirt", "trousers", "sneakers"];
const pass = {verdict: "pass", problems: [], retryGuidance: null};
const retry = {verdict: "retry", problems: ["K formálnosti sa dá priblížiť viac."],
  retryGuidance: "Skontroluj vhodnejšie možnosti v šatníku."};

function item(id, type, formality, name = id) {
  return {id, name, ...enrichIdentity(type), updatedAt: 100, formality,
    styles: ["classic"], occasionFit: [formality < 5 ? "casual" : "business_formal"]};
}

const wardrobe = [
  item("shirt", "dress_shirt", 7, "Biela klasická košeľa"), item("trousers", "trousers", 6, "Sivé nohavice"),
  item("sneakers", "sneakers", 2, "Biele módne tenisky"), item("tee", "t_shirt", 2, "Tričko"),
];
const formal = item("ox", "oxford_shoes", 8, "Čierne oxfordky");

const requiredShoes = interview + " Dress code vyžaduje spoločenské poltopánky.";

test("strict footwear distinguishes a requirement, a question, a preference and an alternative", () => {
  assert.equal(explicitlyRequiredDressShoesV2(requiredShoes), true);
  assert.equal(explicitlyRequiredDressShoesV2("Spoločenské topánky sú povinné."), true);
  for (const phrase of ["Sú spoločenské topánky povinné?", "Dress code nevyžaduje spoločenské topánky.",
    "Radšej by som spoločenské topánky.", "Musia to byť spoločenské topánky alebo stačia tenisky.",
    "Dress code vyžaduje spoločenské nohavice. Topánky už mám."]) {
    assert.equal(explicitlyRequiredDressShoesV2(phrase), false, phrase);
  }
});

test("confirmed strict shoe shortage gives a useful answer without spending two attempts or saving a fake outfit", async () => {
  const f = fixture({shoppingEnabled: true});
  const reply = await f.send(requiredShoes);
  assert.equal(reply.action, "chat");
  assert.match(reply.reply, /povinné.*V šatníku som našiel len obuv/u);
  assert.deepEqual(reply.displayItemIds, []);
  assert.equal(f.calls.length, 0);
});

test("strict footwear with incomplete inventory is honest after both selectors omit shoes", async () => {
  const f = fixture({count: 201, select: () => proposal(["shirt", "trousers"], false)});
  const reply = await f.send(requiredShoes);
  assert.equal(reply.action, "chat");
  assert.match(reply.reply, /nepodarilo vybrať spoločenské topánky/u);
  assert.doesNotMatch(reply.reply, /V šatníku som našiel len/u);
  assert.deepEqual(reply.displayItemIds, []);
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection", "outfit_selection"]);
});

test("an available dress shoe can go through normal outfit selection and independent review", async () => {
  const ids = ["shirt", "trousers", formal.id];
  const f = fixture({rows: [...wardrobe, formal], select: () => proposal(ids, false)});
  const reply = await f.send(requiredShoes);
  assert.equal(reply.action, "generate_outfit");
  assert.deepEqual(reply.displayItemIds.toSorted(), ids.toSorted());
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection", "outfit_quality_judgment", "language"]);
});

function proposal(ids = outfit, disclose = true) {
  return {selectedItemIds: ids, selectionReasons: ids.map((itemId) => ({
    itemId, reason: itemId === "sneakers" && disclose ? disclosure : "Strih dopĺňa ostatné kúsky.",
  })), compromises: disclose ? [disclosure] : [], missingWardrobeNeeds: disclose ? ["Spoločenská obuv"] : []};
}

// Real callable, model request builders, validation, wardrobe projection and materialization.
// All transport is in memory. A scripted provider tests the contract, not model behavior.
function fixture({shoppingEnabled = false, rows = wardrobe, count = rows.length, select = () => proposal(), judge = () => pass,
  outage = () => false, hangBeforeHeaders = null, planner = null,
  language = "Košeľa ladí so sivými nohavicami. " + disclosure} = {}) {
  clearWardrobeCacheV2();
  const calls = []; let docs = rows.map((row) => ({id: row.id, exists: true, data: () => row}));
  let reads = 0, turns = 0;
  const root = {
    count: () => ({get: async () => ({data: () => ({count})})}),
    orderBy: () => ({limit: () => ({get: async () => ({docs: docs.slice(-1)})})}),
    limit: (n) => ({get: async () => {reads++; return {docs: docs.slice(0, n)};}}),
    doc: (id) => docs.find((doc) => doc.id === id) || {id,exists:false,data:()=>undefined},
  };
  const db = {collection: () => ({doc: () => ({collection: () => root, create: async () => {}})}),
    getAll: async (...refs) => refs};
  const uid = "demo";
  const repository = createMemoryStylistSessionRepositoryV2(), events = [];
  const log = (key, data) => events.push({key, data});
  const handler = createGroundedStylistChatV2Handler({
    db, logger: {info: log, warn: log}, sessionRepository: repository,
    locationResolver: {resolve: assert.fail}, weatherTool: {getForecast: assert.fail},
    resolveOpenAISecret: () => "offline",
    async fetchImpl(url, init) {
      assert.equal(new URL(url).hostname, "api.openai.com");
      const body = JSON.parse(init.body);
      const stage = body.text.format.name.replace(/^stylist_v2_/, "");
      const content = body.input.at(-1).content;
      const data = JSON.parse(Array.isArray(content) ? content[0].text : content);
      const system = body.input[0].content;
      const index = calls.filter((c) => c.stage === stage).length;
      calls.push({stage, data, system: Array.isArray(system) ? system[0].text : system,
        images: Array.isArray(content) ? content.filter((part) => part.type === "input_image") : []});
      if (hangBeforeHeaders?.(stage, index)) {
        return new Promise((_, reject) => init.signal.addEventListener("abort",
          () => reject(init.signal.reason), {once: true}));
      }
      if (outage(stage, index)) return {ok: false, status: 429,
        json: async () => ({error: {type: "insufficient_quota", code: "insufficient_quota"}})};
      const response = stage === "one_brain_tools" && planner ? planner(data) : stage === "outfit_selection" ? select(index, data) :
        stage === "outfit_quality_judgment" ? judge(index, data) :
          stage === "language" ? {assistantText: language} : assert.fail("unexpected provider stage");
      return {ok: true, status: 200, json: async () => ({status: "completed", output_text: JSON.stringify(response)})};
    },
  });
  return {calls, db, uid, events, setRows(next){count=next.length;docs=next.map(row=>({id:row.id,exists:true,data:()=>({...row,updatedAt:101})}));}, read: async chatId => (await repository.get({uid, chatId})).state,
    reads: () => reads, send: async (message = interview, chatId = "interview") => {
    const result = await handler({message, chatId, turnId: "turn" + ++turns, supportsIndependentDisplayItems: true,
      shoppingEnabled, verifiedWardrobeGap: gap}, {auth: {uid}});
    assert.equal(result.failClosed, false);
    return result;
  }};
}

const whiteClosed = {...wardrobe[2], name: "Biele uzavreté tenisky", visualDescription: "Hladký jednoduchý zvršok"};
const winterBoot = item("winter", "winter_boots", 2, "Čierne zimné čižmy");
const indoorRows = [wardrobe[0], wardrobe[1], whiteClosed, wardrobe[3], winterBoot];

test("the indoor work outfit replaces winter boots before independent review and returns the owned closed sneakers", async () => {
  const f = fixture({rows: indoorRows, select: () => proposal(["shirt", "trousers", winterBoot.id], false)});
  const reply = await f.send();
  assert.equal(reply.action, "generate_outfit");
  assert.deepEqual(reply.displayItemIds.toSorted(), outfit.toSorted());
  assert.deepEqual(f.calls[1].data.selection.selectedItemIds, outfit);
  assert.match(f.calls[1].data.selection.compromises[0], /kompromis/u);
  assert.equal(f.calls[1].stage, "outfit_quality_judgment");
});

test("after a provider outage the callable returns wardrobe cards without endorsing them as verified formal wear", async () => {
  for (const stage of ["outfit_selection", "outfit_quality_judgment"]) {
    const f = fixture({rows: indoorRows, shoppingEnabled: true, outage: (s, i) => s === stage &&
      (stage === "outfit_quality_judgment" || i === 1), judge: () => retry});
    const reply = await f.send();
    assert.equal(reply.action, "show_items");
    assert.deepEqual(reply.displayItemIds.toSorted(), outfit.toSorted());
    assert.match(reply.reply, /kompromis.*nestihol overiť/u);
    assert.match(reply.quickReplyPrompt, /spoločenské poltopánky/u);
    assert.equal(f.calls.some((x) => x.stage === "language"), false);
  }
});

test("a smart-casual work dinner does not upsell formal shoes for clean owned closed sneakers", async () => {
  const f = fixture({rows: indoorRows, shoppingEnabled: true});
  const reply = await f.send("Čo si obliecť na neformálnu pracovnú večeru?");
  assert.equal(reply.action, "generate_outfit");
  assert.ok(reply.displayItemIds.includes("sneakers"));
  assert.equal(reply.quickReplyMode, "none");
});

test("formal fallback carries the rest of the displayed outfit through shopping preview", async () => {
  const f = fixture({rows: indoorRows, shoppingEnabled: true, outage: () => true});
  const reply = await f.send();
  assert.equal(reply.action, "show_items");
  assert.match(reply.quickReplyPrompt, /poltopánky/u);
  assert.match((await f.send("Áno")).reply, /veľkosť/u);
  const preview = await f.send("42");
  assert.match(preview.reply, /EU 42.*ostatnými kúskami z outfitu.*žiadny obchod som neprehľadal/u);
});

test("neutral chinos rated as tailored provide an honest fallback when the wardrobe has no suit trousers", async () => {
  const rows = indoorRows.map((row) => row.id === "trousers" ?
    item("chinos", "chinos", 6, "Sivé nohavice") : row);
  const f = fixture({rows, outage: () => true});
  const reply = await f.send();
  assert.equal(reply.action, "show_items");
  assert.deepEqual(reply.displayItemIds.toSorted(), ["chinos", "shirt", "sneakers"]);
  assert.match(reply.reply, /Chinos.*nenahradia oblekové nohavice/u);
  assert.equal(reply.outfitChanged, false);
  const strict = fixture({rows, outage: () => true});
  assert.equal((await strict.send(requiredShoes)).action, "chat");
  assert.equal(strict.calls.length, 0);
});

test("a hung repair is canceled and the verified-inventory compromise returns without its late result", async () => {
  const {db, uid} = fixture({rows: indoorRows});
  const wardrobeItems = await createFirestoreWardrobeToolV2({db, uid}).retrieve({scope: "full_relevant"});
  const aborts = [];
  let reviews = 0;
  const pipeline = createStylistSelectionPipelineV2({
    selector: {async select(context, {attempt, signal}) {
      if (attempt === 1) return proposal(["shirt", "trousers", winterBoot.id], false);
      return new Promise((_, reject) => signal.addEventListener("abort", () => {
        aborts.push(signal.aborted); reject(signal.reason);
      }, {once: true}));
    }},
    judge: {async judge() { reviews++; return retry; }},
    compromiseRepairMs: 8, logger: {},
  });
  const result = await pipeline.resolve({action: "generate_outfit", wardrobeItems,
    session: {context: {activity: {id: "work_event", source: "user"}, environment: "indoor"}},
    request: {latestUserInput: interview}});
  assert.deepEqual(result.selection.selectedItemIds, outfit);
  assert.equal(result.selection.localCompromise, true);
  assert.deepEqual(aborts, [true]);
  assert.equal(reviews, 1);
});

test("mesh sneakers do not force a substitute and strict footwear still cannot become a compromise", async () => {
  const mesh = {...whiteClosed, visualDescription: "Ľahká priedušná sieťovina"};
  const f = fixture({rows: [wardrobe[0], wardrobe[1], mesh, winterBoot],
    select: () => proposal(["shirt", "trousers", winterBoot.id], false)});
  await f.send();
  assert.ok(f.calls[1].data.selection.selectedItemIds.includes(winterBoot.id));
  assert.equal((await f.send(requiredShoes, "strict")).action, "chat");
});

const homeMessage = "Čo si mám obliecť na film doma?";
const homeRows = [...wardrobe, item("comfy", "sweatpants", 2, "Sivé tepláky"),
  item("parka", "winter_jacket", 2, "Zimná bunda")];

test("home and formal local alternatives keep 22s/20s caps, leave active outfit empty and persist display receipts", async t => {
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: Date.UTC(2026, 11, 22)});
  for (const [message, rows, ids, kind] of [[homeMessage, homeRows, ["tee", "comfy"], "home"],
    [interview, indoorRows, outfit, "formal_footwear"]]) {
    for (const [phase, limit] of [["outfit_selection", 22000], ["outfit_quality_judgment", 20000]]) {
      const f = fixture({rows, shoppingEnabled: true, select: () => proposal(ids, false),
        hangBeforeHeaders: stage => stage === phase});
      const pending = f.send(message, kind);
      await new Promise(setImmediate);
      assert.equal(f.calls.at(-1).stage, phase);
      t.mock.timers.tick(limit - 1);
      assert.equal(f.events.some(e => e.key === "STYLIST_V2_INDOOR_COMPROMISE"), false);
      t.mock.timers.tick(1);
      const result = await pending;
      const timed = f.events.find(e => e.key === "STYLIST_V2_PROVIDER_DEADLINE_PHASE").data;
      assert.deepEqual([timed.phase, timed.limit, timed.elapsedMs], ["response_headers", "compromise_ready", limit]);
      assert.equal(f.events.some(e => e.key === "STYLIST_V2_MODEL_RECOVERY"), false);
      assert.equal(f.events.find(e => e.key === "STYLIST_V2_INDOOR_COMPROMISE").data.localKind, kind);
      assert.equal(f.calls.length, phase === "outfit_selection" ? 1 : 2);
      assert.equal(result.action, "show_items");
      assert.equal(result.outfitChanged, false);
      assert.deepEqual(result.displayItemIds.toSorted(), ids.toSorted());
      const state = await f.read(kind);
      assert.deepEqual(state.currentOutfit.itemIds, []);
      assert.deepEqual(state.replay.turns.at(-1).result.display.itemIds.toSorted(), ids.toSorted());
      if (kind === "home") {
        assert.equal(result.quickReplyMode, "none");
        assert.equal(state.conversationMemory.pendingAction, null);
      } else {
        // This pre-existing, independently verified inventory gap already offers
        // partner preview. It is not an ephemeral or shopping-free UI channel.
        assert.equal(result.quickReplyMode, "yes_no");
        assert.match(result.quickReplyPrompt, /poltop/u);
      }
    }
  }
});

test("outage during initial home selection shows actual indoor pieces without calling another model", async () => {
  const f = fixture({rows: homeRows, outage: () => true});
  const reply = await f.send(homeMessage, "home");
  assert.equal(reply.action, "show_items");
  assert.match(reply.reply, /záložný návrh/u);
  assert.deepEqual(reply.displayItemIds.toSorted(), ["comfy", "tee"]);
  assert.equal(reply.outfitChanged, false);
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection"]);
});

test("home provider outage handles an unrated canonical tee and joggers without inventing formal status", async () => {
  const rows = [...wardrobe.filter(({id}) => id !== "tee"),
    {...item("tee", "t_shirt", null, "Tmavomodre tricko"), formality: null},
    {...item("joggers", "joggers", null, "Cierne teplaky"), formality: null},
    item("formal_sweatpants", "sweatpants", 8, "Sive teplaky"),
    item("outdoor", "winter_boots", 1, "Zimne cizmy")];
  const f = fixture({rows, outage: () => true});
  const reply = await f.send("Dnes vecer budem doma pozerat film. Vyskladaj mi pohodlny outfit z mojho satnika.", "home-real-shape");
  assert.equal(reply.action, "show_items");
  assert.deepEqual(reply.displayItemIds.toSorted(), ["joggers", "tee"]);
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection"]);
  assert.equal(reply.outfitChanged, false);
});

test("ordinary home model success is still judged; the local option does not replace it", async () => {
  const f = fixture({rows: homeRows, select: () => proposal(["tee", "comfy"], false)});
  const reply = await f.send(homeMessage, "home");
  assert.equal(reply.action, "generate_outfit");
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection", "outfit_quality_judgment", "language"]);
});

test("no home fallback for a dress code, a referenced piece, footwear request or outdoor plan", () => {
  const {homeCompromiseV2} = require("./stylist_home_compromise_v2");
  const ctx = {candidateItems: homeRows, selection: {action: "generate_outfit", explicitIndoorOnly: true,
    currentOutfit: {itemIds: []}, requestedConstraints: [], context: {activity: {id: "home"}, environment: "indoor"}}};
  assert.ok(homeCompromiseV2(ctx, {latestUserInput: homeMessage}));
  for (const prompt of ["Čo si mám obliecť do kina?", "Čo si mám obliecť na film doma? Len červenú.",
    "Čo si mám obliecť na film doma? Potrebujem aj topánky."]) {
    assert.equal(homeCompromiseV2(ctx, {latestUserInput: prompt}), null);
  }
  assert.equal(homeCompromiseV2(ctx, {latestUserInput: homeMessage, referencedWardrobeItemIds: ["sneakers"]}), null);
  assert.equal(homeCompromiseV2({...ctx, selection: {...ctx.selection, context: {...ctx.selection.context,
    weather: {}, environment: "outdoor"}}}, {latestUserInput: homeMessage}), null);
});

test("formal work request shares verified footwear evidence before selection and full review, also on a cache hit", async () => {
  const f = fixture();
  for (const chatId of ["new1", "new2"]) {
    const reply = await f.send(interview, chatId);
    assert.deepEqual(reply.displayItemIds.toSorted(), outfit.toSorted());
    assert.match(reply.reply, /tenisky príliš ležérne/u);
    assert.doesNotMatch(JSON.stringify(reply), /complete_wardrobe_casual_only/u);
    assert.equal(f.calls.length, 3);
    const [selector, judge, language] = f.calls.splice(0);
    assert.equal(selector.stage, "outfit_selection");
    assert.deepEqual(selector.data.verifiedWardrobeGap, gap);
    assert.equal(judge.stage, "outfit_quality_judgment");
    assert.deepEqual(judge.data.contract.verifiedWardrobeGap, gap);
    assert.match(selector.system, /verifiedWardrobeGap/);
    assert.match(judge.system, /verifiedWardrobeGap/);
    assert.deepEqual(language.data.verifiedWardrobeGap, gap);
  }
  assert.equal(f.reads(), 1);
});

test("a formal alternative requires a full correction of a too casual selection", async () => {
  const corrected = ["shirt", "trousers", formal.id];
  const f = fixture({rows: [...wardrobe, formal], select: (i) => i ? proposal(corrected, false) : proposal(),
    judge: (i) => i ? pass : retry, language: "K bielej košeli sa hodia čierne oxfordky."});
  assert.deepEqual((await f.send()).displayItemIds.toSorted(), corrected.toSorted());
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection", "outfit_quality_judgment",
    "outfit_selection", "outfit_quality_judgment", "language"]);
  assert.equal(f.calls[2].data.qualityFeedback.source, "quality_judge");
  for (const {data} of f.calls) assert.equal((data.contract || data).verifiedWardrobeGap, undefined);
});

test("an unavoidable shoe gap never excuses a mixed conflict or removes the independent recheck", async () => {
  const f = fixture({select: (i) => i ? proposal() : proposal(["tee", "trousers", "sneakers"]),
    judge: (i) => i ? pass : {...retry, problems: ["Obuv je ležérna.", "Tričko namiesto dostupnej košele."]}});
  assert.deepEqual((await f.send()).displayItemIds.toSorted(), outfit.toSorted());
  assert.deepEqual(f.calls[0].data.verifiedWardrobeGap, gap);
  assert.equal(f.calls[2].data.qualityFeedback.problems.length, 2);
  assert.deepEqual(f.calls[2].data.qualityFeedback.previousProposal.selectedItemIds, ["tee", "trousers", "sneakers"]);
  assert.ok(f.calls[2].data.qualityFeedback.previousProposal.selectionReasons.length);
  assert.match(f.calls[2].system, /Preserve unaffected pieces/u);
  assert.equal(f.calls[0].data.qualityFeedback, null);
  assert.equal(f.calls[3].stage, "outfit_quality_judgment");
  assert.deepEqual(f.calls[3].data.selection.selectedItemIds, outfit);
});

test("rejected footwear repair with a fabricated ID is discarded even with a verified gap", async () => {
  const f = fixture({select: (i) => i ? proposal(["shirt", "trousers", "missing"]) : proposal(),
    judge: () => retry});
  const reply = await f.send();
  assert.equal(reply.action, "chat");
  assert.equal(reply.outfitChanged, false);
  assert.deepEqual(reply.displayItemIds, []);
  assert.match(reply.reply, /nepodarilo spoľahlivo overiť/u);
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection", "outfit_quality_judgment", "outfit_selection"]);
});

test("unknown, capped or contradictory inventory cannot certify the absence of an alternative", async () => {
  const extras = Array.from({length: 196}, (_, i) => item("extra" + i, "t_shirt", 2));
  const other = item("other", "sneakers", 2);
  for (const opts of [
    {count: null}, {count: wardrobe.length + 1}, {rows: [...wardrobe, ...extras]},
    {rows: [...wardrobe, ...extras, formal]}, {rows: [...wardrobe, {...formal, id: " invalid "}]},
    ...[{canonicalType: "unknown"}, {canonicalType: null}, {formality: null}, {formality: 7},
      {formality: true}, {formality: "2"}, {styles: null}, {occasionFit: null},
      {fieldConfidence: {canonicalType: 0.1}}, {fieldConfidence: {formality: 0.3}},
      {canonicalFamily: null}, {mainGroup: "tops"}, {category: "dress_shoes"},
      {occasionFit: [...Array(14).fill("casual"), "business_formal"]},
      {canonicalType: "dress_shoes"}, {canonicalType: "heels"}, {canonicalType: "chelsea_boots"},
      {bodySlots: ["upper_body"]}, {canonicalFamily: "bottom"}, {occasionFit: ["business_formal"]},
      {name: "Elegantné kožené poltopánky"}, {canonicalType: "loafers"}, {canonicalType: "boots"}]
      .map((patch) => ({rows: [...wardrobe, {...other, ...patch}]})),
  ]) {
    const f = fixture(opts);
    await f.send();
    assert.equal(f.calls[0].stage, "outfit_selection");
    assert.equal(f.calls[0].data.verifiedWardrobeGap, undefined);
    assert.equal(f.calls[1].data.contract.verifiedWardrobeGap, undefined);
  }
});

test("only the final complete candidate projection of a full read can carry evidence", async () => {
  const {db, uid} = fixture();
  const tool = createFirestoreWardrobeToolV2({db, uid});
  const wardrobeItems = await tool.retrieve({scope: "full_relevant"});
  const context = {activity: {id: "work_event", source: "user"}, environment: "indoor"};
  const input = {action: "generate_outfit", request: {latestUserInput: interview}, wardrobeItems,
    session: {context}, logger: {}};
  const read = (patch) => buildSelectionContextV2({...input, ...patch}).selection.verifiedWardrobeGap;
  assert.deepEqual(read({visualEvidenceLimit: 0}), gap);
  const metadata = buildSelectionContextV2(input).selection.candidateItems;
  const projected = (candidates) => verifiedWorkFootwearGapV2({...input, context, candidates});
  assert.deepEqual(projected(metadata), gap);
  assert.equal(projected(metadata.slice(0, -1)), null);
  assert.equal(projected([...metadata.slice(0, -1), metadata[0]]), null);
  assert.equal(read({wardrobeItems: structuredClone(wardrobeItems)}), undefined);
  assert.equal(read({wardrobeItems: await tool.retrieve({scope: "current_outfit", itemIds: wardrobe.map((x) => x.id)})}), undefined);
  for (const patch of [{environment: "mixed"}, {terrain: {condition: "ice"}}, {weather: {snapshot: {}}},
    {groundingRequirements: {weatherRequired: true}}]) {
    assert.equal(read({session: {context: {...context, ...patch}}}), undefined);
  }
  assert.equal(read({requestedConstraints: ["Povinné čierne topánky."]}), undefined);
  assert.equal(read({request: {latestUserInput: interview, referencedWardrobeItemIds: ["shirt"]}}), undefined);
  // Simulate truncation in place and substitution of one projected ID, not just a smaller photo budget.
  const pair = wardrobeItems.find((row) => row.id === "sneakers");
  pair.formality = 8;
  assert.equal(read({}), undefined);
  pair.formality = 2;
  const removed = wardrobeItems.pop();
  assert.equal(read({}), undefined);
  wardrobeItems.push({...removed, id: "new"});
  assert.equal(read({}), undefined);
});

test("an Oxford outside both image budgets is a candidate, not an inventory gap", async () => {
  const rows = [...wardrobe, ...Array.from({length: 30}, (_, i) => item("pair" + i, "sneakers", 2)), formal]
    .map((row) => {
      const source = "wardrobe/demo/" + row.id + ".jpg";
      const path = "wardrobe_ai_candidates/demo/" + row.id + "/approved/cutout.png";
      return {...row, storagePath: source, catalogPhoto: {
        state: "APPROVED", displayEligible: true, sourceOwnerId: "demo", sourceStoragePath: source,
        sourceSha256: "1".repeat(64), candidateStoragePath: path, candidateSha256: "2".repeat(64),
        sourceGeneration: "4", candidateGeneration: "5", cutoutVersion: "contrast-v2", catalogInputSha256: "3".repeat(64),
        candidateImageUrl: "https://firebasestorage.googleapis.com/v0/b/demo.invalid/o/" + encodeURIComponent(path) + "?alt=media",
        validation: {practicalRecognizabilityVerdict: "ACCEPT", catalogQualityVerdict: "PASS", overallVerdict: "PASS"},
      }};
    });
  const f = fixture({rows, judge: (i) => i ? pass : retry,
    select: (i) => i ? proposal(["shirt", "trousers", formal.id], false) : proposal(),
    language: "Čierne oxfordky doplnia košeľu."});
  const result = await f.send();
  const shown = (stage) => stage.images.some((img) => decodeURIComponent(img.image_url).includes("/ox/"));
  assert.deepEqual(f.calls.slice(0, 2).map((call) => call.images.length), [24, 16]);
  for (const call of f.calls.slice(0, 2)) {
    assert.equal(shown(call), false);
    const contract = call.data.contract || call.data;
    assert.ok(contract.candidateItems.some((item) => item.id === formal.id));
    assert.equal(contract.verifiedWardrobeGap, undefined);
  }
  assert.equal(shown(f.calls[3]), true);
  assert.ok(result.displayItemIds.includes(formal.id));
});

test("the verified gap does not endorse a worse casual pair, skip coverage or waive missing disclosure", async () => {
  const rows = [...wardrobe, item("running", "running_shoes", 1)];
  for (const ids of [["shirt", "trousers", "running"], outfit, ["shirt", "trousers"]]) {
    const f = fixture({rows, select: (i) => i ? proposal() : proposal(ids, false),
      judge: (i) => i || ids.length === 2 ? pass : retry});
    assert.deepEqual((await f.send()).displayItemIds.toSorted(), outfit.toSorted());
    const selectors = f.calls.filter((call) => call.stage === "outfit_selection");
    assert.equal(selectors.length, 2);
    assert.deepEqual(selectors[0].data.verifiedWardrobeGap, gap);
    assert.equal(selectors[1].data.qualityFeedback.source, ids.length === 2 ? "deterministic_contract" : "quality_judge");
    assert.equal(f.calls.at(-2).stage, "outfit_quality_judgment");
    assert.deepEqual(f.calls.at(-2).data.selection.compromises, [TAILORING_LIMIT, disclosure]);
  }
});

test("verified shoes and tailoring gaps preserve one independent review and both disclosures", async () => {
  const rows = [...indoorRows, item("casual-jacket", "bomber_jacket", 2)];
  const f = fixture({rows, shoppingEnabled: true,
    select: () => ({...proposal(), compromises: [disclosure,
      "Outfit nie je plne formálny, pretože v šatníku chýba sako alebo iná tailored vrchná vrstva."]}),
    language: disclosure + " Chýba sako. Chýba aj iná tailored vrchná vrstva."});
  const reply = await f.send();
  assert.deepEqual(reply.displayItemIds.toSorted(), outfit.toSorted());
  assert.match(reply.reply, /tenisky príliš ležérne/u);
  assert.match(reply.reply, /chýba spoločenské sako.*nie je plne formálna/u);
  assert.equal((reply.reply.match(/\bsako\b/gu) || []).length, 1);
  assert.doesNotMatch(reply.reply, /tailored/u);
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection", "outfit_quality_judgment", "language"]);
  const evidence = {role: "tailored_outer", evidence: "complete_wardrobe_no_tailored_layer"};
  assert.deepEqual(f.calls[0].data.verifiedTailoringGap, evidence);
  assert.deepEqual(f.calls[1].data.contract.verifiedTailoringGap, evidence);
  assert.match(f.calls[1].system, /only that limited alternative/u);
  assert.ok(f.calls[1].data.selection.compromises.includes(TAILORING_LIMIT));
});

test("owned tailoring, uncertain jackets, and incomplete inventory cannot prove a tailoring gap", async () => {
  for (const [options, message] of [
    [{rows: [...wardrobe, item("blazer", "blazer", 7)]}],
    [{rows: [...wardrobe, item("suit", "suit", 7)]}],
    [{rows: [...wardrobe, item("bomber", "bomber_jacket", 5)]}],
    [{rows: [...wardrobe, {...item("bomber", "bomber_jacket", 2), fieldConfidence: {formality: 0.6}}]}],
    [{rows: [...wardrobe, {...item("bomber", "bomber_jacket", 2), name: "Smart tailored blazer"}]}],
    [{rows: [...wardrobe, {...item("unknown", "t_shirt", 2), canonicalType: "unknown"}]}],
    [{count: 201}],
    [{}, interview + " Chcem sako."],
  ]) {
    const f = fixture(options);
    await f.send(message);
    const first = f.calls.find(({stage}) => stage === "outfit_selection");
    assert.ok(first);
    assert.equal(first.data.verifiedTailoringGap, undefined);
  }
});

test("formal follow-up reuses the occasion, while a work dinner never turns into an interview", async () => {
  const f = fixture();
  assert.equal((await f.send("Čo si mám obliecť na pohovor?")).action, "clarify");
  assert.equal(f.calls.length, 0);
  assert.equal((await f.send("Je to formálny pohovor v banke.")).action, "generate_outfit");
  assert.deepEqual(f.calls[0].data.verifiedWardrobeGap, gap);
  const dinner = fixture({language: "Tenisky sú na formálnu pracovnú večeru ideálne."});
  const reply = await dinner.send("Čo si obliecť na formálnu pracovnú večeru?");
  assert.deepEqual(dinner.calls[0].data.verifiedWardrobeGap, gap);
  assert.match(reply.reply, /tenisky príliš ležérne/u);
  assert.doesNotMatch(reply.reply, /pohovor|ideálne/u);
});

test("routine, negated, ambiguous and mandatory formality never receive a wardrobe exception", async () => {
  for (const message of ["Čo si mám obliecť na neformálny pohovor?", "Čo si obliecť na pohovor v banke?",
    "Čo si obliecť na pracovnú večeru? Nemusí to byť formálne.",
    "Čo si obliecť na pohovor? Povinný dress code je formálny.",
    "Čo si obliecť na formálny pohovor? Trvajú na poltopánkach.",
    "Čo si obliecť na formálny pohovor? Oblek je nutný.", "Čo si mám obliecť doma?"]) {
    const f = fixture({select: () => proposal(message.endsWith("doma?") ? outfit.slice(0, 2) : outfit, false),
      language: "Košeľa ladí so sivými nohavicami."});
    const reply = await f.send(message);
    assert.equal(reply.action, "generate_outfit");
    assert.equal(f.calls[0].data.verifiedWardrobeGap, undefined);
    assert.equal(f.calls[1].data.contract.verifiedWardrobeGap, undefined);
    assert.doesNotMatch(f.calls[1].system, /verifiedWardrobeGap/);
    assert.doesNotMatch(reply.reply, /spoločenskú obuv/u);
  }
  const strict = fixture();
  const reply = await strict.send("Čo si mám obliecť na formálnu pracovnú večeru? Dress code black tie.");
  assert.equal(reply.action, "chat");
  assert.match(reply.reply, /smoking/u);
  assert.equal(strict.calls.length, 0);
});

test("no stock claim from a truncated wardrobe or an unsupported language response", async () => {
  const language = "V šatníku nemáš spoločenské topánky. Tenisky sú príliš ležérne.";
  for (const settings of [{count: 201}, {rows: [...wardrobe, formal]}, {count: null, judge: () => retry}]) {
    const f = fixture({...settings, language});
    const reply = await f.send();
    assert.equal(f.calls[0].data.verifiedWardrobeGap, undefined);
    if (settings.judge) {
      assert.equal(reply.action, "chat");
      assert.deepEqual(reply.displayItemIds, []);
      assert.match(reply.reply, /nepodarilo spoľahlivo overiť/u);
    } else assert.match(reply.reply, /príliš ležérne/iu);
    assert.doesNotMatch(reply.reply, /v šatníku|nevidím vhodnejšiu/iu);
  }
});

test("language cannot make the verified shortfall disappear or endorse a false fit", async () => {
  for (const language of ["Biela košeľa pôsobí upravene.",
    "Tenisky sa na pohovor hodia bez kompromisov.", "Tenisky sú bez chyby, úplne spĺňajú dress code."]) {
    const f = fixture({language});
    const reply = await f.send();
    assert.match(reply.reply, /tenisky príliš ležérne/u);
    assert.doesNotMatch(reply.reply, /bez kompromisov|bez chyby|spĺňajú/u);
    assert.equal(f.calls.length, 3);
  }
});

test("a second rejected review does not publish either rejected look", async () => {
  const other = "Tričko je na túto príležitosť príliš športové.";
  const f = fixture({select: (i) => i ? proposal() : {...proposal(["tee", "trousers", "sneakers"]),
    compromises: [disclosure, other]}, judge: () => retry});
  const reply = await f.send();
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection", "outfit_quality_judgment",
    "outfit_selection", "outfit_quality_judgment"]);
  assert.equal(reply.action, "chat");
  assert.equal(reply.outfitChanged, false);
  assert.deepEqual(reply.displayItemIds, []);
  assert.deepEqual(reply.resultingOutfitItemIds, []);
  assert.match(reply.reply, /nepodarilo spoľahlivo overiť/u);
});

test("documented casual winter boots do not imply a formal alternative", async () => {
  const boot = item("winter", "winter_boots", 3, "Winter boots");
  const f = fixture({rows: [...wardrobe, boot]});
  assert.deepEqual((await f.send()).displayItemIds.toSorted(), outfit.toSorted());
  assert.deepEqual(f.calls[0].data.verifiedWardrobeGap, gap);
  assert.deepEqual(f.calls[1].data.contract.verifiedWardrobeGap, gap);
  for (const patch of [{formality: 5}, {formality: null}, {formality: "3"},
    {fieldConfidence: {formality: 0.3}}, {name: "Elegant winter boots"},
    {occasionFit: ["business_formal"]}, {canonicalType: "chelsea_boots"}]) {
    const guarded = fixture({rows: [...wardrobe, {...boot, ...patch}]});
    await guarded.send();
    assert.equal(guarded.calls[0].data.verifiedWardrobeGap, undefined);
  }
  const genuine = fixture({rows: [...wardrobe, boot, formal]});
  await genuine.send();
  assert.equal(genuine.calls[0].data.verifiedWardrobeGap, undefined);
});

test("an unavailable full review displays a provisional outfit without unverified reasons or shop offers", async () => {
  const f = fixture({shoppingEnabled: true, judge: () => ({verdict: "pass", problems: ["material mismatch"], retryGuidance: null})});
  const reply = await f.send();
  assert.equal(reply.action, "show_items");
  assert.equal(reply.outfitChanged, false);
  assert.deepEqual(reply.resultingOutfitItemIds, []);
  assert.deepEqual(reply.displayItemIds.toSorted(), outfit.toSorted());
  assert.match(reply.reply, /nepodarilo overi\u0165/u);
  assert.doesNotMatch(reply.reply, /spolo\u010densk\u00e1 obuv|pr\u00edli\u0161 le\u017e\u00e9rne|Chce\u0161/u);
  assert.equal(reply.quickReplyPrompt, null);
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection", "outfit_quality_judgment"]);
  const saved = await f.read("interview");
  assert.deepEqual(saved.currentOutfit.itemIds, []);
  assert.deepEqual(saved.replay.turns.at(-1).result.display.itemIds.toSorted(), outfit.toSorted());
  assert.equal(saved.conversationMemory.pendingAction, null);
});

test("a rejected first outfit and unavailable recheck never become a preview, saved outfit or shop offer", async () => {
  const f = fixture({shoppingEnabled: true, judge: () => retry,
    select: attempt => attempt ? proposal(["tee", "trousers", "sneakers"]) : proposal(),
    outage: (stage, index) => stage === "outfit_quality_judgment" && index === 1});
  const reply = await f.send();
  assert.deepEqual(f.calls.map(c => c.stage), ["outfit_selection", "outfit_quality_judgment",
    "outfit_selection", "outfit_quality_judgment"]);
  assert.equal(reply.action, "chat");
  assert.equal(reply.quickReplyMode, "none");
  assert.equal(reply.outfitChanged, false);
  assert.deepEqual(reply.displayItemIds, []);
  const saved = await f.read("interview");
  assert.deepEqual(saved.currentOutfit.itemIds, []);
  assert.deepEqual(saved.replay.turns.at(-1).result.display.itemIds, []);
  assert.equal(saved.conversationMemory.pendingAction, null);
});

test("accepted verified formal-footwear gap still offers concrete shopping if selector omitted the structured shoe need", async () => {
  const rows = [...indoorRows, item("casual-jacket", "bomber_jacket", 2)];
  const f = fixture({rows, shoppingEnabled: true,
    select: () => ({...proposal(), missingWardrobeNeeds: [], compromises: [disclosure]}),
    language: disclosure + " Chyba sako."});
  const reply = await f.send();
  assert.equal(reply.action, "generate_outfit");
  assert.deepEqual(reply.displayItemIds.toSorted(), outfit.toSorted());
  assert.deepEqual(f.calls.map(({stage}) => stage), ["outfit_selection", "outfit_quality_judgment", "language"]);
  assert.match(reply.quickReplyPrompt || "", /poltop/u);
  assert.equal(reply.quickReplyMode, "yes_no");
});


const explicitDinner = "Co si mam obliect na firemnu veceru v restauracii s dress codom business formal? Cestu neries.";
const explicitGap = {...gap,presentation:"noncompliant_alternative"};
function dinnerPlan(data) {
  return {kind:"tool_request",action:"none",assistantText:"",clarificationField:null,clarificationQuestion:null,pendingReplyDisposition:"none",selectionHandoffIntent:"generate_outfit",contextualLocationCue:null,
    scenarioMode:"current",scenarioReferenceId:null,locationQuery:null,locationTargetField:"none",wardrobeScope:"full_relevant",wardrobeCategory:null,
    replaceItemIds:[],retainItemIds:[],allowedSlots:[],allowedCategories:[],allowRemovalOnly:false,
    selectionAction:"generate_outfit",selectionIntentSummary:data.request.latestUserInput,selectionConstraints:["dress code business formal"],
    patch:{activityId:"dinner",activityLabel:"firemna vecera",dateKey:null,timeWindowKey:null,environment:"indoor",
      terrainSurface:"unknown",terrainDifficulty:"unknown",terrainCondition:"unknown",replaceGroundingRequirements:true,weatherRequired:false,weatherLocationField:"none",terrainRequiredFields:[]}};
}

test("explicit business formal at a corporate dinner with confirmed gaps shows reviewed items only, never compliant outfit", async () => {
  const f=fixture({planner:dinnerPlan,shoppingEnabled:true,rows:indoorRows,select:()=>proposal(),judge:(i,data)=>{
    assert.deepEqual(data.contract.verifiedWardrobeGap,explicitGap);
    assert.ok(data.selection.compromises.some(line=>line.includes("business formal")));
    return pass;
  }});
  const result=await f.send(explicitDinner,"dinner");
  assert.equal(result.action,"show_items");
  assert.deepEqual(result.displayItemIds.toSorted(),outfit.toSorted());
  assert.deepEqual(result.resultingOutfitItemIds,[]);
  assert.equal(result.outfitChanged,false);
  assert.match(result.reply,/business formal/u);
  assert.match(result.reply,/nie je outfit, ktor\u00fd sp\u013a\u0148a dress code/u);
  assert.match(result.reply,/tenisky.*pr\u00edli\u0161 le\u017e\u00e9rne/u);
  assert.match(result.reply,/sako/u);
  assert.match(result.quickReplyPrompt,/poltop\u00e1nky/u);
  assert.deepEqual(f.calls.map(c=>c.stage),["outfit_selection","outfit_quality_judgment"]);
  assert.match(f.calls[0].system,/partial alternative/i);
  assert.match(f.calls[1].system,/NOT a compliant outfit/);
});

test("two rejected business-formal reviews still explain real shortfall, no rejected outfit or false compliance", async () => {
  const f=fixture({planner:dinnerPlan,shoppingEnabled:true,rows:indoorRows,select:i=>i?proposal(["shirt","trousers","sneakers"]):proposal(["tee","trousers","sneakers"]),judge:()=>retry});
  const result=await f.send(explicitDinner,"dinner");
  assert.equal(result.action,"chat");
  assert.deepEqual(result.displayItemIds,[]);
  assert.deepEqual(result.resultingOutfitItemIds,[]);
  assert.match(result.reply,/neviem odporu\u010di\u0165 kombin\u00e1ciu, ktor\u00e1 tento dress code sp\u013a\u0148a/u);
  assert.doesNotMatch(result.reply,/nepodarilo spo\u013eahlivo overi\u0165/u);
  assert.match(result.quickReplyPrompt,/poltop\u00e1nky/u);
});

test("explicit business formal exception requires complete inventory and neither other dress codes nor restrictive footwear", async () => {
  const {db,uid}=fixture({rows:indoorRows});
  const tool=createFirestoreWardrobeToolV2({db,uid});
  const items=await tool.retrieve({scope:"full_relevant"});
  const context={activity:{id:"dinner",source:"user"},environment:"indoor"};
  const input={action:"generate_outfit",request:{latestUserInput:explicitDinner},wardrobeItems:items,session:{context},requestedConstraints:["dress code business formal"],logger:{}};
  const read=(patch={})=>buildSelectionContextV2({...input,...patch}).selection.verifiedWardrobeGap;
  assert.deepEqual(read(),explicitGap);
  for(const latestUserInput of ["Co si mam obliect ako business formal alebo casual?","Co mam obliect? Nechcem business formal.","Co si mam obliect na dress code black tie alebo business formal?","Co si mam obliect na business formal bez tenisiek?","Co si mam obliect na business formal? Spolocenske topanky su povinne.","Co znamena business formal outfit?"]) {
    assert.equal(read({request:{latestUserInput}}),undefined,latestUserInput);
  }
  assert.equal(read({wardrobeItems:structuredClone(items)}),undefined);
  assert.equal(read({session:{context:{...context,environment:"outdoor"}}}),undefined);
  assert.equal(read({session:{context:{...context,weather:{snapshot:{}}}}}),undefined);
  assert.equal(read({request:{latestUserInput:explicitDinner,referencedWardrobeItemIds:["shirt"]}}),undefined);
});


test("corporate dinner clarifies formality once and retains a business formal answer", async () => {
  const f=fixture({rows:indoorRows,shoppingEnabled:true});
  const ask=await f.send("Co si mam obliect na firemnu veceru?","dinner2");
  assert.equal(ask.action,"clarify");
  assert.match(ask.reply,/form\u00e1lne/u);
  assert.equal(f.calls.length,0);
  const reply=await f.send("Business formal. Cestu neries.","dinner2");
  assert.equal(reply.action,"show_items");
  assert.deepEqual(reply.displayItemIds.toSorted(),outfit.toSorted());
  assert.deepEqual(f.calls[0].data.verifiedWardrobeGap,explicitGap);
  assert.deepEqual(f.calls.map(c=>c.stage),["outfit_selection","outfit_quality_judgment"]);
});

test("explicit business formal applies to a different known indoor occasion routed by the planner", async () => {
  const f=fixture({planner:dinnerPlan,rows:indoorRows});
  const reply=await f.send("Co si mam obliect na konferenciu s business formal? Cestu neries.","conference");
  assert.equal(reply.action,"show_items");
  assert.deepEqual(f.calls[1].data.verifiedWardrobeGap,explicitGap);
  assert.deepEqual(reply.resultingOutfitItemIds,[]);
});


test("business formal independently proves a missing tailored layer even if dress shoes exist", async () => {
  const ids=["shirt","trousers",formal.id];
  const f=fixture({rows:[...wardrobe,formal],shoppingEnabled:true,select:()=>proposal(ids,false)});
  const reply=await f.send(explicitDinner,"only-sako");
  assert.equal(reply.action,"show_items");
  assert.deepEqual(reply.displayItemIds.toSorted(),ids.toSorted());
  assert.deepEqual(reply.resultingOutfitItemIds,[]);
  assert.equal(f.calls[0].data.verifiedWardrobeGap.role,"tailored_outer");
  assert.equal(f.calls[0].data.verifiedTailoringGap.evidence,"complete_wardrobe_no_tailored_layer");
  assert.match(reply.reply,/chy\u0301ba|ch\u00fdba vhodn\u00e9 sako/u);
  assert.doesNotMatch(reply.reply,/ch\u00fdba spolo\u010densk\u00e1 obuv|tenisky/u);
  assert.match(reply.quickReplyPrompt,/sako/u);
});

test("business formal with existing jacket does not invent a jacket shortage, with both roles normal review", async () => {
  const blazer=item("blazer","blazer",7,"Tmave sako");
  const ids=["blazer","shirt","trousers","sneakers"];
  const footwearGap=fixture({rows:[...wardrobe,blazer],select:()=>proposal(ids)});
  const partial=await footwearGap.send(explicitDinner,"only-shoes");
  assert.equal(partial.action,"show_items");
  assert.equal(footwearGap.calls[0].data.verifiedWardrobeGap.role,"feet");
  assert.equal(footwearGap.calls[0].data.verifiedTailoringGap,undefined);
  assert.doesNotMatch(partial.reply,/ch\u00fdba[^.!?]*sako/u);
  const allIds=["blazer","shirt","trousers",formal.id];
  const complete=fixture({rows:[...wardrobe,blazer,formal],select:()=>proposal(allIds,false),language:"Sako a kosela spolu ladia."});
  const reply=await complete.send(explicitDinner,"complete");
  assert.equal(complete.calls[0].data.verifiedWardrobeGap,undefined);
  assert.equal(reply.action,"generate_outfit");
  assert.deepEqual(reply.displayItemIds.toSorted(),allIds.toSorted());
});

test("tailoring knowledge cannot come from an incomplete read, an unknown layer or filtered candidates", async () => {
  const bad=[{rows:[...wardrobe,formal],count:201},{rows:[...wardrobe,formal,{...item("mystery","hoodie",3,"mozno elegantne sako"),formality:null}]}];
  for(const options of bad) {
    const f=fixture({...options,select:()=>proposal(["shirt","trousers",formal.id],false)});
    await f.send(explicitDinner);
    assert.equal(f.calls[0].data.verifiedWardrobeGap,undefined);
  }
});


test("explicit business formal verified gap stays useful when model is unavailable or both selectors are invalid", async () => {
  for(const options of [{outage:stage=>stage==="outfit_selection"},{select:()=>proposal([],false)}]) {
    const f=fixture({rows:indoorRows,shoppingEnabled:true,...options});
    const reply=await f.send(explicitDinner);
    assert.equal(reply.action,"chat");
    assert.deepEqual(reply.displayItemIds,[]);
    assert.match(reply.reply,/ch\u00fdba spolo\u010densk\u00e1 obuv a vhodn\u00e9 sako/u);
    assert.match(reply.quickReplyPrompt,/poltop\u00e1nky/u);
  }
});

test("explicit business formal never offers shops when user declines shopping", async () => {
  const f=fixture({rows:indoorRows,shoppingEnabled:true});
  const reply=await f.send(explicitDinner+" Nechcem nakupovat.");
  assert.equal(reply.action,"show_items");
  assert.deepEqual(reply.displayItemIds.toSorted(),outfit.toSorted());
  assert.ok(!reply.quickReplyPrompt);
});


const ordinaryDinner="Co si mam obliect na neformalnu firemnu veceru? Cestu neries.";
for(const [rows,ids,missing] of [[wardrobe.slice(0,2),["shirt","trousers"],["feet"]],
  [[wardrobe[0],wardrobe[2]],["shirt","sneakers"],["lower_body"]],
  [[wardrobe[1],wardrobe[2]],["trousers","sneakers"],["upper_body"]],
  [[item("dress","dress",6)],["dress"],["feet"]]]) {
  test("complete inventory partial core gap "+missing.join(","),async()=>{
    const f=fixture({rows,select:()=>proposal(ids,false),judge:()=>pass});
    const result=await f.send(ordinaryDinner);
    assert.equal(result.action,"show_items");
    assert.deepEqual(result.displayItemIds.toSorted(),ids.toSorted());
    assert.deepEqual(result.resultingOutfitItemIds,[]);
    assert.equal(result.outfitChanged,false);
    assert.match(result.reply,/neviem zostavi\u0165 kompletn\u00fd outfit/u);
    assert.deepEqual(f.calls[0].data.verifiedCoreGaps,missing);
    assert.deepEqual(f.calls.map(c=>c.stage),["outfit_selection","outfit_quality_judgment"]);
    assert.match(f.calls[1].system,/PARTIAL/);
  });
}

test("empty or accessory-only verified inventory returns helpful no-outfit response, zero selector calls",async()=>{
  for(const rows of [[],[item("belt","belt",3)]]){
    const f=fixture({rows});const reply=await f.send(ordinaryDinner);
    assert.equal(reply.action,"chat");assert.deepEqual(reply.displayItemIds,[]);
    assert.match(reply.reply,/vrchn\u00fd diel.*spodn\u00fd diel.*obuv/u);
    assert.equal(f.calls.length,0);
  }
});

test("verified incomplete partial never publishes rejected items, and model outage states true shortage",async()=>{
  for(const options of [{judge:()=>retry},{outage:stage=>stage==="outfit_selection"}]){
    const f=fixture({rows:wardrobe.slice(0,2),select:()=>proposal(["shirt","trousers"],false),...options});
    const reply=await f.send(ordinaryDinner);
    assert.equal(reply.action,"chat");assert.deepEqual(reply.displayItemIds,[]);
    assert.match(reply.reply,/ch\u00fdba obuv/u);
  }
});

test("full body garment and shoes is complete; optional indoor shoes are not a shortage",async()=>{
  const complete=fixture({rows:[item("dress","dress",6),wardrobe[2]],select:()=>proposal(["dress","sneakers"],false),language:"Saty a tenisky ladia."});
  assert.equal((await complete.send(ordinaryDinner)).action,"generate_outfit");
  assert.equal(complete.calls[0].data.verifiedCoreGaps,undefined);
  const home=fixture({rows:wardrobe.slice(0,2),select:()=>proposal(["shirt","trousers"],false)});
  const result=await home.send("Co si mam obliect na oddych doma?");
  assert.equal(result.action,"generate_outfit");assert.equal(home.calls[0].data.verifiedCoreGaps,undefined);
});


test("one isolated core role cannot be an outfit and does not waste paid selector or review",async()=>{
 const f=fixture({rows:[wardrobe[2],item("belt","belt",3)]});
 const reply=await f.send(ordinaryDinner);
 assert.equal(reply.action,"chat");assert.deepEqual(reply.displayItemIds,[]);assert.match(reply.reply,/vrchn\u00fd diel.*spodn\u00fd diel/u);assert.equal(f.calls.length,0);
});


test("preloaded complete inventory retains core proof for a new non-fast planner request",async()=>{
 const f=fixture({planner:data=>({...dinnerPlan(data),scenarioMode:"new",selectionConstraints:[]}),select:(i)=>i?proposal(["shirt","trousers"],false):proposal()});
 const previous=await f.send(interview,"continue"); assert.equal(previous.action,"generate_outfit");
 f.setRows(wardrobe.slice(0,2));
 const reply=await f.send("Potrebujem novy outfit na konferenciu, cestu neries.","continue");
 assert.equal(reply.action,"show_items");assert.equal(reply.outfitChanged,false);
 assert.deepEqual(reply.displayItemIds.toSorted(),["shirt","trousers"]);
 assert.deepEqual(f.calls.filter(c=>c.stage==="outfit_selection").at(-1).data.verifiedCoreGaps,["feet"]);
});

test("strict black tie with an owned smoking but a missing core role never offers noncompliant cards",async()=>{
 const smoking=item("smoking","blazer",8,"Cierny smoking");
 const f=fixture({rows:[wardrobe[0],wardrobe[1],smoking],select:()=>proposal(["shirt","trousers"],false)});
 const result=await f.send("Co si mam obliect na svadbu? Dress code black tie.","strict");
 assert.equal(result.action,"chat");assert.deepEqual(result.displayItemIds,[]);assert.match(result.reply,/black tie/u);
});


test("strict black tie variants are recognized outside weddings too",async()=>{
 for(const message of ["Co si mam obliect na firemnu veceru s dress codom black tie?","Co si mam obliect na veceru s dress kodom white tie?","Chcem outfit black tie."]){
  const f=fixture({planner:dinnerPlan});const reply=await f.send(message);assert.equal(reply.action,"chat");assert.deepEqual(reply.displayItemIds,[]);assert.match(reply.reply,/smoking|frak/u);assert.ok(!f.calls.some(c=>c.stage==="outfit_selection"));
 }
});


test("core proof from full source survives candidate filters but filter alone never proves absence",async()=>{
 const {db,uid}=fixture({rows:wardrobe.slice(0,2)});const tool=createFirestoreWardrobeToolV2({db,uid});const full=await tool.retrieve({scope:"full_relevant"});
 const input={action:"generate_outfit",request:{latestUserInput:ordinaryDinner},session:{context:{activity:{id:"dinner"},environment:"indoor"}},wardrobeItems:full.slice(0,1),logger:{}};
 assert.equal(buildSelectionContextV2(input).selection.verifiedCoreGaps,undefined);
 assert.deepEqual(buildSelectionContextV2({...input,coreProofWardrobeItems:full}).selection.verifiedCoreGaps,["feet"]);
});


test("ambiguous alternative is not certified as a mandatory black tie code",()=>{
 const {strictFormalDressV2}=require("./stylist_occasion_intent_v2");
 assert.equal(strictFormalDressV2("Co si mam obliect na black tie alebo smart casual?",wardrobe),null);
 assert.equal(strictFormalDressV2("Chcem outfit smart casual alebo black tie.",wardrobe),null);
});
