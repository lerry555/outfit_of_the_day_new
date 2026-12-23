"use strict";

const {createHash} = require("node:crypto");
const {isStylistModelDeadlineV2} = require("./stylist_model_deadline_v2");

const {GROUND_GUIDANCE_V2} = require("./stylist_ground_evidence_v2");
const {USER_VISUAL_REQUEST_GUIDANCE_V2} = require("./stylist_visual_request_guidance_v2");
const {INDOOR_OCCASION_FOOTWEAR_V2} = require("./stylist_indoor_compromise_v2");

const {balancedVisualEvidenceV2, imageUrlV2} = require("./stylist_selection_context_v2");

const {packFullJudgePayloadV2} = require("./stylist_full_judge_codec_v2");

const JUDGE_MODEL = "gpt-5.6-terra";
const JUDGE_REASONING_EFFORT = "medium";
const JUDGE_VISUAL_EVIDENCE_LIMIT = 16;

// Full review uses the same provider. Match the executor's two permanent
// quota signals; a temporary rate limit or uncertain verdict is different.
function stopEscalationV2(error, signal) {
  return isStylistModelDeadlineV2(error) || signal?.aborted || error?.code === "stylist_provider_refused" ||
    (error?.code === "simple_agent_provider_failed" && error.providerStatus === 429 &&
      (error.providerErrorType === "insufficient_quota" || error.providerErrorCode === "credit_balance_exhausted"));
}

const JUDGE_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["verdict", "problems", "retryGuidance"],
  properties: {
    verdict: {type: "string", enum: ["pass", "retry"]},
    problems: {type: "array", maxItems: 10, items: {type: "string"}},
    retryGuidance: {type: ["string", "null"]},
  },
});

const FOCUSED_JUDGE_SCHEMA = Object.freeze({
  ...JUDGE_SCHEMA,
  properties: {
    ...JUDGE_SCHEMA.properties,
    verdict: {type: "string", enum: ["pass", "retry", "review_full"]},
  },
});
const ORDINARY_REVIEW_ACTIVITIES = new Set(["theatre", "theater", "dinner", "cinema",
  "everyday", "casual", "cafe", "office", "shopping", "city_walk", "home", "stay_home"]);
const OPTIONAL_FORECAST_SWAP_ACTIVITIES = new Set(["everyday", "casual", "cafe", "office", "shopping", "city_walk"]);
const OPTIONAL_FORECAST_CLOTHING_GROUPS = [
  {slot: "lower_body", types: new Set(["jeans", "pants", "trousers", "chinos", "cargo_pants"])},
  {slot: "upper_body", layer: "mid", types: new Set(["hoodie", "zip_hoodie", "sweatshirt", "crewneck_sweatshirt"])},
];
const SPECIAL_CARE_RE = /\b(?:hiking|hike|trek\w*|tura|turu|turistik\w*|vrchol\w*|ice|lad|namraza|sneh\w*|burk\w*|svadb\w*|wedding|pohovor|interview|gala|black tie|technick\w*|safety|bezpecnost\w*)\b/;

function optionalForecastClothingSwapV2(context, selection, byId) {
  const contract = context.selection;
  const {activity, environment, groundingRequirements} = contract.context || {};
  const single = context.singleReplacement;
  if (contract.action !== "edit_outfit" || !single ||
      !OPTIONAL_FORECAST_SWAP_ACTIVITIES.has(activity?.id) || !["outdoor", "mixed"].includes(environment) ||
      groundingRequirements?.weatherRequired !== false ||
      contract.currentOutfit?.compromises?.length || contract.currentOutfit?.missingWardrobeNeeds?.length) return false;
  const previous = contract.currentOutfit?.itemIds || [];
  const next = selection.selectedItemIds || [];
  const added = next.filter((id) => !previous.includes(id));
  const removed = previous.filter((id) => !next.includes(id));
  if (added.length !== 1 || removed.length !== 1 || removed[0] !== single.targetId ||
      !single.candidateIds?.includes(added[0])) return false;
  const before = byId.get(single.targetId);
  const after = byId.get(added[0]);
  if (!imageUrlV2(before) || !imageUrlV2(after) ||
      (context.diagnostics || []).some((entry) => [before.id, after.id].includes(entry.itemId))) return false;
  const eligible = (item, group) => item?.bodySlots?.length === 1 && item.bodySlots[0] === group.slot &&
    group.types.has(item.canonicalType) && (!group.layer || item.layerPosition === group.layer);
  return OPTIONAL_FORECAST_CLOTHING_GROUPS.some((group) => eligible(before, group) && eligible(after, group));
}

