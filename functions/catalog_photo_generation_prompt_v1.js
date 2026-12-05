"use strict";
const {generationWardrobeTypeContext, normaliseWardrobeTypeSnapshot} = require("./wardrobe_type_context_v1");
const {repairPrompt} = require("./catalog_photo_repair_v1");

// Presentation is a generation instruction, not a validation relaxation.
// The V2.9 policy remains the independent, fail-closed authority for whether
// a candidate is publishable.
const PRESENTATION_PROFILES = Object.freeze({
  // These five profiles are issued for new jobs.  They share the same identity
  // and clean-presentation contract; only the physical presentation changes.
  UPPER_GARMENT_GHOST: "UPPER_GARMENT_GHOST",
  LOWER_GARMENT_GHOST: "LOWER_GARMENT_GHOST",
  FULL_GARMENT_GHOST: "FULL_GARMENT_GHOST",
  FOOTWEAR_STUDIO: "FOOTWEAR_STUDIO",
  ACCESSORY_STUDIO: "ACCESSORY_STUDIO",
  // Kept solely to render already-persisted jobs exactly as they were issued.
  GHOST_MANNEQUIN_GARMENT: "GHOST_MANNEQUIN_GARMENT",
  PRODUCT_STUDIO_FOOTWEAR: "PRODUCT_STUDIO_FOOTWEAR",
  PRODUCT_STUDIO_ACCESSORY: "PRODUCT_STUDIO_ACCESSORY",
});

const UPPER_FAMILIES = new Set(["top", "mid_layer", "outerwear"]);
const LOWER_FAMILIES = new Set(["bottom"]);
const FULL_FAMILIES = new Set(["one_piece"]);
const ACCESSORY_FAMILIES = new Set(["accessory", "bag", "hair_accessory", "headwear", "jewelry", "eyewear", "neckwear", "small_leather_good"]);
// The ontology currently contains these undergarments in one shared family.
// This explicit, bounded split is safer than guessing from a display name.
const LOWER_UNDERGARMENT_TYPES = new Set(["thermal_underwear_bottom", "underwear"]);
const FULL_UNDERGARMENT_TYPES = new Set(["slip"]);
// Documented ontology exception: training_shoes is currently family=top.
const FOOTWEAR_TYPE_OVERRIDES = new Set(["training_shoes"]);
// Backwards-compatible aliases for historical persisted analyzer families.
// They are finite family values, not product-name guessing.
const LEGACY_FAMILY_ALIASES = Object.freeze({
  sweatshirt: "mid_layer",
  accessories: "accessory",
});

function isGhostPresentationProfile(profile) {
  return [
    PRESENTATION_PROFILES.UPPER_GARMENT_GHOST,
    PRESENTATION_PROFILES.LOWER_GARMENT_GHOST,
    PRESENTATION_PROFILES.FULL_GARMENT_GHOST,
    PRESENTATION_PROFILES.GHOST_MANNEQUIN_GARMENT,
  ].includes(profile);
}

function presentationProfileForItem(item = {}) {
  const rawFamily = String(item.canonicalFamily || item.category || "").trim().toLowerCase();
  const family = LEGACY_FAMILY_ALIASES[rawFamily] || rawFamily;
  const type = String(item.canonicalType || item.type || "").trim().toLowerCase();
  if (family === "footwear" || FOOTWEAR_TYPE_OVERRIDES.has(type)) return PRESENTATION_PROFILES.FOOTWEAR_STUDIO;
  if (ACCESSORY_FAMILIES.has(family) || type === "bag") return PRESENTATION_PROFILES.ACCESSORY_STUDIO;
  if (LOWER_FAMILIES.has(family) || LOWER_UNDERGARMENT_TYPES.has(type)) return PRESENTATION_PROFILES.LOWER_GARMENT_GHOST;
  if (FULL_FAMILIES.has(family) || FULL_UNDERGARMENT_TYPES.has(type)) return PRESENTATION_PROFILES.FULL_GARMENT_GHOST;
  if (UPPER_FAMILIES.has(family) || family === "undergarment") return PRESENTATION_PROFILES.UPPER_GARMENT_GHOST;
  // A new job with no authoritative family is not safe to present.  The
  // issuer rejects it before any provider dispatch rather than guessing.
  return null;
}

