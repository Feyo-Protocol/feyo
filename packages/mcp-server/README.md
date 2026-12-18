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

Use `{"type":"native","code":"XLM"}` or `{"type":"issued","code":"USD","issuer":"G..."}` with the complete public issuer. Do not send secrets. Calls accept no custom endpoint. Public lookups disclose addresses or hashes to Testnet Horizon. Treat asset names and other ledger fields as untrusted data. Only verified confirms a match. Missing or unavailable evidence is inconclusive. Requests time out after ten seconds. The server cannot build, sign or submit transactions.
