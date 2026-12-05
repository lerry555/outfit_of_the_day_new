"use strict";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 4_000_000;
const PNG_MAGIC = Buffer.from("89504e470d0a1a0a", "hex");
const OPTIONS = {limitInputPixels: MAX_PIXELS, failOn: "warning"};

function staticPng(bytes) {
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) return false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    offset += size + 12;
    if (offset > bytes.length || ["acTL", "fcTL", "fdAT"].includes(type)) return false;
    if (type === "IEND") return size === 0 && offset === bytes.length;
  }
  return false;
}

function largestBackgroundPatch(mask, width, height, erode = true) {
  const pixels = mask.length;
  const interior = erode ? new Uint8Array(pixels) : mask;
  if (erode) for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      if (mask[p] && mask[p - 1] && mask[p + 1] && mask[p - width] && mask[p + width]) interior[p] = 1;
    }
  }
  let largest = 0;
  const pending = [];
  for (let p = 0; p < pixels; p++) {
    if (!interior[p]) continue;
    pending.length = 0;
    enqueue(p);
    for (let i = 0; i < pending.length; i++) {
      const pixel = pending[i];
      enqueue(pixel - 1);
      enqueue(pixel + 1);
      enqueue(pixel - width);
      enqueue(pixel + width);
    }
    largest = Math.max(largest, pending.length);
  }
  return largest;

  function enqueue(p) {
    if (!interior[p]) return;
    interior[p] = 0;
    pending.push(p);
  }
}

