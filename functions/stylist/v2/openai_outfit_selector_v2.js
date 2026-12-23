"use strict";

const {observeSelectorReuseV2} = require("./stylist_selector_reuse_observation_v2");

const {createHash} = require("node:crypto");

const {GROUND_GUIDANCE_V2} = require("./stylist_ground_evidence_v2");
const {USER_VISUAL_REQUEST_GUIDANCE_V2} = require("./stylist_visual_request_guidance_v2");
const {INDOOR_OCCASION_FOOTWEAR_V2} = require("./stylist_indoor_compromise_v2");
const {explicitIndoorTravelOptOutV2} = require("./stylist_outing_context_v2");

const SELECTOR_MODEL = "gpt-5.6-terra";
const SELECTOR_REASONING_EFFORT = "medium";

const SELECTOR_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["selectedItemIds", "selectionReasons", "compromises", "missingWardrobeNeeds"],
  properties: {
    selectedItemIds: {type: "array", minItems: 1, maxItems: 12, items: {type: "string"}},
    selectionReasons: {
      type: "array", minItems: 1, maxItems: 12,
      items: {
        type: "object", additionalProperties: false, required: ["itemId", "reason"],
        properties: {itemId: {type: "string"}, reason: {type: "string"}},
      },
    },
    compromises: {type: "array", maxItems: 8, items: {type: "string"}},
    missingWardrobeNeeds: {type: "array", maxItems: 8, items: {type: "string"}},
  },
});

// A transport-only representation of the same ordered outfit and reasons.
const COMPACT_SELECTOR_SCHEMA_V2 = Object.freeze({
  ...SELECTOR_SCHEMA,
  required: ["items", "compromises", "missingWardrobeNeeds"],
  properties: {
    items: SELECTOR_SCHEMA.properties.selectionReasons,
    compromises: SELECTOR_SCHEMA.properties.compromises,
    missingWardrobeNeeds: SELECTOR_SCHEMA.properties.missingWardrobeNeeds,
  },
});

function fromCompactSelectorV2(raw) {
  // Don't fill in, deduplicate or trim a malformed model result above the
  // canonical validator. It must still be rejected and handled normally.
  if (!Array.isArray(raw?.items) || !Array.isArray(raw.compromises) ||
      !Array.isArray(raw.missingWardrobeNeeds) ||
      raw.items.some((item) => typeof item?.itemId !== "string" ||
        typeof item?.reason !== "string")) return null;
  return {selectedItemIds: raw.items.map(({itemId}) => itemId), selectionReasons: raw.items,
    compromises: raw.compromises, missingWardrobeNeeds: raw.missingWardrobeNeeds};
}

