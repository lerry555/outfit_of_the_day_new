"use strict";
const {test} = require("node:test");
const {once} = require("node:events");
const assert = require("node:assert/strict");
const {fixture, localServer, route} = require("./stylist_android_local.cjs");

async function setup(t) {
  const server = localServer(0);
  t.after(() => server.close());
  await once(server, "listening");
  assert.equal(server.address().address, "127.0.0.1");
  const url = "http://127.0.0.1:" + server.address().port;
  return async (data = fixture, headers = {}, path = route) => {
    const res = await fetch(url + path, {method: "POST", redirect: "error",
      headers: {"content-type": "application/json", ...headers}, body: JSON.stringify({data})});
    return {status: res.status, raw: await res.text()};
  };
}

test("only the exact synthetic first turn, without identifying headers or client flags", async t => {
  const send = await setup(t);
  for (const change of [{message: "different"}, {chatId: "other"}, {history: [{}]}, {provider: "x"},
    {model: "x"}, {compactInitialSelector: true}, {arm: "B"}, {shoppingEnabled: true},
    {referencedWardrobeItemIds: ["unknown"]}, {clientContext: {...fixture.clientContext, latitude: 0}}]) {
    assert.deepEqual(await send({...fixture, ...change}), {status: 400, raw: ""});
  }
  for (const header of ["origin", "authorization", "cookie", "x-firebase-appcheck", "x-arm", "firebase-instance-id-token"]) {
    assert.deepEqual(await send(fixture, {[header]: "dummy"}), {status: 403, raw: ""});
  }
  assert.equal((await send(fixture, {}, route + "?arm=B")).status, 403);
  assert.equal((await send({message: "x".repeat(2100)})).status, 403);
});

test("one in flight, then exactly AB/BA with equal callable results and no remote image URLs", async t => {
  const before = process.env.STYLIST_V2_COMPACT_INITIAL_SELECTOR;
  const send = await setup(t);
  const pair = await Promise.all([send(), send()]);
  assert.deepEqual(pair.map(x => x.status).sort(), [200, 409]);
  const first = pair.find(x => x.status === 200);
  assert.doesNotMatch(first.raw, /https?:|gs:|storagePath|imageUrl/i);
  const {result} = JSON.parse(first.raw);
  assert.equal(result.action, "generate_outfit");
  assert.equal(result.resolvedContext.weatherAvailable, true);
  assert.deepEqual([...result.displayItemIds].sort(),
    [0, 1, 2, 3].map(i => "demo-garment-00000" + i));
  for (let i = 1; i < 4; i++) assert.deepEqual(await send(), first);
  assert.deepEqual(await send(), {status: 409, raw: ""});
  assert.equal(process.env.STYLIST_V2_COMPACT_INITIAL_SELECTOR, before);
});
