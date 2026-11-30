"use strict";

// V3.1 deliberately extends (rather than mutates) the V3.0 observation.
// A difference-confidence describes that difference only.  identityAnchors
// supplies independent evidence about the product the candidate represents.
const {GEMINI_V30_OBSERVATION_SCHEMA} = require("./catalog_photo_observation_schema_v3_0");

const GEMINI_V31_OBSERVATION_SCHEMA = JSON.parse(JSON.stringify(GEMINI_V30_OBSERVATION_SCHEMA));
GEMINI_V31_OBSERVATION_SCHEMA.properties.schemaVersion = {
  type: "string",
  enum: ["catalog-identity-observation-v3.1"],
};
GEMINI_V31_OBSERVATION_SCHEMA.properties.identityAnchors = {
  type: "object",
  additionalProperties: false,
  properties: {
    confidence: {type: "number", minimum: 0, maximum: 1},
    brandPreserved: {type: "boolean"},
    categoryPreserved: {type: "boolean"},
    silhouettePreserved: {type: "boolean"},
    dominantGraphicPreserved: {type: "boolean"},
    rationale: {type: "string"},
  },
  required: ["confidence", "brandPreserved", "categoryPreserved", "silhouettePreserved", "dominantGraphicPreserved", "rationale"],
};
GEMINI_V31_OBSERVATION_SCHEMA.required = [...GEMINI_V31_OBSERVATION_SCHEMA.required, "identityAnchors"];

module.exports = {GEMINI_V31_OBSERVATION_SCHEMA};
