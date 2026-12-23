"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {compactWardrobeForModelV2} = require("./openai_stylist_model_port_v2");
const {judgeInputV2, createOpenAiOutfitQualityJudgeV2} = require("./openai_outfit_quality_judge_v2");
const {unpackFullJudgePayloadV2} = require("./stylist_full_judge_codec_v2");

function fixture(extra = {}) {
  const groups = [
    ["tops", "t_shirts", "upper_body", "t_shirt", "top", "base"],
    ["tops", "hoodies", "upper_body", "hoodie", "top", "mid"],
    ["outerwear", "jackets", "upper_body", "shell_jacket", "outerwear", "outer"],
    ["bottoms", "jeans", "lower_body", "jeans", "bottom", null],
    ["footwear", "sneakers", "feet", "sneakers", "shoes", null],
    ["footwear", "boots", "feet", "winter_boots", "shoes", null],
  ];
  const items = groups.flatMap(([category, subCategory, slot, canonicalType, canonicalFamily, layerPosition], g) =>
    Array.from({length: 8}, (_, i) => ({
      id: `owned-g${g}-${i}`, name: `Kúsok ${g}-${i}`, category, subCategory, mainGroup: category,
      bodySlots: [slot], canonicalType, canonicalFamily, layerPosition,
      colors: ["black", "blue", "white", "olive"].slice(i % 4, i % 4 + 1), primaryColor: i % 2 ? "black" : "grey",
      warmth: i + g, formality: g === 5 ? (i === 6 ? 1 : 2) : i % 4,
      occasionFit: i % 2 ? ["casual", "outdoor"] : ["smart_casual"], seasons: ["autumn", "spring"],
      safety: {waterproof: i === 3, grip: i === 5 ? "documented" : "unknown", upper: g === 4 ? "mesh" : "closed"},
      // A structurally conflicting piece stays distinct and exact.
      ...(i === 7 && g === 1 ? {bodySlots: ["lower_body", "upper_body"], canonicalFamily: "unknown"} : {}),
      imageUrl: i % 7 ? `https://assets.example.test/${g}-${i}.png` : undefined,
    })));
  const selection = {selectedItemIds: ["owned-g0-1", "owned-g1-4", "owned-g3-1", "owned-g5-5"],
    selectionReasons: [{itemId: "owned-g5-5", reason: "Doložená priľnavosť"}], compromises: []};
  const context = {selection: {action: "generate_outfit", context: {activity: {id: "everyday"}},
    currentOutfit: {itemIds: ["owned-g3-2"]}, candidateItems: compactWardrobeForModelV2(items), ...extra},
  candidateItems: items};
  return {context, selection};
}

const gap = {role: "feet", target: "business_formal", evidence: "complete_wardrobe_casual_only"};
const work = {activity: {id: "work_event", source: "user"}, environment: "indoor"};
const cases = {
  ordinary: {},
  formal: {verifiedWardrobeGap: {type: "formal_footwear", eligibleFootwearIds: ["owned-g5-5", "owned-g5-6"]},
    requestedConstraints: ["black tie", "shoes from wardrobe"], context: {activity: {id: "wedding"}}},
  pinned: {action: "edit_outfit", pinnedEdit: {pinnedItemId: "owned-g3-2", groups: [{candidateIds: ["owned-g3-1"]}]},
    authorizedEditScope: {retainItemIds: ["owned-g3-2"], replaceItemIds: ["owned-g1-0"]}},
  wetOutdoor: {context: {activity: {id: "festival"}, environment: "outdoor", terrain: {surface: "grass"},
    weather: {snapshot: {willRain: false, modeledRainPreviousTwoDaysMm: 37, groundHistory: "wet"}}}},
};
for (const [label, extra] of Object.entries(cases)) test(`full judge codec preserves ${label} contract and actual images`, () => {
  const {context, selection} = fixture(extra);
  const old = judgeInputV2(context, selection);
  const next = judgeInputV2(context, selection, {compactFull: true});
  const body = JSON.parse(next[1].content[0].text);
  const plain = JSON.parse(old[1].content[0].text);
  assert.ok(body.contract.candidateClassifications);
  assert.deepEqual(unpackFullJudgePayloadV2(body), plain);
  assert.deepEqual(next[1].content.slice(1), old[1].content.slice(1));
  assert.equal(next[1].content.filter((entry) => entry.type === "input_image").length, 16);
  for (const id of [...selection.selectedItemIds, ...context.selection.currentOutfit.itemIds]) {
    assert.deepEqual(body.contract.candidateItems.find((item) => item.id === id),
      plain.contract.candidateItems.find((item) => item.id === id));
  }
  const bytes = (input) => Buffer.byteLength(input[0].content[0].text) + Buffer.byteLength(input[1].content[0].text);
  const tokensProxy = (input) => input.flatMap((entry) => entry.content).filter(({type}) => type === "input_text")
    .reduce((n, {text}) => n + (text.match(/[\p{L}\p{N}_]+|[^\s]/gu) || []).length, 0);
  assert.ok(bytes(old) - bytes(next) > 4000, `only ${bytes(old) - bytes(next)} bytes saved`);
  if (label === "wetOutdoor") console.log(JSON.stringify({beforeBytes: bytes(old), afterBytes: bytes(next),
    beforeTextTokenProxy: tokensProxy(old), afterTextTokenProxy: tokensProxy(next)}));
});

