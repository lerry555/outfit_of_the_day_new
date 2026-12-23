"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {naturalizePracticalLanguageV2: naturalize} = require("./stylist_practical_language_v2");
test("plain snow wording preserves uncertainty", () => {
  assert.equal(naturalize("Kvôli modelovanej miestnej snehovej pokrývke zvoľ uzavreté topánky."),
    "Kvôli možnej snehovej pokrývke zvoľ uzavreté topánky.");
  assert.equal(naturalize("Miestami môže ešte ležať sneh."), "Miestami môže ešte ležať sneh.");
});
test("ordinary rain: unknown jacket protection becomes actionable, conditional advice", () => {
  const c = {activity:{id:"city_walk"},weather:{snapshot:{willRain:true}}};
  assert.equal(naturalize("Bunda ladí s rifľami. Nepremokavosť tvojej bundy nie je doložená.", c),
    "Bunda ladí s rifľami. Ak tvoja bunda nie je nepremokavá, zober si dáždnik.");
  assert.equal(naturalize("Bunda ladí s rifľami. Nepremokavosť tvojej bundy nie je doložená. Zober si dáždnik.", c),
    "Bunda ladí s rifľami. Zober si dáždnik.");
});
test("do not weaken hiking risk, strong wind, confirmed lack of protection or shoe warnings", () => {
  const msg = "Nepremokavosť tvojej bundy nie je doložená.";
  assert.equal(naturalize(msg, {activity:{id:"hiking"},weather:{snapshot:{willRain:true}}}), msg);
  assert.equal(naturalize(msg, {weather:{snapshot:{willRain:true,isWindy:true}}}), msg);
  const c = {weather:{snapshot:{willRain:true}}};
  for (const t of ["Bunda nie je nepremokavá.", "Nepremokavosť topánok nie je doložená."]) assert.equal(naturalize(t,c),t);
});
