"use strict";

const sharp = require("sharp");
const maxPixels = 1600 * 1600;
const options = {limitInputPixels: maxPixels, failOn: "warning"};
const directions = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];
const distanceSq = (a,b) => (a[0]-b[0])**2+(a[1]-b[1])**2+(a[2]-b[2])**2;

// Solve C = a * F + (1-a) * B only where the reference itself supports
// both a stable exterior background and nearby stable, opaque fabric.
function edgeEvidence(rgb, mask, width, height, background, outerSteps) {
  const match = new Uint8Array(width*height);
  const inward = new Int32Array(match.length);
  const alpha = new Uint8Array(match.length);
  const at = p => [rgb[4*p],rgb[4*p+1],rgb[4*p+2]];
  const inside = (x,y) => x>=0 && y>=0 && x<width && y<height;
  const opaque = p => mask[4*p+3] >= 245;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const p=y*width+x;
    if(!opaque(p))continue;
    const c=at(p);
    for(const [dx,dy] of directions) {
      let knownOutside=false;
      for(let step=1;step<=outerSteps;step++){
        const ox=x+step*dx,oy=y+step*dy;
        if(!inside(ox,oy))break;
        const o=oy*width+ox;
        if(mask[4*o+3]>16)continue;
        if(distanceSq(at(o),background)<=144){knownOutside=true;break;}
      }
      if(!knownOutside)continue;
      const ix=x-dx*2,iy=y-dy*2,jx=x-dx*3,jy=y-dy*3;
      if(!inside(ix,iy)||!inside(jx,jy))continue;
      const i=iy*width+ix,j=jy*width+jx;
      if(!opaque(i)||!opaque(j))continue;
      const f=at(i);
      if(distanceSq(f,at(j))>324 || distanceSq(c,f)<2500)continue;
      const norm=distanceSq(f,background);
      if(norm<4900 || distanceSq(c,background)>.49*norm)continue;
      const coverage=f.reduce((sum,v,k)=>sum+(c[k]-background[k])*(v-background[k]),0)/norm;
      if(coverage<.04||coverage>.54)continue;
      if(distanceSq(c,f.map((v,k)=>background[k]+coverage*(v-background[k])))>196)continue;
      match[p]=1;
      inward[p]=i;
      alpha[p]=Math.round(coverage*255);
      break;
    }
  }
  return {match,inward,alpha};
}

function isSupported(mark,p,w,h){
  const x=p%w,y=Math.floor(p/w);let neighbors=0;
  for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){
    if((dx||dy)&&x+dx>=0&&x+dx<w&&y+dy>=0&&y+dy<h&&mark[p+dx+dy*w])neighbors++;
  }
  return neighbors>=3;
}

async function cleanCatalogContour(candidate,png,background){
  if(!Array.isArray(background)||background.length!==3||!background.every(Number.isFinite))return {png,changed:0};
  const [reference,cutout]=await Promise.all([candidate,png].map(bytes=>
    sharp(bytes,options).ensureAlpha().raw().toBuffer({resolveWithObject:true})));
  const {width,height}=reference.info;
  if(cutout.info.width!==width||cutout.info.height!==height||reference.info.channels!==4||cutout.info.channels!==4)
    return {png,changed:0};
  const src=reference.data, original=cutout.data;
  const edit=outerSteps=>{
    const {match,inward,alpha}=edgeEvidence(src,original,width,height,background,outerSteps);
    const out=Buffer.from(original);let changed=0;
    for(let p=0;p<match.length;p++){
      if(!match[p]||!isSupported(match,p,width,height))continue;
      src.copy(out,4*p,4*inward[p],4*inward[p]+3);
      out[4*p+3]=alpha[p];changed++;
    }
    return {out,changed};
  };
  // Second pass searches past one or two JPEG transition pixels outside the mask.
  let {out,changed}=edit(1);
  function residualRun(raw){
    const {match}=edgeEvidence(src,raw,width,height,background,3);let n=0;
    for(let p=0;p<match.length;p++)if(match[p]&&isSupported(match,p,width,height))n++;
    return n;
  }
  const visibleLimit=Math.max(18,Math.ceil(Math.min(width,height)*.02));
  let residual=residualRun(out);
  if(residual>=visibleLimit){({out,changed}=edit(3));residual=residualRun(out);}
  if(residual>=visibleLimit)return {png,changed,residual,reject:true};
  if(!changed)return {png,changed:0,residual};
  const encode=bytes=>sharp(bytes,{raw:{width,height,channels:4}}).png().toBuffer();
  const cleaned=await encode(out);
  return {png:cleaned,changed,residual,colourOnly:async()=>{
    for(let i=3;i<out.length;i+=4)out[i]=original[i];
    return encode(out);
  }};
}
module.exports={cleanCatalogContour};
