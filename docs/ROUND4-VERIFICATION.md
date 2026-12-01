# V0.2.4 verification and acceptance

Round 4 starts from PR #3 at `f98ab4d`. All PDF, CSV, image and OCR data in this release are synthetic and independently generated. This corpus establishes compatibility with its explicitly supported layouts only.

| Gate | Definition | Measured result on the checked-in corpus |
| --- | --- | --- |
| POSB row extraction and coverage | Compare reference, transaction/posted/value dates, signed amount, currency, description, running balance and page/row against independently specified expected tuples. Require every labeled row. | 4/4 exact, 4/4 covered, 0 extra rows. Second page and identical-value distinct references exercised. |
| DBS anomaly detection | Keep independently supplied end and row values, identify both anomalies, and post zero rows from the flagged statement. | 1/1 anomalous document held. Closing equation differs by exactly one minor unit. |
| OCBC and SMRT | Require all labeled positions and payroll lines, retain their currency or work period, and validate net pay. | 3/3 wealth positions and 4/4 payroll lines extracted. Arrears and different work periods retained. |
| Match accuracy and coverage | TP/(TP+FP) for accepted groups, TP/(TP+FN) for labeled eligible groups. False match gate is zero explicit negative groups linked. | 4/4 precision, 4/4 eligible coverage, 4/10 candidate groups accepted, 0/6 false matches. Simple, split, merged and explicit FX cases. Size, counterparty, date, duplicate credit, missing FX and incorrect FX negatives. |
| Three-format evidence | One labeled event appears in the PDF, CSV and original OCR image. All three links lead to a single posting; wrong hash or amount yields no image link. | 1/1 three-format event linked. 0/2 deliberately invalid observations linked. OCR-only batch posts zero transactions. |
| Anchor and history | An exact, first statement requires separate user acceptance; prior, duplicate, future or failed reconciliations cannot substitute another opening. Missing days/months return no invented balance. | Verified by domain and browser tests. The fixture reads SGD 1,175.14 on 2 Nov and SGD 1,551.54 at closing. |
| Bulk review and rules | All-or-none batch mutation; defer changes no balances. A rule match remains an unposted suggestion until a user confirms it. | Verified by domain and browser tests, including exact scope, restore, disabling and undoing the origin decision. |

These counts use small deterministic fixtures. They are not estimates of real-world bank, payroll or OCR accuracy. Further acceptance requires a broader synthetic layout corpus and separate authorized institutional compatibility review. Tiger/Moomoo, alternate layouts or scanned statements, many-to-many transfers and FX execution on a date other than the outbound posting are outside the supported scope. Human suggestions at automation Level 1 always require explicit confirmation.

## Reproduction

- Build and unit suite with Node.js 24.22.3. Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.
- Browser regression with Chromium 156.0.8078.79 (desktop and 390×844 viewport) and Playwright Linux WebKit 27.2 (390×844 viewport). Run `CHROMIUM_PATH=/usr/bin/chromium AURUM_WEBKIT=1 WEBKIT_PATH=… npm run test:e2e`.
- Run `python scripts/ocr-evidence.py tests/fixtures/round4/receipt.png | cmp - tests/fixtures/round4/receipt-ocr.json` with Tesseract 5.5.0.
- Run `python scripts/package-static.py /path/to/aurum-v0.2.4-cloudflare.zip`. The packager rejects maps, source files, credentials, unexpected public content and symlinks. The checked ZIP has root `index.html` and a same-origin PDF worker.
- See [mobile and desktop captures](round4/screenshots), [browser run](round4/browser-tests.txt), [unit run](round4/unit-tests.txt), [ZIP checks](round4/package-check.txt), and [private deployment](PREVIEW.md). Browser captures are actual rendered viewports. Real iPhone standalone and authenticated Cloudflare deployment are separate checks.

## Final run

Lint, type check and production build succeeded. The complete suite passed **39 unit/integration and 45 browser runs** (13 previous and 2 new cases per browser project). The packaged ZIP was extracted to a clean directory and served using a plain static HTTP server. Chromium loaded V0.2.4, fetched the bundled PDF worker with HTTP 200, and extracted the second-page row P2:R1 from the synthetic statement. See [the archive smoke log](round4/archive-smoke.txt).

ZIP SHA-256 `127e1d96ee1bb800f56eba40ae143da631ca0f92e1a0e58c1d1e270d4d54bb38`.
