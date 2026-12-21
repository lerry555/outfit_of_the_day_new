"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {createOpenAiOneBrainModelPortV2, isDirectPersonalOutfitRequestV2} =
  require("./openai_one_brain_model_port_v2");

function input(message, extra = {}) {
  return {stage: "tools", request: {latestUserInput: message}, session: {}, ...extra};
}

test("recognizes first-person what-to-wear requests across occasions, but not styling theory, edits or pending replies", () => {
  for (const text of [
    "Co si mam dnes vecer obliect do divadla?",
    "Co si mam obliect na zajtrajsi pohovor?",
    "Co si mozem obliect v sobotu?",
    "Co si mam dat na seba do prace?",
  ]) assert.equal(isDirectPersonalOutfitRequestV2(input(text)), true, text);
  for (const text of [
    "Co sa vseobecne nosi do divadla?",
    "Co si mam obliect dnes? Len mi povedz vhodne farby.",
    "Co si mam obliect k tymto rifliam dnes?",
    "Co si mam obliect dnes? Nevyber nic.",
    "Co si mam obliect?",
    "Vymen iba nohavice do divadla dnes.",
  ]) assert.equal(isDirectPersonalOutfitRequestV2(input(text)), false, text);
  assert.equal(isDirectPersonalOutfitRequestV2(input("Co si mam dnes obliect?",
    {session: {conversationMemory: {pendingQuestion: {field: "destination"}}}})), false);
});

test("planner cannot choose generic chat for a personal outfit; owned candidates and usual selection are still required", async () => {
  let call;
  const port = createOpenAiOneBrainModelPortV2({executeStructured: async (req) => {
    call = req;
    return {kind: "tool_request", action: "none", locationQuery: "Martin", locationTargetField: "eventLocation",
      wardrobeScope: "none", selectionAction: "none", selectionHandoffIntent: "non_mutating",
      selectionConstraints: ["closed footwear"]};
  }});
  const result = await port.brainTurn(input("Co si mam dnes vecer obliect do divadla?"));
  assert.deepEqual(call.schema.properties.action.enum, ["none", "clarify", "stop"]);
  assert.equal(JSON.parse(call.messages[1].content).intentHint, "personal_outfit_from_wardrobe");
  assert.equal(result.selectionAction, "generate_outfit");
  assert.equal(result.selectionHandoffIntent, "generate_outfit");
  assert.deepEqual(result.selectionConstraints, ["closed footwear"]);
  assert.deepEqual(result.requests.map(({tool}) => tool), ["location", "wardrobe"]);
  assert.equal(result.requests[1].scope, "full_relevant");
});

test("genuine clarification resumes the outfit, stop stays stop and general advice remains available", async () => {
  for (const action of ["clarify", "stop", "chat"]) {
    let schema;
    const port = createOpenAiOneBrainModelPortV2({executeStructured: async (req) => {
      schema = req.schema;
      return {kind: "final", action, assistantText: "V ktorom meste?",
        clarificationField: "eventLocation", clarificationQuestion: "V ktorom meste?"};
    }});
    const result = await port.brainTurn(input(action === "chat" ? "Co sa vseobecne nosi do divadla?" :
      "Co si mam dnes vecer obliect do divadla?"));
    assert.equal(result.kind, "final");
    assert.equal(result.result.action, action);
    if (action === "clarify") assert.equal(result.result.clarification.resumeAction, "generate_outfit");
    if (action === "chat") assert.ok(schema.properties.action.enum.includes("chat"));
  }
});
