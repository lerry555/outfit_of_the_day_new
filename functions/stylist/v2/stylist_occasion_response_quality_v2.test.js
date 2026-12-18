"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {deterministicLanguageFallbackV2} = require("./openai_stylist_language_v2");

test("formal interview fallback names the useful shirt and the actual footwear gap, in tykanie", () => {
  const selection = {selectedItemIds: ["shirt", "shoe"], compromises: [
    "Biele tenisky sú príliš neformálne, preto ich nenoste, ak viete zabezpečiť spoločenské topánky.",
  ]};
  const context = {selection: {action: "generate_outfit", context: {activity: {id: "work_event"}}},
    candidateItems: [{id: "shirt", name: "Biela košeľa", canonicalType: "dress_shirt", bodySlots: ["upper_body"]},
      {id: "shoe", name: "Tenisky", canonicalType: "sneakers", bodySlots: ["feet"]}]};
  const text = deterministicLanguageFallbackV2(context, selection);
  assert.match(text, /Košeľa.*tenisky príliš ležérne.*nevidím vhodnejšiu spoločenskú obuv/u);
  assert.doesNotMatch(text, /nenoste|viete|odporučil túto kombináciu/u);
});
