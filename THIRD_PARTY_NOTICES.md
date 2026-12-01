# Third-party notices

| Shipped package | License and notice |
| --- | --- |
| React 19.3.1 | MIT · [notice](licenses/react.txt) |
| React DOM 19.3.1 | MIT · [notice](licenses/react-dom.txt) |
| Lucide React 1.81.0 | ISC and MIT for Feather-derived portions · [notice](licenses/lucide-react.txt) |

The bundled React DOM scheduler dependency also uses MIT ([notice](licenses/scheduler.txt)). Tooling package versions are recorded in `package-lock.json`. Their licenses ship with their packages. Dependency license notices must accompany redistributed software where required.

The original architecture review used the projects below. The bank import adaptations are listed separately.

- Sure · [AGPL-3.0](https://github.com/we-promise/sure/blob/main/LICENSE)
- Ghostfolio · [AGPL-3.0](https://github.com/ghostfolio/ghostfolio/blob/main/LICENSE)
- Actual Budget · [MIT](https://github.com/actualbudget/actual/blob/master/LICENSE.txt)
- Securo · [AGPL-3.0](https://github.com/securo-finance/securo/blob/main/LICENSE)

Market and FX fixtures are synthetic. Open-source software licenses do not grant access to provider data or rights to redistribute it.

- Zod 4.6.7 · MIT · [notice](licenses/zod.txt)
- Papa Parse 5.7.1 · MIT · [notice](licenses/papaparse.txt)

## Round 4

The static build includes Mozilla PDF.js `pdfjs-dist` 5.4.624 (Apache-2.0), including its worker and [license](public/licenses/pdfjs.txt). The optional local OCR script calls a separately installed Tesseract executable. The browser bundle does not distribute Tesseract or the ReportLab/Pillow fixture-generation tools.

## Round 5 additions

`jose` 6.2.3 (MIT) verifies signed Access claims in the Worker. The pinned Wrangler 4.168.0 and Workers types 5.20261127.1 (MIT or Apache-2.0) support local binding verification. Wrangler brings Miniflare 5.20261123.1-beta (MIT) to the local integration harness. These development tools are outside the distributed static ZIP. Moomoo API documentation was consulted for wire compatibility and authentication. No broker-supplied UI assets or account data are used. Market data terms require separate acceptance before any live feed.

## Round 6 license review

`npm sbom --sbom-format spdx --omit=dev` enumerated 11 installed runtime components on Linux beyond the private Aurum project itself. No dependency or lockfile package version was added. The component declarations were MIT, ISC for Lucide, and Apache-2.0 for PDF.js. Browser builds retain the existing PDF.js license file. Re-run the inventory on the actual distribution target and review bundled notices and optional binary components before commercial distribution. Verify market-feed rights independently. No public license or ownership change is created by this review. [Portability and software assets](docs/PLATFORM_PORTABILITY.md)

V0.7 adds fflate 0.8.3 (MIT) for assembling an uncompressed ZIP of already encrypted backup segments in the browser. The shipped copy retains the [MIT notice](public/licenses/fflate.txt). The backup module has no network service or codec worker.


The V0.8 staging gate uses `@sparticuz/chromium` 158.0.0 (MIT) as a test-only dependency. Chromium and its upstream notices remain in the development package. The Worker and PWA do not distribute the CI browser.

## Bank import

- `bank_statement_parser` `5ffeade0` · MIT · [notice](public/licenses/bank-statement-parser.txt). Adapted the continuation-row boundary and header-to-field mapping from `src/ocbc_dbs_statement_parser/main.py` to PDF.js columns and exact integer balances. Retained Aurum's explicit date range and validation. Python, Camelot and pandas are outside the distribution. [Pinned source](https://github.com/seahyc/bank_statement_parser/blob/5ffeade0be3468cae845b95c06f2c8a452c0b1f3/src/ocbc_dbs_statement_parser/main.py)
- Actual Budget `bdfe00f0` · MIT · [notice](public/licenses/actual-budget.txt). Adapted `strictIdChecking` from `accounts/sync.ts` so different explicit imported IDs stay distinct. Amount-only matches cannot post or merge Aurum evidence. The Actual application, database and CRDT code are outside the distribution. [Pinned source](https://github.com/actualbudget/actual/blob/bdfe00f03b4d4c03af4fae154f84f88359c3ad78/packages/loot-core/src/server/accounts/sync.ts#L900)
- Monopoly `6f7e6881` · AGPL-3.0. Consulted bank and provider structure. The distribution contains no Monopoly code or models. [Pinned license](https://github.com/benjamin-awd/monopoly/blob/6f7e688125a556cc191b221e42568644e47a3740/LICENSE)
- Tesseract.js 7.0.0 and Tesseract Core 7.0.0 · Apache-2.0. The local worker and core retain [JS](public/licenses/tesseract-js.txt), [core](public/licenses/tesseract-core.txt), [worker](public/licenses/tesseract-worker.txt) and [runtime dependency notices](public/licenses/tesseract-dependencies.txt). [Upstream source](https://github.com/naptha/tesseract.js/tree/a1ca80d)
- English integer LSTM data · npm distribution package `@tesseract.js-data/eng` 1.0.0 (MIT package metadata), with [Apache-2.0 model license](public/licenses/tesseract-model.txt). The worker, core and English model are served from the application origin. [Model repository](https://github.com/tesseract-ocr/tessdata_best)

## On-device private ledger

- Dexie 4.4.4 · Apache-2.0 · [notice](public/licenses/dexie.txt).
- sql.js 1.17.0 · MIT · [notice](public/licenses/sql-js.txt). Bundles SQLite as WebAssembly. SQLite itself is public domain.
- fast-check and fake-indexeddb are development-only packages. Their licenses are shipped with their packages; they are outside the static runtime.
- Beancount · GPL-2.0. Balance assertions and explicit accumulated-versus-observed differences used as a design reference. The Aurum implementation uses its existing exact-minor-unit journal and checks each printed balance as well as the period total. The distribution contains no Beancount code. [Pinned balance checks](https://github.com/beancount/beancount/blob/9747213802acb733ce53acc6e963f5961f47d6cd/beancount/ops/balance.py)

- zip.js 2.25.0 · BSD-3-Clause · [notice](public/licenses/zip-js.txt). Reads and writes encrypted archive segments locally without an external worker.
- decimal.js 10.6.0 · MIT · [notice](public/licenses/decimal-js.txt). Used for return factors, XIRR and proportion calculations. Money postings and lot costs retain exact integer arithmetic.
- Investment implementation references. Ghostfolio `cea3a9e` (AGPL-3.0), Wealthfolio `348ab5d` (AGPL-3.0) and Portfolio Performance `024294d` (EPL-1.0). Consulted portfolio performance and currency attribution, valuation/flow separation and IRR bracketing respectively. Aurum implements its own business rules and distributes none of their code. [Ghostfolio](https://github.com/ghostfolio/ghostfolio/blob/cea3a9e/apps/api/src/app/portfolio/portfolio.service.ts) · [Wealthfolio](https://github.com/wealthfolio/wealthfolio/blob/348ab5d/crates/portfolio-engine/src/measure.rs) · [Portfolio Performance](https://github.com/portfolio-performance/portfolio/blob/024294d/name.abuchen.portfolio/src/name/abuchen/portfolio/math/IRR.java)
- Fuse.js 7.1.0 · Apache-2.0 · [notice](public/licenses/fuse-js.txt). Matches symbols and company names entirely in the browser.
- The U.S. listing directory contains ticker, issuer name and exchange from the SEC's published ticker association file. The SEC directory is refreshed separately from quote authorization and may lag exchange changes. The client never sends search text to the SEC. [SEC data](https://www.sec.gov/files/company_tickers_exchange.json) · [SEC published dataset guidance](https://www.sec.gov/about/developer-resources)