function selectorPromptV2() {
  return [
    GROUND_GUIDANCE_V2,
    USER_VISUAL_REQUEST_GUIDANCE_V2,
    INDOOR_OCCASION_FOOTWEAR_V2,
    "Si špecializovaný OUTFIT SELECTOR. Dostaneš malý selection contract a reálne kandidáty zo šatníka.",
    "Tvojou jedinou úlohou je vybrať finálne item IDs a ku každému zapísať stručný konkrétny dôvod.",
    "Nevlastníš konverzáciu, nepíšeš používateľskú odpoveď a nemeníš autorizovaný edit scope.",
    "Použi iba candidateItems[].id. Pri edit_outfit zachovaj všetky retainItemIds a meň iba autorizovaný rozsah.",
    "referenceItemIds sú konkrétne priložené kúsky, nie automaticky nové položky. Ak chce používateľ outfit k nim, vychádzaj z ich presných ID, pokiaľ sú vhodné pre zadanie; inak vysvetli kompromis. Nikdy tým neprepisuj autorizovaný rozsah úpravy ani bezpečnostné obmedzenia.",
    "Pri úprave dodrž pôvodný zámer originalIntentSummary, miesto, počasie, čas a requestedConstraints.",
    "For a new outfit do not return an empty selection simply because ideal gear is absent. Show the closest real wardrobe pieces for ordinary use, label terrain-inappropriate pieces as compromises and state explicitly not to use them for unsafe terrain. Do not invent capabilities, IDs or permission to do the activity. Include exactly one non-empty reason per selected ID.",
    "If explicitIndoorOnly is true, the wardrobe intentionally omits outdoor footwear. Do not invent shoes or report missing footwear unless the user specifically asks about it. Known indoor footwear, if provided, remains available.",
    "Pri generate_outfit vytvor použiteľný celý outfit. Ak sú príslušné kandidáty dostupné, výber musí pokryť hornú časť alebo full-body kus, spodnú časť alebo full-body kus a obuv.",
    "Metadata sú autoritatívne pre ne-vizuálne fakty: typ, body slots, layer position, warmth, formality, sezónu, funkciu a bezpečnostné atribúty.",
    "Obrázky sú doplnkový vizuálny dôkaz pre strih, siluetu, textúru, paletu a vizuálnu súdržnosť. Neodvodzuj z nich nepremokavosť, priľnavosť, teplotu ani inú nedoloženú vlastnosť.",
    "Nie každý kandidát musí mať obrázok. Chýbajúci obrázok nie je negatívny signál a kandidáta nevylučuje.",
    "Posudzuj outfit ako celok: účel, explicitné obmedzenia, počasie a bezpečnosť, tepelnú a praktickú vhodnosť, siluetu a proporcie, vrstvenie, formálnosť, paletu a potom malé detaily.",
    "Nevytváraj pravidlá pre konkrétne pomenované scenáre. Aplikuj všeobecné módne a situačné princípy na dodaný kontext.",
    "Pre každý slot rozlišuj vhodný kúsok, použiteľný kompromis a nevyhovujúci kúsok. Ak ideálny kus chýba, vyber najlepší reálny použiteľný kompromis a v dôvode uveď presne, kde a prečo je slabší. Platí rovnako pre obuv, vrstvy, nohavice aj ostatné kúsky. Ak žiaden kus nespĺňa bezpečnostnú požiadavku, označ chýbajúcu kategóriu v missingWardrobeNeeds a nevydávaj nevyhovujúci kus za vhodný. Ak je materiálny kompromis aj v striktne spoločenskom alebo pietnom kontexte (farba, vhodnosť obuvi, formálnosť, chýbajúca vrstva) a kandidáti pre daný slot neobsahujú primeraný kúsok, pomenuj konkrétny chýbajúci druh v missingWardrobeNeeds, nie iba v compromises. Neuvádzaj tam voliteľné vylepšenia ani vlastnosť, ktorá je len neznáma. Nevymýšľaj kúsky ani vlastnosti.",
    "Pri výslovne požadovanom módnom štýle alebo dress code, ktorý vybraný kúsok materiálne nespĺňa, porovnaj všetky dostupné kúsky jeho role. Ak vhodný typ v šatníku naozaj chýba, zaznamenaj kompromis aj konkrétny chýbajúci druh v missingWardrobeNeeds (napr. mokasíny, pletený sveter, sako). Neoznačuj bežné voliteľné vylepšenia za chýbajúce. Neobmedzuj toto pravidlo na konkrétny štýl alebo obuv.",
    "Write reasons and compromises as brief complete natural Slovak sentences, because they may be shown directly. Say that snow may still be on the ground, not that snow depth is modeled. Explain uncertain material qualities as useful conditional advice and never claim they are proven. In a one-piece replacement the reason explains the new piece, not the entire weather forecast. Keep all material compromises structured for the independent review.",
    "Dôvod ku každému kúsku je krátka prirodzená slovenská veta bez bodkočiarky. Vysvetli konkrétne rozhodnutie a neopakuj iba názov alebo farbu.",
  ].join("\n");
}

