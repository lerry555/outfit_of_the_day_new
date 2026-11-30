"use strict";
// Server-local, read-only deployment attestation.  This is intentionally a
// pre-live gate: success from `firebase deploy` alone is not evidence that the
// running artifact contains Candidate Reuse routing.
const fs=require("fs"),path=require("path"),crypto=require("crypto");
function digest(text){return crypto.createHash("sha256").update(text).digest("hex");}
function read(root,file){return fs.readFileSync(path.join(root,file),"utf8");}
function assertCandidateReuseArtifact(root){
  const runtime=read(root,"catalog_photo_queue_runtime_v1.js");
  const store=read(root,"catalog_photo_queue_store_v1.js");
  const adapters=read(root,"catalog_photo_live_adapters_v1.js");
  const required=[
    [runtime,"CANDIDATE_REUSE_RUNTIME_MARKER"],
    [runtime,"CANDIDATE_REUSE_RUNTIME_UNAVAILABLE"],
    [runtime,"recordCandidateReusePolicyReplay"],
    [store,"runtimeMarker:\"catalog-candidate-reuse-runtime-v1\""],
    [store,"enqueueCandidateReuseResume"],
    [adapters,"postGeneration"],
    [adapters,":generateContent"],
  ];
  const missing=required.filter(([text,needle])=>!text.includes(needle)).map(([,needle])=>needle);
  if(missing.length){const error=Error(`CANDIDATE_REUSE_ARTIFACT_UNVERIFIED:${missing.join(",")}`);error.code="CANDIDATE_REUSE_ARTIFACT_UNVERIFIED";throw error;}
  return Object.freeze({ok:true,marker:"catalog-candidate-reuse-runtime-v1",files:{runtimeSha256:digest(runtime),storeSha256:digest(store),adaptersSha256:digest(adapters)}});
}
if(require.main===module){
  const arg=process.argv.find(v=>v.startsWith("--source-dir="));
  if(!arg)throw Error("CANDIDATE_REUSE_ARTIFACT_SOURCE_DIR_REQUIRED");
  process.stdout.write(`${JSON.stringify(assertCandidateReuseArtifact(path.resolve(arg.slice("--source-dir=".length))))}\n`);
}
module.exports={assertCandidateReuseArtifact};
