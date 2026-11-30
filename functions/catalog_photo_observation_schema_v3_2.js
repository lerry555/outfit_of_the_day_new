"use strict";
const {GEMINI_V31_OBSERVATION_SCHEMA}=require("./catalog_photo_observation_schema_v3_1");
const S=JSON.parse(JSON.stringify(GEMINI_V31_OBSERVATION_SCHEMA));
S.properties.schemaVersion={type:"string",enum:["catalog-identity-observation-v3.2"]};
// V3.2 adds one narrowly-scoped construction type without changing older
// contracts.  It lets the model distinguish an integral belt/buckle/rivet
// from generic OTHER, which is too broad to use as paid repair input.
S.properties.differences.items.properties.featureType.enum=[...S.properties.differences.items.properties.featureType.enum,"HARDWARE"];
// Historical V3.2 observations remain valid because the new value is
// additive. It represents a source-unsupported silhouette/body-contour edit.
S.properties.differences.items.properties.differenceType.enum=[...S.properties.differences.items.properties.differenceType.enum,"UNSUPPORTED_BODY_CONTOUR"];
S.properties.colourIdentityAnchor={type:"object",additionalProperties:false,properties:{confidence:{type:"number",minimum:0,maximum:1},colourFamilyPreserved:{type:"boolean"},colourLayoutPreserved:{type:"boolean"},materialWashPreserved:{type:"boolean"},rationale:{type:"string"}},required:["confidence","colourFamilyPreserved","colourLayoutPreserved","materialWashPreserved","rationale"]};
S.required=[...S.required,"colourIdentityAnchor"];
S.properties.differences.items.properties.colourDifferenceCause={type:"object",additionalProperties:false,properties:{kind:{type:"string",enum:["LIGHTING_NORMALIZATION","WHITE_BALANCE","BACKGROUND_CAST","COLOUR_FAMILY_CHANGED","WASH_CHANGED","COLOUR_LAYOUT_CHANGED","NOT_ASSESSABLE"]},confidence:{type:"number",minimum:0,maximum:1},rationale:{type:"string"}},required:["kind","confidence","rationale"]};
S.properties.differences.items.required=[...S.properties.differences.items.required,"colourDifferenceCause"];
module.exports={GEMINI_V32_OBSERVATION_SCHEMA:S};