function singleReplacementSchemaV2(candidateIds) {
  return {
    type: "object", additionalProperties: false,
    required: ["replacementItemId", "reason", "compromises", "missingWardrobeNeeds"],
    properties: {
      replacementItemId: {type: "string", enum: candidateIds},
      reason: {type: "string"},
      compromises: SELECTOR_SCHEMA.properties.compromises,
      missingWardrobeNeeds: SELECTOR_SCHEMA.properties.missingWardrobeNeeds,
    },
  };
}

// The model cannot emit the locked garment or rewrite the full outfit. Every
// outgoing ID has a separate set of alternatives from its server-owned role.
function pinnedReplacementSchemaV2(plan) {
  const changes = Object.fromEntries(plan.groups.flatMap(({replaceItemIds, candidateIds}) =>
    replaceItemIds.map((id) => [id, {type: "object", additionalProperties: false,
      required: ["candidateId", "reason"], properties: {
        candidateId: {type: ["string", "null"], enum: [...candidateIds, null]}, reason: {type: "string"},
      }}])));
  return {type: "object", additionalProperties: false,
    required: ["changes", "compromises", "missingWardrobeNeeds"],
    properties: {
      changes: {type: "object", additionalProperties: false, required: Object.keys(changes), properties: changes},
      compromises: SELECTOR_SCHEMA.properties.compromises,
      missingWardrobeNeeds: SELECTOR_SCHEMA.properties.missingWardrobeNeeds,
    }};
}

function resolvePinnedChoicesV2(contract, raw) {
  const ids = [...contract.currentOutfit.itemIds];
  const reasons = [];
  const choices = raw?.changes;
  if (!choices || Object.keys(choices).length !== contract.authorizedEditScope.replaceItemIds.length) return {};
  for (const {replaceItemIds, candidateIds} of contract.pinnedEdit.groups) {
    for (const id of replaceItemIds) {
      if (!Object.hasOwn(choices, id)) return {};
      const choice = choices[id];
      if (choice?.candidateId === null) continue;
      if (!candidateIds.includes(choice?.candidateId) || ids.includes(choice.candidateId) || !ids.includes(id)) return {};
      ids[ids.indexOf(id)] = choice.candidateId;
      reasons.push({itemId: choice.candidateId, reason: choice.reason});
    }
  }
  if (!reasons.length) return {decision: "reject_all"};
  return {selectedItemIds: ids, selectionReasons: reasons, compromises: raw.compromises,
    missingWardrobeNeeds: raw.missingWardrobeNeeds};
}