test("focused and small/unhelpful contracts remain byte-identical", () => {
  const {context, selection} = fixture();
  assert.deepEqual(judgeInputV2(context, selection, {focused: true, compactFull: true}),
    judgeInputV2(context, selection, {focused: true}));
  context.selection.candidateItems = context.selection.candidateItems.slice(0, 7);
  assert.deepEqual(judgeInputV2(context, selection, {compactFull: true}), judgeInputV2(context, selection));
});

test("enabled full judge sends independent original model, effort, schema and limits", async () => {
  const {context, selection} = fixture({verifiedWardrobeGap: gap, context: work});
  const requests = [];
  const executeStructured = async (request, meta) => {
    requests.push({request, meta});
    return {verdict: "pass", problems: [], retryGuidance: null};
  };
  const logs = [];
  const logger = {info: (...args) => logs.push(args)};
  for (const flag of [undefined, "true"]) {
    const env = {STYLIST_V2_COMPACT_FORMAL_JUDGE: flag};
    await createOpenAiOutfitQualityJudgeV2({executeStructured, env, logger}).judge(context, selection);
  }
  assert.equal(Object.hasOwn(logs[0][1], "compactFormalJudgeUsed"), false);
  assert.equal(logs[1][1].compactFormalJudgeUsed, true);
  const [{request: {input: old, ...oldRest}, meta: oldMeta}, {request: {input: next, ...nextRest}, meta: nextMeta}] = requests;
  assert.deepEqual(oldRest, nextRest);
  assert.deepEqual(oldMeta, nextMeta);
  assert.notDeepEqual(old, next);
});

test("formal codec server gate rejects disabled, ordinary, mandatory, weather and pinned", async () => {
  const {recordFootwearEvidenceV2, verifiedWorkFootwearGapV2} = require("./stylist_work_footwear_gap_v2");
  const {enrichIdentity} = require("../../wardrobe_ontology_v2");
  const sneaker = {id: "sneaker", ...enrichIdentity("sneakers"), formality: 2, styles: ["casual"], occasionFit: ["casual"]};
  const items = [sneaker];
  recordFootwearEvidenceV2(items, items);
  const marker = (latestUserInput, context = work) => verifiedWorkFootwearGapV2({
    action: "generate_outfit", context, request: {latestUserInput}, wardrobeItems: items, candidates: items,
  });
  assert.deepEqual(marker("Formalny pohovor"), gap);
  const mandatoryGap = marker("Formalny pohovor, povinny dress code black tie");
  assert.equal(mandatoryGap, null);
  const weather = {...work, weather: {snapshot: {willRain: true}}};
  assert.equal(marker("Formalny pohovor", weather), null);
  const full = {verifiedWardrobeGap: gap, context: work};
  const cases = [
    [full, undefined], [full, "TRUE"], [full, "1"],
    [{context: {activity: {id: "everyday"}, environment: "indoor"}}, "true"],
    [{...full, verifiedWardrobeGap: mandatoryGap, requestedConstraints: ["povinny dress code black tie"]}, "true"],
    [{...full, context: weather}, "true"],
    [{...full, context: {...work, groundingRequirements: {weatherRequired: true}}}, "true"],
    [{...full, pinnedEdit: {pinnedItemId: "owned-g0-1"}}, "true"],
    [{...full, action: "edit_outfit"}, "true"],
  ];
  for (const [extra, flag] of cases) {
    const {context, selection} = fixture(extra);
    const logger = {info: (_, fields) => assert.equal(Object.hasOwn(fields, "compactFormalJudgeUsed"), false)};
    const executeStructured = async (request) => {
      assert.deepEqual(request.input, judgeInputV2(context, selection));
      return {verdict: "pass", problems: [], retryGuidance: null};
    };
    await createOpenAiOutfitQualityJudgeV2({executeStructured, env: {STYLIST_V2_COMPACT_FORMAL_JUDGE: flag}, logger})
      .judge(context, selection, {forceFull: true});
  }
});

