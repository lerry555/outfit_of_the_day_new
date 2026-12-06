"use strict";

const {sha256}=require("./catalog_photo_runtime_v1");
const {validateGuidedCatalogCutout}=require("./catalog_outline_contrast_v2");
const {cleanCatalogContour}=require("./catalog_cutout_edge_cleanup_v1");
const MAX_IN=8*1024*1024,MAX_OUT=10*1024*1024;

function createPrivateCutout({endpoint, getClient, fetchImpl=fetch}={}) {
  if (!endpoint) return undefined;
  const service=new URL(endpoint);
  if(service.protocol!=="https:"||!service.hostname.endsWith(".run.app")||
     service.username||service.password||service.port||service.pathname!=="/"||
     service.search||service.hash||typeof getClient!=="function") throw Error("CATALOG_CUTOUT_SERVICE_INVALID");
  return async bytes=>{
    if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>MAX_IN)throw Error("CATALOG_CUTOUT_INPUT_INVALID");
    const client=await getClient(service.origin);
    const headers=await client.getRequestHeaders();
    const authorization=headers.get?.("authorization")||headers.Authorization||headers.authorization;
    if(!authorization)throw Error("CATALOG_CUTOUT_AUTH_UNAVAILABLE");
    const response=await fetchImpl(new URL("/cutout",service),{method:"POST",body:bytes,
      headers:{authorization,"content-type":"application/octet-stream"},redirect:"error",signal:AbortSignal.timeout(65000)});
    if(!response.ok||!response.body||response.headers.get("content-type")?.split(";")[0]!=="image/png")
      throw Error("CATALOG_CUTOUT_RESPONSE_INVALID");
    const parts=[];let size=0;
    for await(const part of response.body){
      size+=part.length;
      if(size>MAX_OUT)throw Error("CATALOG_CUTOUT_OUTPUT_TOO_LARGE");
      parts.push(part);
    }
    return Buffer.concat(parts,size);
  };
}

function createFinalCatalogCutout({cutout, candidateReader, candidateWriter, validate=validateGuidedCatalogCutout}) {
  return async ({job,candidate,bytes,sourceReader,canPersist=async()=>true})=>{
    if(typeof cutout!=="function") return {verdict:"CUTOUT_SERVICE_UNCONFIGURED"};
    const original=bytes??(await candidateReader.read(candidate.storagePath)).bytes;
    if(!Buffer.isBuffer(original)||original.length>MAX_IN||sha256(original)!==candidate.sha256)
      return {verdict:"CATALOG_CANDIDATE_CHANGED"};
    const raw=await cutout(original);
    const proof=await validate(original,raw);
    if(proof.verdict!=="PASS")return {verdict:proof.verdict};
    const cleaned=await cleanCatalogContour(original,raw,proof.metrics?.backgroundRgb);
    if(cleaned.reject || cleaned.png.length>MAX_OUT)return {verdict:"FINAL_CUTOUT_EDGE_RETAINED"};
    let png=cleaned.png;
    if(cleaned.changed>0){
      let finalProof=await validate(original,png);
      // If the colour mix was real but the alpha change would cut fabric,
      // keep the original silhouette and test a colour-only correction.
      if(["GARMENT_REGION_MISSING","GARMENT_PIXELS_MISSING"].includes(finalProof.verdict)){
        png=await cleaned.colourOnly();
        if(png.length>MAX_OUT)return {verdict:"FINAL_CUTOUT_EDGE_RETAINED"};
        finalProof=await validate(original,png);
      }
      if(finalProof.verdict!=="PASS")return {verdict:finalProof.verdict};
    }
    const source=await sourceReader.read(job.sourceStoragePath);
    if(String(source.generation)!==String(job.sourceGeneration)||sha256(source.bytes)!==job.sourceSha256)
      return {verdict:"CATALOG_SOURCE_CHANGED"};
    if(!await canPersist()) return {verdict:"CATALOG_CUTOUT_LEASE_LOST"};
    const final=await candidateWriter.write({job,bytes:png,contentType:"image/png",writeKind:"verifiedCutout"});
    return {verdict:"PASS", candidate:{...final,sha256:sha256(png),cutoutVersion:"contrast-v2",catalogInputSha256:candidate.sha256}};
  };
}
module.exports={createPrivateCutout,createFinalCatalogCutout};