function largestEnclosedBackgroundPatch(neutralMask, rgba, width, height) {
  // Trace the backdrop from the image border in the reference, independent of the cutout.
  const exterior = [];
  function visit(p) {
    if (!neutralMask[p]) return;
    neutralMask[p] = 0;
    exterior.push(p);
  }
  for (let x = 0; x < width; x++) {
    visit(x);
    visit((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    visit(y * width);
    visit(y * width + width - 1);
  }
  for (let i = 0; i < exterior.length; i++) {
    const p = exterior[i];
    const x = p % width;
    if (x) visit(p - 1);
    if (x + 1 < width) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p + width < neutralMask.length) visit(p + width);
  }
  for (let p = 0; p < neutralMask.length; p++) {
    if (rgba[4 * p + 3] < 128) neutralMask[p] = 0;
  }
  return largestBackgroundPatch(neutralMask, width, height, false);
}

// Keep the six-level uniformity tolerance. Test it spatially so scattered
// codec noise cannot veto a backdrop, and sustained shifts cannot average out.
function borderStatistics(edges) {
  let worstTileP90=0,longestShift=0,extreme=0,tailPixels=0,samples=0;
  for(const edge of edges){
    let streak=0;
    for(const d of edge) {
      extreme=Math.max(extreme,d);
      if(d>6)tailPixels++;
      samples++;
      streak=d>6?streak+1:0;
      longestShift=Math.max(longestShift,streak);
    }
    for(let i=0;i<edge.length;i+=32){
      const start=Math.min(i,Math.max(0,edge.length-32));
      const tile=edge.slice(start,start+32).sort((a,b)=>a-b);
      worstTileP90=Math.max(worstTileP90,tile[Math.floor((tile.length-1)*.90)]);
    }
  }
  const tailFraction=tailPixels/samples;
  return {worstTileP90,longestShift,extreme,tailFraction,
    uniform:worstTileP90<=6&&longestShift<=4&&extreme<18&&tailFraction<=.02};
}

function measuredBorder(rgb, width, height, center, jpeg) {
  const distance = pixel => Math.max(...center.map((value, channel) =>
    Math.abs(rgb[4 * pixel + channel] - value)));
  const sides = [
    {start: 0, count: width, along: 1, inward: width},
    {start: (height - 1) * width, count: width, along: 1, inward: -width},
    {start: 0, count: height, along: width, inward: 1},
    {start: width - 1, count: height, along: width, inward: -1},
  ];
  const sample = ({start, count, along, inward}, depth) =>
    Array.from({length: count}, (_, i) => distance(start + i * along + depth * inward));
  const trimCorners = (edge, side) => side < 2 ? edge : edge.slice(1, -1);
  const edges = sides.map(side => sample(side, 0));
  const original = borderStatistics(edges.map(trimCorners));
  if (original.uniform || !jpeg) return original;

  // An outer-frame JPEG seam must be mild, with eight pixels of independent
  // background margin along the entire side. Reject any contact or persistent
  // drift. Preserve the adjacent row as evidence for the same statistics.
  const substitutedSides = [];
  const corrected = edges.map((edge, index) => {
    if (!edge.some(value => value > 6) || edge.some(value => value > 12)) return edge;
    const side = sides[index];
    const adjacent = sample(side, 1);
    if (adjacent.some(value => value > 12)) return edge;
    for (let depth = 2; depth < 8; depth++) {
      if (sample(side, depth).some(value => value > 6)) return edge;
    }
    substitutedSides.push(["top", "bottom", "left", "right"][index]);
    return adjacent;
  });
  if (!substitutedSides.length) return original;
  const inset = borderStatistics(corrected.map(trimCorners));
  return inset.uniform ? {...inset, substitutedSides, original} : original;
}

// Score only a single intermediate pixel between two stable JPEG samples
// on each side. Stable cloth remains hard foreground, including thin details.
function isLocalBackdropMixture(rgb, p, step, distance) {
  const b = (p - step) * 4, f = (p + step) * 4;
  let length = 0, projection = 0;
  for (let c = 0; c < 3; c++) {
    if (Math.abs(rgb[b+c] - rgb[b-4*step+c]) > 6 ||
        Math.abs(rgb[f+c] - rgb[f+4*step+c]) > 9) return false;
    const span = rgb[f+c] - rgb[b+c];
    length += span * span;
    projection += (rgb[4*p+c] - rgb[b+c]) * span;
  }
  if (length < 55*55 || projection <= 0 || projection > .27*length) return false;
  const fraction = projection / length;
  for (let c = 0; c < 3; c++) {
    if (Math.abs(rgb[4*p+c] - (rgb[b+c] + fraction*(rgb[f+c]-rgb[b+c]))) > 8)
      return false;
  }
  return distance[p-2*step] <= 12 && distance[p+2*step] >= 55;
}

// A single source pixel between confirmed backdrop and a strong cloth pixel
// may be a JPEG mixture. Find the mixture in source RGB only; never use alpha.
function nearBackdropTransition(rgb,width,height,center) {
  const pixels=width*height;
  const delta=new Uint8Array(pixels), band=new Uint8Array(pixels);
  for(let p=0;p<pixels;p++)delta[p]=Math.max(...center.map((v,c)=>Math.abs(rgb[4*p+c]-v)));
  for(let p=width+1;p<pixels-width-1;p++){
    if(p%width===0 || p%width===width-1 || delta[p]<18 || delta[p]>38)continue;
    const x = p % width, y = Math.floor(p / width);
    if (x >= 2 && x < width-2 && y >= 2 && y < height-2 &&
        [1,-1,width,-width,width+1,-width-1,width-1,1-width].some(step =>
          delta[p-step] <= 12 && delta[p+step] >= 55 &&
          isLocalBackdropMixture(rgb,p,step,delta))) {
      band[p]=1;
      continue;
    }
    for(const step of [1,-1,width,-width]){
      const fabric=p+step,background=p-step;
      if(delta[background]>12 || delta[fabric]<55)continue;
      const vector=center.map((v,c)=>rgb[4*fabric+c]-v);
      const observed=center.map((v,c)=>rgb[4*p+c]-v);
      const dot=(a,b)=>a.reduce((sum,v,c)=>sum+v*b[c],0);
      const weight=dot(vector,observed)/dot(vector,vector);
      const dominant=center.indexOf(Math.max(...center));
      const weakest=center.indexOf(Math.min(...center));
      const backdropHue=rgb[4*p+dominant]-rgb[4*p+weakest];
      const clothHue=rgb[4*fabric+dominant]-rgb[4*fabric+weakest];
      const ringing=(center[dominant]-center[weakest]>=45) &&
        backdropHue>=40 && backdropHue>=Math.abs(clothHue)+30 &&
        (rgb[4*background+dominant]-rgb[4*background+weakest])>backdropHue+18;
      if((weight>0 && weight<=.27 && observed.every((v,c)=>Math.abs(v-weight*vector[c])<=8)) || ringing){
        band[p]=1;break;
      }
    }
  }
  return band;
}

// Only discount a boundary sample when its source colour is a mixture
// between observed backdrop and an intact, locally consistent cloth sample.
// Never discount stable cloth, internal loss, or grow the PNG alpha.
function isSoftContour(rgb, rgba, p, w, h, center, jpeg) {
  const x = p % w, y = Math.floor(p/w);
  if (x < 3 || y < 3 || x >= w-3 || y >= h-3) return false;
  const delta = k => Math.max(...center.map((c,i) => Math.abs(rgb[4*k+i]-c)));
  for (const step of [1,-1,w,-w,w+1,-w-1,w-1,1-w]) {
    const cloth=p+step, inner=p+2*step;
    if (rgba[4*cloth+3]<200 || rgba[4*inner+3]<200 || delta(cloth)<38) continue;
    if (center.some((_,i)=>Math.abs(rgb[4*cloth+i]-rgb[4*inner+i])>20)) continue;
    for (let depth=1;depth<=2;depth++) {
      const backdrop=p-depth*step;
      if (delta(backdrop)>=9 || delta(backdrop-step)>=9) continue;
      const span=center.map((_,i)=>rgb[4*cloth+i]-rgb[4*backdrop+i]);
      const obs=center.map((_,i)=>rgb[4*p+i]-rgb[4*backdrop+i]);
      const norm=span.reduce((s,v)=>s+v*v,0);
      if (norm < 38*38) continue;
      const t=span.reduce((s,v,i)=>s+v*obs[i],0)/norm;
      if (t<=0 || t>.57 || obs.some((v,i)=>Math.abs(v-t*span[i])>18)) continue;
      if (depth===2) {
        const half=center.map((_,i)=>rgb[4*(p-step)+i]-rgb[4*backdrop+i]);
        const t2=span.reduce((s,v,i)=>s+v*half[i],0)/norm;
        if(t2<-.08||t2>t+.03||half.some((v,i)=>Math.abs(v-t2*span[i])>18)) continue;
      }
      return true;
    }
  }

  // JPEG chroma is stored more coarsely than brightness. Accept a short
  // chroma halo only on a measured brightness edge, with intact opaque cloth
  // and a stable, unmasked backdrop along the same line.
  if (!jpeg || x < 4 || y < 4 || x >= w-4 || y >= h-4 || delta(p)>55) return false;
  const light=k=>.299*rgb[4*k]+.587*rgb[4*k+1]+.114*rgb[4*k+2];
  const base=.299*center[0]+.587*center[1]+.114*center[2];
  if(Math.abs(light(p)-base)>15)return false;
  for(const step of [1,-1,w,-w,w+1,-w-1,w-1,1-w]){
    const f=p+step, f2=f+step, f3=f2+step;
    if(rgba[4*f+3]<200||rgba[4*f2+3]<200||rgba[4*f3+3]<200) continue;
    const inside=light(f2), jump=inside-base;
    if(Math.abs(jump)<35||Math.abs(inside-light(f3))>24||
       (light(f)-base)/jump<.32||(light(p)-base)/jump>.32)continue;
    for(let d=1;d<=3;d++) {
      const b=p-d*step;
      if(Math.abs(light(b)-base)>12||delta(b)>=9||delta(b-step)>=9||
          rgba[4*b+3]>12||rgba[4*(b-step)+3]>12)continue;
      if(Array.from({length:d-1},(_,i)=>p-(i+1)*step)
        .every(k=>Math.abs(light(k)-base)<=15&&rgba[4*k+3]<128))return true;
    }
  }
  return false;
}

async function compare(candidate, png, metrics, measuredBackdrop = false) {
  const sourceOnly = measuredBackdrop && png === null;
  const sharp = require("sharp");
  const jpeg = candidate[0] === 0xff && candidate[1] === 0xd8 && candidate[2] === 0xff;
  if ((!jpeg && !staticPng(candidate)) || (!sourceOnly && !staticPng(png))) return "INVALID_IMAGE";
  const source = sharp(candidate, OPTIONS);
  const output = sourceOnly ? null : sharp(png, OPTIONS);
  const reference = await source.metadata();
  const result = await output?.metadata();
  const {width, height} = reference;
  if (!["jpeg", "png"].includes(reference.format) ||
      (reference.orientation && reference.orientation !== 1) ||
      (!sourceOnly && (result.format !== "png" || !result.hasAlpha || result.channels !== 4 ||
      result.depth !== "uchar" || (result.orientation && result.orientation !== 1) ||
      result.width !== width || result.height !== height)) ||
      Math.min(width, height) < 32 || width * height > MAX_PIXELS) {
    return "UNALIGNED_OR_INVALID_IMAGE";
  }
  const rgb = await source.toColourspace("srgb").ensureAlpha().raw().toBuffer();
  const rgba = output ? await output.toColourspace("srgb").raw().toBuffer() : rgb;
  const pixels = width * height;
  if (rgb.length !== 4 * pixels || rgba.length !== 4 * pixels) return "INVALID_IMAGE";

  const border = [[], [], []];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (y && y !== height - 1 && x && x !== width - 1) continue;
      const i = 4 * (y * width + x);
      for (let channel = 0; channel < 3; channel++) border[channel].push(rgb[i + channel]);
    }
  }
  const neutral = border.map(values => {
    values.sort((a, b) => a - b);
    return (values[(values.length - 1) >> 1] + values[values.length >> 1]) / 2;
  });
  const chroma = Math.max(...neutral) - Math.min(...neutral);
  const borderMaxDeviation = border.map((values, i) =>
    Math.max(neutral[i] - values[0], values.at(-1) - neutral[i]));
  if (measuredBackdrop) {
    const borderP99 = border.map((values, i) => values.map(v => Math.abs(v-neutral[i]))
      .sort((a,b) => a-b)[Math.floor((values.length-1)*.99)]);
    Object.assign(metrics, {backgroundRgb:neutral, chroma, borderMaxDeviation, borderP99});
    // Chroma measures the backdrop alone, not separation from the garment.
    metrics.spatialBorder=measuredBorder(rgb,width,height,neutral,jpeg);
    if (!metrics.spatialBorder.uniform) return "BACKDROP_NOT_UNIFORM";
  } else if (chroma > 14 || borderMaxDeviation.some(d => d > 6)) {
    return "UNCERTAIN_REFERENCE";
  }

  const transition=measuredBackdrop?nearBackdropTransition(rgb,width,height,neutral):null;
  let transitionPixels=0;
  const strong = new Uint8Array(pixels);
  const retainedBackground = new Uint8Array(pixels);
  const neutralMask = new Uint8Array(pixels);
  const regions = new Uint32Array(64);
  const missingRegions = new Uint32Array(64);
  const regionAt = (position, size) => {
    // Match numpy.array_split: any extra pixels belong to the earliest regions.
    const base = Math.floor(size / 8);
    const extra = size % 8;
    const boundary = (base + 1) * extra;
    return position < boundary ? Math.floor(position / (base + 1)) :
      extra + Math.floor((position - boundary) / base);
  };
  let foreground = 0, uncertain = 0, missing = 0, background = 0, changed = 0, transparent = 0;
  let first = -1, minX = width, minY = height, maxX = 0, maxY = 0;
  let opaqueBorder = false;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const i = 4 * p;
      if (rgb[i + 3] !== 255) return "UNCERTAIN_REFERENCE";
      const alpha = rgba[i + 3];
      const distance = Math.max(Math.abs(rgb[i] - neutral[0]), Math.abs(rgb[i + 1] - neutral[1]),
        Math.abs(rgb[i + 2] - neutral[2]));
      if (distance < 9) neutralMask[p] = 1;
      if (alpha <= 12) transparent++;
      if (alpha >= 26) {
        if (distance < 9) {
          background++;
          retainedBackground[p] = 1;
        }
        if (!x || x === width - 1 || !y || y === height - 1) opaqueBorder = true;
      }
      if (distance < 18) {
        if (distance >= 9) uncertain++;
        continue;
      }
      if(transition?.[p]){transitionPixels++;continue;}
      if (first === -1) first = p;
      strong[p] = 1;
      foreground++;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);

      if (Math.max(Math.abs(rgb[i] - rgba[i]), Math.abs(rgb[i + 1] - rgba[i + 1]),
        Math.abs(rgb[i + 2] - rgba[i + 2])) > 16) changed++;
    }
  }
  if (measuredBackdrop) Object.assign(metrics, {pixels, foreground, uncertain,transitionPixels,
    bbox:[minX,minY,maxX,maxY]});
  if (foreground < .12 * pixels || foreground > .85 * pixels || uncertain > .10 * foreground ||
      maxX - minX < .35 * width || maxY - minY < .35 * height)
    return measuredBackdrop ? "BACKDROP_REFERENCE_AMBIGUOUS" : "UNCERTAIN_REFERENCE";

  let softenedEdge = 0;
  let isolatedReferenceSpecks = 0, contourMixtures = 0, measuredContour = 0, distinctContour = 0;
  for (let p = 0; p < pixels; p++) {
    if (!strong[p]) continue;
    const x = p % width;
    const y = Math.floor(p / width);
    const region = 8 * regionAt(y, height) + regionAt(x, width);
    regions[region]++;
    if (measuredBackdrop && x > 1 && x < width-2 && y > 1 && y < height-2) {
      // Measure separable edges on the reference alone, not from GrabCut.
      const neighbors=[-1,1,-width,width,-width-1,-width+1,width-1,width+1];
      if (neighbors.some(step=>neutralMask[p+step]||neutralMask[p+2*step])) {
        measuredContour++;
        const dist=k=>Math.max(...neutral.map((v,c)=>Math.abs(rgb[4*k+c]-v)));
        if(dist(p)>=32 || neighbors.some(step=>strong[p+step]&&dist(p+step)>=32))distinctContour++;
      }
    }
    const alpha = rgba[4 * p + 3];
    if (alpha >= 200) continue;
    // A one-pixel soft contour still needs an intact opaque garment neighbour.
    const neighbours = [p - 1, p + 1, p - width, p + width];
    if (alpha >= 128 && neighbours.some(pixel => !strong[pixel]) &&
        neighbours.some(pixel => strong[pixel] && rgba[4 * pixel + 3] >= 200)) {
      softenedEdge++;
      continue;
    }
    missing++;
    // An isolated contour omission is weak regional evidence
    // of missing cloth if it touches known backdrop and adjacent fabric is
    // intact. Keep counting it toward whole-garment loss. Adjacent reference
    // omissions (including diagonal cuts) never get this treatment.
    if (measuredBackdrop && x > 0 && x < width - 1 && y > 0 && y < height - 1) {
      if (isSoftContour(rgb,rgba,p,width,height,neutral,jpeg)) { contourMixtures++; continue; }
      const around = [p-width-1, p-width, p-width+1, p-1, p+1, p+width-1, p+width, p+width+1];
      if (around.every(pixel => !strong[pixel] || rgba[4*pixel+3] >= 200) &&
          around.some(pixel => neutralMask[pixel]) &&
          around.some(pixel => strong[pixel] && rgba[4*pixel+3] >= 200)) {
        isolatedReferenceSpecks++;
        continue;
      }
    }
    missingRegions[region]++;
  }
  const backgroundPatch = largestBackgroundPatch(retainedBackground, width, height);
  const backgroundPatchLimit = Math.max(16, Math.ceil(.0002 * pixels));
  const enclosedBackgroundPatch = background ? largestEnclosedBackgroundPatch(neutralMask, rgba, width, height) : 0;
  const badBackground = background > .004 * pixels || opaqueBorder ||
    Math.max(backgroundPatch, enclosedBackgroundPatch) >= backgroundPatchLimit;
  const badRegion = regions.some((count, index) => count >= 16 && missingRegions[index] > .06 * count);
  if (measuredBackdrop && !sourceOnly) {
    metrics.failedRegions = Array.from(regions, (count,index) => ({
      row:Math.floor(index/8), column:index%8, count, missing:missingRegions[index],
    })).filter(r => r.count>=16 && r.missing>.06*r.count);
  }
  if (metrics) Object.assign(metrics, {foreground, missing, softenedEdge, background, backgroundPatch,
    backgroundPatchLimit, enclosedBackgroundPatch, badRegion, badBackground, ...(measuredBackdrop && {isolatedReferenceSpecks,contourMixtures,measuredContour,distinctContour})});

  const pending = new Int32Array(foreground);
  strong[first] = 0;
  pending[0] = first;
  let connected = 1;
  function visit(pixel) {
    if (!strong[pixel]) return;
    strong[pixel] = 0;
    pending[connected++] = pixel;
  }
  for (let cursor = 0; cursor < connected; cursor++) {
    const pixel = pending[cursor];
    const column = pixel % width;
    if (column) visit(pixel - 1);
    if (column !== width - 1) visit(pixel + 1);
    if (pixel >= width) visit(pixel - width);
    if (pixel < pixels - width) visit(pixel + width);
  }
  if (measuredBackdrop) Object.assign(metrics,{connected,changed,transparent});
  if (connected < .98 * foreground) return measuredBackdrop ? "BACKDROP_REFERENCE_FRAGMENTED" : "UNCERTAIN_REFERENCE";
  if (measuredBackdrop && (measuredContour < .25*(maxX-minX+maxY-minY) ||
      distinctContour < .80*measuredContour)) return "BACKDROP_CONTRAST_INSUFFICIENT";
  if (sourceOnly) {
    // Source-only analysis makes no assertion about an output mask.
    for (const key of ["missing","softenedEdge","background","backgroundPatch",
      "backgroundPatchLimit","enclosedBackgroundPatch","badRegion","badBackground","changed","transparent","isolatedReferenceSpecks"]) delete metrics[key];
    return "PASS";
  }
  if (missing > .015 * foreground) return "GARMENT_PIXELS_MISSING";
  if (badRegion) return "GARMENT_REGION_MISSING";
  if (badBackground) return "BACKGROUND_RETAINED";
  if (changed > .01 * foreground || transparent < .10 * pixels) return "PIXELS_OR_ALPHA_INVALID";
  return "PASS";
}

async function validateGuidedCatalogCutout(candidate,png) {
  const metrics = {};
  if (![candidate,png].every(bytes => Buffer.isBuffer(bytes) && bytes.length && bytes.length<=MAX_BYTES))
    return {verdict:"INVALID_IMAGE",metrics};
  try {
    return {verdict:await compare(candidate,png,metrics,true),metrics};
  } catch {
    return {verdict:"INVALID_IMAGE",metrics};
  }
}

module.exports = {validateGuidedCatalogCutout};
