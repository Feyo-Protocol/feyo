import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Account, Asset, Memo, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { installConsumer } from "../../test-utils/install-consumer.mjs";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageDir, "../..");
const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DEST = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const HASH = "ab".repeat(32);
let work, consumer, cli, mock;
before(() => {
  work = mkdtempSync(join(tmpdir(), "feyo-cli-"));
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli);
  const [packed] = JSON.parse(execFileSync(process.execPath, [npmCli, "pack", "--json", "--pack-destination", work], { cwd: packageDir, encoding: "utf8" }));
  consumer = join(work, "consumer");
  installConsumer({ repoRoot, dir: consumer, tarball: join(work, packed.filename), packageDir, npmCli });
  cli = join(consumer, "node_modules", "@feyo", "cli", "dist", "packages", "cli", "main.js");
  mock = join(work, "mock.mjs");
  writeFileSync(mock, `
const source = ${JSON.stringify(SOURCE)}, destination = ${JSON.stringify(DEST)}, hash = ${JSON.stringify(HASH)};
globalThis.fetch = async (url, init) => {
  const path = new URL(url);
  if (path.origin !== "https://horizon-testnet.stellar.org" || (init?.method && init.method !== "GET")) throw new Error("unexpected network");
  const mode = process.env.FEYO_FIXTURE;
  if (mode === "offline") throw new Error("offline");
  const response = body => new Response(JSON.stringify(body), { status: 200 });
  if (path.pathname.startsWith("/accounts/")) return response({ account_id: source, balances: [{ asset_type: "native", balance: "12.5000000" }] });
  if (path.pathname === "/transactions/" + hash) {
    if (mode === "missing") return new Response("{}", {status:404});
    if (mode === "malformed") return response({hash});
    return response({ hash, ledger: 42, successful: mode !== "failed", created_at: "2026-12-01T00:00:00Z", source_account: source, operation_count: 1 });
  }
  if (path.pathname === "/transactions/" + hash + "/operations") return response({ _embedded: { records: [{ id:"1", transaction_hash: hash, transaction_successful:true, source_account:source, type:"payment", from:source, to:destination, amount:mode === "mismatch" ? "1.0000000" : "12.5000000", asset_type:"native" }] } });
  throw new Error("unexpected path");
};
`);
});
after(() => { if (work) rmSync(work, { recursive: true, force: true }); });

function run(args, mode = "ok") {
  const result = spawnSync(process.execPath, ["--import", mock, cli, ...args, "--json"], {
    cwd: consumer, encoding: "utf8", env: { ...process.env, FEYO_FIXTURE: mode },
  });
  assert.equal(result.stderr, "");
  assert.ok(result.stdout);
  return { code: result.status, output: JSON.parse(result.stdout), raw: result.stdout };
}
const verify = ["verify", HASH, "--source", SOURCE, "--destination", DEST, "--amount", "12.5"];

test("packed CLI verifies a payment and preserves exact integer amount strings", () => {
  const result = run(verify);
  assert.equal(result.code, 0);
  assert.equal(result.output.status, "verified");
  assert.equal(result.output.evidence.amountStroops, "125000000");
});
test("all distinct unsuccessful verifier exit codes are stable", () => {
  for (const [mode, code, status] of [
    ["mismatch", 1, "mismatched"], ["missing", 1, "not_found"], ["failed", 1, "failed"],
    ["offline", 2, "unavailable"], ["malformed", 2, "malformed"],
  ]) {
    const result = run(verify, mode);
    assert.equal(result.code, code, mode);
    assert.equal(result.output.status, status, mode);
  }
  const result = run(["verify", "bad"]);
  assert.equal(result.code, 3);
  assert.equal(result.output.status, "invalid_request");
});
test("packed balances and request commands reuse public read-only helpers", () => {
  const balances = run(["balances", SOURCE]);
  assert.equal(balances.code, 0);
  assert.equal(balances.output.account.balances[0].balance, "12.5000000");
  const request = run(["request", "--destination", DEST, "--amount", "12.5"]);
  assert.equal(request.code, 0);
  assert.equal(request.output.request.amount, "12.5");
  assert.match(request.output.url, /#v=1&network=testnet&asset=XLM/);
});
test("packed inspector handles unsigned XDR and removes terminal controls", () => {
  const xdr = new TransactionBuilder(new Account(SOURCE, "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: DEST, amount: "12.5", asset: Asset.native() }))
    .addMemo(Memo.text("fixture" + String.fromCharCode(27) + "text"))
    .setTimeout(30).build().toXDR();
  const result = run(["inspect", xdr]);
  assert.equal(result.code, 0);
  assert.equal(result.output.status, "inspected");
  assert.equal(result.output.inspection.feeStroops, "100");
  assert.doesNotMatch(result.raw, /\\u001b/);
  assert.equal(run(["inspect", "bad-xdr"]).code, 3);
});
test("all commands expose help and refuse secret-like input without echo", () => {
  for (const command of ["verify", "balances", "inspect", "request"]) {
    assert.match(run([command, "--help"]).output.help, new RegExp(command));
    const fakeSecret = "S" + "A".repeat(55);
    const result = run([command, fakeSecret]);
    assert.equal(result.code, 3);
    assert.ok(!result.raw.includes(fakeSecret));
  }
  assert.equal(run(["unknown"]).code, 3);
  assert.equal(run(["request", "--unknown"]).code, 3);
});
