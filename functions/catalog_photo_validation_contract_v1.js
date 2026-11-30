"use strict";

const {GEMINI_V29_OBSERVATION_SCHEMA} = require("./catalog_photo_observation_schema_v2_9");
const {evaluate: evaluateV29, select: selectV29} = require("./catalog_photo_policy_v2_9");
const {GEMINI_V30_OBSERVATION_SCHEMA} = require("./catalog_photo_observation_schema_v3_0");
const {evaluate: evaluateV30, select: selectV30} = require("./catalog_photo_policy_v3_0");
const {GEMINI_V31_OBSERVATION_SCHEMA} = require("./catalog_photo_observation_schema_v3_1");
const {evaluate: evaluateV31, select: selectV31} = require("./catalog_photo_policy_v3_1");
const {GEMINI_V32_OBSERVATION_SCHEMA} = require("./catalog_photo_observation_schema_v3_2");
const {evaluate: evaluateV32} = require("./catalog_photo_policy_v3_2");
const {V32_PROMPT} = require("./catalog_photo_validation_prompt_v3_2");

const CARBON_V29 = "carbon-v2.9";
const CARBON_V30 = "carbon-v3.0";
const CARBON_V31 = "carbon-v3.1";
const CARBON_V32 = "carbon-v3.2";

const V29_PROMPT = "Compare the original and candidate product image at normal mobile catalogue-preview scale as well as enough detail to protect core identity. Decide whether the owner would immediately recognize the same product: prioritize category, overall silhouette, real colours and colour blocking, visible logo/brand/text, prominent graphics and defining design features. Treat removal of transient surface dirt, lint, smudges or ordinary stains, wrinkle reduction, gentle hem smoothing, neutral white-balance correction and studio-lighting cleanup as allowed presentation improvements; classify them as SURFACE_CONDITION with NONE or MINOR impact. Minor seam, hem, pocket, zip, panel, lace, label, sole-groove or toe-bumper geometry differences are presentation-tolerable when the same product remains immediately recognizable; report them accurately but use MINOR impact rather than IDENTITY_BREAKING. Do not hide a visibly different model behind that tolerance: report product substitution or a changed main cut/silhouette as OTHER or CUT with IDENTITY_BREAKING impact. Always strictly report changed logo, brand, readable text, major graphic, true colour/colour-blocking, category, silhouette or a defining recognizable feature. If uncertain whether a mark is dirt or intentional pattern, print, texture, distressing or material feature, report uncertainty rather than assuming cleanup is allowed.";

const V30_PROMPT = "Compare the original and candidate product image. Return only the V3 structured observation; do not decide publication. Preserve strict identity protection: a different brand/logo, known different product model, dominant colour, number of products, category, main cut/silhouette, construction or large readable identifying text is a protected identity failure regardless of its size. Distinguish this from allowed cleaning, natural wrinkle reduction, lace tidying and presentation changes. For every difference, assess visual salience relative to the product rather than the whole photograph; never invent pixel coordinates or percentages. Judge three mobile contexts: a 78 by 78 outfit preview, the two-column wardrobe grid, and a 320-pixel detail image. A small label or microtext may be DETAIL_ONLY only if it is genuinely not readable in preview, the brand anchor remains preserved, and it does not identify a different known model. Large readable side text or a preview-visible logo remains identity-critical. If evidence is insufficient or text might identify another model, report the uncertainty and use the required NOT_ASSESSABLE/UNKNOWN-style evidence rather than guessing. Attribute catalog artifacts with NONE, MINOR, MATERIAL or UNKNOWN severity; MATERIAL means a meaningful visual defect, UNKNOWN means evidence is insufficient. Do not draw marks, boxes or annotations on either image.";
const V31_PROMPT = "Compare the original and candidate product image. Return only the V3.1 structured observation; do not decide publication. First independently assess the product's dominant identity anchors: brand, category, overall silhouette/cut, and dominant logo or graphic. identityAnchors.confidence is confidence in those anchors together, not confidence in a tiny detail. A different brand, known different model, dominant colour, number of products, category, main cut/silhouette, construction, large logo/graphic or large readable identifying text is protected identity evidence regardless of size; uncertain critical evidence must be reported as uncertain, never treated as harmless. Then report each difference separately. A low-salience DETAIL_ONLY inner label or microtext may be a minor difference only if it cannot identify another known model and the dominant anchors are independently preserved. Natural wrinkle reduction, cleaning, lace tidying and ghost/product-studio presentation are allowed only when they do not alter identity. Judge visibility at a 78 by 78 outfit preview, a two-column wardrobe grid, and a 320-pixel detail image. Do not invent pixels or percentages. Attribute catalog artifacts with NONE, MINOR, MATERIAL or UNKNOWN severity. MATERIAL means meaningful visual defect; UNKNOWN means insufficient evidence. Do not draw marks, boxes or annotations.";

function policyVersionForJob(job = {}) {
  const value = job.validationPolicyVersion;
  // Absent is the only backwards-compatible legacy form. An explicit unknown
  // value must never silently select V3 or weaken a historical policy.
  return value == null || value === "" ? CARBON_V29 : value;
}

function contractForJob(job = {}) {
  const version = policyVersionForJob(job);
  if (version === CARBON_V29) return {version, prompt: V29_PROMPT, schema: GEMINI_V29_OBSERVATION_SCHEMA, evaluate: evaluateV29, select: selectV29};
  if (version === CARBON_V30) return {version, prompt: V30_PROMPT, schema: GEMINI_V30_OBSERVATION_SCHEMA, evaluate: evaluateV30, select: selectV30};
  if (version === CARBON_V31) return {version, prompt: V31_PROMPT, schema: GEMINI_V31_OBSERVATION_SCHEMA, evaluate: evaluateV31, select: selectV31};
  if (version === CARBON_V32) return {version, prompt: V32_PROMPT, schema: GEMINI_V32_OBSERVATION_SCHEMA, evaluate: evaluateV32, select: selectV31};
  throw new Error("CATALOG_AI_VALIDATION_POLICY_VERSION_INVALID");
}

function validationPromptForJob(job) { return contractForJob(job).prompt; }
function validationSchemaForJob(job) { return contractForJob(job).schema; }
function normalizeAndEvaluateForJob({text, job}) {
  const contract = contractForJob(job);
  const evaluation = contract.evaluate(JSON.parse(text), job.manifestRequirement || {});
  return {...evaluation, validationPolicyVersion: contract.version, selector: contract.select({candidateId: job.queueId || job.jobId, evaluation})};
}

module.exports = {CARBON_V29, CARBON_V30, CARBON_V31, CARBON_V32, V29_PROMPT, V30_PROMPT, V31_PROMPT, V32_PROMPT, policyVersionForJob, contractForJob, validationPromptForJob, validationSchemaForJob, normalizeAndEvaluateForJob};
