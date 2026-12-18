// Packs @feyo/testnet-payment-verifier, installs the tarball in a temporary folder outside the
// repository and exercises it only through the package entry, with a mocked fetch (no network).
// Run after `npm run verifier:build` (the `verifier:test` script does both).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageDir, "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DESTINATION = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const ISSUER = "GCXTYNPKR4WJ5US5VANUIOBOME2MVCFD47ZVNEBSU3COJBQIXJFCSRMD";
const HASH = "ab".repeat(32);

let work;
let consumer;
let packedFiles;
let verifier;

function install(dir, tarball) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "consumer", private: true }));
  // Offline: only the tarball is installed; the peer SDK is linked from this checkout instead of downloaded.
  execFileSync(npm, ["install", "--offline", "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund", tarball], { cwd: dir, stdio: "pipe" });
  mkdirSync(join(dir, "node_modules/@stellar"), { recursive: true });
  symlinkSync(join(repoRoot, "node_modules/@stellar/stellar-sdk"), join(dir, "node_modules/@stellar/stellar-sdk"), "dir");
}

before(() => {
  work = mkdtempSync(join(tmpdir(), "feyo-verifier-"));
  assert.ok(!work.startsWith(repoRoot), "the install test must run outside the repository");
  const [packed] = JSON.parse(execFileSync(npm, ["pack", "--json", "--pack-destination", work], { cwd: packageDir, encoding: "utf8" }));
  packedFiles = packed.files.map((file) => file.path).sort();
  consumer = join(work, "consumer");
  install(consumer, join(work, packed.filename));
  verifier = createRequire(join(consumer, "index.js"))("@feyo/testnet-payment-verifier");
});

after(() => rmSync(work, { recursive: true, force: true }));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const transaction = (overrides = {}) => ({ hash: HASH, ledger: 123456, successful: true, created_at: "2026-11-20T10:00:00Z", source_account: SOURCE, operation_count: 1, ...overrides });
const operation = (overrides = {}) => ({ id: "123456789", transaction_hash: HASH, transaction_successful: true, source_account: SOURCE, type: "payment", from: SOURCE, to: DESTINATION, amount: "12.5000000", asset_type: "native", ...overrides });

function horizon({ tx = transaction(), txStatus = 200, ops = [operation()] } = {}) {
  const urls = [];
  const fetchImpl = async (url, init) => {
    urls.push(String(url));
    assert.equal(init.method, "GET");
    if (String(url).endsWith(`/transactions/${HASH}`)) return json(tx, txStatus);
    if (String(url).includes(`/transactions/${HASH}/operations`)) return json({ _embedded: { records: ops } });
    throw new Error(`unexpected URL ${url}`);
  };
  return { fetchImpl, urls };
}

const form = (overrides = {}) => ({ transactionHash: HASH, source: SOURCE, destination: DESTINATION, amount: "12.5", assetType: "native", assetCode: "", issuer: "", ...overrides });

async function run(mock, input = form()) {
  const prepared = verifier.prepareTestnetPaymentVerification(input);
  assert.equal(prepared.ok, true);
  return verifier.verifyTestnetPaymentWithTimeout(prepared.expected, { client: verifier.createTestnetHorizonVerificationClient({ fetchImpl: mock.fetchImpl }), timeoutMs: 2_000 });
}

