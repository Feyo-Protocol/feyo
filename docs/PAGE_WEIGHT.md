# Initial JavaScript weight — PR #143

Measured with Node 22.23.3 and Playwright 1.56.1 pinned Chromium on Debian 12. Baseline: untouched merged main `ae6cfde088956be2f862a8970f645e520219b0f2`; revised implementation sample: completion commit b8cd2d1 in this PR, before the later narrow-wrap/navigation corrections. Final gate logs print and enforce the final-head weights; chunk grouping can vary slightly between builds. Each route uses a cold context, default desktop viewport and production server; unique script response bodies are counted after network idle. Gzip values are reproducible local gzip compression, not HTTP overhead or later tool downloads. Both builds serve local font assets. No live wallet/network payment was involved.

| Route | Before raw bytes | After raw bytes | Before gzip bytes | After gzip bytes | Gzip limit |
| --- | ---: | ---: | ---: | ---: | ---: |
| `/` | 469833 | 469833 | 141511 | 141512 | 150000 |
| `/docs` | 497963 | 498617 | 150581 | 150745 | 160000 |
| `/app` | 1390612 | 1333509 | 368050 | 359202 | 365000 |
| `/app/requests` | 1403415 | 1342750 | 372399 | 362497 | 370000 |
| `/app/inspect` | 794583 | 790293 | 226080 | 224651 | 235000 |

The workspace initially sends 57,103 fewer raw JS bytes (4.1%) and 8,848 fewer gzip bytes (2.4%) while adding onboarding and alerts. This is a modest measured reduction; the Stellar SDK remains a large cost. Further chunking needs a separate review. Landing/docs do not load the Stellar XDR implementation; the measurement command checks its retained XDR error strings as a regression canary, not a complete bundle-provenance proof.

Optional tools load on interaction. A failed load shows a retry. The saved-attempt presence warning runs eagerly, saved path/claim records automatically open their recovery tools, and classic payment controls load after connection and run their original checks before enabling authorization. None of these loading retries submits a payment. Existing refusal/interlock tests remain required.

CI installs the pinned Chromium/Firefox/WebKit engines and runs a phone profile. The matrix covers landing, docs, requests, public receipts and inspection. Each Chromium-only suite is listed with its fixture limitation in CONTRIBUTING/config; no automatic test retries were introduced. CI run timings and three consecutive final-head results are recorded in the PR review after observed, not invented here.
