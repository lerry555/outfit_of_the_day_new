"use strict";
// Dependency-injected boundary for the isolated CLI only.  It cannot discover
// credentials or dispatch a request while being imported.
const {normalise}=require("./catalog_photo_policy_v3_2");
function createV32CanaryAdapter({enabled=false,transport}={}){
  if(enabled!==true)throw Error("V32_EXPERIMENT_DISABLED");
  if(!transport||typeof transport.validate!=="function")throw Error("V32_TRANSPORT_REQUIRED");
  return Object.freeze({
    async validate(request){
      if(!request||!request.requestId||!request.source||!request.candidate||!["FIRST","SECOND"].includes(request.promptKind))throw Error("V32_REQUEST_INVALID");
      const response=await transport.validate({...request,policyVersion:"carbon-v3.2"});
      if(!response||!response.observation)throw Error("V32_PROVIDER_RESPONSE_INVALID");
      normalise(response.observation);
      return response;
    }
  });
}
module.exports={createV32CanaryAdapter};
