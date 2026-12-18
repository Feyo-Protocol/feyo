import {
  Account,
  Asset,
  Operation,
  Networks,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import assert from "node:assert/strict";
import { test } from "node:test";
import { crossCheckPayment } from "../src/lib/stellar/rpc-cross-check";
import {
  xlm,
  issued,
  missing,
  failedResult,
} from "./fixtures/testnet-rpc.json";

const expected = {
  ...xlm,
  transactionHash: xlm.txHash,
  amountStroops: "20000000",
  asset: { type: "native", code: "XLM" } as const,
};
function check(
  result: unknown,
  payment: Parameters<typeof crossCheckPayment>[0] = expected,
) {
  return crossCheckPayment(payment, new AbortController().signal, async () =>
    Response.json({ id: 1, jsonrpc: "2.0", result }),
  );
}

test("recorded Testnet envelopes match exact XLM and issued payments", async () => {
  assert.equal((await check(xlm)).status, "confirmed");
  const payment = {
    ...issued,
    transactionHash: issued.txHash,
    amountStroops: "50000000",
    asset: { ...issued.asset, type: "issued" as const },
  };
  assert.equal((await check(issued, payment)).status, "confirmed");
  assert.deepEqual(
    await check(issued, {
      ...payment,
      asset: { ...payment.asset, issuer: xlm.destination },
    }),
    { status: "conflict", fields: ["asset"] },
  );
});

test("derive hash from XDR, compare each field and require success in both status and result", async () => {
  assert.deepEqual(
    await check(
      { ...xlm, txHash: "a".repeat(64) },
      {
        ...expected,
        transactionHash: "a".repeat(64),
        source: xlm.destination,
        destination: xlm.source,
        amountStroops: "20000001",
        ledger: 1,
      },
    ),
    {
      status: "conflict",
      fields: ["hash", "ledger", "source", "destination", "amount"],
    },
  );
  for (const result of [
    { ...xlm, status: "FAILED" },
    { ...xlm, resultXdr: failedResult },
  ]) {
    assert.deepEqual(await check(result), {
      status: "conflict",
      fields: ["success"],
    });
  }
});
test("history boundary, invalid XDR, unavailable server and cancellation are distinct", async () => {
  for (const ledger of [missing.oldestLedger - 1, missing.oldestLedger])
    assert.deepEqual(await check(missing, { ...expected, ledger }), {
      status: "not_available",
      outsideHistory: ledger < missing.oldestLedger,
    });
  for (const result of [
    null,
    { ...xlm, resultXdr: "bad" },
    { ...xlm, envelopeXdr: "bad" },
    { ...missing, oldestLedger: null },
  ])
    assert.equal((await check(result)).status, "malformed");
  assert.equal(
    (
      await crossCheckPayment(
        expected,
        new AbortController().signal,
        async () => new Response(null, { status: 503 }),
      )
    ).status,
    "unavailable",
  );
  assert.equal(
    (
      await crossCheckPayment(expected, AbortSignal.abort(), async () => {
        throw Error();
      })
    ).status,
    "cancelled",
  );
});

test("fee bump binds the outer hash and uses the payment operation's own source", async () => {
  const tx = new TransactionBuilder(new Account(issued.source, "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        source: xlm.source,
        destination: xlm.destination,
        asset: Asset.native(),
        amount: xlm.amount,
      }),
    )
    .setTimeout(0)
    .build();
  const outer = TransactionBuilder.buildFeeBumpTransaction(
    issued.source,
    "200",
    tx,
    Networks.TESTNET,
  );
  const raw = xdr.TransactionResult.fromXDR(xlm.resultXdr, "base64").result;
  assert.ok(raw.type === "txSuccess");
  const pair = new xdr.InnerTransactionResultPair({
    transactionHash: tx.hash(),
    result: new xdr.InnerTransactionResult({
      feeCharged: BigInt(0),
      result: xdr.InnerTransactionResultResult.txSuccess(raw.results),
      ext: xdr.InnerTransactionResultExt.v0(),
    }),
  });
  const result = new xdr.TransactionResult({
    feeCharged: BigInt(400),
    result: xdr.TransactionResultResult.txFeeBumpInnerSuccess(pair),
    ext: xdr.TransactionResultExt.v0(),
  });
  const data = {
    ...xlm,
    txHash: Buffer.from(outer.hash()).toString("hex"),
    feeBump: true,
    envelopeXdr: outer.toXDR(),
    resultXdr: result.toXDR("base64"),
  };
  assert.equal(
    (await check(data, { ...expected, transactionHash: data.txHash })).status,
    "confirmed",
  );
  assert.deepEqual(
    await check(data, {
      ...expected,
      transactionHash: Buffer.from(tx.hash()).toString("hex"),
    }),
    { status: "conflict", fields: ["hash"] },
  );
});

test("cancellation releases a stalled RPC lookup even when fetch ignores abort", { timeout: 1000 }, async () => {
  const controller = new AbortController();
  const lookup = crossCheckPayment(expected, controller.signal, () => new Promise<Response>(() => {}));
  controller.abort();
  assert.deepEqual(await lookup, { status: "cancelled" });
});
