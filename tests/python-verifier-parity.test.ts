import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  createTestnetHorizonVerificationClient,
  verifyTestnetPaymentWithTimeout,
  type ExpectedTestnetPayment,
} from "../src/lib/stellar/payment-verification";

interface Case {
  name: string;
  status: string;
  expected: Omit<ExpectedTestnetPayment, "network" | "amountStroops"> & { amountStroops: string };
  txStatus: number;
  tx: unknown;
  opsStatus: number;
  ops: unknown;
  mismatches?: string[];
  offline?: boolean;
}
const cases = JSON.parse(readFileSync("packages/verifier-python/fixtures/shared-payment-cases.json", "utf8")) as Case[];

for (const fixture of cases) {
  test("Python parity: " + fixture.name, async () => {
    const requests: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      requests.push(url.pathname);
      assert.equal(url.origin, "https://horizon-testnet.stellar.org");
      if (fixture.offline) throw new Error("offline fixture");
      const operation = url.pathname.endsWith("/operations");
      return new Response(JSON.stringify(operation ? fixture.ops : fixture.tx), {
        status: operation ? fixture.opsStatus : fixture.txStatus,
      });
    };
    const result = await verifyTestnetPaymentWithTimeout({
      ...fixture.expected, network: "testnet", amountStroops: BigInt(fixture.expected.amountStroops),
    }, { client: createTestnetHorizonVerificationClient({ fetchImpl }) });
    assert.equal(result.status, fixture.status);
    if (result.status === "verified") {
      assert.equal(result.evidence.amountStroops, fixture.expected.amountStroops);
      assert.deepEqual(result.evidence.asset, fixture.expected.asset);
      assert.equal(requests.length, 2);
    }
    if (result.status === "mismatched") assert.deepEqual(result.mismatches, fixture.mismatches);
    if (result.status === "invalid_request") assert.equal(requests.length, 0);
  });
}
