"use strict";

const normalize = (value) => String(value || "").normalize("NFD").replace(/\p{M}/gu, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const evidence = (item) => normalize([item.name, item.stylingVisualEvidence,
  ...(item.styles || []), ...(item.colors || [])].join(" "));
const winter = (item) => item?.canonicalType === "winter_boots" ||
  /\b(?:zimn\w*|sneh\w*|snow boots?|winter boots?|insulated boots?)\b/u.test(item ? evidence(item) : "");
const closedSneaker = (item) => {
  if (item?.canonicalType !== "sneakers" || !item.bodySlots?.includes("feet")) return false;
  const text = evidence(item);
  return /\b(?:uzavret\w*|closed toe|kozen\w*|leather|hladk\w*|minimalist\w*|jednoduch\w*|clean\w*|nizk\w*|low top)\b/u.test(text) &&
    !/\b(?:sietk\w*|priedusn\w* siet\w*|mesh|running|running shoes|bezeck\w*|trail\w*|outdoor\w*|trek\w*|sportov\w*|farebn\w*|vyrazn\w* logo|masivn\w*)\b/u.test(text);
};
const neutral = (item, pattern) => pattern.test(normalize([item.name, ...(item.colors || [])].join(" ")));
const WHITE = /\b(?:biel\w*|white|off white|kremov\w*|ivory)\b/u;
const TAILORED = /\b(?:siv\w*|sed\w*|gray|grey|cier\w*|black|navy|tmavomodr\w*|charcoal)\b/u;
const SHOE_NOTE = "Jednoduché uzavreté tenisky pôsobia k týmto nohaviciam upravenejšie než zimné čižmy, ale na formálnu príležitosť sú stále kompromis.";

// Common standard for independent selection and review. A dark color does
// not change a shoe's style; unseen outdoor conditions are not evidence.
const INDOOR_OCCASION_FOOTWEAR_V2 =
  "For a dressy indoor occasion, prefer a known simple closed sneaker over a visibly insulated, chunky or documented casual winter boot when both are wardrobe compromises and no actual outdoor condition requires the boot. Do not invent a cold or wet journey as justification. Neither shoe satisfies a strict dress code that requires dress shoes. Known snow, ice, a substantive outdoor segment, or real forecast cold and snow still require suitable travel footwear. A dressy indoor occasion does not turn a winter boot into a formal shoe. If footwear for the journey and venue differs, explain the need to change shoes; name a second owned pair only if verified by wardrobe evidence, never present an unowned item as selected. Do not claim a sole or material has capabilities that are not established.";

function indoorFormalCompromiseV2(context) {
  if (!context.selection?.verifiedWardrobeGap || context.selection.verifiedWardrobeGap.presentation === "noncompliant_alternative") return null;
  const c = context.selection;
  const text = normalize(c.intentSummary);
  if (c.referenceItemIds?.length || c.pinnedEdit || c.requestedConstraints?.some((x) =>
    x !== "Pracovná príležitosť, nie rande. Formálnosť prispôsob tomu, čo napísal používateľ.") ||
      /\b(?:bez|iba|len|vylucne|nechcem|neoblec\w*|povinn\w*|nutn\w*|dress ?code|pozad\w*|predpis\w*|pozvank\w*|musi\w*|oblek\w*|kravat\w*|farb\w*|biel\w*|cier\w*|siv\w*|cerven\w*|modr\w*|zelen\w*|tenisk\w*|topank\w*|cizm\w*|vonk\w*|outdoor|cest\w*|lad\w*|sneh\w*|prsi\w*|dazd\w*)\b/u.test(text)) return null;
  const shoes = context.candidateItems.filter(closedSneaker)
    .sort((a, b) => Number(neutral(b, WHITE)) - Number(neutral(a, WHITE)) || (b.formality || 0) - (a.formality || 0));
  if (!shoes.length) return null;
  const shoe = shoes[0];
  const shirt = context.candidateItems.find((x) => x.canonicalType === "dress_shirt" &&
    x.bodySlots?.includes("upper_body") && x.formality >= 5 && neutral(x, WHITE));
  const trousers = context.candidateItems.filter((x) =>
    ["suit_trousers", "trousers", "chinos"].includes(x.canonicalType) &&
    x.bodySlots?.includes("lower_body") && x.formality >= (x.canonicalType === "chinos" ? 6 : 5) &&
    neutral(x, TAILORED)).sort((a, b) => Number(a.canonicalType === "chinos") - Number(b.canonicalType === "chinos") ||
    b.formality - a.formality || a.id.localeCompare(b.id))[0];
  // A standalone blazer can be paired with the trousers; don't assume that
  // a mismatched suit jacket is interchangeable or that both parts match.
  const blazer = context.candidateItems.find((x) => x.canonicalType === "blazer" &&
    x.bodySlots?.includes("upper_body") && x.formality >= 6 && neutral(x, TAILORED));
  const reasons = [
    ...(blazer ? [{itemId: blazer.id, reason: "Sako dodá kombinácii formálnejší vzhľad."}] : []),
    ...(shirt ? [{itemId: shirt.id, reason: "Svetlá spoločenská košeľa pôsobí upravene."}] : []),
    ...(trousers ? [{itemId: trousers.id, reason: trousers.canonicalType === "chinos" ?
      "Chinos sú upravenejšie než džínsy, ale nie sú to oblekové nohavice." :
      "Tmavé alebo sivé nohavice majú spoločenskejší strih než džínsy."}] : []),
    {itemId: shoe.id, reason: SHOE_NOTE},
  ];
  return {
    shoes,
    fallback: shirt && trousers ? {
      selectedItemIds: reasons.map(({itemId}) => itemId), selectionReasons: reasons,
      compromises: [SHOE_NOTE, ...(!blazer ? ["Bez saka outfit nedosahuje plne formálnu úroveň."] : [])],
      missingWardrobeNeeds: ["Spoločenské topánky"],
    } : null,
  };
}

function replaceWinterFootwearV2(selection, context, policy) {
  if (!policy) return selection;
  const byId = new Map(context.candidateItems.map((item) => [item.id, item]));
  const feet = selection.selectedItemIds.filter((id) => byId.get(id)?.bodySlots?.includes("feet"));
  if (feet.length !== 1 || !winter(byId.get(feet[0]))) return selection;
  const previous = feet[0], alternative = policy.shoes[0].id;
  const footwearLine = (line) => /\b(?:obuv\w*|topank\w*|tenisk\w*|cizm\w*|boots?|sneakers?|shoes)\b/u.test(normalize(line));
  return {
    ...selection,
    selectedItemIds: selection.selectedItemIds.map((id) => id === previous ? alternative : id),
    selectionReasons: [...selection.selectionReasons.filter(({itemId}) => itemId !== previous),
      {itemId: alternative, reason: SHOE_NOTE}],
    compromises: [SHOE_NOTE, ...selection.compromises.filter((reason) => !footwearLine(reason))].slice(0, 8),
    missingWardrobeNeeds: ["Spoločenské topánky",
      ...selection.missingWardrobeNeeds.filter((reason) => !footwearLine(reason))].slice(0, 8),
  };
}

function casualWorkSneakerFitV2({context, intent, selected, wardrobeItems}) {
  const words = normalize(intent);
  if (context.activity?.id !== "work_event" ||
      context.environment && context.environment !== "indoor" || context.weather ||
      context.groundingRequirements?.weatherRequired || Object.values(context.terrain || {}).some(Boolean) ||
      !/\b(?:neformaln\w*|smart casual|business casual|uvolnen\w*)\b/u.test(words) ||
      /\b(?:povinn\w*|prisn\w*|vyzad\w*|zakaz\w*|formaln\w*|poltopank\w*|bez tenisk\w*|pozvank\w*|obchod\w*|vonk\w*|outdoor)\b/u.test(words)) return false;
  const feet = wardrobeItems.filter((item) => selected.includes(item.id) && item.bodySlots?.includes("feet"));
  return feet.length === 1 && closedSneaker(feet[0]);
}

function groundCasualWorkSneakerV2({action, context, intent, selection, wardrobeItems}) {
  if (action !== "generate_outfit" || selection.qualityReviewUnavailable ||
      selection.qualityReviewUnresolved ||
      !casualWorkSneakerFitV2({context, intent, selected: selection.selectedItemIds, wardrobeItems})) return selection;
  const footwearWords = /\b(?:obuv\w*|topank\w*|tenisk\w*|poltopank\w*|cizm\w*|sneakers?|shoes|footwear)\b/u;
  const garmentWords = /\b(?:sak\w*|nohavic\w*|kosel\w*|bluz\w*|bund\w*|sat\w*|pants|trousers|shirt|blazer)\b/u;
  const formalShoeClaim = (line) => {
    const words = normalize(line);
    return footwearWords.test(words) &&
      /\b(?:spolocensk\w*|formal\w*|poltopank\w*|kompromis\w*|prilis lezer\w*|sportov\w*)\b/u.test(words);
  };
  const removeFalseShoeClaim = (line) => {
    if (!formalShoeClaim(line)) return [line];
    if (!garmentWords.test(normalize(line))) return [];
    // Keep an independently worded clothing gap, not an arbitrary fragment
    // that happens to contain another garment's name.
    return line.split(/\s*(?:[,;.!?]\s*(?:(?:a|ale)\s+)?|\s+(?:a|ale)\s+)\s*/iu)
      .filter((clause) => {
        const words = normalize(clause);
        return garmentWords.test(words) && !footwearWords.test(words) &&
          /\b(?:chyb\w*|nemas|nema\w*|nestac\w*|nenahrad\w*|bez|kompromis\w*)\b/u.test(words);
      }).map((clause) => clause.charAt(0).toUpperCase() + clause.slice(1));
  };
  const selectedShoes = wardrobeItems.find((item) =>
    selection.selectedItemIds.includes(item.id) && item.bodySlots?.includes("feet"));
  return {
    ...selection,
    casualWorkSneakerFit: true,
    selectionReasons: selection.selectionReasons.map((entry) => entry.itemId === selectedShoes.id ?
      {...entry, reason: "Jednoduché uzavreté tenisky sa na túto neformálnu pracovnú príležitosť hodia."} : entry),
    compromises: selection.compromises.flatMap(removeFalseShoeClaim),
    missingWardrobeNeeds: selection.missingWardrobeNeeds.flatMap(removeFalseShoeClaim),
  };
}

module.exports = {INDOOR_OCCASION_FOOTWEAR_V2, indoorFormalCompromiseV2, replaceWinterFootwearV2, casualWorkSneakerFitV2, groundCasualWorkSneakerV2};