function focusedJudgeAllowedV2(selectionContext, selection) {
  const contract = selectionContext.selection || {};
  const {activity, environment, terrain, weather, groundingRequirements} = contract.context || {};
  if (contract.verifiedWardrobeGap?.presentation === "noncompliant_alternative" || contract.verifiedCoreGaps?.length) return false;
  if (Object.values(terrain || {}).some(Boolean)) return false;
  if (contract.action === "edit_outfit" && !selectionContext.singleReplacement) return false;
  const riskText = [activity?.id, activity?.label, contract.intentSummary, ...(contract.requestedConstraints || []),
    ...(selection.compromises || []), ...(selection.missingWardrobeNeeds || [])].join(" ")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const indoorOnly = (environment === "indoor" || contract.explicitIndoorOnly === true) &&
    !weather && !groundingRequirements?.weatherRequired;
  const explicitHome = indoorOnly && (contract.explicitIndoorOnly === true ||
    /\b(doma|domaci|home|indoor|movie night|watching a film)\b/u.test(riskText));
  if ((!ORDINARY_REVIEW_ACTIVITIES.has(activity?.id) && !explicitHome) || SPECIAL_CARE_RE.test(riskText) ||
      (!explicitHome && (contract.requestedConstraints || []).length)) return false;
  // Ordinary indoor comfort limitations are still reviewed by an independent
  // medium Judge. For an outdoor/weather-dependent compromise use full evidence.
  if (!indoorOnly && ((selection.compromises || []).length || (selection.missingWardrobeNeeds || []).length)) return false;
  const byId = new Map((selectionContext.candidateItems || []).map((item) => [item.id, item]));
  if (weather) {
    const w = weather.snapshot || {};
    if (![w.minTempC, w.maxTempC, w.maxWindKph, w.precipitationProbabilityMax].every(Number.isFinite) ||
        w.minTempC < 0 || w.maxTempC > 30 || w.maxWindKph >= 25 || w.precipitationProbabilityMax >= 40 ||
        w.willRain !== false || w.willSnow !== false || w.isWindy !== false) return false;
  } else if ((environment !== "indoor" || groundingRequirements?.weatherRequired) &&
      !optionalForecastClothingSwapV2(selectionContext, selection, byId)) {
    return false;
  }
  const ids = selection.selectedItemIds || [];
  return ids.length >= 2 && ids.length <= 8 && ids.every((id) => Boolean(imageUrlV2(byId.get(id))));
}

function judgePromptV2() {
  return [
    GROUND_GUIDANCE_V2,
    USER_VISUAL_REQUEST_GUIDANCE_V2,
    INDOOR_OCCASION_FOOTWEAR_V2,
    "Si OUTFIT QUALITY JUDGE. Nevyberáš ani nemeníš item IDs. Kontroluješ návrh Selectora proti rovnakému selection contractu.",
    "Vráť pass iba ak je návrh použiteľný ako celý outfit a dôvody sú pravdivé vzhľadom na autoritatívne metadata.",
    "Kontroluj všeobecne: splnenie explicitných obmedzení a edit scope, účel a bezpečnosť, počasie, tepelnú a praktickú vhodnosť, vrstvenie, siluetu a proporcie, formálnosť, paletu, vizuálnu súdržnosť a zbytočnú redundanciu.",
    "Osobitne odmietni dôvod, ktorý opisuje iný kus, inú farbu, inú vrstvu alebo inú funkciu než vybrané itemId. Metadata majú prednosť pri ne-vizuálnych faktoch.",
    "Obrázky sú iba doplnkový dôkaz pre vzhľad. Chýbajúci obrázok kandidáta nie je chyba. Nevymýšľaj technické vlastnosti z obrázka.",
    "Nevynucuj osobný vkus ani pravidlo pre jeden pomenovaný scenár. retry použi pri materiálnej chybe, nie pri rovnocennej estetickej alternatíve.",
    "Pri retry daj krátke actionable retryGuidance bez navrhovania konkrétnych nových IDs. Pri pass musí byť retryGuidance null.",
  ].join("\n");
}

