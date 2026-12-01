# Round 3 data model

| Record | Durable identity and relations | Implementation and verification |
| --- | --- | --- |
| Journal account | Immutable ID, currency, account role. Registration tokens, beneficial ownership, explicit parts-per-million share, reporting scope, purpose and optional broker parent are separate fields. Null share is unresolved. | `src/finance/journal.ts`, ownership and broker test in `tests/journal.test.ts` |
| Journal event | Unique event ID and separately unique provider/business keys. Entry list uses signed original-currency minor units. ID is distinct from posting date, recorded timestamp, original activity or value/settlement date. Opening can carry an unknown date. | `journal.ts`, exact posting, date and reversal tests |
| Movement and conversion | Flow reference groups statement-observed sends, credits, refunds and conversions. It does not assign fungible money to future spending. Exchange records preserve source and target amounts, exact decimal execution rate, rate source and optional independently supplied book proceeds. | `operations.ts`, staged and split transfer tests |
| Payroll evidence | Payslip ID, document, bank reference, original paid date, currency, gross, net and line items by work month. Each OT record can retain work date, exact hours, multiplier, rate, calculated and paid amounts. | `payroll.ts`, payroll tests and synthetic JSON |
| Evidence source | SHA-256 of original file bytes is the document ID. A separate source key includes normalized institution, account and bank reference. Provenance links from document and row/page identifier to any journal event. | `evidence.ts`, `tests/evidence.test.ts` |
| Import batch | ID, upload time, document IDs, state and committed event IDs. Pending batches carry zero posted events. Reversal preserves provenance. | `evidence.ts`, `reconciliation.ts` |
| Statement and decision | Institution closing/opening, observed coverage period, separate calculated balance and discrepancy. Decision records carry a timestamp, selected action, related item and optional correcting journal event or prior decision reference. | `reconciliation.ts`, `tests/reconciliation.test.ts` |

The outer browser export remains version 1 with additive `journal.version=2` and optional `evidence.version=1`. Earlier exports without these fields still restore. The app migrates originals once as deterministic `legacy/opening/` and `legacy/event/` IDs, preserving signed balances and legacy reversals. Original entries remain in the export for the legacy form and rollback. Confirmed balances and monthly totals are calculated from the journal. Restore replays journal invariants and validates evidence foreign references and legacy projections. Previous releases can use their original export. A later export containing the new journal is for this release or newer.

SQLite integration tests use a temporary database with versioned DDL, transactions, source uniqueness and external keys. Amounts use validated canonical TEXT to preserve BigInt values without SQLite REAL or signed-64-bit coercion. SQL events store a JSON payload plus searchable constraints and normalized lines. The current PWA is a browser demo and never opens this database. Durable server schema, API, access policies and encrypted recovery require production review.

## V0.2.4 additions

Bank evidence can retain reported running balance, page/row/Y and explicit execution quote with source. Statement documents retain exact closing discrepancy and mismatched locators. Wealth reports hold original account balances without postings. Image observations identify image bytes by SHA-256 and link exact bank evidence at I1. Verified rules retain the originating decision ID, scope and disable timestamp. Existing backups are additive. Statement anchors are ordinary, auditable opening events with explicit source keys and evidence relations.

## Round 5 private schema

Migration `migrations/0001_private_ledger.sql` defines the singleton revision, guarded receipts, chart, events, exact decimal unit postings, source IDs, evidence links and stored-object index. State schema 1 remains the portable archive representation. The journal remains schema 2. Existing evidence and snapshot metadata stay in the authenticated revision. See [database](DATABASE_SPEC.md) and [backup](BACKUP_RECOVERY_SPEC.md).
