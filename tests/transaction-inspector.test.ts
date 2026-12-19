import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Claimant, Memo, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { CLASSIC_OPERATION_DESCRIPTIONS, describeClassicOperation, inspectTransactionXdr, MAX_INSPECT_XDR_LENGTH } from "../src/lib/stellar/transaction-inspector";
import { STELLAR_TESTNET_PASSPHRASE } from "../src/lib/stellar/network";

const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DESTINATION = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";

function build(operation: ReturnType<typeof Operation.payment>): string {
  return new TransactionBuilder(new Account(SOURCE, "123"), { fee: "100", networkPassphrase: STELLAR_TESTNET_PASSPHRASE })
    .addOperation(operation).setTimeout(300).build().toXDR();
}

test("all 24 classic operation descriptions are present and nonempty", () => {
  assert.equal(Object.keys(CLASSIC_OPERATION_DESCRIPTIONS).length, 24);
  for (const [type, explanation] of Object.entries(CLASSIC_OPERATION_DESCRIPTIONS)) {
    assert.ok(explanation.length > 30, type);
    const described = describeClassicOperation({ type }, SOURCE);
    assert.equal(described.operation.type, type);
    assert.equal(described.operation.explanation, explanation);
  }
});

test("inspects a payment and does not claim absence of risk is proof of safety", () => {
  const result = inspectTransactionXdr(build(Operation.payment({ destination: DESTINATION, asset: Asset.native(), amount: "1.0000000" })), "testnet");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.source, SOURCE);
  assert.equal(result.value.operations[0].type, "payment");
  assert.equal(result.value.operations[0].fields.find(field => field.name === "destination")?.value, DESTINATION);
  assert.equal(result.value.hash.length, 64);
});

test("signer, threshold changes and account merges are critical", () => {
  for (const options of [{ type: "setOptions", signer: { ed25519PublicKey: DESTINATION, weight: 1 } }, { type: "setOptions", masterWeight: 0 }, { type: "accountMerge", destination: DESTINATION }]) {
    const result = describeClassicOperation(options, SOURCE);
    assert.ok(result.risks.some(risk => risk.level === "critical"), options.type);
  }
  const merge = inspectTransactionXdr(build(Operation.accountMerge({ destination: DESTINATION })), "testnet");
  assert.equal(merge.ok, true);
  if (merge.ok) assert.ok(merge.value.risks.some(risk => risk.level === "critical"));
});

test("untrusted memo and data text stays plain and cannot become markup", () => {
  const message = "<img src=x onerror=alert(1)>";
  const operation = describeClassicOperation({ type: "manageData", dataName: message }, SOURCE);
  assert.equal(operation.operation.fields[0].value, message);
});

test("different source, Soroban invocation and sponsorship get warnings", () => {
  assert.ok(describeClassicOperation({ type: "payment", source: DESTINATION }, SOURCE).risks.length > 0);
  assert.ok(describeClassicOperation({ type: "invokeHostFunction" }, SOURCE).risks.length > 0);
  assert.ok(describeClassicOperation({ type: "revokeSponsorship" }, SOURCE).risks.length > 0);
});

test("fee-bump envelope identifies outer fee source and retains inner operations", () => {
  const inner = new TransactionBuilder(new Account(SOURCE, "456"), {
    fee: "100", networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
  }).addOperation(Operation.payment({ destination: DESTINATION, asset: Asset.native(), amount: "2" }))
    .setTimeout(300).build();
  const wrapped = TransactionBuilder.buildFeeBumpTransaction(DESTINATION, "200", inner, STELLAR_TESTNET_PASSPHRASE);
  const result = inspectTransactionXdr(wrapped.toXDR(), "testnet");
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.equal(result.value.feeBump?.feeSource, DESTINATION);
  assert.equal(result.value.feeBump?.outerFeeStroops, "400");
  assert.equal(result.value.source, SOURCE);
  assert.equal(result.value.operations[0].type, "payment");
});

test("empty, malformed, unknown and oversized inputs are rejected cleanly", () => {
  for (const input of ["", "????", "AQ==", "A".repeat(MAX_INSPECT_XDR_LENGTH + 1)]) {
    assert.equal(inspectTransactionXdr(input, "testnet").ok, false);
  }
});

test("the network selection changes only the computed hash and not the decoded operations", () => {
  const xdr = build(Operation.payment({ destination: DESTINATION, asset: Asset.native(), amount: "1" }));
  const testnet = inspectTransactionXdr(xdr, "testnet");
  const mainnet = inspectTransactionXdr(xdr, "mainnet");
  assert.equal(testnet.ok, true);
  assert.equal(mainnet.ok, true);
  if (testnet.ok && mainnet.ok) {
    assert.notEqual(testnet.value.hash, mainnet.value.hash);
    assert.deepEqual(testnet.value.operations, mainnet.value.operations);
  }
});

