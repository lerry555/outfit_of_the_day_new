"use strict";
const fs=require("fs"),crypto=require("crypto"),sharp=require("sharp");
const ALLOWED=new Set(["jpeg","png","webp"]),MAX_BYTES=10*1024*1024,MAX_EDGE=4096,MAX_PIXELS=12_000_000,MAX_PAYLOAD_BYTES=28*1024*1024;
const sha=file=>crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
async function inspect(file,expectedSha){
  if(!file||!fs.existsSync(file))throw Error("V32_IMAGE_MISSING");const bytes=fs.statSync(file).size;if(!Number.isSafeInteger(bytes)||bytes<1||bytes>MAX_BYTES)throw Error("V32_IMAGE_SIZE_INVALID");
  let m;try{m=await sharp(file,{limitInputPixels:MAX_PIXELS}).metadata()}catch(_){throw Error("V32_IMAGE_FORMAT_INVALID")}
  if(!ALLOWED.has(m.format)||!Number.isInteger(m.width)||!Number.isInteger(m.height)||m.width>MAX_EDGE||m.height>MAX_EDGE||m.width*m.height>MAX_PIXELS)throw Error("V32_IMAGE_DIMENSIONS_INVALID");
  const actual=sha(file);if(actual!==expectedSha)throw Error("V32_IMAGE_SHA_MISMATCH");return {sha256:actual,format:m.format,mimeType:m.format==="jpeg"?"image/jpeg":`image/${m.format}`,width:m.width,height:m.height,bytes};
}
async function preflightImages({source,candidate,sourceSha256,candidateSha256}){const [a,b]=await Promise.all([inspect(source,sourceSha256),inspect(candidate,candidateSha256)]);const encoded=Math.ceil(a.bytes/3)*4+Math.ceil(b.bytes/3)*4;if(encoded>MAX_PAYLOAD_BYTES)throw Error("V32_IMAGE_PAYLOAD_TOO_LARGE");return {source:a,candidate:b,encodedPayloadBytes:encoded};}
async function readVerifiedPair(manifest){const metadata=await preflightImages(manifest),sourceBytes=fs.readFileSync(manifest.source),candidateBytes=fs.readFileSync(manifest.candidate);if(crypto.createHash("sha256").update(sourceBytes).digest("hex")!==manifest.sourceSha256||crypto.createHash("sha256").update(candidateBytes).digest("hex")!==manifest.candidateSha256)throw Error("V32_IMAGE_CHANGED_AFTER_PREFLIGHT");return {metadata,sourceBytes,candidateBytes};}
module.exports={MAX_BYTES,MAX_EDGE,MAX_PIXELS,MAX_PAYLOAD_BYTES,sha,inspect,preflightImages,readVerifiedPair};
