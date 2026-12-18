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
