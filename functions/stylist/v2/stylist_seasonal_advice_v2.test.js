"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {explicitOutfitSeasonV2, seasonalOutfitAdviceV2} = require("./stylist_seasonal_advice_v2");

const first = "daj mi k týmto teniskam outfit na leto, len tak do mesta na prechádzku";
const advice = (latestUserInput, overrides = {}) => seasonalOutfitAdviceV2({
  request: {latestUserInput, referencedWardrobeItemIds: ["tenisky"]}, ...overrides,
});

test("generic outfit requests recognize all four seasons without making them forecast dates", () => {
  for (const [input, season] of [
    [first, "summer"],
    ["Čo si mám dať na jar?", "spring"],
    ["Navrhni jesenný outfit do mesta.", "autumn"],
    ["Čo na seba v zime?", "winter"],
    ["Give me a summer outfit", "summer"],
  ]) {
    const result = advice(input);
    assert.equal(result?.season, season, input);
    assert.equal(result.summary, input);
    assert.match(result.constraint, /nie o konkrétnu predpoveď/u);
  }
});

test("existing city walk questions exit the loop and preserve the original seasonal brief", () => {
  const pending = {actionId: "outing_local", field: "timeWindow", resumeAction: "generate_outfit"};
  const outfitBrief = {summary: first};
  for (const reply of ["veď hovorím že v lete a áno martin", "v lete", "áno Martin"]) {
    const result = advice(reply, {pending, outfitBrief});
    assert.equal(result?.season, "summer", reply);
    assert.ok(result.summary.includes(first));
    assert.ok(result.summary.includes(reply));
  }
  assert.equal(advice("v lete", {pending})?.season, "summer");
  assert.equal(advice("v lete"), null, "season alone is not a new unrelated outfit request");
});

test("dated outings, weather requests, scheduled events and sensitive terrain stay on their ordinary routes", () => {
  for (const input of [
    "Daj mi letný outfit na prechádzku dnes o 18:00.",
    "Chcem outfit na leto na prechádzku v piatok.",
    "Daj mi outfit na leto na prechádzku v Martine o 18:00.",
    "Daj mi letný outfit a pozri predpoveď pre Martin.",
    "Čo na seba v lete na túru?",
    "Daj mi outfit na letný festival.",
    "Chcem letný outfit na koncert.",
    "Daj mi outfit na leto do divadla.",
    "Čo na seba v lete na dovolenku?",
  ]) assert.equal(advice(input), null, input);
  assert.equal(advice(first, {parsedDate: {dateKey: "2026-07-14"}}), null);
  assert.equal(advice(first, {providedClock: {key: "evening"}}), null);
  assert.equal(advice("v lete", {
    pending: {actionId: "outing_event", field: "date", resumeAction: "generate_outfit"},
    outfitBrief: {summary: "Idem na koncert."},
  }), null);
  assert.equal(advice("dnes o 18:00", {
    pending: {actionId: "outing_local", field: "timeWindow", resumeAction: "generate_outfit"},
    outfitBrief: {summary: first},
  }), null);
  assert.equal(explicitOutfitSeasonV2("Nie na leto."), null);
  assert.equal(explicitOutfitSeasonV2("Na leto alebo v zime."), null);
});
