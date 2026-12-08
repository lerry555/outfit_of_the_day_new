"use strict";
const {validateAnalyzerV2}=require("../wardrobe_analyzer_v2_contract");
const {enrichIdentity,applyAnalyzerResult,validateWardrobeItemV2,artifact}=require("../wardrobe_ontology_v2");
const {deriveSeasonCompatibilityV2}=require("../season_compatibility_v2");
const {normalizeVisualStylingDescription}=require("../wardrobe_visual_styling_v1");
function adaptAnalyzerV2ToWardrobeItem(parsed,{existingItem={},provenance={}}={}){
  const checked=validateAnalyzerV2(parsed);if(!checked.ok){const e=new Error("analyzer_v2_invalid");e.code="analyzer_v2_invalid";e.details=checked.errors;throw e;}
  const identity=enrichIdentity(parsed.identity.canonicalType);
  const overrides=new Set(existingItem.userOverrideFields||[]);
  const derivedSeasons=deriveSeasonCompatibilityV2({...identity,warmth:parsed.inferred.warmth});
  const preservedSeasons=Array.isArray(existingItem.seasons)?existingItem.seasons:[];
  const seasons=overrides.has("seasons")?preservedSeasons:derivedSeasons;
  const base={ontologyVersion:artifact.ontologyVersion,taxonomyVersion:artifact.taxonomyVersion,kbVersion:artifact.kbVersion,...identity,colorProfile:parsed.observed.colorProfile,formality:parsed.inferred.formality,styles:parsed.inferred.styles,occasionFit:parsed.inferred.occasionFit,seasons,warmth:parsed.inferred.warmth,attributes:parsed.observed.attributes||{},setMembership:existingItem.setMembership??null,fieldSources:{canonicalType:"visual_ai",seasons:overrides.has("seasons")?"user_correction":"system"},fieldConfidence:{canonicalType:parsed.identity.confidence,seasons:1,...parsed.evidence.fieldConfidence},userOverrideFields:[...(existingItem.userOverrideFields||[])],analyzerProvenance:{analyzerVersion:parsed.analyzerVersion,analyzerProvider:"google",analyzerModel:parsed.modelVersion,analyzerPromptVersion:provenance.promptVersion||null,analyzerPromptHash:provenance.promptHash||null,wardrobeTypeContext:["male","female","unspecified"].includes(provenance.wardrobeTypeContext)?provenance.wardrobeTypeContext:"unspecified",taxonomyVersion:artifact.taxonomyVersion,ontologyVersion:artifact.ontologyVersion,kbVersion:artifact.kbVersion}};
  const fieldSources={...base.fieldSources,...(existingItem.fieldSources||{})};
  const fieldConfidence={...base.fieldConfidence,...(existingItem.fieldConfidence||{})};
  if(!overrides.has("seasons")){fieldSources.seasons="system";fieldConfidence.seasons=1;}
  const merged=applyAnalyzerResult({...base,...existingItem,seasons,fieldSources,fieldConfidence},parsed);const valid=validateWardrobeItemV2(merged,{strict:false});if(!valid.ok){const e=new Error("wardrobe_item_v2_invalid");e.code="wardrobe_item_v2_invalid";e.details=valid.errors;throw e;}return merged;
}
function adaptAnalyzerV2ToClientResponse(parsed,{provenance={}}={}){
  const wardrobeV2=adaptAnalyzerV2ToWardrobeItem(parsed,{provenance});
  const visualStylingDescriptionV1=normalizeVisualStylingDescription(parsed.observed.visualStylingDescriptionV1);
  const colors=[wardrobeV2.colorProfile.primary,wardrobeV2.colorProfile.secondary]
    .filter(Boolean).map(x=>x.family).filter(Boolean);
  return {
    contractVersion:"wardrobe-analyzer-v2",
    canonical_type:wardrobeV2.canonicalType,
    canonicalType:wardrobeV2.canonicalType,
    type:wardrobeV2.canonicalType,
    type_pretty:wardrobeV2.canonicalType,
    colors,
    styles:wardrobeV2.styles,
    patterns:parsed.observed.patterns||[],
    seasons:wardrobeV2.seasons,
    fit:parsed.observed.fit||"unknown",
    formality:wardrobeV2.formality,
    occasion_fit:wardrobeV2.occasionFit,
    material_feel:parsed.observed.materialAppearance||"unknown",
    ...(visualStylingDescriptionV1?{visualStylingDescriptionV1}:{}),
    warmth_level:wardrobeV2.warmth,
    confidence:Math.round(parsed.identity.confidence*100),
    identity_confidence:parsed.identity.confidence,
    analyzerVersion:wardrobeV2.analyzerProvenance.analyzerVersion,
    analyzerProvider:wardrobeV2.analyzerProvenance.analyzerProvider,
    analyzerModel:wardrobeV2.analyzerProvenance.analyzerModel,
    analyzerPromptVersion:wardrobeV2.analyzerProvenance.analyzerPromptVersion,
    analyzerPromptHash:wardrobeV2.analyzerProvenance.analyzerPromptHash,
    wardrobeV2,
  };
}
module.exports={adaptAnalyzerV2ToWardrobeItem,adaptAnalyzerV2ToClientResponse};