function judgeVisualEvidenceV2(selectionContext, selection, limit = JUDGE_VISUAL_EVIDENCE_LIMIT) {
  const boundedLimit = Number.isSafeInteger(limit) && limit >= 0 ?
    Math.min(limit, JUDGE_VISUAL_EVIDENCE_LIMIT) : JUDGE_VISUAL_EVIDENCE_LIMIT;
  const selectedIds = [...new Set(Array.isArray(selection?.selectedItemIds) ?
    selection.selectedItemIds.filter((id) => typeof id === "string" && id) : [])];
  const candidateItems = Array.isArray(selectionContext?.candidateItems) ? selectionContext.candidateItems : [];
  const candidateById = new Map(candidateItems.map((item) => [item?.id, item]));
  const evidence = [];
  const seen = new Set();
  const add = (id, imageUrl) => {
    if (!id || !imageUrl || seen.has(id) || evidence.length >= boundedLimit) return;
    seen.add(id);
    evidence.push({id, imageUrl});
  };

  // The Selector can choose any metadata candidate, including one outside its
  // bounded image sample. Re-resolve selected images from the raw candidate
  // lineage so every available selected visual reaches the Judge first.
  for (const id of selectedIds) add(id, imageUrlV2(candidateById.get(id)));

  // The Selector's balanced sample is the best existing pool of alternatives.
  for (const entry of selectionContext?.visualEvidence || []) add(entry?.id, entry?.imageUrl);

  // Keep a bounded structural fallback for contexts built with a smaller or
  // empty Selector visual budget.
  for (const entry of balancedVisualEvidenceV2(candidateItems, [], boundedLimit)) {
    add(entry.id, entry.imageUrl);
  }
  return evidence;
}

function formalFootwearEvidenceV2(selectionContext, selection) {
  const selected = new Set(selection.selectedItemIds);
  const candidates = selectionContext.candidateItems || [];
  const ids = new Set(candidates.filter((item) => item.bodySlots?.includes("feet") ||
    item.category === "footwear").map((item) => item.id));
  const byId = new Map(candidates.map((item) => [item.id, item]));
  if ([...selected].some((id) => !imageUrlV2(byId.get(id)))) return null;
  const allRelevant = [...new Set([...selected, ...ids])]
    .map((id) => ({id, imageUrl: imageUrlV2(byId.get(id))})).filter(({imageUrl}) => imageUrl);
  // Do not change the visual mix unless all chosen and footwear images fit
  // and at least four unrelated photographs can be left out.
  return allRelevant.length + 4 <= judgeVisualEvidenceV2(selectionContext, selection).length ?
    allRelevant : null;
}

