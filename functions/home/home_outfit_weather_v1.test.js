"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {weatherProfile, outfitProblems} = require("./home_outfit_weather_v1");

const piece = (type, slot, layer, warmthEstimate, attributes = {}) =>
  ({type, slots: [slot], layer, warmthEstimate, attributes});
const tee = piece("t_shirt", "upper_body", "base", 3);
const jeans = piece("jeans", "lower_body", "outer", 5);
const chinos = piece("chinos", "lower_body", "outer", 4);
const shorts = piece("denim_shorts", "lower_body", "outer", 2);
const trainers = piece("sneakers", "feet", "not_applicable", 4);
const mesh = piece("running_shoes", "feet", "not_applicable", 3, {mesh: true});
const boots = piece("winter_boots", "feet", "not_applicable", 9);
const hoodie = piece("hoodie", "upper_body", "mid", 6);
const zip = piece("zip_hoodie", "upper_body", "outer", 5);
const chelsea = {...piece("track_jacket", "upper_body", "outer", 4, {material_feel: "sport knit"}),
  functions: ["weather_protection"]};
const quilted = {...piece("bomber_jacket", "upper_body", "outer", 5, {material_feel: "glossy nylon"}),
  functions: ["weather_protection"]};
const hiTec = piece("winter_jacket", "upper_body", "outer", 8);
const shell = piece("rain_shell", "upper_body", "shell", 4);

const day = (temps, options = {}) => ({tempC: temps[0], hours: temps.map((feelsLikeC, i) =>
  ({hour: 7 + i, feelsLikeC, ...(options.samples?.[i] || {})})), ...options});
const cases = [
  ["hot dry July", day([18, 22, 28, 31, 32, 29, 26]), [tee, shorts, mesh]],
  ["April temperature swing", day([6, 8, 15, 20, 23, 21, 15]), [tee, jeans, trainers, hoodie]],
  ["May daytime shower", day([12, 15, 18, 21, 19, 17, 14], {wet: true}), [tee, jeans, trainers, zip]],
  ["windy October", day([9, 13, 16, 18, 17, 13, 11], {windy: true}), [tee, chinos, trainers, quilted]],
  ["snowy January", day([-11, -8, -5, -2, -3, -6, -7], {windy: true,
    samples: [{weatherCode: 73}]}), [tee, jeans, boots, hoodie, hiTec]],
  ["mild December", day([9, 11, 14, 17, 16, 14, 12]), [tee, jeans, trainers, hoodie]],
  ["rainy windy August", day([9, 11, 12, 14, 13, 11, 10], {wet: true, windy: true}),
    [tee, jeans, trainers, hoodie]],
];
for (const [label, forecast, outfit] of cases) {
  test("accepts reference " + label, () => assert.deepEqual(outfitProblems(forecast, outfit), []));
}

test("actual Chelsea track jacket is not adequate at zero despite its generic protection tag", () => {
  const freeze = day([-4, -2, 0, 0, 1, 0], {wet: true});
  assert.match(outfitProblems(freeze, [tee, jeans, boots, hoodie, chelsea]).join(), /thin sports track jacket/);
  assert.deepEqual(outfitProblems(freeze, [tee, jeans, boots, hoodie, hiTec]), []);
  assert.deepEqual(outfitProblems(freeze, [tee, jeans, boots, hoodie, shell]), []);
  assert.match(outfitProblems(day([0]), [tee, jeans, boots, hoodie, chelsea]).join(), /thin sports/);
});

test("jacket on tee is valid, two sweat layers or an incomplete outfit are not", () => {
  assert.deepEqual(outfitProblems(day([12]), [tee, jeans, trainers, quilted]), []);
  assert.match(outfitProblems(day([12]), [tee, jeans, trainers, hoodie, zip]).join(), /at most one/);
  assert.match(outfitProblems(day([12]), [tee, trainers, hoodie]).join(), /base top plus bottoms/);
  const dress = piece("dress", "full_body", "base", 3);
  assert.deepEqual(outfitProblems(day([19]), [dress, trainers]), []);
});

test("a cold hour does not justify winter gear across a mild day", () => {
  const changing = day([1, 8, 16, 20, 21, 18, 15], {wet: true});
  assert.equal(weatherProfile(changing).lowest, 1);
  assert.equal(weatherProfile(changing).typical, 16);
  assert.match(outfitProblems(changing, [tee, jeans, boots, hiTec]).join(), /mild/);
  assert.deepEqual(outfitProblems(changing, [tee, jeans, trainers, hoodie]), []);
});

test("generic water labels do not give a thin wet-weather layer verified performance", () => {
  const generic = {...chelsea, attributes: {weather_resistance: true}};
  const distinct = {...chelsea, attributes: {waterResistance: "water resistant"}};
  const cool = day([6, 6, 7], {wet: true});
  assert.match(outfitProblems(cool, [tee, jeans, trainers, hoodie, generic]).join(), /adequate/);
  assert.deepEqual(outfitProblems(cool, [tee, jeans, trainers, hoodie, distinct]), []);
});
