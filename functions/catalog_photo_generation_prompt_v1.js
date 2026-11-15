"use strict";
const {generationWardrobeTypeContext, normaliseWardrobeTypeSnapshot} = require("./wardrobe_type_context_v1");

// Presentation is a generation instruction, not a validation relaxation.
// The V2.9 policy remains the independent, fail-closed authority for whether
// a candidate is publishable.
const PRESENTATION_PROFILES = Object.freeze({
  GHOST_MANNEQUIN_GARMENT: "GHOST_MANNEQUIN_GARMENT",
  PRODUCT_STUDIO_FOOTWEAR: "PRODUCT_STUDIO_FOOTWEAR",
  PRODUCT_STUDIO_ACCESSORY: "PRODUCT_STUDIO_ACCESSORY",
});

function presentationProfileForItem(item = {}) {
  const family = String(item.canonicalFamily || item.category || "").trim().toLowerCase();
  const type = String(item.canonicalType || item.type || "").trim().toLowerCase();
  if (/(?:footwear|shoe|sneaker|boot|sandal|heel|loafer)/.test(`${family} ${type}`)) return PRESENTATION_PROFILES.PRODUCT_STUDIO_FOOTWEAR;
  if (/(?:accessor|bag|belt|hat|cap|scarf|wallet|jewell|watch|glove)/.test(`${family} ${type}`)) return PRESENTATION_PROFILES.PRODUCT_STUDIO_ACCESSORY;
  return PRESENTATION_PROFILES.GHOST_MANNEQUIN_GARMENT;
}

function presentationProfileForJob(job = {}) {
  const explicit = job?.manifestRequirement?.presentationProfile;
  if (Object.values(PRESENTATION_PROFILES).includes(explicit)) return explicit;
  // Backwards-compatible, conservative default for an already persisted job.
  return job?.manifestRequirement?.requestedPresentationType === "PRODUCT_STUDIO"
    ? PRESENTATION_PROFILES.PRODUCT_STUDIO_ACCESSORY
    : PRESENTATION_PROFILES.GHOST_MANNEQUIN_GARMENT;
}

const IDENTITY_LOCK = "Preserve the supplied item exactly: its colour, silhouette, construction, proportions, logo, text, label, trims, pockets, zips, seams, pattern, material texture and visible characteristic wear. Do not invent, remove, relocate, repair or replace identifying details. The source background and source pose are reference-only; do not reproduce them.";
// Shared visual contract.  It describes presentation only: it must never be
// interpreted as permission to borrow colour, graphics or construction from a
// reference item.  A short, explicit framing rule reduces variation between
// otherwise valid generations while retaining the source as identity truth.
const VISUAL_CONTRACT_VERSION = "catalog-visual-contract-v1";
const ANALYSIS_CONSTRAINTS_VERSION = "catalog-analysis-constraints-v1";
const STUDIO = "Use one clean, uniform, neutral light-grey studio backdrop and soft diffuse frontal lighting. Keep the product centred, straight and consistently scaled with comfortable, even margins. Do not create a floor, horizon, dramatic gradient, cast shadow or visible contact shadow; retain only natural shading within the product needed to show real material volume.";
const NO_FLAT_LAY = "Never create a flat lay: do not lay, fold, drape or spread the item on a floor, table, bed or other horizontal surface. Do not show a room, props, hanger, rack, person, body or visible mannequin.";

const SAFE_COLOURS = new Set(["black","white","grey","gray","red","orange","yellow","green","blue","purple","pink","brown","beige","cream","navy","silver","gold"]);
const SAFE_FITS = new Set(["regular","straight","relaxed","loose","oversized","slim","fitted","low_top","high_top"]);
const confidence = (item, field) => Number(item?.fieldConfidence?.[field] ?? item?.wardrobeV2?.fieldConfidence?.[field] ?? 0);
const colour = value => {
  const family=String(value?.family||"").trim().toLowerCase();
  const hex=String(value?.hex||"").trim().toUpperCase();
  return SAFE_COLOURS.has(family)&&/^#[0-9A-F]{6}$/.test(hex)?{family,hex}:null;
};

function normaliseCatalogAnalysisConstraints(value = {}) {
  if (!value || value.version !== ANALYSIS_CONSTRAINTS_VERSION) return null;
  const canonical = String(value.canonicalType || "").trim().toLowerCase();
  const fit = String(value.fit || "").trim().toLowerCase();
  const primary = colour(value.primaryColor);
  const secondary = colour(value.secondaryColor);
  return {
    version: ANALYSIS_CONSTRAINTS_VERSION,
    ...(canonical && /^[a-z0-9_]{2,48}$/.test(canonical) ? {canonicalType: canonical} : {}),
    ...(primary ? {primaryColor: primary} : {}),
    ...(secondary ? {secondaryColor: secondary} : {}),
    ...(SAFE_FITS.has(fit) ? {fit} : {}),
    sourceImagePrecedence: true,
  };
}

