"use strict";

// Test-only transport for adb reverse. No Firebase project, SDK token or CLI.
const http = require("node:http");
const assert = require("node:assert/strict");
const {isDeepStrictEqual} = require("node:util");
const {order, sample, runWorker, invariant} = require("./stylist_compact_ab.cjs");
const route = "/demo-stylist-local/us-east1/stylistChatV2";
const fixture = {...sample("city"), chatId: "chat-1", v2SessionId: "chat-1",
  notifyJobId: "qa-job", turnId: "qa-job", shoppingContext: {presentedVariantIds: [], presentedCandidates: []}};

function localServer(port = 48761) {
  let index = 0, busy = false, reference;
  const server = http.createServer({requestTimeout: 5000, headersTimeout: 5000}, async (req, res) => {
    const deny = code => res.writeHead(code, {Connection: "close"}).end();
    if (req.method !== "POST" || req.url !== route || req.headers.host !== "127.0.0.1:" + req.socket.localPort ||
        req.headers["content-type"] !== "application/json" || !Number(req.headers["content-length"]) ||
        Number(req.headers["content-length"]) > 2048 ||
        Object.keys(req.headers).some(h => /^(origin|authorization|cookie|x-|firebase-)/.test(h))) return deny(403);
    let body;
    try {
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) raw += chunk;
      body = JSON.parse(raw);
    } catch { return deny(400); }
    if (!isDeepStrictEqual(body, {data: fixture})) return deny(400);
    if (busy || index >= order.length) return deny(409);
    busy = true;
    try {
      const arm = order[index];
      const [row] = await runWorker(arm, body.data);
      reference ??= invariant(row);
      assert.deepEqual(invariant(row), reference);
      const json = JSON.stringify({result: row.response});
      // Preserve the exact response or stop. No remote catalog fetch on device.
      assert.doesNotMatch(json, /https?:|gs:|storagePath|imageUrl/i);
      console.log(JSON.stringify({slot: ++index, arm, candidates: row.trace.find(t => t.stage === "initial").candidates,
        stages: row.trace.map(t => t.stage), images: row.trace.map(t => t.images), weatherCalls: row.weather.length,
        firstInput: row.firstInput, firstOutput: row.firstOutput, result: row.result}));
      res.writeHead(200, {"Content-Type": "application/json", Connection: "close"}).end(json);
    } catch {
      index = order.length; // Never advance to another variant after a failed comparison.
      deny(500);
    } finally { busy = false; }
  });
  return server.listen(port, "127.0.0.1");
}

module.exports = {localServer, fixture, route};
if (require.main === module) {
  assert.equal(process.argv.length, 2);
  // The existing in-memory benchmark resolves its fixtures from repository root.
  process.chdir(require("node:path").resolve(__dirname, ".."));
  const server = localServer();
  let sent = 0;
  server.on("request", (_, res) => res.once("finish", () => {
    if (res.statusCode === 500 || (res.statusCode === 200 && ++sent === order.length)) server.close();
  }));
  server.once("listening", () => console.log("Ready on 127.0.0.1:48761 for four offline turns"));
}
