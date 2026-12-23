# Feyo Testnet check action (draft)

This composite action checks one exact Testnet payment or a minimum balance.
It does not send, sign, fund or modify payments. Configure Node 22 before using
it. It installs locked dependencies and compiles the checker inside the action.
No secret or write permission is required.

```yaml
permissions:
  contents: read
steps:
  - uses: actions/checkout@v4
  - uses: actions/setup-node@v4
    with:
      node-version: "22.23.3"
  - id: check
    uses: ./packages/github-action
    with:
      mode: payment
      hash: ${{ vars.TESTNET_TRANSACTION_HASH }}
      source: ${{ vars.TESTNET_SOURCE }}
      destination: ${{ vars.TESTNET_DESTINATION }}
      amount: "1"
      asset: native
      wait_seconds: "30"
```

For `mode: balance`, pass the account as `destination`, a positive minimum
`amount`, `asset: native` or `asset: issued`, and for an issued asset pass
the exact `asset_code` and `issuer`. Asset identity includes the issuer.

Outputs are `status` (`verified`, `mismatched`, `not_found`,
`unavailable`, or `invalid`) and `verified` (true only for verified).
All statuses except verified fail the step by default. Setting
`fail_unavailable: "false"` allows the step to proceed for unavailable only;
the caller must inspect `status` and must never treat that as verification.
Only fixed internal status strings are written to logs, outputs and job
summary. There is no shell interpolation of input values.

This is an unverified draft. Local fake-Horizon test code has been added, but
the local fake-Horizon workflow is configured to invoke the composite action in both modes and exercise the checker core. It has not been run. A separate unexecuted CLI fixture asserts mismatch, missing and unavailable statuses and that supplied ledger command text is not emitted; CI evidence and further review remain outstanding. No tests or builds have been run.
