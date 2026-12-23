/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");

const dir = mkdtempSync(join(tmpdir(), "feyo-action-"));
const runner = resolve("packages/github-action/dist/packages/github-action/runner.js");
const shim = resolve("tests/fixtures/action-fake-fetch.cjs");
const common = {
  ...process.env, NODE_OPTIONS: "--require=" + shim,
  INPUT_MODE: "payment", INPUT_SOURCE: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  INPUT_DESTINATION: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
  INPUT_AMOUNT: "12.5", INPUT_ASSET: "native", INPUT_ASSET_CODE: "", INPUT_ISSUER: "",
  INPUT_WAIT_SECONDS: "0", INPUT_FAIL_UNAVAILABLE: "true",
};
function run(hash, expected, exit, allow = "true") {
  const out = join(dir, "output-" + expected + "-" + allow);
  const summary = join(dir, "summary-" + expected + "-" + allow);
  const result = spawnSync(process.execPath, [runner], { encoding: "utf8", env: {
    ...common, INPUT_HASH: hash, INPUT_FAIL_UNAVAILABLE: allow, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary,
  }, timeout: 30_000 });
  assert.equal(result.status, exit, "Unexpected exit for " + expected);
  const outputs = readFileSync(out, "utf8");
  assert.match(outputs, new RegExp("^status=" + expected + "$", "m"));
  assert.match(outputs, new RegExp("^verified=" + (expected === "verified") + "$", "m"));
  const emitted = result.stdout + result.stderr + outputs + readFileSync(summary, "utf8");
  assert.doesNotMatch(emitted, /::error::untrusted ledger text/);
}
try {
  run("ab".repeat(32), "verified", 0);
  run("cd".repeat(32), "mismatched", 1);
  run("ef".repeat(32), "not_found", 1);
  run("ff".repeat(32), "unavailable", 1);
  run("ff".repeat(32), "unavailable", 0, "false");
} finally { rmSync(dir, { recursive: true, force: true }); }
