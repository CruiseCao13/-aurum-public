# Aurum — a finance app in need of a rescue mission 🛟

I wanted to spend less time entering transactions into spreadsheets. Somehow I ended up spending more time debugging a finance app than doing my finances.

Aurum is a local-first personal finance PWA for desktop and iPhone. This public repository is an independent, screened source snapshot for community collaboration. The four real-world blockers are tracked in **[Help wanted: Issue #1](https://github.com/CruiseCao13/-aurum-public/issues/1)**.

## Try it locally

Requirements: Node.js 24+, npm. Clone or download this repository, then run:

```sh
git clone https://github.com/CruiseCao13/-aurum-public.git
cd ./-aurum-public
npm ci
npm run build
npm run preview -- --host 127.0.0.1 --port 3000
```

Open http://127.0.0.1:3000 and choose Enter demo. Only use synthetic data in this public preview. For the on-device encrypted ledger, stop the preview, run `npm run build:local`, then restart the preview on the same port. A separate browser profile is recommended to avoid confusing storage from different editions. For development: `npm run dev`.

**Build status and downloadable preview:** [GitHub Actions](https://github.com/CruiseCao13/-aurum-public/actions). A successful Public preview build run provides the static demo and local-ledger ZIP artifacts. Extract an artifact, serve its contents at the root of a local HTTP server (e.g. `python -m http.server 3000 --bind 127.0.0.1`), and open the URL above. The artifacts are available only after a successful CI run. There is no public hosted demo URL yet.

## Pick your boss fight

| Problem | Where to start |
| --- | --- |
| Live quotes | `src/QuotePanel.tsx`, `src/server/market-vault.ts`, provider modules |
| Fuzzy search | `src/MarketSecuritySearch.tsx`, `src/finance/security-search.ts` |
| Persistent favorites | `src/WorkspaceMarkets.tsx`, `src/local/vault.ts`, storage and client modules |
| Bank/broker imports | `src/UnifiedImportPanel.tsx`, `src/finance/documents/`, reconciliation and journal modules |

## Synthetic test corpus

The repository contains PDF, CSV, JSON and PNG regression fixtures under [tests/fixtures](tests/fixtures/), including POSB, DBS, OCBC, Tiger, moomoo and a synthetic payslip. Public demo samples are in [public/samples](public/samples/). No live account access is needed. The U.S. securities catalogue is SEC-derived listing metadata, not live market prices.

```sh
npm run typecheck
npm run lint
npm test
npx playwright install chromium
npm run test:e2e
```

Use the local test configuration for any Worker experiments. Do not deploy or apply remote migrations. Do not enter production credentials or actual account data. The original private deployment configuration and historical screenshots have deliberately not been included.

## Contribute

Fork, create a branch, reproduce a problem, add a regression test and submit a PR. One good diagnosis or focused fix is welcome. See [CONTRIBUTING](CONTRIBUTING.md), [SECURITY](SECURITY.md) and [publication status](PUBLICATION_STATUS.md).

MIT for original project code; third-party materials retain their own licenses (see [notices](THIRD_PARTY_NOTICES.md)). This does not grant any rights to live financial data. This is an experimental app, not a production-ready financial system.