function judgeInputV2(selectionContext, selection, {focused = false, compactFull = false, onCompact, formalEvidence = null} = {}) {
  const {payload, guidance} = !focused && compactFull ? packFullJudgePayloadV2(selectionContext.selection, selection) :
    {payload: {contract: selectionContext.selection, selection}, guidance: ""};
  if (guidance) onCompact?.();
  const selected = new Set(Array.isArray(selection?.selectedItemIds) ? selection.selectedItemIds : []);
  const oldId = selectionContext.singleReplacement?.targetId;
  const orderedEvidence = formalEvidence || (focused ? judgeVisualEvidenceV2(selectionContext, selection)
    .filter((entry) => selected.has(entry.id) || entry.id === oldId) :
    judgeVisualEvidenceV2(selectionContext, selection));
  const imageContent = [];
  for (const evidence of orderedEvidence) {
    imageContent.push({type: "input_text", text:
      `${selected.has(evidence.id) ? "Vybraný" : "Alternatívny"} vizuálny dôkaz pre itemId ${evidence.id}:`});
    imageContent.push({type: "input_image", image_url: evidence.imageUrl, detail: "low"});
  }
  const editFocus = oldId ? "\nFor a one-piece swap, judge the effect of replacing that piece. Do not retry merely to improve an unchanged piece or because the prior garment suited the outfit better. A clearly disclosed, usable best available alternative can pass, but never waive safety or a user constraint." : "";
  const focusInstruction = focused ? "\nYou see selected photos and may see the outgoing garment. Full metadata is available. Missing forecast data does not establish mild weather. If essential evidence is missing, if visual comparison with an unseen alternative could change the verdict, or if you cannot confidently decide, set verdict review_full. Return retry only for a material issue demonstrable with the evidence in this request, not cosmetic preferences." : "";
  const formalInstruction = formalEvidence ? "\nYou see the chosen pieces and every available footwear photo. All candidate metadata is available. Review the entire outfit with the same standards. If a non-footwear alternative's photo could materially change the verdict, key evidence is missing, or you cannot decide confidently, return review_full with an empty problems array and null retryGuidance. Return retry only for a material problem demonstrated by the available evidence." : "";
  return [
    {role: "system", content: [{type: "input_text", text: judgePromptV2() + editFocus + focusInstruction + formalInstruction + (guidance ? "\n" + guidance : "") +
      (selectionContext.selection?.verifiedCoreGaps?.length ? "\nverifiedCoreGaps identifies essential clothing roles that are genuinely absent from the complete server-verified wardrobe. A pass can certify only the best wearable PARTIAL set of owned pieces, not a complete outfit or suitability to depart without the missing roles. Require coverage of all available relevant core roles, truthful disclosure, compatible pieces, and every other explicit requirement and safety condition. Never infer additional missing roles from the visual sample." : "") +
      (selectionContext.selection?.verifiedWardrobeGap?.presentation === "noncompliant_alternative" ?
        "\nThe requested business formal standard cannot be satisfied because server-verified complete wardrobe has no " + (selectionContext.selection.verifiedWardrobeGap.role === "feet" ? "formal footwear" : "tailored outer layer") + ". You are reviewing an OWNED PARTIAL ALTERNATIVE, NOT a compliant outfit. Approve only the best wearable, explicitly noncompliant alternative with actual verified gap disclosed and all other requirements, outfit quality and reasons upheld. A pass never certifies dress-code compliance. If tailored outerwear is independently verified absent, disclose that too; otherwise evaluate it normally. If formal footwear exists, choose it and reject casual shoes. Reject any other material mismatch, misleading claim or available more appropriate candidate." : selectionContext.selection?.verifiedWardrobeGap ?
        "\nverifiedWardrobeGap potvrdzuje iba chýbajúcu spoločenskú obuv. Porovnaj všetky páry vrátane tých bez fotky. Ak je jedinou výhradou nedosiahnuteľná formálnosť obuvi, daj pass len pri najlepšom použiteľnom páre s jasne priznaným obmedzením a bez ďalších chýb. Lepšia alternatíva, nejasnosť, nepravdivý dôvod, porušenie bezpečnosti, povinného dress codu, požiadavky či iná vecná chyba stále vyžadujú retry." : "") +
      (selectionContext.selection?.verifiedTailoringGap ?
        "\nThe verifiedTailoringGap independently establishes that tailored outerwear is absent. If the only gap or gaps are verified and disclosed (tailored jacket" + (selectionContext.selection?.verifiedWardrobeGap?.role === "feet" ? " and formal shoes" : "; review available footwear normally") + "), review whether this is the best wearable partial alternative without asking for different items merely to fill unavailable roles. A pass confirms only that limited alternative, not a fully formal outfit. Keep checking shirt, trousers, footwear, palette, every requirement and all reasons. Return retry for a better owned alternative, undisclosed material gap, misleading rationale or any other material error." : "") +
      (selectionContext.selection?.pinnedEdit ?
        "\nThe pinned ID is immutable. A partial edit is allowed. Review actual changes in the original context and safety of the whole outfit. If one replacement fails, specify it and keep the viable changes. Do not retry just to change a retained item." : "")}]},
    {role: "user", content: [
      {type: "input_text", text: JSON.stringify(payload)},
      ...imageContent,
    ]},
  ];
}

