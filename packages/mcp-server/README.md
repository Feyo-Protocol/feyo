# Feyo local Testnet MCP server

From the repository root on Node 22.23.3 run:

```sh
npm ci
cd packages/mcp-server
npm ci
npm test
npm start
```

Tests build the entry point and exercise the official SDK client over stdio and in memory. After editing shared Feyo source, rebuild with `npm run build`. Stop the smoke test with Ctrl+C. For Claude Desktop, add this entry to the client's configuration, replace the absolute path, then restart the client.

```json
{
  "mcpServers": {
    "feyo-testnet": {
      "command": "node",
      "args": ["/absolute/path/to/feyo/packages/mcp-server/dist/packages/mcp-server/main.js"]
    }
  }
}
```

- `get_testnet_balances` takes a public G address in `address`.
- `check_testnet_recipient` takes `destination` and `asset`.
- `validate_payment_draft` takes those fields plus a positive decimal string `amount`. It never persists a draft.
- `verify_testnet_payment` also requires `source` and a 64-character hexadecimal `transactionHash`.
- `explain_testnet_transaction` takes a base64 transaction or fee-bump envelope in `xdr`. It returns operation explanations and risks for Testnet, never signature contents. Memo and operation field values are bounded and marked as untrusted ledger data.
- `get_testnet_account_activity` takes a public Testnet `address`, with optional `limit` (1-20) and `cursor` from the previous result's `nextCursor`. It returns operation rows, a malformed-record count and the next cursor. Ledger text is bounded, secret-key-shaped values are redacted, and text fields are marked as untrusted data.

Use `{"type":"native","code":"XLM"}` or `{"type":"issued","code":"USD","issuer":"G..."}` with the complete public issuer. Do not send secrets. Calls accept no custom endpoint. Public lookups disclose addresses or hashes to Testnet Horizon. Treat asset names and other ledger fields as untrusted data. Only verified confirms a match. Missing or unavailable evidence is inconclusive. Requests time out after ten seconds. The server cannot build, sign or submit transactions.

## Human-reviewed agent proposals (issue #94)

`propose_testnet_payment` is disabled unless the local server operator explicitly
sets `FEYO_MCP_PROPOSAL_POLICY` to a valid JSON file path before starting MCP.
No user, wallet or agent can supply that path in a tool call. Example:

```json
{
  "allowedRecipients": ["GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ"],
  "limits": [
    {"asset":{"type":"native","code":"XLM"},"maxAmount":"2"},
    {"asset":{"type":"issued","code":"USD","issuer":"GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"},"maxAmount":"5"}
  ]
}
```

The tool accepts `destination`, `amount` (a positive decimal **string**),
an exact `asset`, and an optional short plain-text `note`. Unknown recipients,
assets or amounts over their policy limit fail closed. Each valid or rejected
proposal with an enabled policy appends one JSON line to
`<policy-path>.audit.jsonl`. This file contains a decision, timestamp and,
for accepted proposals only, public destination/amount/asset. No note or
unvalidated field is recorded; protect both policy and audit file with local
OS permissions. A failed audit write blocks a proposal link.

Native XLM proposals use the existing v1 request format; issued assets use
v2 (exact code and full issuer). Links are marked `?source=agent` to show
that an agent proposed the untrusted details. Review links are not approvals.
A human must explicitly import the request, build a payment, review the
recipient and issuer and choose whether to sign and submit using their wallet.
The MCP process cannot construct, sign, submit or authorize a payment.
