"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const {run, hashToken, hashText, checkpointFile} = require("./catalog_photo_v32_canary_runner.cjs");
const {createApprovalLedger} = require("./catalog_photo_v32_approval_ledger.cjs");
const {mac, DISCLOSURE, TRANSPORT_CONTRACT, PHOTO_PROCESSING_DISCLOSURE} = require("./catalog_photo_v32_experimental_mode");
const {V32_PROMPT, V32_SECOND_PROMPT} = require("./catalog_photo_validation_prompt_v3_2");

const repo = path.resolve(__dirname, "..");
const base = JSON.parse(fs.readFileSync(path.join(repo, ".local_carbon_v3_2_canary", "jeans_f_experimental_pending_manifest.json"), "utf8"));

function validObservation() {
  return {
    schemaVersion: "catalog-identity-observation-v3.2",
    differences: [],
    catalog: {presentationTypeObserved: "GHOST_MANNEQUIN", background: "PASS", shapeNaturalness: "PASS", garmentVisibility: "PASS", composition: "PASS", artifacts: "PASS", ghostMannequin: "PASS", artifactSeverity: "NONE", artifactRationale: "mock e2e"},
    unresolvedQuestions: [],
    identityAnchors: {confidence: .95, brandPreserved: true, categoryPreserved: true, silhouettePreserved: true, dominantGraphicPreserved: true, rationale: "mock e2e"},
    colourIdentityAnchor: {confidence: .95, colourFamilyPreserved: true, colourLayoutPreserved: true, materialWashPreserved: true, rationale: "mock e2e"},
  };
}

function liveBoundManifest() {
  const m = JSON.parse(JSON.stringify(base));
  const id = crypto.randomUUID();
  const token = "operator-test-token";
  const secret = "approval-test-secret";
  m.caseId = `jeans-f-e2e-${id}`;
  m.transportContractVersion = TRANSPORT_CONTRACT;
  m.experimentalApproval = {status: "APPROVED", approvalId: `approval-${id}`, runId: `run-${id}`, riskDisclosureVersion: DISCLOSURE, photoProcessingDisclosureVersion: PHOTO_PROCESSING_DISCLOSURE};
  m.authorizationTokenSha256 = hashToken(token);
  m.firstPromptSha256 = hashText(V32_PROMPT);
  m.secondPromptSha256 = hashText(V32_SECOND_PROMPT);
  m.experimentalApproval.approvalMacSha256 = mac(m, secret);
  return {m, token, secret};
}

test("real Jeans F bytes complete the actual runner with one valid mock observation", async () => {
  const {m, token, secret} = liveBoundManifest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v32-e2e-"));
  const ledger = createApprovalLedger({root: path.join(dir, "ledger")});
  let calls = 0;
  const result = await run({
    manifest: m, dir, mode: "mock", enabled: true, authorizationToken: token,
    experimentalApprovalSecret: secret, approvalLedger: ledger, consumeExperimentalApproval: true,
    provider: {validate: async request => {
      calls++;
      const before = JSON.parse(fs.readFileSync(checkpointFile(dir, m.caseId), "utf8"));
      assert.equal(before.phase, "PROVIDER_DISPATCH_STARTED");
      assert.equal(request.sourceBytes.length, 683047);
      assert.equal(request.candidateBytes.length, 480612);
      assert.equal(request.maxOutputTokens, 4096);
      assert.equal(request.promptKind, "FIRST");
      return {observation: validObservation(), usage: {total_input_tokens: 4245, total_output_tokens: 600, total_tokens: 4845}};
    }},
  });
  assert.equal(calls, 1);
  assert.equal(result.kind, "TERMINAL");
  assert.equal(result.checkpoint.phase, "TERMINAL");
  assert.equal(result.checkpoint.usage.calls, 1);
  assert.equal(result.checkpoint.final.overallVerdict, "PASS");
  // Policy eligibility is true for a production V3.2 PASS.  This isolated
  // runner still has no publish adapter and therefore cannot mutate a
  // wardrobe item; eligibility must not be confused with an actual publish.
  assert.equal(result.checkpoint.final.publishEligible, true);
});

test("provider timeout after durable dispatch start is terminally fail-closed", async () => {
  const {m, token, secret} = liveBoundManifest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v32-e2e-timeout-"));
  const ledger = createApprovalLedger({root: path.join(dir, "ledger")});
  const result = await run({
    manifest: m, dir, mode: "mock", enabled: true, authorizationToken: token,
    experimentalApprovalSecret: secret, approvalLedger: ledger, consumeExperimentalApproval: true,
    provider: {validate: async () => { throw Error("timeout"); }},
  });
  assert.equal(result.kind, "DISPATCH_AMBIGUOUS");
  assert.equal(JSON.parse(fs.readFileSync(checkpointFile(dir, m.caseId), "utf8")).phase, "DISPATCH_AMBIGUOUS");
  assert.equal((await run({manifest: m, dir, mode: "mock", approvalLedger: ledger})).kind, "DISPATCH_AMBIGUOUS");
});

test("checkpoint failure after provider response preserves a non-retryable boundary", async () => {
  const {m, token, secret} = liveBoundManifest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v32-e2e-write-"));
  const ledger = createApprovalLedger({root: path.join(dir, "ledger")});
  let calls = 0;
  const writer = (file, value) => {
    if (value.phase === "TERMINAL") throw Error("disk full");
    const temp = `${file}.test`;
    fs.writeFileSync(temp, JSON.stringify(value));
    fs.renameSync(temp, file);
  };
  await assert.rejects(run({
    manifest: m, dir, mode: "mock", enabled: true, authorizationToken: token,
    experimentalApprovalSecret: secret, approvalLedger: ledger, consumeExperimentalApproval: true,
    checkpointWrite: writer,
    provider: {validate: async () => { calls++; return {observation: validObservation(), usage: {}}; }},
  }), /disk full/);
  assert.equal(calls, 1);
  assert.equal(JSON.parse(fs.readFileSync(checkpointFile(dir, m.caseId), "utf8")).phase, "PROVIDER_RESPONSE_RECEIVED");
  assert.equal((await run({manifest: m, dir, mode: "mock", approvalLedger: ledger})).kind, "DISPATCH_AMBIGUOUS");
});

test("corrupt durable checkpoint blocks the runner before provider dispatch", async () => {
  const {m} = liveBoundManifest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v32-e2e-corrupt-"));
  fs.writeFileSync(checkpointFile(dir, m.caseId), "{");
  let calls = 0;
  await assert.rejects(run({
    manifest: m, dir, mode: "mock", approvalLedger: createApprovalLedger({root: path.join(dir, "ledger")}),
    provider: {validate: async () => { calls++; }},
  }), /V32_CHECKPOINT_CORRUPT/);
  assert.equal(calls, 0);
});
