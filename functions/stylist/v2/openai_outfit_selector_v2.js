"use strict";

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

function selectorPromptV2() {
  return [
    "For an outdoor activity, use the activity-time forecast for air temperature, wind and new precipitation. Separately use modeled rain and snow from the previous two days and local snow depth to judge possible wet ground, mud, remaining snow or ice. These are area estimates, not confirmation of conditions at a specific trail or hill. Missing data is unknown, not dry ground. Past rain can change footwear or bottoms without making warm weather cold.",
    "Si špecializovaný OUTFIT SELECTOR. Dostaneš malý selection contract a reálne kandidáty zo šatníka.",
    "Tvojou jedinou úlohou je vybrať finálne item IDs a ku každému zapísať stručný konkrétny dôvod.",
    "Nevlastníš konverzáciu, nepíšeš používateľskú odpoveď a nemeníš autorizovaný edit scope.",
    "Použi iba candidateItems[].id. Pri edit_outfit zachovaj všetky retainItemIds a meň iba autorizovaný rozsah.",
    "Pri úprave dodrž pôvodný zámer originalIntentSummary, miesto, počasie, čas a requestedConstraints. Pri pinnedEdit ponechaj pinnedId. Z každej groups vyber presne toľko rôznych candidateIds, koľko má replaceItemIds. Zvyšok zlaď s ponechaným kúskom.",
    "For a new outfit do not return an empty selection simply because ideal gear is absent. Show the closest real wardrobe pieces for ordinary use, label terrain-inappropriate pieces as compromises and state explicitly not to use them for unsafe terrain. Do not invent capabilities, IDs or permission to do the activity. Include exactly one non-empty reason per selected ID.",
    "If explicitIndoorOnly is true, the wardrobe intentionally omits outdoor footwear. Do not invent shoes or report missing footwear unless the user specifically asks about it. Known indoor footwear, if provided, remains available.",
    "Pri generate_outfit vytvor použiteľný celý outfit. Ak sú príslušné kandidáty dostupné, výber musí pokryť hornú časť alebo full-body kus, spodnú časť alebo full-body kus a obuv.",
    "Metadata sú autoritatívne pre ne-vizuálne fakty: typ, body slots, layer position, warmth, formality, sezónu, funkciu a bezpečnostné atribúty.",
    "Obrázky sú doplnkový vizuálny dôkaz pre strih, siluetu, textúru, paletu a vizuálnu súdržnosť. Neodvodzuj z nich nepremokavosť, priľnavosť, teplotu ani inú nedoloženú vlastnosť.",
    "Nie každý kandidát musí mať obrázok. Chýbajúci obrázok nie je negatívny signál a kandidáta nevylučuje.",
    "Posudzuj outfit ako celok: účel, explicitné obmedzenia, počasie a bezpečnosť, tepelnú a praktickú vhodnosť, siluetu a proporcie, vrstvenie, formálnosť, paletu a potom malé detaily.",
    "Nevytváraj pravidlá pre konkrétne pomenované scenáre. Aplikuj všeobecné módne a situačné princípy na dodaný kontext.",
    "Pre každý slot rozlišuj vhodný kúsok, použiteľný kompromis a nevyhovujúci kúsok. Ak ideálny kus chýba, vyber najlepší reálny použiteľný kompromis a v dôvode uveď presne, kde a prečo je slabší. Platí rovnako pre obuv, vrstvy, nohavice aj ostatné kúsky. Ak žiaden kus nespĺňa bezpečnostnú požiadavku, označ chýbajúcu kategóriu v missingWardrobeNeeds a nevydávaj nevyhovujúci kus za vhodný. Nevymýšľaj kúsky ani vlastnosti.",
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

function selectorInputV2(selectionContext, feedback = null) {
  const single = selectionContext.singleReplacement;
  const prompt = single ? selectorPromptV2() + "\nFor this one-item edit return only a replacementItemId from singleReplacement.candidateIds and its reason. The server keeps all other garments in their original positions. Evaluate the final outfit including all retained items. Include material compromises and missing wardrobe needs for the whole resulting outfit, including any unresolved issues with retained garments." : selectorPromptV2();
  const imageContent = [];
  for (const evidence of selectionContext.visualEvidence || []) {
    imageContent.push({type: "input_text", text: `Vizuálny dôkaz pre itemId ${evidence.id}:`});
    imageContent.push({type: "input_image", image_url: evidence.imageUrl, detail: "low"});
  }
  return [
    {role: "system", content: [{type: "input_text", text: prompt}]},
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

function createOpenAiOutfitSelectorV2({executeStructured, logger = console} = {}) {
  if (typeof executeStructured !== "function") throw new TypeError("selector_executor_required");
  return Object.freeze({
    async select(selectionContext, {feedback = null, attempt = 1} = {}) {
      const startedAt = Date.now();
      const single = selectionContext.singleReplacement;
      const reasoningEffort = single && attempt === 1 ? "low" : SELECTOR_REASONING_EFFORT;
      try {
        const raw = await executeStructured({
          model: SELECTOR_MODEL,
          reasoningEffort,
          schema: single ? singleReplacementSchemaV2(single.candidateIds) : SELECTOR_SCHEMA,
          schemaName: single ? "stylist_v2_single_replacement" : "stylist_v2_outfit_selection",
          maxOutputTokens: 1000,
          input: selectorInputV2(selectionContext, feedback),
        }, {modelAttempt: attempt});
        if (!single) return raw;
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
          model: SELECTOR_MODEL,
          reasoningEffort,
          attempt,
          candidateCount: selectionContext.selection?.candidateItems?.length || 0,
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
