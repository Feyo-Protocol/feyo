import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { addSavedToken, buildTokenView, formatTokenAmount, parseSavedTokens, removeSavedToken, sanitizeTokenText, serializeSavedTokens, TOKEN_LIMIT } from "../src/lib/stellar/contract-tokens";

// Synthetic contract addresses; fixtures only, nothing is simulated or sent.
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 7));
const OTHER_TOKEN = StrKey.encodeContract(Buffer.alloc(32, 9));

test("balances are exact with 0, 7 and 18 decimals", () => {
  assert.equal(formatTokenAmount(BigInt(1234), 0), "1234");
  assert.equal(formatTokenAmount(BigInt(5), 7), "0.0000005");
  assert.equal(formatTokenAmount(BigInt(125_000_000), 7), "12.5");
  assert.equal(formatTokenAmount(BigInt("1000000000000000001"), 18), "1.000000000000000001");
  assert.equal(formatTokenAmount(BigInt("123456789012345678901234567890"), 18), "123456789012.34567890123456789");
  assert.equal(formatTokenAmount(BigInt(0), 18), "0");
  assert.throws(() => formatTokenAmount(BigInt(1), 39));
});

test("a SEP-41 token view carries the address, plain text and an exact balance", () => {
  const view = buildTokenView(TOKEN, { name: "Test Dollar", symbol: "TUSD", decimals: 7, balance: "125000000" });
  assert.ok(view.ok);
  assert.equal(view.value.contract, TOKEN);
  assert.equal(view.value.balance, "12.5");
  assert.equal(view.value.raw, BigInt(125_000_000));
});

test("wrong types and hostile text give clear errors or plain text", () => {
  const good = { name: "A", symbol: "B", decimals: 7, balance: "1" };
  const code = (reads: Record<string, unknown>) => {
    const result = buildTokenView(TOKEN, { ...good, ...reads });
    return result.ok ? "ok" : result.error.code;
  };
  assert.equal(code({ name: 5 }), "bad_name");
  assert.equal(code({ symbol: undefined }), "bad_symbol");
  assert.equal(code({ decimals: "7" }), "bad_decimals");
  assert.equal(code({ decimals: 99 }), "bad_decimals");
  assert.equal(code({ balance: -1 }), "bad_balance");
  assert.equal(code({ balance: "1".repeat(40) }), "bad_balance");
  assert.equal(code({ balance: 12.5 }), "bad_balance");
  const missing = buildTokenView("not-a-contract", good);
  assert.ok(!missing.ok && missing.error.code === "invalid_address");
  assert.equal(sanitizeTokenText("a\u0000b‮" + "x".repeat(100))?.length, 32);
  assert.equal(sanitizeTokenText("   "), null);
});

test("saved tokens add, reload and remove, and damaged storage reads as empty", () => {
  const added = addSavedToken([], TOKEN);
  assert.ok(added.ok);
  const twice = addSavedToken(added.value, OTHER_TOKEN);
  assert.ok(twice.ok);
  const reloaded = parseSavedTokens(serializeSavedTokens(twice.value));
  assert.deepEqual(reloaded, [TOKEN, OTHER_TOKEN]);
  assert.deepEqual(removeSavedToken(reloaded, TOKEN), [OTHER_TOKEN]);
  assert.deepEqual(addSavedToken(reloaded, TOKEN), { ok: true, value: reloaded });
  assert.deepEqual(parseSavedTokens("{broken"), []);
  assert.deepEqual(parseSavedTokens(JSON.stringify([TOKEN, TOKEN])), []);
  assert.deepEqual(parseSavedTokens(JSON.stringify(["GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"])), []);
  const full = Array.from({ length: TOKEN_LIMIT }, (_, i) => StrKey.encodeContract(Buffer.alloc(32, i + 1)));
  assert.deepEqual(addSavedToken(full, OTHER_TOKEN), { ok: true, value: full });
  const newToken = StrKey.encodeContract(Buffer.alloc(32, TOKEN_LIMIT + 1));
  assert.equal(full.includes(newToken), false);
  assert.equal(addSavedToken(full, newToken).ok, false);
});
