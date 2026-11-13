"use strict";

// This entry point is exclusively referenced by firebase.queue-functions-test.json.
// It prevents Firebase CLI discovery from registering unrelated legacy triggers
// for the queue ingress E2E. It is not a production Functions source.
process.env.FUNCTIONS_EMULATOR = "true";
process.env.CATALOG_AI_EMULATOR_E2E = "true";
const entrypoint = require("../index_v2.js");
module.exports = {
  catalogPhotoOnWardrobeCreate: entrypoint.catalogPhotoOnWardrobeCreate,
  catalogPhotoQueueOnWardrobeProcessingReady: entrypoint.catalogPhotoQueueOnWardrobeProcessingReady,
  catalogPhotoQueueWorker: entrypoint.catalogPhotoQueueWorker,
};