test("packed contents are only the entry, the shared verifier modules, README and package.json", () => {
  assert.deepEqual(packedFiles, [
    "README.md",
    "dist/packages/verifier/index.d.ts",
    "dist/packages/verifier/index.js",
    "dist/src/lib/payments/money.d.ts",
    "dist/src/lib/payments/money.js",
    "dist/src/lib/result.d.ts",
    "dist/src/lib/result.js",
    "dist/src/lib/stellar/address.d.ts",
    "dist/src/lib/stellar/address.js",
    "dist/src/lib/stellar/network.d.ts",
    "dist/src/lib/stellar/network.js",
    "dist/src/lib/stellar/payment-verification.d.ts",
    "dist/src/lib/stellar/payment-verification.js",
    "package.json",
  ]);
  const code = packedFiles.filter((file) => file.endsWith(".js")).map((file) => readFileSync(join(consumer, "node_modules/@feyo/testnet-payment-verifier", file), "utf8")).join("\n");
  for (const forbidden of [/require\("react/, /require\("next/, /freighter/i, /signTransaction/, /submitTransaction/, /Keypair/, /\/wallet\//]) {
    assert.doesNotMatch(code, forbidden);
  }
});

test("the entry exports only the documented API", () => {
  assert.deepEqual(Object.keys(verifier).sort(), [
    "DEFAULT_VERIFICATION_TIMEOUT_MS",
    "createTestnetHorizonVerificationClient",
    "isVerifiedTestnetPaymentEvidence",
    "prepareTestnetPaymentVerification",
    "verifyTestnetPaymentWithTimeout",
  ]);
});

test("verified, failed, not found, mismatched, unavailable and malformed results through the package entry", async () => {
  const verified = await run(horizon());
  assert.equal(verified.status, "verified");
  assert.equal(verified.evidence.amountStroops, "125000000");
  assert.equal(verifier.isVerifiedTestnetPaymentEvidence(verified.evidence), true);
  const multiple = await run(horizon({ tx: transaction({ operation_count: 2 }), ops: [operation({ id: "123" }), operation({ id: "124" })] }));
  assert.equal(multiple.status, "verified");
  assert.equal(multiple.evidence.operationId, "123", "verified identifies a matching operation, not a unique match");

  assert.equal((await run(horizon({ tx: transaction({ successful: false }) }))).status, "failed");
  assert.equal((await run(horizon({ tx: { status: 404 }, txStatus: 404 }))).status, "not_found");
  const mismatched = await run(horizon({ ops: [operation({ amount: "12.4000000" })] }));
  assert.equal(mismatched.status, "mismatched");
  assert.deepEqual(mismatched.mismatches, ["amount"]);
  const lookalike = await run(horizon({ ops: [operation({ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: SOURCE })] }), form({ assetType: "issued", assetCode: "USDC", issuer: ISSUER }));
  assert.equal(lookalike.status, "mismatched");
  assert.equal((await run(horizon({ tx: {}, txStatus: 503 }))).status, "unavailable");
  assert.equal((await run({ fetchImpl: async () => { throw new TypeError("offline"); } })).status, "unavailable");
  assert.equal((await run(horizon({ tx: { hash: HASH } }))).status, "malformed");
  const invalid = verifier.prepareTestnetPaymentVerification(form({ amount: "12.00000001" }));
  assert.equal(invalid.ok, false);
});

test("the client only reads the public Testnet Horizon", async () => {
  const mock = horizon();
  await run(mock);
  assert.ok(mock.urls.length > 0 && mock.urls.every((url) => url.startsWith("https://horizon-testnet.stellar.org/transactions/")));
});

test("evidence that is copied, sent as JSON or made by another installed copy is not trusted", async () => {
  const { evidence } = await run(horizon());
  assert.equal(verifier.isVerifiedTestnetPaymentEvidence({ ...evidence }), false);
  assert.equal(verifier.isVerifiedTestnetPaymentEvidence(structuredClone(evidence)), false);
  assert.equal(verifier.isVerifiedTestnetPaymentEvidence(JSON.parse(JSON.stringify(evidence))), false);

  const second = join(work, "second-consumer");
  mkdirSync(second);
  cpSync(join(consumer, "node_modules"), join(second, "node_modules"), { recursive: true, verbatimSymlinks: true });
  const otherCopy = createRequire(join(second, "index.js"))("@feyo/testnet-payment-verifier");
  assert.notEqual(otherCopy, verifier);
  assert.equal(otherCopy.isVerifiedTestnetPaymentEvidence(evidence), false);
  const own = await otherCopy.verifyTestnetPaymentWithTimeout(otherCopy.prepareTestnetPaymentVerification(form()).expected, { client: otherCopy.createTestnetHorizonVerificationClient({ fetchImpl: horizon().fetchImpl }) });
  assert.equal(otherCopy.isVerifiedTestnetPaymentEvidence(own.evidence), true);
  assert.equal(verifier.isVerifiedTestnetPaymentEvidence(own.evidence), false);
});

test("the README example runs as an ES module with a mocked fetch", () => {
  const readme = readFileSync(join(packageDir, "README.md"), "utf8");
  const example = readme.match(/## Example \(Node\)[\s\S]*?```js\n([\s\S]*?)```/)[1];
  writeFileSync(join(consumer, "verify.mjs"), example);
  writeFileSync(join(consumer, "mock-fetch.mjs"), `
    const HASH = ${JSON.stringify(HASH)};
    const tx = ${JSON.stringify(transaction())};
    const ops = { _embedded: { records: [${JSON.stringify(operation())}] } };
    globalThis.fetch = async (url) => {
      if (!String(url).startsWith("https://horizon-testnet.stellar.org/")) throw new Error("unexpected host");
      return new Response(JSON.stringify(String(url).endsWith("/transactions/" + HASH) ? tx : ops), { status: 200 });
    };`);
  const output = execFileSync(process.execPath, ["--import", "./mock-fetch.mjs", "verify.mjs"], { cwd: consumer, encoding: "utf8" });
  assert.equal(output.trim(), "verified: ledger 123456, operation 123456789");
});

test("the types resolve for a TypeScript consumer", () => {
  writeFileSync(join(consumer, "consumer.ts"), `
    import { prepareTestnetPaymentVerification, verifyTestnetPaymentWithTimeout, type TestnetPaymentVerificationResult } from "@feyo/testnet-payment-verifier";
    const prepared = prepareTestnetPaymentVerification({ transactionHash: "", source: "", destination: "", amount: "1", assetType: "native", assetCode: "", issuer: "" });
    export async function check(): Promise<TestnetPaymentVerificationResult["status"]> {
      if (!prepared.ok) return "invalid_request";
      const result = await verifyTestnetPaymentWithTimeout(prepared.expected, { timeoutMs: 1000 });
      // @ts-expect-error amountStroops is a bigint, not a number
      prepared.expected.amountStroops = 1;
      return result.status;
    }`);
  const tsc = join(repoRoot, "node_modules/typescript/bin/tsc");
  execFileSync(process.execPath, [tsc, "--pretty", "false", "--noEmit", "--strict", "--skipLibCheck", "--module", "node16", "--moduleResolution", "node16", "--target", "es2022", "--lib", "es2022,dom", "consumer.ts"], { cwd: consumer, encoding: "utf8" });
});