function selectorInputV2(selectionContext, feedback = null, {compact = false} = {}) {
  const single = selectionContext.singleReplacement;
  const prompt = selectionContext.selection.pinnedEdit ? selectorPromptV2() +
    "\nPonechaj pinnedId. V changes je pre každý vymeniteľný kus samostatná voľba. Z príslušnej skupiny vyber presné a jedinečné candidateId a krátky dôvod. Vymeň čo najviac použiteľných kúskov. Iba ak pre danú rolu každá náhrada zlyhá, daj null a nechaj pôvodný kus. Preto neodmietni ostatné vhodné výmeny. Samé null znamenajú reject_all. Posúď celok aj s ponechanými kúskami." :
    single ? selectorPromptV2() + "\nFor this one-item edit return only a replacementItemId from singleReplacement.candidateIds and its reason. The server keeps all other garments in their original positions. Evaluate the final outfit including all retained items. Include material compromises and missing wardrobe needs for the whole resulting outfit, including any unresolved issues with retained garments." : selectorPromptV2();
  const imageContent = [];
  for (const evidence of selectionContext.visualEvidence || []) {
    imageContent.push({type: "input_text", text: `Vizuálny dôkaz pre itemId ${evidence.id}:`});
    imageContent.push({type: "input_image", image_url: evidence.imageUrl, detail: "low"});
  }
  const repairInstruction = feedback?.source === "quality_judge" && feedback.previousProposal ?
    "\nqualityFeedback.previousProposal is the rejected proposal, not the current outfit or a change to the authorized scope. Address each material problem against that proposal. Preserve unaffected pieces. Change the implicated item when a better permitted candidate exists; if the issue is only a false reason, correct that reason without replacing an otherwise suitable item. If no compliant alternative exists, clearly disclose the real compromise instead of implying it was fixed." : "";
  return [
    {role: "system", content: [{type: "input_text", text: prompt + repairInstruction +
      (compact ? "\nReturn items in outfit order, exactly one {itemId, reason} entry per selected garment. Do not output separate selectedItemIds or selectionReasons arrays." : "") +
      (selectionContext.selection.verifiedCoreGaps?.length ? "\nverifiedCoreGaps lists essential roles which a complete server-verified wardrobe read proved are absent. Select the most suitable owned PARTIAL alternative covering every available relevant core role. Do not invent missing pieces, call this a complete outfit, or relax any other explicit constraint or safety requirement. Explain the missing roles truthfully." : "") +
      (selectionContext.selection.verifiedTailoringGap ?
        "\nverifiedTailoringGap means a tailored jacket is absent. Choose the most suitable owned shirt and trousers and disclose the absent tailored layer" + (selectionContext.selection.verifiedWardrobeGap?.role === "feet" ? " and the verified footwear gap" : "; assess owned footwear normally") + ". Do not select a casual jacket merely to fill the role. Do not call it a fully formal outfit." : "") +
      (selectionContext.selection.verifiedWardrobeGap?.presentation === "noncompliant_alternative" ?
      "\nThe requested business formal standard cannot be met: server-verified complete wardrobe lacks " + (selectionContext.selection.verifiedWardrobeGap.role === "feet" ? "formal footwear; prefer simple closed casual sneakers over casual winter boots where no actual outdoor condition requires the boots" : "a tailored outer layer; choose suitable owned formal footwear and do not invent a blazer") + ". Select the most stylish wearable owned partial alternative, not a dress-code-compliant outfit. Explain the verified shortfall explicitly and retain every other requirement. Never invent or promote an owned casual piece to formalwear." : selectionContext.selection.verifiedWardrobeGap ?
      "\nPodľa verifiedWardrobeGap v úplnom šatníku chýba spoločenská obuv. Porovnaj všetky páry aj bez fotky. Vyber najlepší použiteľný kompromis, pomenuj nedostatok v dôvode aj v compromises. Nevydávaj obuv za formálnu. Ostatné kúsky, bezpečnosť a povinné požiadavky posúď bez úľav." : "")}]},
    {role: "user", content: [
      {type: "input_text", text: JSON.stringify({
        ...selectionContext.selection,
        ...(single ? {singleReplacement: single} : {}),
        qualityFeedback: feedback || null,
      })},
      ...imageContent,
    ]},
  ];
}

// Derive the QA layout entirely from the same serialized input that was
// bound to the owner slot. Keep the baseline immutable for every retry.
function prefixInputV2(input) {
  const [system, user] = input;
  const [payload, ...photos] = user.content;
  const {candidateItems, ...turn} = JSON.parse(payload.text);
  const last = photos.pop();
  return [system, {...user, content: [
    {...payload, text: JSON.stringify({candidateItems})},
    ...photos, {...last, prompt_cache_breakpoint: {mode: "explicit"}},
    {type: "input_text", text: JSON.stringify(turn)},
  ]}];
}