test("footwear-evidence trial retains all selected and footwear images and escalates uncertainty", async () => {
  const {context, selection} = fixture({verifiedWardrobeGap: gap, context: work});
  const feet = ["owned-g4-1", "owned-g5-5", "owned-g5-6"];
  context.candidateItems = context.candidateItems.filter(({bodySlots, id}) =>
    !bodySlots.includes("feet") || feet.includes(id));
  context.selection.candidateItems = compactWardrobeForModelV2(context.candidateItems);
  const requests = [];
  const judge = createOpenAiOutfitQualityJudgeV2({env: {STYLIST_V2_FORMAL_FOOTWEAR_JUDGE: "true"}, logger: {},
    async executeStructured(request, meta) {
      requests.push({request, meta});
      return requests.length === 1 ? {verdict: "review_full", problems: [], retryGuidance: null} :
        {verdict: "pass", problems: [], retryGuidance: null};
    }});
  assert.equal((await judge.judge(context, selection)).verdict, "pass");
  assert.equal(requests.length, 2);
  const [pilot, full] = requests;
  assert.equal(pilot.request.schemaName, "stylist_v2_formal_footwear_quality_judgment");
  assert.equal(full.request.schemaName, "stylist_v2_outfit_quality_judgment");
  assert.equal(pilot.request.model, full.request.model);
  assert.equal(pilot.request.reasoningEffort, full.request.reasoningEffort);
  assert.deepEqual(pilot.request.input[1].content[0], full.request.input[1].content[0]);
  const urls = pilot.request.input[1].content.filter(({type}) => type === "input_image").map((x) => x.image_url);
  assert.equal(urls.length, 6);
  for (const id of new Set([...selection.selectedItemIds, ...feet])) {
    assert.ok(urls.includes(context.candidateItems.find((item) => item.id === id).imageUrl), id);
  }
  assert.equal(full.request.input[1].content.filter(({type}) => type === "input_image").length, 16);
  assert.equal(full.meta.modelAttempt, 2);

  const limited = [];
  const quota = Object.assign(new Error("quota"), {code: "simple_agent_provider_failed",
    providerStatus: 429, providerErrorType: "insufficient_quota"});
  const denied = createOpenAiOutfitQualityJudgeV2({env: {STYLIST_V2_FORMAL_FOOTWEAR_JUDGE: "true"}, logger: {},
    async executeStructured(request) { limited.push(request.schemaName); throw quota; }});
  await assert.rejects(denied.judge(context, selection), (error) => error === quota);
  assert.deepEqual(limited, ["stylist_v2_formal_footwear_quality_judgment"]);
});

test("footwear-evidence trial is off by default and stays off for strict, outdoor, or forced full reviews", async () => {
  const pass = {verdict: "pass", problems: [], retryGuidance: null};
  for (const [extra, flag, forceFull] of [
    [{context: work, verifiedWardrobeGap: gap}, undefined, false],
    [{context: work, verifiedWardrobeGap: null}, "true", false],
    [{context: {...work, environment: "outdoor"}, verifiedWardrobeGap: gap}, "true", false],
    [{context: work, verifiedWardrobeGap: gap}, "true", true],
  ]) {
    const {context, selection} = fixture(extra);
    context.candidateItems = context.candidateItems.filter(({bodySlots, id}) =>
      !bodySlots.includes("feet") || selection.selectedItemIds.includes(id));
    const requestNames = [];
    await createOpenAiOutfitQualityJudgeV2({env: {STYLIST_V2_FORMAL_FOOTWEAR_JUDGE: flag}, logger: {},
      executeStructured: async (req) => {requestNames.push(req.schemaName); return pass;}})
      .judge(context, selection, {forceFull});
    assert.deepEqual(requestNames, ["stylist_v2_outfit_quality_judgment"]);
  }
});


test("a verified missing core role forces the original full judge even when both pilots are enabled",async()=>{
 const {context,selection}=fixture({context:work,verifiedWardrobeGap:gap,verifiedCoreGaps:["lower_body"]});
 const calls=[];
 const judge=createOpenAiOutfitQualityJudgeV2({env:{STYLIST_V2_FORMAL_FOOTWEAR_JUDGE:"true",STYLIST_V2_COMPACT_FORMAL_JUDGE:"true"},logger:{},executeStructured:async spec=>{calls.push(spec);return {verdict:"pass",problems:[],retryGuidance:null};}});
 await judge.judge(context,selection);
 assert.equal(calls.length,1);assert.equal(calls[0].schemaName,"stylist_v2_outfit_quality_judgment");
 const payload=JSON.parse(calls[0].input[1].content[0].text);assert.equal(payload.contract.candidateClassifications,undefined);
 assert.deepEqual(payload.contract.verifiedCoreGaps,["lower_body"]);
 assert.equal(calls[0].input[1].content.filter(x=>x.type==="input_image").length,16);
});
