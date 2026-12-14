"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {MODEL, createHomeAiComposer, sanitizePlanRequest, describeItem,
  validateProviderPlan, approvedCatalogObject, visualItems} = require("./home_ai_composer_v1");

const now = Date.parse("2026-12-08T12:00:00Z");
const hash = "a".repeat(64);
const posted = {requestId: "home_fixture", visual: true, itemIds: ["tee", "other", "boots", "not_owned"],
  days: [{date: "2026-12-08", tempC: 3, gustKmh: 45, wet: true, cold: true,
    hours: [{hour: 7, tempC: 3, feelsLikeC: -2, gustKmh: 45, windKmh: 26,
      precipitationMm: 0.6, rainMm: 0.6, discardedGps: 49}]},
  {date: "2026-12-09", tempC: 4, hours: []}]};

function garment(id, overrides = {}) {
  const storagePath = `wardrobe/owner/${id}.jpg`;
  return {canonicalType: "t_shirt", canonicalFamily: "top", bodySlots: ["upper_body"],
    layerPosition: "base", warmth: 3, name: "untrusted name never forwarded", stylePrivate: "private",
    colorProfile: {primary: {family: "blue", hex: "#173055"}, accents: [{family: "white"}]},
    patterns: ["striped"], fit: "regular", material_feel: "cotton-like", storagePath,
    catalogPhoto: {state: "APPROVED", displayEligible: true,
      sourceOwnerId: "owner", sourceStoragePath: storagePath, sourceSha256: hash,
      candidateStoragePath: `wardrobe_ai_candidates/owner/${id}/v1.png`,
      candidateSha256: hash, candidateGeneration: "123", cutoutVersion: "contrast-v2",
      catalogInputSha256: hash,
      validation: {practicalRecognizabilityVerdict: "ACCEPT", catalogQualityVerdict: "PASS", overallVerdict: "PASS"}},
    ...overrides};
}

test("precise weather reaches one date without GPS or invalid hours", () => {
  const neat = sanitizePlanRequest({...posted, userLocation: {lat: 49, lon: 18},
    days: [...posted.days, {date: "2026-12-30"}]}, now);
  assert.equal(neat.days.length, 2);
  assert.deepEqual(neat.days[0].hours[0], {hour: 7, tempC: 3, feelsLikeC: -2,
    windKmh: 26, gustKmh: 45, precipitationMm: 0.6, rainMm: 0.6});
  assert.equal(neat.userLocation, undefined);
});

test("photo must be a verified cutout in authenticated user's exact item tree", () => {
  const good = garment("tee");
  assert.deepEqual(approvedCatalogObject(good, "owner", "tee"), {
    path: "wardrobe_ai_candidates/owner/tee/v1.png", generation: "123",
  });
  assert.equal(approvedCatalogObject(good, "someone_else", "tee"), null);
  const c = {...good.catalogPhoto};
  c.candidateStoragePath = "wardrobe_ai_candidates/owner/tee/../other/v1.png";
  assert.equal(approvedCatalogObject({...good, catalogPhoto: c}, "owner", "tee"), null);
  c.candidateStoragePath = "wardrobe_ai_candidates/owner/tee/v1.jpg";
  assert.equal(approvedCatalogObject({...good, catalogPhoto: c}, "owner", "tee"), null);
  assert.equal(approvedCatalogObject({storagePath: good.storagePath, imageUrl: "https://example.com"}, "owner", "tee"), null);
});

test("reuses confirmed palette and recognized metadata, no storage link or name", () => {
  const piece = describeItem(garment("tee", {seasons: ["summer"]}), "tee");
  assert.deepEqual(piece.primary.family, "blue");
  assert.equal(piece.primary.hex, "#173055");
  assert.deepEqual(piece.accents.map((c) => c.family), ["white"]);
  assert.deepEqual(piece.pattern, ["striped"]);
  assert.equal(piece.fit, "regular");
  assert.equal(piece.materialAppearance, "cotton-like");
  assert.equal(piece.season, undefined);
  assert.equal(piece.seasons, undefined);
  assert.equal(piece.storagePath, undefined);
  assert.equal(piece.name, undefined);
});