// Narrow first pass only: keep the same model, every candidate and visual,
// all structural checks, and the independent medium-effort quality Judge.
// Non-trivial outfits and any selector/judge retry keep the original setting.
function routineNewOutfitV2(selectionContext) {
  const {action, context, requestedConstraints, explicitIndoorOnly, intentSummary} = selectionContext.selection || {};
  if (action !== "generate_outfit" || requestedConstraints?.length ||
      Object.values(context?.terrain || {}).some(Boolean)) return false;
  const activity = context?.activity?.id;
  const ordinary = ["everyday", "casual", "cafe", "city_walk", "walk", "outing", "cinema", "home", "stay_home"].includes(activity);
  if (!ordinary && explicitIndoorOnly !== true) return false;
  const text = [intentSummary, context?.activity?.label].join(" ").normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "").toLowerCase();
  if (/\b(?:svadb\w*|wedding|pohovor|interview|gala|black tie|festival\w*|tura|turu|turistik\w*|hiking|trek\w*|sank\w*|huby|lad|namraz\w*|sneh\w*|burk\w*|safety|bezpecnos\w*)\b/u.test(text)) return false;
  if (context?.environment === "indoor" || explicitIndoorOnly === true) {
    return !context?.weather && !context?.groundingRequirements?.weatherRequired;
  }
  const w = context?.weather?.snapshot;
  return Boolean(w && [w.minTempC, w.maxTempC, w.maxWindKph, w.precipitationProbabilityMax].every(Number.isFinite) &&
    w.minTempC > 0 && w.maxTempC <= 28 && w.maxWindKph < 22 && w.precipitationProbabilityMax < 30 &&
    w.willRain === false && w.willSnow === false && w.isWindy === false);
}

// Only the already live-proven style-only first selection is eligible for
// the shared-prefix layout. No rule, photo, candidate, or review is removed.
// Safety/weather-dependent, incomplete and strict formal requests stay on the
// original layout until their distinct live validation exists.
const STYLE_ONLY_CACHE_ACTIVITIES_V2 = new Set(["work_event", "themed_event", "wedding", "dinner", "restaurant",
  "cafe", "office", "theatre", "theater", "cinema", "home", "stay_home", "party", "casual", "everyday", "indoor_event", "museum"]);
function productionPrefixAllowedV2(selectionContext) {
  const contract = selectionContext?.selection || {};
  const context = contract.context || {};
  const evidence = selectionContext?.visualEvidence;
  const candidates = contract.candidateItems;
  if (!Array.isArray(evidence) || !Array.isArray(candidates) ||
      !candidates.every(item => typeof item?.id === "string" && item.id) ||
      !evidence.every(item => typeof item?.id === "string" && item.id)) return false;
  const ids = new Set(candidates.map(item => item.id));
  if (contract.action !== "generate_outfit" || contract.verifiedWardrobeGap || contract.verifiedTailoringGap ||
      contract.verifiedCoreGaps?.length || contract.referenceItemIds?.length || contract.requestedConstraints?.length ||
      !STYLE_ONLY_CACHE_ACTIVITIES_V2.has(context.activity?.id) ||
      !(context.environment === "indoor" || context.activity?.id === "work_event" || contract.explicitIndoorOnly === true) ||
      !(contract.explicitIndoorOnly === true || explicitIndoorTravelOptOutV2(contract.intentSummary)) ||
      context.weather || context.groundingRequirements?.weatherRequired !== false ||
      ["outdoor", "mixed"].includes(context.environment) || Object.values(context.terrain || {}).some(Boolean) ||
      evidence.length < 8 || ids.size !== candidates.length || ids.size < evidence.length ||
      new Set(evidence.map(item => item.id)).size !== evidence.length ||
      !evidence.every(item => ids.has(item.id) && typeof item.imageUrl === "string" && item.imageUrl.length)) return false;
  const text = [contract.intentSummary, context.activity?.id, context.activity?.label, ...(contract.requestedConstraints || [])]
    .join(" ").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ");
  return !/\b(?:black tie|white tie|business formal|formal|formaln\w*|mandatory|required|must|povinn\w*|predpisan\w*|musi\w*|spolocensk\w+ (?:obuv|topank\w*|poltopan\w*)|dress shoes|tura|turu|turistik\w*|hiking|trek\w*|sank\w*|huby|foraging|sledding|skiing|lyz\w*|snowboard\w*|outdoor terrain|sneh\w*|lad|namraz\w*|bezpecnos\w*|safety|technical|technick\w*)\b/u.test(text);
}

