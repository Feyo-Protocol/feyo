# Feyo CLI (development)

Read-only Stellar Testnet checks from Node 22.23.3 or newer. No signing, sending, custody or Mainnet.
The CLI uses the same verification, balance, inspection and request modules as the web app.

From a checkout:

```sh
npm ci
npm --prefix packages/cli run build
npm pack ./packages/cli
npm install @stellar/stellar-sdk@17.4.0 ./feyo-cli-0.0.0-development.tgz
npx feyo --help
```

Commands (each supports `--help` and `--json`):

- `feyo verify HASH --source GADDRESS --destination GADDRESS --amount 12.5`
- `feyo balances GADDRESS`
- `feyo inspect XDR` (local only; do not pass signed XDR to shared terminals)
- `feyo request --destination GADDRESS --amount 12.5`

For issued assets supply both `--asset-code CODE --issuer GADDRESS`. Amounts are exact strings; inspection is not proof of safety and a request link does not send funds. The verifier checks the fixed public Testnet Horizon. Balance reads may use the existing Testnet RPC fallback; RPC cannot enumerate unknown trustlines.

| Exit code | Meaning |
| --- | --- |
| 0 | Verified (verify only), successful read, inspected or created request |
| 1 | Not verified: failed, not found or mismatched payment; unfunded account |
| 2 | Could not check: unavailable network or malformed evidence |
| 3 | Invalid arguments or secret-like input refused |

Check the exit code and `status` together. A successful non-verification command does not prove payment. JSON mode prints one JSON object and no raw input or terminal control characters. Never enter private keys, recovery phrases or sensitive signed XDR; shell history may retain arguments.

Run `npm --prefix packages/cli test` after installing root dependencies. The package test uses a mocked network and a packed installation outside the repository.