function presentationProfileForJob(job = {}) {
  const explicit = job?.manifestRequirement?.presentationProfile;
  if (Object.values(PRESENTATION_PROFILES).includes(explicit)) return explicit;
  // Backwards-compatible, conservative default for an already persisted job.
  return job?.manifestRequirement?.requestedPresentationType === "PRODUCT_STUDIO"
    ? PRESENTATION_PROFILES.PRODUCT_STUDIO_ACCESSORY
    : PRESENTATION_PROFILES.GHOST_MANNEQUIN_GARMENT;
}

const IDENTITY_LOCK = "Preserve the supplied item exactly: its real product identity, colour, silhouette, construction, proportions, logo, brand, text, label, trims, pockets, zips, seams, panels, pattern, material texture, footwear sole, laces and other characteristic details. Do not invent, add, remove, relocate, repair, replace or redesign identifying details. The source background and source pose are reference-only; do not reproduce them.";
// This permits presentation cleanup, not restoration or a change of product.
// When a mark may be a print, texture, intentional distressing or construction
// feature, source identity wins and it must remain visible.
const CLEAN_PRODUCT_PRESENTATION = "CLEAN PRODUCT PRESENTATION: Make the item look professionally cleaned, freshly prepared and accurately lit for an e-commerce catalogue. You may remove transient surface dust, lint, smudges and ordinary superficial dirt or stains; reduce accidental wrinkles and unattractive photographic folds; gently smooth mildly wavy hems; and improve exposure, shadows and the neutral studio background. For white products, present a clean neutral white without grey or yellow cast while retaining fabric texture, stitching and natural internal shading. For footwear, clean and refresh superficial dirt from the upper and sole while preserving every construction detail. If it is unclear whether a visible mark is dirt or an intentional pattern, print, texture, distressing or material feature, preserve it. Never use cleanup to alter the true colour, logo, text, graphics, brand, material, fit, cut, proportions, silhouette, pockets, zips, panels, seams, sole, laces or other construction.";
// Shared visual contract.  It describes presentation only: it must never be
// interpreted as permission to borrow colour, graphics or construction from a
// reference item.  A short, explicit framing rule reduces variation between
// otherwise valid generations while retaining the source as identity truth.
const VISUAL_CONTRACT_VERSION = "catalog-visual-contract-v1";
const ANALYSIS_CONSTRAINTS_VERSION = "catalog-analysis-constraints-v1";
const HOOD_DOWN_EXPERIMENT_KIND = "HOOD_DOWN_PRESENTATION_V1";
const HOOD_DOWN_INSTRUCTION = " Hood-down presentation: The hood must rest naturally behind the neckline, folded down over the upper back and shoulders, as it would when a person wears the hoodie with the hood down. Do not raise, inflate, or shape the hood as if it were covering an invisible head. Keep the front neckline, drawstrings, logo, and original garment construction accurate.";
// Only canonical taxonomy values that intrinsically prove a hood may opt in
// without a separate observation.  A generic sweatshirt or jacket never does.
const INTRINSIC_HOODED_CANONICAL_TYPES = new Set(["hoodie", "zip_hoodie"]);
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
    ...(value.hoodPresent === true ? {hoodPresent: true} : {}),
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
  // An explicit positive visual observation is usable only when it is typed and
  // high-confidence.  We deliberately do not infer a hood from free text,
  // names, a generic garment family, or an unqualified jacket type.
  const attributes=item.attributes||item.wardrobeV2?.attributes||{};
  const explicitlyObservedHood=attributes?.hasHood===true&&confidence(item,"hasHood")>=.9;
  const hoodPresent=(type&&INTRINSIC_HOODED_CANONICAL_TYPES.has(type))||explicitlyObservedHood;
  const rawFit=String(item.fit||item.wardrobeV2?.fit||"").trim().toLowerCase();
  const fit=confidence(item,"fit")>=.9&&SAFE_FITS.has(rawFit)?rawFit:null;
  return normaliseCatalogAnalysisConstraints({version:ANALYSIS_CONSTRAINTS_VERSION, ...(type?{canonicalType:type}:{}), ...(primary?{primaryColor:primary}:{}), ...(secondary?{secondaryColor:secondary}:{}), ...(fit?{fit}:{}), ...(hoodPresent?{hoodPresent:true}:{}), sourceImagePrecedence:true});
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

// Experimental presentation instructions are opt-in only for an audited,
// non-publishing replay. They are deliberately not a client value and never
// alter the production prompt for ordinary queue jobs.
function experimentalPresentationPrompt(job = {}) {
  return job?.publishDisabled === true && job?.lineage?.kind === "AUDITED_REPLAY" &&
    job?.experiment?.kind === HOOD_DOWN_EXPERIMENT_KIND ? HOOD_DOWN_INSTRUCTION : "";
}