function createOpenAiOutfitSelectorV2({executeStructured, logger = console, env = process.env, takeSelectorQa = null, observationScope = null, observeReuse = observeSelectorReuseV2, productionPrefixEnabled = false, newTerraEnabled = false} = {}) {
  if (typeof executeStructured !== "function") throw new TypeError("selector_executor_required");
  return Object.freeze({
    async select(selectionContext, {feedback = null, attempt = 1, signal} = {}) {
      const startedAt = Date.now();
      const single = selectionContext.singleReplacement;
      const pinned = selectionContext.selection.pinnedEdit;
      const compact = env.STYLIST_V2_COMPACT_INITIAL_SELECTOR === "true" &&
        selectionContext.selection.action === "generate_outfit" && attempt === 1 && !feedback && !single && !pinned;
      // A server-side, account-bound one-turn grant can compare the first full
      // visual selection only. Edits, repairs, candidates, images, independent
      // review, schema and reasoning effort remain identical in both arms.
      const reasoningEffort = attempt === 1 && (single || routineNewOutfitV2(selectionContext)) ?
        "low" : SELECTOR_REASONING_EFFORT;
      const input = selectorInputV2(selectionContext, feedback, {compact});
      const fullSample = selectionContext.visualEvidence?.length === 24 &&
        selectionContext.selection.candidateItems?.length === 48;
      const qaInputDigest = (digestModel = SELECTOR_MODEL) => createHash("sha256").update(JSON.stringify([digestModel, reasoningEffort, SELECTOR_SCHEMA, input])).digest("hex");
      const qaPrefixDigest = (digestModel = SELECTOR_MODEL) => {
        const [system,user] = prefixInputV2(input);
        return createHash("sha256").update(JSON.stringify([digestModel,reasoningEffort,SELECTOR_SCHEMA,
          {mode:"explicit",ttl:"30m"},[system,{...user,content:user.content.slice(0,-1)}]])).digest("hex");
      };
      const qaSlot = !single && !pinned && !compact && attempt === 1 && !feedback &&
        selectionContext.selection.action === "generate_outfit" && typeof takeSelectorQa === "function" &&
        await Promise.resolve().then(() => takeSelectorQa(() => fullSample ? qaInputDigest() : null, () => fullSample ? qaPrefixDigest() : null)).catch(() => false);
      const allTerra = (typeof newTerraEnabled === "function" ? newTerraEnabled() : newTerraEnabled === true) && !takeSelectorQa;
      const model = qaSlot === "B" || allTerra ? "gpt-6.1-terra" : SELECTOR_MODEL;
      const qaPrefixCache = fullSample && ["prefix_A", "prefix_B"].includes(qaSlot);
      const productionPrefixCache = productionPrefixEnabled === true && !takeSelectorQa && !qaSlot &&
        typeof observationScope === "string" && /^[a-f0-9]{64}$/.test(observationScope) &&
        !single && !pinned && !compact && attempt === 1 && !feedback && productionPrefixAllowedV2(selectionContext);
      const prefixCache = qaPrefixCache || productionPrefixCache;
      // The stage deadline wrapper may call the executor twice with this same
      // spec. A grant buys at most one physical variant attempt, even on timeout.
      let prefixInput = prefixCache ? prefixInputV2(input) : null;
      try {
        const raw = await executeStructured({
          model,
          reasoningEffort,
          schema: pinned ? pinnedReplacementSchemaV2(pinned) :
            single ? singleReplacementSchemaV2(single.candidateIds) : compact ? COMPACT_SELECTOR_SCHEMA_V2 : SELECTOR_SCHEMA,
          schemaName: pinned ? "stylist_v2_pinned_replacements" :
            single ? "stylist_v2_single_replacement" : compact ? "stylist_v2_compact_outfit_selection" : "stylist_v2_outfit_selection",
          // A full outfit needs rationale for each piece in addition to the
          // model's reasoning. A 1000-token cap truncated a production reply,
          // making a second full selection necessary. Keep narrow edits capped.
          maxOutputTokens: !single && !pinned ? 1600 : 1000,
          input,
          ...(prefixCache ? {takeSelectorPrefix() {
            const once = prefixInput;
            prefixInput = null;
            return once;
          }} : {}),
        }, {modelAttempt: attempt, ...(allTerra ? {productionTerraFallback: true,maxProviderAttempts:1} : qaSlot === "B" ? {directSelectorQaFallback: true} : {}), ...(signal ? {signal} : {})});
        // A successful ordinary first full selection lets us measure whether a
        // stable prefix would be reusable for distinct requests, without an extra
        // provider call, cache layout, raw digest logging or changed output.
        if ((!allTerra || typeof newTerraEnabled !== "function" || newTerraEnabled()) && observationScope && selectionContext.visualEvidence?.length >= 8 && !qaSlot && !single && !pinned && !compact && attempt===1 && !feedback &&
            selectionContext.selection.action==="generate_outfit" && Array.isArray(raw?.selectedItemIds) && raw.selectedItemIds.length) {
          try {
            const observation=observeReuse({scope:observationScope,prefix:qaPrefixDigest(model),full:qaInputDigest(model)});
            if(observation) logger?.info?.("STYLIST_V2_SELECTOR_CACHE_OPPORTUNITY",observation)?.catch?.(()=>{});
          } catch (_) {} // Optional telemetry may never affect the response.
        }
        if (pinned) return resolvePinnedChoicesV2(selectionContext.selection, raw);
        if (!single) return compact ? fromCompactSelectorV2(raw) : raw;
        if (!single.candidateIds.includes(raw?.replacementItemId)) return {selectedItemIds: []};
        return {
          selectedItemIds: selectionContext.selection.currentOutfit.itemIds.map((id) =>
            id === single.targetId ? raw.replacementItemId : id),
          selectionReasons: [{itemId: raw.replacementItemId, reason: raw.reason}],
          compromises: raw.compromises,
          missingWardrobeNeeds: raw.missingWardrobeNeeds,
        };
      } finally {
        logger?.info?.("STYLIST_V2_SELECTOR_LATENCY", {
          model,
          reasoningEffort,
          attempt,
          ...(allTerra ? {productionTerraRollout: true} : {}),
          ...(compact ? {compactInitialSelector: true} : {}),
          ...(["A", "B", "prefix_C"].includes(qaSlot) || qaPrefixCache ? {qaSlot, ...(qaSlot.startsWith("prefix_") ? {qaInputDigest: qaInputDigest(),qaPrefixDigest:qaPrefixDigest()} : {}), qaCandidateFingerprint: createHash("sha256").update(JSON.stringify([selectionContext.selection.candidateItems, selectionContext.visualEvidence])).digest("hex")} : {}),
          ...(productionPrefixCache ? {selectorCacheLayout: "prefix_30m", selectorCacheScope: "style_only"} : {}),
          candidateCount: selectionContext.selection?.candidateItems?.length || 0,
          verifiedWardrobeGap: Boolean(selectionContext.selection?.verifiedWardrobeGap),
          visualEvidenceCount: selectionContext.visualEvidence?.length || 0,
          durationMs: Date.now() - startedAt,
        });
      }
    },
  });
}

module.exports = {
  SELECTOR_MODEL,
  SELECTOR_REASONING_EFFORT,
  SELECTOR_SCHEMA,
  createOpenAiOutfitSelectorV2,
  selectorInputV2,
  selectorPromptV2,
};
