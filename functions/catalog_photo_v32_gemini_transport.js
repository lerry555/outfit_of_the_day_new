"use strict";
// Carbon V3.2 GenerateContent transport.  Importing this module performs no
// network I/O; only its explicit validate() method can dispatch a request.
const fs=require("fs"),path=require("path");
const {GEMINI_V32_OBSERVATION_SCHEMA}=require("./catalog_photo_observation_schema_v3_2");
const {v32PromptForJob}=require("./catalog_photo_validation_prompt_v3_2");
const {normalise}=require("./catalog_photo_policy_v3_2");
const MODEL="gemini-4-carbon",ENDPOINT=`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
const MIME=Object.freeze({".jpg":"image/jpeg",".jpeg":"image/jpeg",".png":"image/png",".webp":"image/webp"});
const fail=code=>{throw Error(code)},clip=v=>typeof v==="string"?v.slice(0,512):null;
function diagnosticError(code,diagnostics){const e=Error(code);e.v32Diagnostics=diagnostics;throw e}
function image(file,bytes,mimeType){const mime=mimeType||MIME[path.extname(file).toLowerCase()];if(!mime)fail("V32_IMAGE_MIME_INVALID");return {inlineData:{mimeType:mime,data:(bytes||fs.readFileSync(file)).toString("base64")}}}
function requestBody({source,candidate,sourceBytes,candidateBytes,sourceMimeType,candidateMimeType,promptKind,maxOutputTokens,wardrobeTypeSnapshot=null}){
  if(!Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<256||maxOutputTokens>4096)fail("V32_OUTPUT_CAP_INVALID");
  // `gemini-4-carbon` rejected the explicit MINIMAL thinking level in a real
  // GenerateContent request.  Validation never needs to prescribe thinking:
  // the last successful Carbon validation path also omitted such a setting.
  // Leave thinking to the model default rather than guessing another value.
  return {contents:[{role:"user",parts:[{text:v32PromptForJob({promptKind,wardrobeTypeSnapshot})},image(source,sourceBytes,sourceMimeType),image(candidate,candidateBytes,candidateMimeType)]}],generationConfig:{maxOutputTokens,responseMimeType:"application/json",responseJsonSchema:GEMINI_V32_OBSERVATION_SCHEMA}};
}
function text(response){for(const candidate of response?.candidates||[])for(const part of candidate?.content?.parts||[])if(!part?.thought&&typeof part.text==="string")return part.text;return null}
function usage(response){const u=response?.usageMetadata;if(!u||!Number.isFinite(u.promptTokenCount)||!Number.isFinite(u.candidatesTokenCount))fail("V32_USAGE_MISSING");return {total_input_tokens:u.promptTokenCount,total_output_tokens:u.candidatesTokenCount,thoughts_tokens:Number.isFinite(u.thoughtsTokenCount)?u.thoughtsTokenCount:null,total_tokens:Number.isFinite(u.totalTokenCount)?u.totalTokenCount:null}}
function errorDiagnostics(response,payload){const err=payload?.error||{},requestId=response?.headers?.get?.("x-goog-request-id")||response?.headers?.get?.("x-request-id")||null;return {httpStatus:response?.status??null,providerCode:Number.isFinite(err.code)?err.code:null,providerStatus:clip(err.status),providerMessage:clip(err.message),providerRequestId:clip(requestId)}}
// The worker itself has a 540 s ceiling and renews its lease while waiting.
// 150 s permits slow multimodal validation without turning ordinary latency
// into an ambiguous result, while 240 s preserves ample finalization margin.
function createV32GeminiTransport({enabled=false,getApiKey,fetchImpl=fetch,timeoutMs=150000}={}){
  if(enabled!==true)fail("V32_TRANSPORT_DISABLED");
  if(typeof getApiKey!=="function"||typeof fetchImpl!=="function"||!Number.isSafeInteger(timeoutMs)||timeoutMs<1000||timeoutMs>240000)fail("V32_TRANSPORT_CONFIG_INVALID");
  return Object.freeze({async validate(request){
    if(!request?.requestId||!["FIRST","SECOND"].includes(request.promptKind)||request.modelId!==MODEL)fail("V32_REQUEST_INVALID");
    const body=requestBody({source:request.source,candidate:request.candidate,sourceBytes:request.sourceBytes,candidateBytes:request.candidateBytes,sourceMimeType:request.sourceMimeType,candidateMimeType:request.candidateMimeType,promptKind:request.promptKind,maxOutputTokens:request.maxOutputTokens,wardrobeTypeSnapshot:request.wardrobeTypeSnapshot});
    const apiKey=getApiKey();if(typeof apiKey!=="string"||apiKey.length<1)fail("V32_API_KEY_MISSING");
    let response;try{response=await fetchImpl(ENDPOINT,{method:"POST",signal:AbortSignal.timeout(timeoutMs),headers:{"Content-Type":"application/json","x-goog-api-key":apiKey,"X-Client-Request-Id":request.requestId},body:JSON.stringify(body)});}catch(e){diagnosticError(`V32_TRANSPORT_AMBIGUOUS:${e?.name||"network"}`,{httpStatus:null,providerCode:null,providerStatus:null,providerMessage:null,providerRequestId:null,clientRequestId:request.requestId,clientTimeoutMs:timeoutMs,transportErrorName:String(e?.name||"network").slice(0,80)})}
    let payload;try{payload=await response.json()}catch(_){diagnosticError("V32_RESPONSE_JSON_INVALID",{httpStatus:response.status,providerCode:null,providerStatus:null,providerMessage:null,providerRequestId:null})}
    if(!response.ok)diagnosticError(`V32_HTTP_${response.status}`,errorDiagnostics(response,payload));
    if(payload?.modelVersion&&payload.modelVersion!==MODEL)fail("V32_MODEL_MISMATCH");
    const raw=text(payload);if(!raw)fail("V32_OUTPUT_MISSING");let observation;try{observation=JSON.parse(raw)}catch(_){fail("V32_OUTPUT_JSON_INVALID")};normalise(observation);
    return {observation,usage:usage(payload),providerInteractionId:typeof payload.responseId==="string"?payload.responseId:null};
  }});
}
module.exports={MODEL,ENDPOINT,requestBody,createV32GeminiTransport,errorDiagnostics};
