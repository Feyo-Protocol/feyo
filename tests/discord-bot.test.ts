import assert from "node:assert/strict";
import { test } from "node:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { createDiscordServer } from "../packages/discord-bot/server";

test("Discord checks the exact signed bytes and rejects altered or replayed requests", async () => {
  const keys = generateKeyPairSync("ed25519");
  const der = keys.publicKey.export({ format: "der", type: "spki" });
  const timestamp = "1800000000";
  const server = createDiscordServer({ publicKey: der.subarray(-32).toString("hex"), now: () => Number(timestamp) * 1000 });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("No server address");
  const endpoint = "http://127.0.0.1:" + addr.port + "/interactions";
  const signed = Buffer.from(JSON.stringify({ type: 1 }));
  const signature = sign(null, Buffer.concat([Buffer.from(timestamp), signed]), keys.privateKey).toString("hex");
  const headers = { "x-signature-timestamp": timestamp, "x-signature-ed25519": signature };
  try {
    assert.equal((await fetch(endpoint, { method: "POST", headers, body: '{"type":2}' })).status, 401);
    const valid = await fetch(endpoint, { method: "POST", headers, body: signed });
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), { type: 1 });
    assert.equal((await fetch(endpoint, { method: "POST", headers, body: signed })).status, 401);
  } finally { server.close(); await once(server, "close"); }
});

test("request acknowledgements defer and suppress mentions in the update", async () => {
  const keys = generateKeyPairSync("ed25519"), timestamp = "1800000000";
  const der = keys.publicKey.export({ format: "der", type: "spki" });
  let resolvePatch: ((body: string) => void) | undefined;
  const patched = new Promise<string>(resolve => { resolvePatch = resolve; });
  const fakeFetch: typeof fetch = async (_url, init) => { resolvePatch?.(String(init?.body)); return new Response("{}", { status: 200 }); };
  const server = createDiscordServer({ publicKey: der.subarray(-32).toString("hex"), now: () => Number(timestamp) * 1000, fetchImpl: fakeFetch });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const addr = server.address(); if (!addr || typeof addr === "string") throw Error("No server address");
  const payload = { type: 2, application_id: "123", token: "fixture-token", data: { name: "request", options: [
    { name: "address", value: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ" },
    { name: "amount", value: "1" }, { name: "asset", value: "XLM" },
  ] } };
  const body = Buffer.from(JSON.stringify(payload));
  const signature = sign(null, Buffer.concat([Buffer.from(timestamp), body]), keys.privateKey).toString("hex");
  try {
    const response = await fetch("http://127.0.0.1:" + addr.port + "/interactions", { method: "POST", headers: { "x-signature-timestamp": timestamp, "x-signature-ed25519": signature }, body });
    assert.equal((await response.json() as { type: number }).type, 5);
    const update = JSON.parse(await patched) as { content: string; allowed_mentions: { parse: string[] } };
    assert.deepEqual(update.allowed_mentions.parse, []);
    assert.match(update.content, /not proof of payment/);
  } finally { server.close(); await once(server, "close"); }
});
