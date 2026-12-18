# Parser fuzzing

`tests/fuzz.test.ts` exercises the untrusted-input boundaries without adding a dependency or contacting a live service. The default run is part of `npm test`: it uses the fixed seed `0x105f3e70` and 100 generated cases per property. Failures report the seed, iteration, original input and a greedily shrunk input so the case can be repeated.

To reproduce a report, use its seed:

```powershell
$env:FEYO_FUZZ_SEED = "123456"
npm run test:fuzz
```

Run more cases locally by setting `FEYO_FUZZ_ITERATIONS` (up to 100000):

```powershell
$env:FEYO_FUZZ_SEED = "123456"
$env:FEYO_FUZZ_ITERATIONS = "10000"
npm run test:fuzz
```

In bash, prefix the command with `FEYO_FUZZ_SEED=123456 FEYO_FUZZ_ITERATIONS=10000` instead. Keep fixed CI cases fast and deterministic; longer exploratory runs are manual. New parsers should get at least two properties: malformed-input totality and an invariant or round-trip property for accepted values. Parser failures that could misdirect or duplicate a payment must be reported privately first using `SECURITY.md` before a public fix is described.