test("known IDs, no repeated tee across dates, no invented outfit", () => {
  const clean = sanitizePlanRequest(posted, now);
  const known = new Set(["tee", "boots", "other"]);
  const tees = new Set(["tee"]);
  const ok = (i, chosen) => ({date: clean.days[i].date, status: "ok", itemIds: chosen});
  assert.equal(validateProviderPlan({outfits: [ok(0, ["tee", "boots"]),
    ok(1, ["tee", "other"])]}, clean.days, known, tees).length, 1);
  assert.equal(validateProviderPlan({outfits: [ok(0, ["unknown", "boots"])]}, clean.days, known, tees).length, 0);
  assert.equal(validateProviderPlan({outfits: [ok(0, ["tee", "tee"])]}, clean.days, known, tees).length, 0);
});

test("visual selection is bounded and keeps metadata-only options", () => {
  const rows = Array.from({length: 40}, (_, i) => ({
    piece: describeItem(garment("tee" + i, {layerPosition: "layer" + (i % 5)}), "tee" + i)
  }));
  assert.equal(visualItems(rows, [{forbidden: []}]).length, 6);
  assert.equal(visualItems(rows, [{forbidden: rows.map((r) => r.piece.id)}]).length, 0);
});

test("callable core reads only own wardrobe; one Luna request for two days, bounded images", async () => {
  const calls = [];
  const paths = [];
  const results = {
    tee: garment("tee", {
      visualStylingDescriptionV1: "Veľká biela potlač je iba na hrudi. Povrch je viditeľne matný.",
      userOverrideFields: ["colorProfile", "unlisted"],
    }), other: garment("other"),
    boots: garment("boots", {canonicalType: "winter_boots", bodySlots: ["feet"],
      canonicalFamily: "boots", layerPosition: "not_applicable", warmth: 9}),
    jeans: garment("jeans", {canonicalType: "jeans", bodySlots: ["lower_body"],
      canonicalFamily: "bottom", layerPosition: "outer", warmth: 5}),
    coat: garment("coat", {canonicalType: "winter_jacket", bodySlots: ["upper_body"],
      canonicalFamily: "outerwear", layerPosition: "outer", warmth: 8}),
    hoodie: garment("hoodie", {canonicalType: "hoodie", bodySlots: ["upper_body"],
      canonicalFamily: "top", layerPosition: "mid", warmth: 6}),
    zip: garment("zip", {canonicalType: "zip_hoodie", bodySlots: ["upper_body"],
      canonicalFamily: "top", layerPosition: "outer", warmth: 5}),
  };
  const doc = (path) => ({path, id: path.split("/").at(-1),
    collection: (segment) => ({doc: (id) => doc(path + "/" + segment + "/" + id)})});
  const db = {
    collection: (segment) => ({doc: (id) => doc(segment + "/" + id)}),
    async getAll(...refs) {
      return refs.map((r) => {
        paths.push(r.path);
        const value = r.id === "main" ? {preferredStyles: ["minimalist"], shoeSize: "43"} : results[r.id];
        return {...r, exists: Boolean(value), data: () => value};
      });
    },
    async runTransaction(fn) {
      return fn({get: async () => ({data: () => null}), set() {}});
    },
  };
  const run = createHomeAiComposer({
    db, resolveKey: () => "fake", now: () => now,
    runOnce: async ({execute}) => ({result: await execute()}),
    loadImage: async ({catalog}) => {
      assert.match(catalog.path, /^wardrobe_ai_candidates\/owner\//);
      return "data:image/jpeg;base64,ZmFrZQ==";
    },
    meteredFetch: async (target, call, usage) => {
      calls.push({target, body: JSON.parse(call.body), usage});
      return new Response(JSON.stringify({model: MODEL, choices: [{message: {content:
        JSON.stringify({outfits: calls[0].body.messages[1].content[0].text.includes('"zip"') ?
          (calls.length === 1 ?
            [{date: posted.days[0].date, status: "ok", itemIds: ["tee", "jeans", "boots", "hoodie", "zip"]},
             {date: posted.days[1].date, status: "ok", itemIds: ["other", "jeans", "boots"]}] :
            [{date: posted.days[0].date, status: "ok", itemIds: ["tee", "jeans", "boots", "hoodie", "coat"]}]) :
          [{date: posted.days[0].date, status: "ok", itemIds: ["tee", "jeans", "boots", "coat"], reason: "Test"},
           {date: posted.days[1].date, status: "ok", itemIds: ["other", "jeans", "boots"], reason: "Test"}]})
      }}]}));
    },
  });
  const result = await run({uid: "owner", data: {...posted, itemIds: [...posted.itemIds, "jeans", "coat"]}});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, "gpt-6-luna");
  assert.equal(calls[0].body.reasoning_effort, "none");
  assert.equal(result.outfits.length, 2);
  const content = calls[0].body.messages[1].content;
  const input = JSON.parse(content[0].text);
  assert.deepEqual(input.wardrobe.map((i) => i.id), ["tee", "other", "boots", "jeans", "coat"]);
  assert.deepEqual(input.style.preferredStyles, ["minimalist"]);
  assert.equal(input.style.shoeSize, undefined);
  assert.equal(input.days.length, 2);
  assert.match(input.wardrobe[0].visualStylingDescriptionV1, /potlač.*Povrch/);
  assert.deepEqual(input.wardrobe[0].userCorrected, ["colorProfile"]);
  assert.equal(input.wardrobe[1].visualStylingDescriptionV1, undefined);
  const instructions = calls[0].body.messages[0].content;
  assert.match(instructions, /consider its concrete visual details in outfit selection/);
  assert.match(instructions, /Use confirmed structured type, color and brand over any conflicting description/);
  assert.equal(content.filter((v) => v.type === "image_url").length, 2);
  assert.ok(paths.every((p) => p.startsWith("users/owner/")));

  calls.length = 0;
  const repaired = await run({uid: "owner", data: {...posted,
    itemIds: [...posted.itemIds, "jeans", "coat", "hoodie", "zip"]}});
  assert.equal(calls.length, 2);
  const retry = JSON.parse(calls[1].body.messages[1].content[0].text);
  assert.deepEqual(retry.days.map((d) => d.date), [posted.days[0].date]);
  assert.ok(retry.days[0].forbidden.includes("other"));
  assert.match(retry.corrections[0].reasons[0], /at most one sweatshirt/);
  assert.equal(calls[1].body.messages[1].content.length, 1, "repair does not resend images");
  assert.deepEqual(repaired.outfits.map((x) => x.itemIds), [
    ["tee", "jeans", "boots", "hoodie", "coat"],
    ["other", "jeans", "boots"],
  ]);
});

test("without auth or valid wardrobe input nothing calls the provider", async () => {
  const run = createHomeAiComposer({now: () => now});
  await assert.rejects(run({uid: null, data: posted}), /home_auth_required/);
  await assert.rejects(run({uid: "owner", data: {...posted, requestId: "bad/id"}}), /home_invalid_request/);
});

test("Luna prices are logged as estimates including explicit cache writes", () => {
  const {openAiUsageV1} = require("../costs/ai_usage_v1");
  const report = openAiUsageV1({model: "gpt-6-luna-2026-09-10", usage: {
    prompt_tokens: 10000, completion_tokens: 1000,
    prompt_tokens_details: {cached_tokens: 1000, cache_write_tokens: 2000},
  }});
  assert.equal(report.estimatedCostUsd, 0.00146);
  assert.equal(report.usageComplete, true);
  assert.equal(report.priceVersion, "standard-usd-2026-12-08");
});