// Existing analyzer output is advisory only. This projection accepts compact,
// typed values and never forwards free descriptions, brands, labels or model
// prose into a generation prompt. The source image remains identity truth.
function catalogAnalysisConstraintsForItem(item = {}) {
  const colors=item.colorProfile||item.wardrobeV2?.colorProfile||{};
  const primary=confidence(item,"primaryColor")>=.9?colour(colors.primary):null;
  const secondary=confidence(item,"primaryColor")>=.9?colour(colors.secondary):null;
  const canonical=String(item.canonicalType||item.wardrobeV2?.canonicalType||"").trim().toLowerCase();
  const type=confidence(item,"canonicalType")>=.8&&/^[a-z0-9_]{2,48}$/.test(canonical)?canonical:null;
  const rawFit=String(item.fit||item.wardrobeV2?.fit||"").trim().toLowerCase();
  const fit=confidence(item,"fit")>=.9&&SAFE_FITS.has(rawFit)?rawFit:null;
  return normaliseCatalogAnalysisConstraints({version:ANALYSIS_CONSTRAINTS_VERSION, ...(type?{canonicalType:type}:{}), ...(primary?{primaryColor:primary}:{}), ...(secondary?{secondaryColor:secondary}:{}), ...(fit?{fit}:{}), sourceImagePrecedence:true});
}

function analysisPrompt(rawConstraints) {
  const constraints = normaliseCatalogAnalysisConstraints(rawConstraints);
  if (!constraints) return "";
  const terms=[];
  if (constraints.canonicalType) terms.push(`ANALYSIS TYPE CONSTRAINT: ${constraints.canonicalType}.`);
  if (constraints.primaryColor) terms.push(`ANALYSIS COLOUR CHECK: primary ${constraints.primaryColor.family} (${constraints.primaryColor.hex}); use the source pixels as authoritative for the exact hue, brightness and white balance. Do not intentionally shift, brighten or saturate it.`);
  if (constraints.secondaryColor) terms.push(`ANALYSIS COLOUR CHECK: secondary ${constraints.secondaryColor.family} (${constraints.secondaryColor.hex}); preserve it only where visible in the source.`);
  if (constraints.fit) terms.push(`ANALYSIS FIT CONSTRAINT: retain the source-supported ${constraints.fit} construction; do not infer a different body shape.`);
  return terms.length?` Verified analysis constraints are advisory and never override visible source evidence. ${terms.join(" ")}`:"";
}

function buildCatalogGenerationPrompt(job = {}) {
  const profile = presentationProfileForJob(job);
  const common = `Create exactly one photorealistic professional e-commerce catalogue photograph of the supplied item only. ${IDENTITY_LOCK} ${STUDIO} ${NO_FLAT_LAY} Do not impose breasts, a waist, gendered anatomical contouring, narrower shoulders, or a fitted silhouette unless those construction features are clearly visible in the source. Preserve the source-supported width, length and straight/relaxed versus fitted cut.${analysisPrompt(job.analysisConstraints)}${generationWardrobeTypeContext(job.wardrobeTypeSnapshot)}`;
  if (profile === PRESENTATION_PROFILES.GHOST_MANNEQUIN_GARMENT) {
    return `${common} REQUIRED PRESENTATION: a straight-on front product view in a three-dimensional ghost-mannequin presentation, as if naturally worn on a completely invisible form. Give the shoulders, sleeves, torso and hems realistic supported volume and natural proportions; keep the complete garment visible in frame. No visible body or mannequin may remain.`;
  }
  if (profile === PRESENTATION_PROFILES.PRODUCT_STUDIO_FOOTWEAR) {
    return `${common} REQUIRED PRESENTATION: a three-dimensional, free-standing footwear product view from the most informative front-three-quarter angle. Preserve the source item count and left/right orientation; do not invent a matching shoe. Keep the complete footwear item visible in frame.`;
  }
  return `${common} REQUIRED PRESENTATION: a three-dimensional, free-standing accessory product view from its most informative front or front-three-quarter angle. Keep the complete accessory visible and structurally natural; do not force it onto an invisible torso.`;
}

module.exports = {VISUAL_CONTRACT_VERSION, ANALYSIS_CONSTRAINTS_VERSION, PRESENTATION_PROFILES, presentationProfileForItem, presentationProfileForJob, catalogAnalysisConstraintsForItem, normaliseCatalogAnalysisConstraints, buildCatalogGenerationPrompt, normaliseWardrobeTypeSnapshot};
