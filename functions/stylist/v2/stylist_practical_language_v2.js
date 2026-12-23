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
  if (!ordinaryRain) return result;
  // Only standalone uncertainty about the outer garment, not confirmed lack
  // of protection or a safety warning. Do not duplicate an existing tip.
  const jacket = /(^|(?<=[.!?])\s+)(?:(?:nepremokavosť|vodoodolnosť)\s+(?:(?:tvojej|tejto|vybranej|zobrazenej)\s+)?(?:bundy|kabátu)\s+nie\s+je\s+(?:doložená|overená|potvrdená)|(?:nie\s+je\s+(?:doložená|overená|potvrdená))\s+(?:jej\s+)?(?:nepremokavosť|vodoodolnosť)\s+(?:(?:tvojej|tejto|vybranej|zobrazenej)\s+)?(?:bundy|kabátu))\s*\./giu;
  const alreadyTip = /dáždnik/iu.test(result);
  return result.replace(jacket, (match, prefix) => alreadyTip ? "" : prefix + "Ak tvoja bunda nie je nepremokavá, zober si dáždnik.").trim().replace(/\s{2,}/g, " ");
}
module.exports = {naturalizePracticalLanguageV2, hasTechnicalWeatherWordingV2};
