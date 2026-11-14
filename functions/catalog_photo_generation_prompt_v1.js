"use strict";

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
const STUDIO = "Use a clean neutral studio backdrop with a subtle natural contact shadow only.";
const NO_FLAT_LAY = "Never create a flat lay: do not lay, fold, drape or spread the item on a floor, table, bed or other horizontal surface. Do not show a room, props, hanger, rack, person, body or visible mannequin.";

function buildCatalogGenerationPrompt(job = {}) {
  const profile = presentationProfileForJob(job);
  const common = `Create exactly one photorealistic professional e-commerce catalogue photograph of the supplied item only. ${IDENTITY_LOCK} ${STUDIO} ${NO_FLAT_LAY}`;
  if (profile === PRESENTATION_PROFILES.GHOST_MANNEQUIN_GARMENT) {
    return `${common} REQUIRED PRESENTATION: a straight-on front product view in a three-dimensional ghost-mannequin presentation, as if naturally worn on a completely invisible form. Give the garment realistic volume and natural proportions; keep the entire item visible in frame. No visible body or mannequin may remain.`;
  }
  if (profile === PRESENTATION_PROFILES.PRODUCT_STUDIO_FOOTWEAR) {
    return `${common} REQUIRED PRESENTATION: a three-dimensional, free-standing footwear product view from the most informative front-three-quarter angle. Preserve the source item count and left/right orientation; do not invent a matching shoe. Keep the complete footwear item visible in frame.`;
  }
  return `${common} REQUIRED PRESENTATION: a three-dimensional, free-standing accessory product view from its most informative front or front-three-quarter angle. Keep the complete accessory visible and structurally natural; do not force it onto an invisible torso.`;
}

module.exports = {PRESENTATION_PROFILES, presentationProfileForItem, presentationProfileForJob, buildCatalogGenerationPrompt};
