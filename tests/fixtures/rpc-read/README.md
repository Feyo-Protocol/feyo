# Recorded public Testnet read fixtures (#99)

Raw HTTP JSON bodies captured on 2026-12-19 UTC, without a wallet, signing, funding, or submission. Account addresses are public Testnet addresses from the previously published Feyo Testnet transaction hash `7bd870bbed9ba5f576783b1c1719bb74c3c26aafdd1320e41eda34e60d9aab94`. No private keys, signed envelopes, or authorization data are included.

| File pair | Horizon GET /accounts/<account_id> (latest-ledger header) | RPC POST getLedgerEntries (latestLedger) | Matching last-modified ledgers |
| --- | --- | --- | --- |
| horizon-account.json / rpc-account.json | 10:03:42 UTC, 6330193 | 6330194 | Account 6312378; FEYO trustline 6312378 |
| horizon-recipient.json / rpc-recipient.json | 10:05:07–08 UTC, 6330210 | 6330211 | Account 6312379; FEYO trustline 6312378 |

Both requests target the canonical endpoints `https://horizon-testnet.stellar.org` and `https://soroban-testnet.stellar.org`. RPC request parameters are the returned account and exact FEYO trustline keys, with jsonrpc 2.0 and id 1. The exact issuer is present in each Horizon record. The two FEYO response snapshots are one ledger apart; the matching last-modified ledgers establish that the corresponding entries did not change. The recipient has another trustline not requested by RPC; parity is only asserted for the requested asset. Horizon omits false clawback flags; the normalized RPC result exposes false. Full authorization implies permission to maintain liabilities. The two FEYO captures have zero sponsorship/liabilities and one Ed25519 master signer; these are recorded values, not synthetic nonzero samples. A separate recorded offer account below exercises nonzero liabilities. Unsupported signer types remain fail-closed.

`rpc-fees.json` is the unmodified response to `{"jsonrpc":"2.0","id":1,"method":"getFeeStats"}`, recorded at ledger 6330212. This is an inclusion fee estimate, not a settled fee.

Tests replay recorded public JSON. Failure cases deliberately alter transport/status or XDR and are mocked, not live observations.

The additional `horizon-offer-account.json` / `rpc-offer-account.json` pair was selected from public Testnet offer activity on the same date (transaction hash `8d068f6c1dea065c8fcf68b5a345a8b7dc986759b357fcb4ef6a11c7b26db3be`). It contains native selling liabilities of 400.0000000 and USDC buying liabilities of 37.3199600, both recorded (not generated). Both account and requested trustline match the last-modified ledger 6330247; RPC observed ledger 6330264; Horizon header 6330263 at 10:09:33 UTC. The synthetic edge-case test separately exercises nonzero sponsorship counts, a weighted additional Ed25519 signer, flags and nonzero liabilities; it is not presented as a network recording.
