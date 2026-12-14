"use strict";

const sweatLayers = new Set(["hoodie", "zip_hoodie", "sweatshirt", "crewneck_sweatshirt"]);
const winterOuter = /^(winter_jacket|winter_coat|parka|ski_jacket|down_jacket|down_coat)$/;
const winterShoe = /winter|snow_boot/;
const actualShelter = /^(rain_jacket|rain_shell|raincoat|hardshell)$/;
const windShell = /^(windbreaker|softshell)$/;
const isUpper = (p) => p.slots.includes("upper_body") && !p.slots.includes("full_body");
const isOuter = (p) => isUpper(p) && ["outer", "shell"].includes(p.layer);
const layers = (p) => isUpper(p) && ["mid", "outer", "shell", "skin_base"].includes(p.layer);
const numeric = (v) => typeof v === "number" && Number.isFinite(v);
const resistance = (piece, keys, values, allowBoolean = true) => Object.entries(piece.attributes || {}).some(
  ([key, value]) => keys.includes(key.toLowerCase().replaceAll("_", "")) &&
    (allowBoolean && value === true || values.includes(String(value).trim().toLowerCase().replace(/[ -]/g, "_"))),
);

function weatherProfile(day) {
  const values = day.hours.map((hour) => hour.feelsLikeC ?? hour.tempC).filter(numeric).sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const typical = values.length ?
    (values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2) : day.tempC;
  const lowest = values[0] ?? day.tempC;
  const snow = day.hours.some((h) => (h.snowCm ?? 0) > 0 ||
    [71, 73, 75, 77, 85, 86].includes(h.weatherCode));
  return {typical, lowest, snow, wet: day.wet || snow || day.hours.some((h) =>
    (h.rainMm ?? 0) >= 0.3 || (h.precipitationMm ?? 0) >= 0.3 ||
    ((h.precipitationPercent ?? 0) >= 65 && (h.weatherCode ?? 0) >= 51)),
  windy: day.windy || day.hours.some((h) => (h.windKmh ?? 0) >= 25 || (h.gustKmh ?? 0) >= 40)};
}

function protection(p, {wet, windy, snow}) {
  if (!isOuter(p)) return false;
  const rain = actualShelter.test(p.type) ||
    resistance(p, ["waterproof", "waterresistance"], ["waterproof", "water_resistant"]) ||
    resistance(p, ["weatherresistance"], ["waterproof", "water_resistant"], false);
  const winter = winterOuter.test(p.type) && (p.warmthEstimate ?? 0) >= 7;
  const wind = rain || windShell.test(p.type) || winter ||
    resistance(p, ["windproof"], ["windproof", "wind_resistant"]) ||
    resistance(p, ["weatherresistance"], ["windproof", "wind_resistant"], false);
  return (!wet || rain || (snow && winter)) && (!windy || wind);
}

function outfitProblems(day, selected) {
  const reasons = [];
  const {typical, lowest, snow, wet, windy} = weatherProfile(day);
  const feet = selected.filter((p) => p.slots.includes("feet"));
  const bottoms = selected.filter((p) => p.slots.includes("lower_body") && !p.slots.includes("full_body") && p.layer !== "skin_base");
  const onePieces = selected.filter((p) => p.slots.includes("full_body"));
  const tops = selected.filter((p) => isUpper(p) && !layers(p));
  if (feet.length !== 1 || !(onePieces.length === 1 && !bottoms.length && !tops.length ||
      !onePieces.length && bottoms.length === 1 && tops.length === 1)) {
    reasons.push("Choose one pair of shoes and either a base top plus bottoms or one full-body garment.");
  }
  if (selected.filter((p) => isUpper(p) && sweatLayers.has(p.type)).length > 1) {
    reasons.push("Keep at most one sweatshirt or hoodie, regardless of its stored layer. Replace or remove the other.");
  }
  if (numeric(typical) && typical >= 8 && !snow && selected.some((p) =>
    isOuter(p) && (winterOuter.test(p.type) || (p.warmthEstimate ?? 0) >= 8) ||
    feet.includes(p) && winterShoe.test(p.type) && (p.warmthEstimate ?? 7) >= 7)) {
    reasons.push("Most of the day is mild. Replace heavy winter gear with lighter removable layers or shoes; rain alone is not winter.");
  }
  if (numeric(typical) && typical <= 7 && (wet || windy || typical <= 3)) {
    const outer = selected.filter(isOuter);
    const functionalOuter = outer.some((p) =>
      (wet || windy ? protection(p, {wet, windy, snow}) :
        !sweatLayers.has(p.type) && p.type !== "track_jacket") ||
      winterOuter.test(p.type) && (p.warmthEstimate ?? 0) >= 7 && (snow || typical <= 3));
    const totalWarmth = selected.filter(layers).reduce((sum, p) => sum + (p.warmthEstimate ?? 0), 0);
    if (!functionalOuter || totalWarmth < (typical <= 3 ? 8 : 6)) {
      reasons.push("Cold conditions need an adequate combined warmth and outer layer. A thin sports track jacket is not that layer.");
    }
  }
  if (numeric(typical) && typical <= 8 && bottoms.some((p) => p.type.includes("shorts"))) {
    reasons.push("Replace shorts with an appropriate long bottom.");
  }
  if (numeric(lowest) && (lowest <= 3 || wet && lowest <= 8 || windy && lowest <= 7) &&
    feet.some((p) => /mesh|ventilat|sieťkov/i.test([p.type, p.materialAppearance, ...Object.entries(p.attributes || {})
      .filter(([, value]) => value !== false && value !== null).flat()].join(" ")) ||
      /running|athletic|training/.test(p.type) && (p.warmthEstimate ?? 10) <= 4 ||
      /sandal|flip_flop|slides/.test(p.type))) {
    reasons.push("Replace mesh or open shoes with closed, substantial footwear.");
  }
  return reasons;
}

module.exports = {weatherProfile, outfitProblems};
