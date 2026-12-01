# Aurum architecture

## V0.0 source review

GitHub metadata and selected source/test files inspected on 2026-11-26 UTC. “Push date” comes from repository metadata and indicates recent activity. The upstream suites were reviewed in source and were not executed.

| Candidate | Observed branch head and push date | What the code offers | Decision |
| --- | --- | --- | --- |
| Sure | `e0d9c9c` · 2026-11-26 | Rails account model separates transactions, valuations, trades and balances. Scoped v1 accounts endpoint and ActiveSupport account tests, including holdings materialization. | Borrow modeling ideas. Reusing its implementation would introduce Rails, database and account/sync concerns with AGPL obligations. [Model](https://github.com/we-promise/sure/blob/e0d9c9c/app/models/account.rb) · [API](https://github.com/we-promise/sure/blob/e0d9c9c/app/controllers/api/v1/accounts_controller.rb) · [Tests](https://github.com/we-promise/sure/blob/e0d9c9c/test/models/account_test.rb) |
| Ghostfolio | `9cad9e1` · 2026-11-26 | Account endpoints and Big.js-backed portfolio calculator. The calculator imports Nest, Prisma, FX, snapshots and caching, and regression tests mock several of those services. | Revisit calculator and performance definitions for V0.2. Adopting it in V0.1 would pull in multiple service contracts and AGPL obligations. [Calculator](https://github.com/ghostfolio/ghostfolio/blob/9cad9e1/apps/api/src/app/portfolio/calculator/portfolio-calculator.ts) · [API](https://github.com/ghostfolio/ghostfolio/blob/9cad9e1/apps/api/src/app/endpoints/accounts/accounts.controller.ts) · [Tests](https://github.com/ghostfolio/ghostfolio/blob/9cad9e1/apps/api/src/app/portfolio/calculator/roai/portfolio-calculator-baln-buy-and-buy.spec.ts) |
| Actual Budget | `bdfe00f` · 2026-11-26 | Published `@actual-app/api` package declares Node and browser exports. Account commands use integer cents and API CRUD, with mocked command tests and repository mobile account E2E coverage. | Evaluate the API for a future import adapter. Its budgeting model would still require external portfolio valuations and FX policy in Aurum. [API package](https://github.com/actualbudget/actual/blob/bdfe00f/packages/api/package.json) · [CLI](https://github.com/actualbudget/actual/blob/bdfe00f/packages/cli/src/commands/accounts.ts) · [Tests](https://github.com/actualbudget/actual/blob/bdfe00f/packages/cli/src/commands/accounts.test.ts) |
| Securo | `d818363` · 2026-11-26 | FastAPI account router, SQLAlchemy Decimal amounts and source/status metadata, with daily running-balance API tests. | Revisit import provenance and repayment behavior in V0.2. Direct reuse would introduce Python services, workspace-specific authorization and AGPL obligations. [Transaction](https://github.com/securo-finance/securo/blob/d818363/backend/app/models/transaction.py) · [API](https://github.com/securo-finance/securo/blob/d818363/backend/app/api/accounts.py) · [Tests](https://github.com/securo-finance/securo/blob/d818363/backend/tests/test_account_running_balance.py) |

## Stack and feasibility

The repository started with specifications only. The spike built the React/TypeScript shell with Vite and started the resulting assets in Chromium. Playwright exercises the production build, including its service worker. React 19.3.1 provides built-in state and DOM composition, Vite 7.3.8 builds static assets, Lucide 1.81.0 provides icons, and TypeScript 5.9.3, ESLint 9.39.5 and Playwright 1.65.1 check the implementation.

Native dialog, select and range controls provide focus behavior, keyboard access and simple browser support. A single SVG path and discrete snapshot model make additional chart runtimes unnecessary for this chart. Chart.js and Lightweight Charts offer more scales, rendering and streaming features for future requirements. Big.js or decimal.js are candidates when variable decimal scale becomes necessary. Fixed minor units, BigInt ratios and explicit rounding cover the three prototype currencies. Real authentication is deferred to V0.2. A hosted identity or Auth.js integration would need a server session, an explicit provider/cost review and server-side authorization before production data.

## Boundaries and financial policy

- `src/core.ts` contains currency/valuation and ledger operations with no browser dependencies. `src/fixtures.ts` provides synthetic data. `src/store.ts` serializes version 1 into local storage. The DOM uses hash routes and session storage for demo entry. The service worker caches static files on the same origin.
- Opening balances and entry deltas are stored as base-10 strings of minor units in the original currency. Posting a transfer saves both linked legs together. Partial repayments update the receivable or liability and a same-currency cash account together. Undo posts offsetting entries, preserving the original.
- Positive obligations are subtracted from net worth. Receivables count toward wealth and are excluded from available cash. Broker equity is included once. Its displayed cash and holdings are fixture components used for reference. An archived account is excluded from current valuation; its entries and corrections remain in exports.
- Each line is converted through synthetic SGD rates held as millionths of SGD per currency unit. Round to the target minor unit, half away from zero, before summing. Missing FX is surfaced by the valuation function. Switching presentation currency preserves original records. Dated historical snapshots carry their own rates and fixture cash contributions and market movement. Period change is current total minus the closest snapshot at or before the range boundary. Historical market movement excludes changes after the last historical snapshot and therefore excludes local edits. No return percentage is implied. Cash flow aggregates income and expense entries for the current Singapore calendar month.
- Manual entries carry account, original amount, Singapore date, source and optional note. Duplicate candidates match the exact account, amount, date and kind plus case-insensitive trimmed note. Real imports need stable provider IDs and a reconciliation queue. The prototype has a single-browser storage model. Cross-tab editing and cross-device sync are outside its support.
- Versioned JSON export includes preferences, retained records, correction history and feedback. Restore, attachment handling, multi-currency transfers, realized/unrealized performance, production security and account migration are V0.2+ work.

## Market data boundary

Current rates, broker balances and holdings are synthetic fixtures. The prototype has no live providers. Before V0.3, verify Moomoo and Tiger Singapore eligibility, read-only permissions, API access and costs. Assess quote and FX display, caching and redistribution rights independently of software licenses. Retain manual import as a fallback.

## V0.2 alpha.1

`src/ledger.ts` validates capture intent and builds canonical posting groups. Loan, repayment, cash transfer and investment-funding legs share an ID and preserve equity in the original currency. Compare linked transfers as complete pairs. Reversals reference their original IDs so a fully reversed record can be re-entered. Dated balance updates calculate a compensating delta against the balance through the selected day. Investment dividends and fees affect investment equity and are reported separately from household cash savings. Categories preserve the input classification. Imported rows record CSV provenance. Archived accounts retain entries and snapshots.

Local snapshots store date, UTC recording timestamp, each account’s minor units and fixture FX ratios at capture. The chart can display past local snapshots with adequate currency rates, with the latest saved reading on a given day replacing that day's historical point. Today's point is the current read. Sample attribution stops at the last covered fixture point; it excludes changes after the final fixture. Brokerage cost and unrealized performance are standalone synthetic market data. They are not balances to add to net worth.

Version 1 local exports from V0.1 remain readable. Validation now checks record shape and relationships with Zod. New fields are additive. CSV uses Papa Parse and converts rows in memory before a one-write confirmation. See [security architecture](SECURITY.md) for the future identity boundary, private persistence and encrypted backup gates.

## Round 3 journal and evidence

The modular monolith keeps one financial write path through `append()` plus an independent repository interface. React capture still runs as a synthetic demo; labeled legacy operations are converted into append-only balanced events. Structured evidence confirmation uses the same validator and updates the synthetic document atomically with provenance and decisions. Account values and cash-flow reports use the journal. See [data model](DATA_MODEL.md), [ledger](LEDGER_SPEC.md), [import](IMPORT_SPEC.md), [reconciliation](RECONCILIATION_SPEC.md) and [valuation](VALUATION_SPEC.md).

SQLite is the tested durable local candidate for a single-user private instance: atomic transactions, primary and foreign keys, unique provider IDs, portable independent backups and zero license fee. Native `node:sqlite` requires current Node.js. Exact minor units serialize as canonical TEXT and arithmetic stays in the domain. Postgres is a future alternative if hosted concurrency or operational constraints warrant it. It supports transactions and NUMERIC, at the cost of an additional service and backup discipline. Neither database is deployed to the cloud.

## V0.2.4 document intelligence

Format adapters live in `src/finance/documents`, connecting PDF.js positional text to the existing evidence schema. `history.ts` validates documentary period coverage and controls explicit anchors. `transfer-plan.ts` produces verified groups for existing append-only movements, and `review.ts` handles atomic bulk decisions and narrowly scoped suggestions. The deployable ZIP is generated from an allowlist of Vite output by `scripts/package-static.py`.

## V0.3-alpha.1 private cloud layer

Workers serves the online private build and gates API requests using Access JWT plus owner-subject authorization. D1 persists one revisioned and fully validated workspace with append-only relational mirrors for the journal and evidence. Immutable originals live in private application-encrypted R2. The browser keeps private state in memory, uses exact revision checks and restores from the primary. The demo stays isolated and remains the deployed baseline. See [database](DATABASE_SPEC.md), [API](API_SPEC.md), [backup](BACKUP_RECOVERY_SPEC.md), [performance](PERFORMANCE_SPEC.md) and [release](RELEASE_SPEC.md). Hosting, capacity and real data acceptance are pending.

## 纯本机私人工作区

静态构建可以独立运行私人工作区。共用账本路由在本机直接执行；Worker 入口仍负责原有 Access、网络及权限验证。浏览器使用 sql.js 的 SQLite 和与 D1 相同的迁移、账本、报表及凭证逻辑。每次写入从同一修订的 SQLite 快照工作，将加密后账本、原件一起在 Dexie 事务中更新。事务内比较快照代号，拒绝其他标签页的并发覆盖。只在成功落盘后显示提交。每次保存重写状态快照，设备容量需单独验收。

本机密码通过 PBKDF2-SHA-256 派生不可导出的 AES-256-GCM 密钥。每次加密有新的随机 nonce，认证上下文区分账本修订、原件和备份。浏览器只持久化密文和必要索引。密钥在内存中随锁定和关闭会话失效。清除站点数据后需从独立备份恢复。

本机可下载分段加密 ZIP，继续读取旧版 .aurum 和 Worker 分段 ZIP。加密分段包含逻辑账本、原件、凭证和纠错规则。逐段验证顺序、内容和原件哈希，在独立的 SQLite 上重新计算报表投影。替换前重新验证本机密码，事务内保存恢复点并提交新账本。ZIP 解析可超过旧单体格式的 64 MiB 上限，SQLite 快照仍独立保护。 [验收记录](docs/IMPORT-PROGRESS.md)

### 验收版本的私人数据路径

本机与 Worker 使用同一财务确认及报表代码。券商结单按报告账户和原币各映射独立现金账户。确认以账本期初、结单逐笔余额、成交与结算引用、以及成对换汇为依据。成交日保留在分录，现金和持仓在券商结算日入账。价格成本和汇率归因分开记录。旧的单账户结单和既有分录仍可读取。

日期行情接口接收按日、来源和精度记录的原币证券价与汇率。手工 CSV 与账本一起加密保存，缺少精确日期的输入时无归因值。市场页的已授权报价只作当前显示和参考估值，历史财报使用已确认的日期行情。自选进入私人工作区，名称检索只读取公开证券目录并在浏览器内完成。

zip.js 在支持的浏览器中可流式写入来源私有文件系统，其他浏览器使用 ZIP Blob。恢复校验把原件密文逐份存入暂存表，确认后原子交换原件、账本与恢复点。旧 .aurum 与 Worker ZIP 保持兼容。此优化不改变 SQLite 的原子快照提交。
