import { test } from "node:test";
import assert from "node:assert/strict";
import {
  paymentSignerError,
  signerLimit,
  malformedSigners,
} from "../src/lib/stellar/signers";

const key = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const own = { key, type: "ed25519_public_key", weight: 1 };
test("only the master weight can meet the payment threshold", () => {
  for (const [weight, threshold, allowed] of [
    [1, 1, true],
    [2, 1, true],
    [1, 2, false],
    [0, 0, false],
    [1, 0, true],
  ] as const) {
    assert.equal(
      paymentSignerError(
        {
          thresholds: { med_threshold: threshold },
          signers: [
            { ...own, weight },
            {
              ...own,
              key: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
              weight: 255,
            },
          ],
        },
        key,
      ),
      allowed ? null : signerLimit,
    );
  }
});
test("missing, repeated, invalid or mistyped signer fields fail closed", () => {
  for (const signers of [
    undefined,
    [],
    [null],
    [own, own],
    [{ ...own, type: "sha256_hash" }],
    ...[-1, 256, 0.5, "1"].map((weight) => [{ ...own, weight }]),
  ])
    assert.equal(
      paymentSignerError({ thresholds: { med_threshold: 1 }, signers }, key),
      malformedSigners,
    );
  for (const med_threshold of [null, "0", 256, -1, 0.5])
    assert.equal(
      paymentSignerError(
        { thresholds: { med_threshold }, signers: [own] },
        key,
      ),
      malformedSigners,
    );
});
