"use strict";
// Local-only CANARY harness. It has no Firebase imports or HTTP endpoint.
const fs=require("fs"),path=require("path"),crypto=require("crypto");
const {evaluate,decideSecond}=require("./catalog_photo_policy_v3_2");
const {V32_PROMPT,V32_SECOND_PROMPT}=require("./catalog_photo_validation_prompt_v3_2");
const {preflightImages,readVerifiedPair}=require("./catalog_photo_v32_image_preflight");
const {experimentalStatus,canonical}=require("./catalog_photo_v32_experimental_mode");
const sha=f=>crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const hashToken=t=>crypto.createHash("sha256").update(String(t)).digest("hex");
const hashText=t=>crypto.createHash("sha256").update(String(t)).digest("hex");
function fsyncDir(dir){if(process.platform==="win32")return;const fd=fs.openSync(dir,"r");try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
function write(f,v){const t=`${f}.${process.pid}.${crypto.randomUUID()}.tmp`,fd=fs.openSync(t,"wx",0o600);try{fs.writeFileSync(fd,JSON.stringify(v,null,2));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}fs.renameSync(t,f);fsyncDir(path.dirname(f));}
function load(f){if(!fs.existsSync(f))return null;try{return JSON.parse(fs.readFileSync(f,"utf8"))}catch(_){throw Error("V32_CHECKPOINT_CORRUPT")}}
function preflight(m,{enabled=false,live=false,token=null,experimentalApprovalSecret=null}={}){
  if(!m||m.policy!=="carbon-v3.2"||!m.caseId||!m.source||!m.candidate||Object.hasOwn(m,"authorizationToken"))throw Error("V32_MANIFEST_INVALID");
  if(!fs.existsSync(m.source)||!fs.existsSync(m.candidate))throw Error("V32_INPUT_MISSING");
  if(sha(m.source)!==m.sourceSha256||sha(m.candidate)!==m.candidateSha256)throw Error("V32_SHA_MISMATCH");
  if(!Number.isFinite(m.maxInputTokens)||!Number.isFinite(m.maxOutputTokens)||m.maxInputTokens<=0||m.maxOutputTokens<=0||!Number.isInteger(m.maxCalls)||m.maxCalls<1||m.maxCalls>2)throw Error("V32_BUDGET_INVALID");
  const experimental=m.executionMode==="EXPERIMENTAL_UNBOUNDED_INPUT",exp=experimental?experimentalStatus(m,{secret:experimentalApprovalSecret,live}):null;
  if(!experimental&&(!Number.isFinite(m.maxEur)||m.maxEur<0))throw Error("V32_BUDGET_INVALID");
  const liveEligible=experimental?exp.liveEligible:(m.pricingVerified===true&&m.maxEur>0&&typeof m.pricingProvenance==="string"&&m.pricingProvenance.length>0);
  if(live&&(!liveEligible||!enabled||m.modelId!=="gemini-4-carbon"||m.firstPromptSha256!==hashText(V32_PROMPT)||m.secondPromptSha256!==hashText(V32_SECOND_PROMPT)||!token||!m.authorizationTokenSha256||hashToken(token)!==m.authorizationTokenSha256))throw Error("V32_LIVE_NOT_AUTHORIZED");
  return {caseId:m.caseId,estimatedMaxEur:experimental?m.estimatedCostEur:m.maxEur,liveEligible,experimental,experimentReason:exp?.reason||null,mode:live?"LIVE":"DRY_RUN"};
}
const checkpointFile=(dir,id)=>path.join(dir,`${id}.json`),lockFile=(dir,id)=>path.join(dir,`${id}.lock`);
function acquireLock(f){try{return fs.openSync(f,"wx")}catch(e){if(e.code==="EEXIST")throw Error("V32_CONCURRENT_RUN");throw e}}
function unknown(cp,e){return {...cp,phase:"DISPATCH_AMBIGUOUS",errorCode:"V32_PROVIDER_OUTCOME_UNKNOWN",providerDiagnostics:e?.v32Diagnostics||null}}
async function run({manifest,dir,mode="dry",provider=null,enabled=false,authorizationToken=null,experimentalApprovalSecret=null,approvalLedger=null,consumeExperimentalApproval=false,checkpointWrite=write}){
  if(typeof checkpointWrite!=="function")throw Error("V32_CHECKPOINT_WRITER_INVALID");
  const persist=checkpointWrite;
  const pre=preflight(manifest,{enabled,live:mode==="live",token:authorizationToken,experimentalApprovalSecret});
  const images=await preflightImages(manifest),experimental=manifest.executionMode==="EXPERIMENTAL_UNBOUNDED_INPUT";
  if(experimental&&(!approvalLedger||typeof approvalLedger.health!=="function"))throw Error("V32_APPROVAL_LEDGER_REQUIRED");
  const ledgerHealth=experimental?approvalLedger.health():null;
  fs.mkdirSync(dir,{recursive:true});const f=checkpointFile(dir,manifest.caseId),lf=lockFile(dir,manifest.caseId),lock=acquireLock(lf);
  try {
    const old=load(f);
    if(["DISPATCH_INTENT","APPROVAL_CONSUMED","PROVIDER_DISPATCH_STARTED","PROVIDER_RESPONSE_RECEIVED","SECOND_INTENT","SECOND_PROVIDER_DISPATCH_STARTED","SECOND_PROVIDER_RESPONSE_RECEIVED","DISPATCH_AMBIGUOUS"].includes(old?.phase))return {kind:"DISPATCH_AMBIGUOUS",checkpoint:old};
    if(old?.phase==="TERMINAL")return {kind:"ALREADY_TERMINAL",checkpoint:old};
    let cp={caseId:manifest.caseId,runId:manifest.experimentalApproval?.runId||null,executionMode:manifest.executionMode||"VERIFIED_PRICING",policy:"carbon-v3.2",modelId:manifest.modelId||null,sourceSha256:manifest.sourceSha256,candidateSha256:manifest.candidateSha256,imagePreflight:images,approvalLedgerReady:ledgerHealth?.ready===true,requestId:crypto.randomUUID(),phase:"PREFLIGHT",reservedEur:manifest.maxEur??null,estimatedCostEur:manifest.estimatedCostEur??null,invoiceCeilingGuaranteed:manifest.invoiceCeilingGuaranteed??null,usage:null,final:null};
    persist(f,cp);
    if(mode==="dry")return {kind:"DRY_RUN",preflight:pre,checkpoint:cp};
    if(mode!=="mock"&&mode!=="live")throw Error("V32_MODE_INVALID");
    if(!provider||typeof provider.validate!=="function")throw Error("V32_PROVIDER_INVALID");
    const frozen=await readVerifiedPair(manifest);cp={...cp,phase:"DISPATCH_INTENT"};persist(f,cp);
    if(experimental&&(mode==="live"||consumeExperimentalApproval)){
      if(typeof approvalLedger.consume!=="function")throw Error("V32_APPROVAL_LEDGER_REQUIRED");
      const approval=manifest.experimentalApproval,consumption=approvalLedger.consume({approvalId:approval.approvalId,canonicalPayload:canonical(manifest),approvalMacSha256:approval.approvalMacSha256});
      if(consumption.kind!=="CONSUMED"){cp={...cp,phase:"APPROVAL_CONSUMPTION_DENIED",approvalLedgerResult:consumption.kind};persist(f,cp);return {kind:"APPROVAL_CONSUMPTION_DENIED",checkpoint:cp};}
      cp={...cp,phase:"APPROVAL_CONSUMED",approvalId:approval.approvalId,approvalPayloadDigest:consumption.record.canonicalPayloadDigest,approvalMacDigest:consumption.record.approvalMacDigest};persist(f,cp);
    }
    const request={requestId:cp.requestId,source:manifest.source,candidate:manifest.candidate,sourceBytes:frozen.sourceBytes,candidateBytes:frozen.candidateBytes,sourceMimeType:frozen.metadata.source.mimeType,candidateMimeType:frozen.metadata.candidate.mimeType,promptKind:"FIRST",modelId:manifest.modelId||"gemini-4-carbon",maxOutputTokens:manifest.maxOutputTokens};
    // Persist the two boundaries around the paid call.  A process death in
    // either state is deliberately non-retryable, but is now diagnosable.
    cp={...cp,phase:"PROVIDER_DISPATCH_STARTED",providerDispatchStartedAtMs:Date.now()};persist(f,cp);
    let first;try{first=await provider.validate(request)}catch(e){cp=unknown(cp,e);persist(f,cp);return {kind:"DISPATCH_AMBIGUOUS",error:String(e?.message||e),providerDiagnostics:e?.v32Diagnostics||null}}
    cp={...cp,phase:"PROVIDER_RESPONSE_RECEIVED",providerResponseReceivedAtMs:Date.now()};persist(f,cp);
    let result=evaluate(first.observation),calls=1,second=null;
    if(result.review.kind==="LOW_RISK_EVIDENCE_GAP"&&manifest.maxCalls===2&&manifest.maxEur>=manifest.secondReservationEur){
      const secondId=crypto.randomUUID();cp={...cp,phase:"SECOND_INTENT",secondRequestId:secondId};persist(f,cp);
      try {
        cp={...cp,phase:"SECOND_PROVIDER_DISPATCH_STARTED",secondProviderDispatchStartedAtMs:Date.now()};persist(f,cp);
        second=await provider.validate({...request,requestId:secondId,promptKind:"SECOND"});
        cp={...cp,phase:"SECOND_PROVIDER_RESPONSE_RECEIVED",secondProviderResponseReceivedAtMs:Date.now()};persist(f,cp);
        const secondResult=evaluate(second.observation),decision=decideSecond({first:result,second:secondResult,sourceSha256:manifest.sourceSha256,candidateSha256:manifest.candidateSha256,checkpoint:{phase:"TERMINAL",sourceSha256:manifest.sourceSha256,candidateSha256:manifest.candidateSha256,requestId:secondId}});
        if(decision.kind==="SECOND_ACCEPT")result=secondResult;else if(decision.kind==="SECOND_REJECT")result={...secondResult,overallVerdict:"FAIL"};calls=2;
      }catch(e){cp=unknown(cp,e);persist(f,cp);return {kind:"DISPATCH_AMBIGUOUS",providerDiagnostics:e?.v32Diagnostics||null}}
    }
    cp={...cp,phase:"TERMINAL",usage:{first:first.usage||null,second:second?.usage||null,calls},final:result};persist(f,cp);return {kind:"TERMINAL",checkpoint:cp};
  } finally {fs.closeSync(lock);try{fs.unlinkSync(lf)}catch{}}
}
module.exports={preflight,run,sha,hashToken,hashText,checkpointFile,lockFile};
