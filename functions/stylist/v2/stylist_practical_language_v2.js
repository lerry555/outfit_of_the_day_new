"use strict";

// Wording only. Never change weather evidence, selected garments or safety.
function hasTechnicalWeatherWordingV2(text) {
  const folded = String(text || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return (/modelov\w*|modeluje/u.test(folded) && /snehov|sneh/u.test(folded)) ||
    (/dolozen\w*|neoveren\w*|nie je overen\w*|nie su overen\w*|nepotvrden\w*/u.test(folded) &&
      /nepremokav|vodoodol|prilnav|podrazk/u.test(folded));
}
function naturalizePracticalLanguageV2(text, context = {}) {
  if (typeof text !== "string") return text;
  const cases = { "á": "možná", "ej": "možnej", "ú": "možnú", "ou": "možnou", "é": "možné" };
  let result = text.replace(/\bmodelovan(á|ej|ú|ou|é)\s+(?:miestn(?:á|ej|ú|ou|é)\s+)?(?=snehov(?:á|ej|ú|ou|é)\s+pokrýv)/giu,
    (match, ending) => {
      const replacement = cases[ending.toLowerCase()] || "možná";
      return match[0] === match[0].toUpperCase() ? replacement[0].toUpperCase() + replacement.slice(1) + " " : replacement + " ";
    });
  result = result
    .replace(/\ba\s+modeluje\s+(?:miestnu\s+)?snehovú\s+pokrývku\b/giu, "a miestami môže ešte ležať sneh")
    .replace(/\bmodeluje\s+(?:miestnu\s+)?snehovú\s+pokrývku\b/giu, "naznačuje, že miestami môže ešte ležať sneh");
  const w = context.weather?.snapshot;
  const ordinaryRain = w?.willRain === true && !w.willSnow && !w.isWindy &&
    !["hiking", "foraging", "outdoor_terrain", "sledding"].includes(context.activity?.id) &&
    !["grass", "trail", "forest_floor"].includes(context.terrain?.surface);
  // Combined uncertainties often arrive inside a sentence. Keep both
  // limitations, but express them as practical guidance.
  const outerFoot = /(?:nepremokavosť|vodoodolnosť)\s+(bundy|kabátu)\s+(?:ani|a|aj)\s+(čižiem|topánok|obuvi|tenisiek)\s+nie\s+(?:je|sú)\s+(?:doložená|doložené|overená|overené|potvrdená|potvrdené)/giu;
  if (ordinaryRain) {
    result = result.replace(/dáždnik,\s*(?:keďže|pretože|lebo)\s*(?:nepremokavosť|vodoodolnosť)\s+(?:bundy|kabátu)\s+(?:ani|a|aj)\s+(?:čižiem|topánok|obuvi|tenisiek)\s+nie\s+(?:je|sú)\s+(?:doložená|doložené|overená|overené|potvrdená|potvrdené)\s*\./giu,
      "dáždnik, ak tvoja vrchná vrstva nie je nepremokavá. Ak topánky prepúšťajú vodu, vyhni sa kalužiam.");
  }
  result = result.replace(outerFoot, (_, outer, shoes) =>
    "nie je isté, či " + (outer.toLowerCase() === "kabátu" ? "kabát" : "bunda") + " a " +
    ({čižiem:"čižmy", topánok:"topánky", obuvi:"obuv", tenisiek:"tenisky"}[shoes.toLowerCase()]) + " nepremoknú");
  if (!ordinaryRain) return result;
  // Pair advice about outerwear and footwear with the right action.
  result = result.replace(/Ak\s+(?:tvoja\s+)?(bunda|kabát)\s+(?:alebo|a|aj)\s+(čižmy|topánky|tenisky)\s+nie\s+sú\s+nepremokavé,\s*(zober\s+si|vezmi\s+si|pribaľ\s+si)\s+dáždnik(?:\s+a\s+([^.!?]+))?\./giu,
    (_, outer, shoes, verb, extra) => {
      const adj = outer.toLowerCase() === "kabát" ? "nepremokavý" : "nepremokavá";
      return "Ak " + outer.toLowerCase() + " nie je " + adj + ", " + verb.toLowerCase() +
        " dáždnik. Ak " + shoes.toLowerCase() + " prepúšťajú vodu, vyhni sa kalužiam." +
        (extra ? " " + extra[0].toUpperCase() + extra.slice(1) + "." : "");
    });
  // Ordinary Slovak uses different verbs for shoes and clothing.
  result = result.replace(/(\bobul(?:a)?\s+[^.!?;]{2,100}?(?:čižmy|topánky|tenisky|poltopánky))\s+a\s+((?:(?:[\p{L}-]+)\s+){0,4}(?:bundu|kabát|mikinu|košeľu|sveter))(?=[\s,.!?]|$)/giu,
    (_, feet, layer) => feet + " a obliekol" + (/^obula\b/iu.test(feet) ? "a" : "") + " si " + layer);
  // Only standalone uncertainty about the outer garment, not confirmed lack
  // of protection or a safety warning. Do not duplicate an existing tip.
  const jacket = /(^|(?<=[.!?])\s+)(?:(?:nepremokavosť|vodoodolnosť)\s+(?:(?:tvojej|tejto|vybranej|zobrazenej)\s+)?(?:bundy|kabátu)\s+nie\s+je\s+(?:doložená|overená|potvrdená)|(?:nie\s+je\s+(?:doložená|overená|potvrdená))\s+(?:jej\s+)?(?:nepremokavosť|vodoodolnosť)\s+(?:(?:tvojej|tejto|vybranej|zobrazenej)\s+)?(?:bundy|kabátu))\s*\./giu;
  const alreadyTip = /dáždnik/iu.test(result);
  return result.replace(jacket, (match, prefix) => alreadyTip ? "" : prefix + "Ak tvoja bunda nie je nepremokavá, zober si dáždnik.").trim().replace(/\s{2,}/g, " ");
}
module.exports = {naturalizePracticalLanguageV2, hasTechnicalWeatherWordingV2};
