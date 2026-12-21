# Python Testnet payment verifier (development)

Python 3.11+, standard library at runtime. Install locally with `python -m pip install ./packages/verifier-python`.

```python
from feyo_verifier import verify_payment

result = verify_payment(
    "ab" * 32,
    "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
    125000000,  # 12.5 XLM, integer stroops
    {"type": "native", "code": "XLM"},
)
print(result["status"])
```

Use exact positive integer stroops, never float. Issued assets require
`{"type": "issued", "code": "USDC", "issuer": "G..."}` with the full
issuer address. A successful unrelated transaction is not proof of payment.
The result statuses mirror the TypeScript verifier; only `verified` means a matching
operation was observed. No code signs, sends or uses Mainnet. A stored result
does not replace fresh independent verification. The fixed Testnet HTTPS transport
does not follow redirects; it has a time budget and bounded body size.
The private fixture-only transport argument is used by offline tests.

Run shared fixture tests from the checkout after installation:

```sh
python -m unittest discover -s packages/verifier-python/tests
npm test
```
