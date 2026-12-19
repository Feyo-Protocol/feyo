# PR #107 — deferred live integration evidence

On 2026-12-19 the maintainer instructed completion and merge after automated safety checks and green CI, deferring the real test-anchor sign-in (#93) and real-phone scan (#95). **Both observations are unperformed, not passed.** Fixture signatures, independently decoded QR samples and mocked browser tests do not replace these observations. This acceptance decision preserves contributor history; it does not confirm Drips allocation.

## Test anchor sign-in

1. On the deployed HTTPS Testnet workspace, record the deployment commit, browser and installed wallet versions. Use only a test account. Confirm the wallet shows Stellar Testnet; never provide a seed or private key.
2. Explicitly load test-anchor information. Confirm supported assets, limits and fees are shown without starting a deposit or withdrawal.
3. Choose sign-in, review the authentication-only challenge and explicitly authorize it in the installed wallet. Record success/failure and whether the production connection policy permits the exchange. Do not capture a token, challenge/signed XDR, private key or personal details.
4. Disconnect and switch accounts; confirm authentication is cleared. Check declined signing, unavailable service and cancellation leave no false success. If compatibility fails, record a blocker rather than claiming live readiness.

## Real phone QR scan

1. Record deployment commit, phone OS, camera app and browser versions. Use nonsensitive Testnet request details.
2. Show native and issued request QR codes and a receipt QR. Scan with the phone's normal camera. Check each opened link's exact recipient, issuer, amount and hash as applicable. Confirm request review is required and receipt claims still require an independent check.
3. Where supported, deliberately start in-app scanning; confirm its active indicator and that cancel, successful scan, navigation and backgrounding release the camera. Verify denied/unsupported access provides the fallback explanation.
4. Record a redacted outcome or recording with no wallet credentials, token, signed envelope or sensitive account history. An ordinary camera scan does not prove every browser supports BarcodeDetector.

Keep these results separate from fixture CI and update the handoff when observed. A funded path transfer or broader wallet compatibility needs a separate explicitly approved flow; none is established by this follow-up.
