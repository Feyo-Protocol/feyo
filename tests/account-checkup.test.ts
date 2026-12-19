import assert from "node:assert/strict";
import { test } from "node:test";
import { checkupAccount } from "../src/lib/stellar/account-checkup";

// Synthetic Testnet public keys; fixtures only, no live network.
const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const OTHER = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";

function account(overrides: Record<string, unknown> = {}) {
  return {
    account_id: ACCOUNT, subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
    thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false },
    balances: [{ asset_type: "native", balance: "10000.0000000" }],
    signers: [{ key: ACCOUNT, weight: 1, type: "ed25519_public_key" }],
    data: {},
    ...overrides,
  };
}
const ids = (payload: unknown) => {
  const result = checkupAccount(payload, ACCOUNT);
  assert.ok(result.ok);
  return result.value;
};

test("an ordinary new account has no warning or critical finding", () => {
  const report = ids(account());
  assert.deepEqual(report.findings.filter((f) => f.level !== "info"), []);
  assert.deepEqual(report.malformed, []);
  assert.ok(report.checked.includes("signers"));
});

test("an extra signer is one critical finding", () => {
  const report = ids(account({ signers: [{ key: ACCOUNT, weight: 1, type: "ed25519_public_key" }, { key: OTHER, weight: 1, type: "ed25519_public_key" }] }));
  const critical = report.findings.filter((f) => f.level === "critical");
  assert.equal(critical.length, 1);
  assert.match(critical[0].detail, /enough to approve payments by itself/);
});

test("disabled and weak main keys, thresholds and flags each have a finding", () => {
  assert.ok(ids(account({ signers: [{ key: ACCOUNT, weight: 0, type: "ed25519_public_key" }] })).findings.some((f) => f.id === "master-disabled"));
  assert.ok(ids(account({ thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 } })).findings.some((f) => f.id === "master-weak"));
  assert.ok(ids(account({ thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 5 } })).findings.some((f) => f.id === "thresholds-unreachable"));
  const flags = { auth_required: true, auth_revocable: true, auth_immutable: true, auth_clawback_enabled: true };
  const found = ids(account({ flags })).findings.map((f) => f.id);
  assert.ok(["flag-clawback", "flag-auth-required", "flag-auth-revocable", "flag-immutable"].every((id) => found.includes(id)));
});

test("home domain, sponsorships, data entries, zero trustlines and reserve are reported as plain text", () => {
  const report = ids(account({
    home_domain: "<script>alert(1)</script>.example", num_sponsoring: 2, num_sponsored: 1, data: { a: "x", b: "y" },
    balances: [{ asset_type: "native", balance: "0.5000000" }, { asset_type: "credit_alphanum4", balance: "0.0000000" }],
    subentry_count: 3,
  }));
  const byId = new Map(report.findings.map((f) => [f.id, f]));
  assert.match(byId.get("home-domain")!.detail, /not opened/);
  assert.ok(byId.has("sponsoring") && byId.has("sponsored") && byId.has("data-entries") && byId.has("zero-trustlines"));
  assert.equal(byId.get("reserve-low")!.level, "critical");
});

test("malformed data is reported without hiding the other findings", () => {
  const report = ids(account({ flags: "nope", signers: [{ key: ACCOUNT, weight: 1, type: "ed25519_public_key" }, { key: OTHER, weight: 1, type: "ed25519_public_key" }] }));
  assert.deepEqual(report.malformed, ["flags"]);
  assert.ok(report.findings.some((f) => f.id.startsWith("signer-")));
});

test("a record for another account is refused", () => {
  assert.equal(checkupAccount(account({ account_id: OTHER }), ACCOUNT).ok, false);
  assert.equal(checkupAccount(null, ACCOUNT).ok, false);
});
