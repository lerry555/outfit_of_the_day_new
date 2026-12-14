"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createStylistClarificationLanguageV2} = require("./stylist_clarification_language_v2");

const facts = {
  latestMessage: "Pardon, myslel som Alpy",
  previousQuestion: "Rakúsko, rozumiem. Kde sa túra začína?",
  place: "Alpy", missingField: "destination", date: "2026-12-21",
  fallback: "Jasné, Alpy. Ktorý vrchol alebo trasu máš na mysli?",
};

test("clarification copy acknowledges a correction in a single bounded Luna call", async () => {
  const render = createStylistClarificationLanguageV2({executeStructured: async (input, options) => {
    assert.equal(input.model, "gpt-5.6-luna");
    assert.equal(input.reasoningEffort, "low");
    assert.equal(options.maxProviderAttempts, 1);
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(input.messages[1].content), facts);
    return {reply: "Jasné, tak sme v Alpách. Ktorý vrchol máš v pláne?"};
  }});
  assert.equal(await render(facts), "Jasné, tak sme v Alpách. Ktorý vrchol máš v pláne?");
});

for (const badReply of [
  facts.previousQuestion,
  "Ktorý vrchol máš v pláne?",
  "Jasné, Alpy. Kedy začínaš?",
  "Jasné, Alpy. Kde? V ktorý deň?",
]) test(`clarification copy rejects wrong or repetitive wording: ${badReply}`, async () => {
  const render = createStylistClarificationLanguageV2({
    executeStructured: async () => ({reply: badReply}),
  });
  assert.equal(await render(facts), null);
});

test("provider failure keeps the known-good question instead of blocking the chat", async () => {
  const render = createStylistClarificationLanguageV2({
    executeStructured: async () => { throw new Error("provider unavailable"); },
  });
  assert.equal(await render(facts), null);
});

test("the local start time is not a request for departure, even in natural phrasing", async () => {
  const atPeak = {...facts, place: "Grossglockner", missingField: "timeWindow"};
  const render = (reply) => createStylistClarificationLanguageV2({
    executeStructured: async () => ({reply}),
  })(atPeak);
  assert.equal(await render("Ideš na Grossglockner. Kedy chceš vyraziť?"), null);
  const start = "Ideš na Grossglockner. Kedy približne začneš túru?";
  assert.equal(await render(start), start);
});