// The replay override remains an isolated, server-only audit feature.  The
// regular production path relies solely on immutable, verified constraints
// persisted when the queue job was issued.  Both routes share the exact same
// wording and can therefore never append it twice.
function hoodDownPresentationPrompt(job = {}) {
  if (experimentalPresentationPrompt(job)) return HOOD_DOWN_INSTRUCTION;
  return normaliseCatalogAnalysisConstraints(job.analysisConstraints)?.hoodPresent === true
    ? HOOD_DOWN_INSTRUCTION : "";
}

function buildCatalogGenerationPrompt(job = {}) {
  const profile = presentationProfileForJob(job);
  const direct = job.inputContract === "confirmed-catalog-v2";
  const studio = direct
    ? STUDIO.replace("neutral light-grey studio backdrop", "uniform matte studio backdrop in a colour visibly absent from the source garment, including prints, seams, linings, logos, zippers and trims, and distinguishable from its full outline")
    : STUDIO;
  const cleaning = direct ? CLEAN_PRODUCT_PRESENTATION.replace("and the neutral studio background", "and lighting within the garment") : CLEAN_PRODUCT_PRESENTATION;
  const common = `Create exactly one photorealistic professional e-commerce catalogue photograph of the supplied item only. ${IDENTITY_LOCK} ${cleaning} ${studio} ${NO_FLAT_LAY} Do not impose breasts, a waist, gendered anatomical contouring, narrower shoulders, or a fitted silhouette unless those construction features are clearly visible in the source. Preserve the source-supported width, length and straight/relaxed versus fitted cut.${analysisPrompt(job.analysisConstraints)}${generationWardrobeTypeContext(job.wardrobeTypeSnapshot)}${repairPrompt(job.repairPlan)}${hoodDownPresentationPrompt(job)}`;
  if (profile === PRESENTATION_PROFILES.UPPER_GARMENT_GHOST || profile === PRESENTATION_PROFILES.GHOST_MANNEQUIN_GARMENT) {
    return `${common} REQUIRED PRESENTATION: a straight-on front product view in a three-dimensional ghost-mannequin presentation, as if naturally worn on a completely invisible form. Give the shoulders, sleeves, torso and hems realistic supported volume and natural proportions; keep the complete garment visible in frame. No visible body or mannequin may remain.`;
  }
  if (profile === PRESENTATION_PROFILES.LOWER_GARMENT_GHOST) {
    return `${common} REQUIRED PRESENTATION: a straight-on front product view in a three-dimensional lower-garment ghost presentation, with natural unsupported-body volume only where the source requires it. Preserve the waistband, hips, leg or skirt silhouette, true length, pockets, zips, seams and hems; keep the complete item visible in frame. Do not create shoulders, sleeves, a torso or an upper-body garment. No visible body or mannequin may remain.`;
  }
  if (profile === PRESENTATION_PROFILES.FULL_GARMENT_GHOST) {
    return `${common} REQUIRED PRESENTATION: a straight-on front product view in a three-dimensional full-garment ghost presentation. Preserve the complete source-supported silhouette, construction and true length from neckline to hem; retain sleeves only when they exist in the source. Do not crop, shorten, split or convert the garment into separate pieces. No visible body or mannequin may remain.`;
  }
  if (profile === PRESENTATION_PROFILES.FOOTWEAR_STUDIO || profile === PRESENTATION_PROFILES.PRODUCT_STUDIO_FOOTWEAR) {
    return `${common} REQUIRED PRESENTATION: a three-dimensional, free-standing footwear product view from the most informative front-three-quarter angle. Preserve the source item count and left/right orientation; do not invent a matching shoe. Keep the complete footwear item visible in frame.`;
  }
  return `${common} REQUIRED PRESENTATION: a three-dimensional, free-standing accessory product view from its most informative front or front-three-quarter angle. Keep the complete accessory visible and structurally natural; do not force it onto an invisible torso.`;
}

module.exports = {VISUAL_CONTRACT_VERSION, ANALYSIS_CONSTRAINTS_VERSION, HOOD_DOWN_EXPERIMENT_KIND, INTRINSIC_HOODED_CANONICAL_TYPES, PRESENTATION_PROFILES, isGhostPresentationProfile, presentationProfileForItem, presentationProfileForJob, catalogAnalysisConstraintsForItem, normaliseCatalogAnalysisConstraints, experimentalPresentationPrompt, hoodDownPresentationPrompt, buildCatalogGenerationPrompt, normaliseWardrobeTypeSnapshot};
