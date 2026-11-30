"use strict";

// Isolated validation-only canaries. They never enqueue, generate, publish,
// or mutate wardrobe/catalog-photo records; only a short-lived exact allowlist
// can reach the provider.
const CONTROL = "catalogPhotoValidationCanaryControl/current";
const JOBS = "catalogPhotoValidationCanaryJobs";
function isLive(control, now = Date.now()) {
  return control?.mode === "CANARY" && control.validationEnabled === true &&
    control.dispatchPaused === false && Number(control.expiresAtMs) > now &&
    Array.isArray(control.allowedJobIds) && control.allowedJobIds.length > 0;
}
function createValidationCanaryWorker({db, sourceReader, candidateReader, validator, logger = console}) {
  if (!db || !sourceReader || !candidateReader || !validator) throw new Error("VALIDATION_CANARY_DEPENDENCY_MISSING");
  return {async runOnce() {
    const controlSnap = await db.doc(CONTROL).get(), control = controlSnap.data() || {};
    if (!isLive(control)) return {kind:"VALIDATION_CANARY_OFF",processed:0};
    const allowed = new Set(control.allowedJobIds);
    const pending = await db.collection(JOBS).where("state","==","PENDING").get();
    const jobDoc = pending.docs.find(doc => allowed.has(doc.id));
    if (!jobDoc) return {kind:"VALIDATION_CANARY_NO_ALLOWED_PENDING",processed:0};
    const ref = jobDoc.ref;
    const claimed = await db.runTransaction(async tx => {
      const [current, latestControl] = await Promise.all([tx.get(ref),tx.get(db.doc(CONTROL))]);
      const job=current.data()||{}, latest=latestControl.data()||{};
      if (!isLive(latest) || !new Set(latest.allowedJobIds).has(ref.id) || job.state!=="PENDING" || Number(job.validationCalls||0)!==0) return false;
      tx.update(ref,{state:"DISPATCH_INTENT_RECORDED",validationCalls:1,dispatchIntentAtMs:Date.now()}); return true;
    });
    if (!claimed) return {kind:"VALIDATION_CANARY_CLAIM_BLOCKED",processed:0};
    const job=(await ref.get()).data();
    try {
      const [source,candidate] = await Promise.all([sourceReader.read(job.sourceStoragePath),candidateReader.read(job.candidateStoragePath)]);
      const result = await validator.validate({job,source,candidate:{...job.candidate,bytes:candidate.bytes,contentType:candidate.contentType||job.candidate?.contentType||"image/jpeg"},maxCalls:1,retry:false});
      await ref.update({state:"COMPLETED",completedAtMs:Date.now(),usageMetadata:result.usageMetadata||null,validationOutcome:result.validationOutcome||null,validationObservation:result.validationObservation||null,validationDiagnostics:result.diagnostics||null});
      return {kind:"VALIDATION_CANARY_COMPLETED",processed:1};
    } catch (error) {
      logger.error?.("validation canary failed",{jobId:ref.id,message:error?.message||String(error)});
      await ref.update({state:"FALLBACK",completedAtMs:Date.now(),reason:String(error?.message||error)});
      return {kind:"VALIDATION_CANARY_FALLBACK",processed:1};
    }
  }};
}
module.exports={CONTROL,JOBS,isLive,createValidationCanaryWorker};
