"use strict";
const {validationWardrobeTypeContext} = require("./wardrobe_type_context_v1");

const V32_PROMPT = `Compare original and candidate clothing photographs and return only catalog-identity-observation-v3.2 JSON. Do not decide publication: the deterministic policy decides it.

This is a practical personal digital-wardrobe check, not pixel-perfect forensic matching. Judge what a user can recognize in the normal app presentation: a small wardrobe/outfit preview and a normal full-photo view, without zooming to inspect micro-details.

First independently assess the dominant identity anchors: category, overall silhouette/cut and proportions, brand when visibly prominent, dominant logo/graphic/pattern, main construction, product count, and colour identity. A confirmed change to a clearly visible dominant logo/graphic, garment category, silhouette, sleeve/leg structure, major construction feature, product count, or colour family/layout/wash is significant. Record it accurately.

Do not treat these alone as a product identity failure when dominant anchors remain preserved: cleaning dust/dirt/stains/pilling, steaming wrinkles, normalizing folds, centering, natural drape, closure position, hood drawstring/lace styling, perspective, minor seam/collar/hem finish differences, inner-label construction, or tiny distorted label/microtext that cannot be read in normal use. Classify a drawstring or lace change as LACES rather than OTHER when possible. Classify an integral belt, buckle, rivet, keeper, or visible fastening hardware as HARDWARE rather than OTHER. A moved, missing, or altered defining rip/hole/distressing motif is DISTRESSING. Small detail-only logo/text deviations are minor if they do not identify another brand/model and are not visible in the normal preview.

For colour, assess colour family, colour layout/panels, and characteristic wash separately from exact shade. Tolerate modest lightness, saturation, warm/cool, black fade, and same-family shade differences caused by LIGHTING_NORMALIZATION, WHITE_BALANCE, BACKGROUND_CAST, shadows, or removing coloured background reflections. Report COLOUR_FAMILY_CHANGED, WASH_CHANGED, or COLOUR_LAYOUT_CHANGED only when visually supported as a real product change, not merely a studio-lighting difference.

For every observed difference, supply ordinal visual evidence, visibility at normal mobile size, confidence, and colourDifferenceCause with rationale. Mark identityCritical HARD only for a genuinely significant identity difference; do not use HARD solely for tiny inner-label text or routine presentation cleanup. For a confirmed candidate body contour, waist taper, bust/hip contour, shoulder/torso width, or sleeveless armhole change that is not visibly supported by the original, use featureType CUT and differenceType UNSUPPORTED_BODY_CONTOUR; make its original and candidate appearance concrete. Use unresolvedQuestions only for a material unanswered identity question, not for harmless micro-detail uncertainty.

Catalog presentation may be professional flat-lay, product studio, or ghost mannequin. Evaluate the visible quality (clean background, complete product, natural shape, useful composition, and visible deformation/artifacts), not a technical presentation label. A professional front-facing catalog image must not fail merely because it is FLAT_LAY rather than GHOST_MANNEQUIN. Return observations only.`;

const V32_SECOND_PROMPT = `Independently compare the supplied original and candidate clothing photographs and return only catalog-identity-observation-v3.2 JSON. Do not infer a prior verdict or desired result. Apply the practical V3.2 standard: independently assess dominant product identity and colour family/layout/wash, distinguish true visible identity changes from lighting/presentation normalization, and do not elevate unzoomable micro-details, inner-label text, cleaning, wrinkles, or minor seam/collar differences into critical evidence unless they visibly change the recognized product.`;

function v32PromptForJob({promptKind = "FIRST", wardrobeTypeSnapshot = null} = {}) {
  const base = promptKind === "SECOND" ? V32_SECOND_PROMPT : V32_PROMPT;
  return `${base}${validationWardrobeTypeContext(wardrobeTypeSnapshot)} Return observations only.`;
}

module.exports = {V32_PROMPT, V32_SECOND_PROMPT, v32PromptForJob};