function validTerminalJudgmentV2(result) {
  if (!result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length !== 3 ||
      !Array.isArray(result.problems) || result.problems.length > 10 ||
      !result.problems.every((problem) => typeof problem === "string" && problem.trim())) return false;
  if (result.verdict === "pass") return result.problems.length === 0 && result.retryGuidance === null;
  return result.verdict === "retry" && result.problems.length > 0 &&
    typeof result.retryGuidance === "string" && Boolean(result.retryGuidance.trim());
}

function createOpenAiOutfitQualityJudgeV2({executeStructured, logger = console, env = process.env, takeJudgeQa = null, newTerraEnabled = false} = {}) {
  if (typeof executeStructured !== "function") throw new TypeError("judge_executor_required");
  return Object.freeze({
    async judge(selectionContext, selection, {forceFull = false, skipJudgeQa = false, signal} = {}) {
      async function run(focused, attempt, formalEvidence = null) {
        const startedAt = Date.now();
        const effort = JUDGE_REASONING_EFFORT;
        const contract = selectionContext.selection || {};
        const context = contract.context || {};
        const gap = contract.verifiedWardrobeGap;
        const compactFull = !focused && !formalEvidence && env.STYLIST_V2_COMPACT_FORMAL_JUDGE === "true" &&
          contract.action === "generate_outfit" && !contract.pinnedEdit && !selectionContext.singleReplacement &&
          gap?.role === "feet" && gap.target === "business_formal" && gap.evidence === "complete_wardrobe_casual_only" && !gap.presentation && !contract.verifiedCoreGaps?.length &&
          context.activity?.id === "work_event" && context.activity.source === "user" &&
          (!context.environment || context.environment === "indoor") &&
          !context.weather && !context.groundingRequirements?.weatherRequired &&
          !Object.values(context.terrain || {}).some(Boolean);
        let compactFormalJudgeUsed = false;
        const input = judgeInputV2(selectionContext, selection, {focused, compactFull, formalEvidence,
          onCompact: () => { compactFormalJudgeUsed = true; }});
        // QA compares natural full review only. Bind A/B to equal evidence and
        // selected items; separately record input digest (rationale can differ).
        const qaEligible = typeof takeJudgeQa === "function" && !forceFull && !skipJudgeQa && !focused && !formalEvidence && !compactFull &&
          attempt === 1 && contract.action === "generate_outfit" && !contract.pinnedEdit && !selectionContext.singleReplacement &&
          !contract.referenceItemIds?.length && !contract.verifiedCoreGaps?.length && !gap && !contract.verifiedTailoringGap &&
          !context.weather && !context.groundingRequirements?.weatherRequired && !Object.values(context.terrain || {}).some(Boolean);
        const qaDigest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
        const evidenceInput = qaEligible ? structuredClone(input) : null;
        if (evidenceInput) {
          const parsed = JSON.parse(evidenceInput[1].content[0].text);
          delete parsed.selection.selectionReasons;
          evidenceInput[1].content[0].text = JSON.stringify(parsed);
        }
        const evidenceDigest = evidenceInput ? qaDigest([JUDGE_SCHEMA, effort, 1200, env.STYLIST_V2_JUDGE_DISABLE_PROMPT_CACHE !== "false", evidenceInput]) : null;
        const slot = qaEligible ? await Promise.resolve().then(() => takeJudgeQa(evidenceDigest)).catch(() => false) : false;
        const allTerra = (typeof newTerraEnabled === "function" ? newTerraEnabled() : newTerraEnabled === true) && !takeJudgeQa;
        const model = slot === "B" || allTerra ? "gpt-6.1-terra" : JUDGE_MODEL;
        try {
          const result = await executeStructured({
            model, reasoningEffort: effort,
            schema: focused || formalEvidence ? FOCUSED_JUDGE_SCHEMA : JUDGE_SCHEMA,
            schemaName: formalEvidence ? "stylist_v2_formal_footwear_quality_judgment" :
              focused ? "stylist_v2_focused_quality_judgment" : "stylist_v2_outfit_quality_judgment",
            // The full multimodal review needs room for reasoning plus a complete verdict.
            // Focused reviews retain their smaller cap; neither case treats partial JSON as approval.
            maxOutputTokens: focused || formalEvidence ? 700 : 1200, input,
            // Terra implicit mode was writing one-off multimodal judgments
            // without reusing them. Explicit mode without a breakpoint keeps
            // the entire request unchanged and avoids implicit writes.
            ...(env.STYLIST_V2_JUDGE_DISABLE_PROMPT_CACHE !== "false" ?
              {disableJudgePromptCache: true} : {}),
          }, {modelAttempt: attempt, ...(forceFull ? {repairReview: true} : {}), ...(allTerra ? {productionTerraFallback: true,maxProviderAttempts:1} : slot === "B" ? {directJudgeQaFallback: true,maxProviderAttempts:1} : slot === "A" ? {maxProviderAttempts:1} : {}), ...(signal ? {signal} : {})});
          // Incomplete provider results may be returned as a transport sentinel.
          // A full review must never approve anything without a valid verdict.
          if (!focused && !formalEvidence && !validTerminalJudgmentV2(result)) {
            throw Object.assign(new Error("stylist_quality_review_invalid"), {code: "stylist_quality_review_invalid"});
          }
          return result;
        } finally {
          logger?.info?.("STYLIST_V2_JUDGE_LATENCY", {
            model, ...(allTerra ? {productionTerraRollout:true} : {}), ...(slot === "A" || slot === "B" ? {qaSlot:slot,evidenceDigest,qaInputDigest:qaDigest(input)} : {}), reasoningEffort: effort, stage: formalEvidence ? "formal_footwear" : focused ? "focused" : "full",
            selectedItemCount: selection?.selectedItemIds?.length || 0,
            visualEvidenceCount: input[1].content.filter((entry) => entry.type === "input_image").length,
            durationMs: Date.now() - startedAt,
            ...(compactFormalJudgeUsed ? {compactFormalJudgeUsed: true} : {}),
          });
        }
      }
      const contract = selectionContext.selection || {};
      const context = contract.context || {};
      const gap = contract.verifiedWardrobeGap;
      if (!forceFull && env.STYLIST_V2_FORMAL_FOOTWEAR_JUDGE === "true" &&
          contract.action === "generate_outfit" && !contract.pinnedEdit && !selectionContext.singleReplacement &&
          !contract.referenceItemIds?.length &&
          gap?.role === "feet" && gap.target === "business_formal" && gap.evidence === "complete_wardrobe_casual_only" && !gap.presentation && !contract.verifiedCoreGaps?.length &&
          context.activity?.id === "work_event" && context.activity.source === "user" &&
          (!context.environment || context.environment === "indoor") && !context.weather &&
          !context.groundingRequirements?.weatherRequired && !Object.values(context.terrain || {}).some(Boolean)) {
        const evidence = formalFootwearEvidenceV2(selectionContext, selection);
        if (evidence) {
          try {
            const result = await run(false, 1, evidence);
            if (validTerminalJudgmentV2(result)) return result;
          } catch (error) {
            if (stopEscalationV2(error, signal)) throw error;
          }
          return run(false, 2);
        }
      }
      if (forceFull || !focusedJudgeAllowedV2(selectionContext, selection)) return run(false, 1);
      try {
        const result = await run(true, 1);
        // Same exact terminal contract as the full reviewer. Uncertain or
        // malformed quick decisions escalate; they never become an approval.
        if (validTerminalJudgmentV2(result)) return result;
      } catch (error) {
        if (stopEscalationV2(error, signal)) throw error;
        // A temporary quick-review failure does not remove independent review.
      }
      return run(false, 2);
    },
  });
}

module.exports = {
  JUDGE_MODEL,
  focusedJudgeAllowedV2,
  JUDGE_REASONING_EFFORT,
  JUDGE_SCHEMA,
  JUDGE_VISUAL_EVIDENCE_LIMIT,
  createOpenAiOutfitQualityJudgeV2,
  judgeInputV2,
  judgePromptV2,
  judgeVisualEvidenceV2,
  formalFootwearEvidenceV2,
};