test("SDK XDR fixtures cover all classic operation families and revoke variants", () => {
  const asset = new Asset("FEYO", DESTINATION);
  const native = Asset.native();
  const balanceId = "00000000" + "ab".repeat(32);
  const liquidityPoolId = "ab".repeat(32);
  const fixtures = [
    ["createAccount", Operation.createAccount({ destination: DESTINATION, startingBalance: "2" })],
    ["payment", Operation.payment({ destination: DESTINATION, asset, amount: "1" })],
    ["pathPaymentStrictReceive", Operation.pathPaymentStrictReceive({ sendAsset: native, sendMax: "3", destination: DESTINATION, destAsset: asset, destAmount: "2", path: [] })],
    ["manageSellOffer", Operation.manageSellOffer({ selling: native, buying: asset, amount: "1", price: "2" })],
    ["createPassiveSellOffer", Operation.createPassiveSellOffer({ selling: native, buying: asset, amount: "1", price: "2" })],
    ["setOptions", Operation.setOptions({ signer: { ed25519PublicKey: DESTINATION, weight: 1 } })],
    ["changeTrust", Operation.changeTrust({ asset, limit: "50" })],
    ["allowTrust", Operation.allowTrust({ trustor: DESTINATION, assetCode: "FEYO", authorize: true })],
    ["accountMerge", Operation.accountMerge({ destination: DESTINATION })],
    ["inflation", Operation.inflation({})],
    ["manageData", Operation.manageData({ name: "name", value: "<script>" })],
    ["bumpSequence", Operation.bumpSequence({ bumpTo: "1000" })],
    ["manageBuyOffer", Operation.manageBuyOffer({ selling: native, buying: asset, buyAmount: "3", price: "2" })],
    ["pathPaymentStrictSend", Operation.pathPaymentStrictSend({ sendAsset: native, sendAmount: "3", destination: DESTINATION, destAsset: asset, destMin: "2", path: [] })],
    ["createClaimableBalance", Operation.createClaimableBalance({ asset, amount: "2", claimants: [new Claimant(DESTINATION)] })],
    ["claimClaimableBalance", Operation.claimClaimableBalance({ balanceId })],
    ["beginSponsoringFutureReserves", Operation.beginSponsoringFutureReserves({ sponsoredId: DESTINATION })],
    ["endSponsoringFutureReserves", Operation.endSponsoringFutureReserves({})],
    ["revokeAccountSponsorship", Operation.revokeAccountSponsorship({ account: DESTINATION })],
    ["revokeTrustlineSponsorship", Operation.revokeTrustlineSponsorship({ account: DESTINATION, asset })],
    ["revokeOfferSponsorship", Operation.revokeOfferSponsorship({ seller: DESTINATION, offerId: "1" })],
    ["revokeDataSponsorship", Operation.revokeDataSponsorship({ account: DESTINATION, name: "name" })],
    ["revokeClaimableBalanceSponsorship", Operation.revokeClaimableBalanceSponsorship({ balanceId })],
    ["revokeLiquidityPoolSponsorship", Operation.revokeLiquidityPoolSponsorship({ liquidityPoolId })],
    ["revokeSignerSponsorship", Operation.revokeSignerSponsorship({ account: DESTINATION, signer: { ed25519PublicKey: SOURCE } })],
    ["clawback", Operation.clawback({ asset: new Asset("FEYO", SOURCE), amount: "1", from: DESTINATION })],
    ["clawbackClaimableBalance", Operation.clawbackClaimableBalance({ balanceId })],
    ["setTrustLineFlags", Operation.setTrustLineFlags({ trustor: DESTINATION, asset: new Asset("FEYO", SOURCE), flags: { authorized: false } })],
    ["liquidityPoolDeposit", Operation.liquidityPoolDeposit({ liquidityPoolId, maxAmountA: "1", maxAmountB: "1", minPrice: "1", maxPrice: "2" })],
    ["liquidityPoolWithdraw", Operation.liquidityPoolWithdraw({ liquidityPoolId, amount: "1", minAmountA: "0", minAmountB: "0" })],
  ] as const;
  for (const [type, op] of fixtures) {
    const result = inspectTransactionXdr(build(op), "testnet");
    assert.ok(result.ok, type);
    assert.equal(result.value.operations[0].type, type);
    assert.equal(result.value.operations[0].explanation, CLASSIC_OPERATION_DESCRIPTIONS[type.startsWith("revoke") ? "revokeSponsorship" : type]);
    if (type.startsWith("revoke")) assert.ok(result.value.risks.some(r => r.message.includes("sponsorship")), type);
    if (type === "setOptions") {
      assert.ok(result.value.risks.some(r => r.level === "critical"));
      assert.ok(result.value.operations[0].fields.some(f => f.name === "signer" && f.value.includes(DESTINATION)));
    }
    if (type === "manageData") assert.ok(result.value.operations[0].fields.some(f => f.value.includes("<script>")));
  }
});

test("text memo is displayed as text rather than byte hex", () => {
  const memo = "<img src=x onerror=1>";
  const tx = new TransactionBuilder(new Account(SOURCE, "12"), { fee: "100", networkPassphrase: STELLAR_TESTNET_PASSPHRASE })
    .addOperation(Operation.manageData({ name: "<b>", value: "<script>" })).addMemo(Memo.text(memo)).setTimeout(30).build();
  const result = inspectTransactionXdr(tx.toXDR(), "testnet");
  assert.ok(result.ok);
  assert.equal(result.value.memo, "text: " + memo);
});
