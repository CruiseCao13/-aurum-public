# Aurum ledger specification

## Baseline audit and migration decision

PR #2 at `4190509` uses `core.ts` account openings and signed deltas. `ledger.ts` groups transfers as exactly two same-date, same-currency legs. CSV duplicate checks use visible fields and cannot distinguish two legitimate bank rows with identical date, merchant and amount. `store.ts` validates JSON and replaces a browser-local document, with no database transaction or provider-ID constraint. Historical snapshots contain fixture or captured rates but do not establish statement coverage. Existing tests reproduce the old contract and remain regression tests.

Keep existing releases and version-1 exports. An independently versioned journal migrates legacy opening balances to balanced equity entries, and legacy operations to balanced events. Original IDs and export data remain available. Missing opening dates remain explicitly undated. Do not infer bank references, settlement dates, ownership or source links. New provider data must use the new journal ingestion path. Use BigInt minor units as decimal strings in persistence and fixed exact ratios for rates. Preserve distinct transaction, posting, value and settlement dates.

Operations are appended atomically. Posting and replay use the same invariant validation. The PWA uses one synthetic demo document while local SQLite integration tests exercise transaction rollback and uniqueness. Production storage and authorization are separate gates.

## Entries and safeguards

Positive posting is a debit and negative posting is a credit. Each transaction balances independently **in every original currency**. The engine rejects unbalanced groups, missing chart references, existing source IDs with a different event ID and changed payload for an existing event ID. An exact repeated operation is a no-op. Event arrays are appended only. Corrections append a reversal and a replacement with a reference to the original. A historical undo preserves the original financial date and has its own later recorded timestamp.

- Opening: owned asset/liability against opening equity. Legacy opening has no known calendar date and remains explicitly undated.
- Income/expense: source account against its corresponding income/expense account. Unknown debits or credits go to an item-specific suspense account, preserving the observed bank balance.
- Transfer: direct same-currency pair, or send to per-flow/per-currency transit, then settle into the receiving account or refund into an account. Multiple sends or credits share a flow. Transit cannot become negative as of any date. The model supports cross-period and mixed-currency flows. The automatic matcher implements only the strict subset described in [reconciliation](RECONCILIATION_SPEC.md).
- FX: source transit → source exchange clearing and target exchange clearing → target transit. Two currencies never sum against each other. Given independently supplied book proceeds, separately book the target-currency difference. Fees are standalone expense events. Execution rate must reconcile to the observed receipt at currency minor-unit precision using half-away-from-zero rounding.
- Loan: cash versus receivable or liability based on the confirmed direction. A later repayment clears the corresponding principal without cash-flow income. No automatic classification of historical unknowns.
- Security trade: decimal quantity and price are independent, up to 16 fractional digits. Buy moves cash to a position at cost. Sell uses explicitly supplied cost basis and records realized gain/loss separately. Lot selection, positions reconciliation, market prices and tax cost methodology have not been implemented.
- Bank date drives reconstruction. Value date, original activity date with optional offset/zone, settlement time and correction timestamp remain independent fields. All demo display cutoffs use Singapore dates.

See `tests/journal.test.ts` for SQLite rollback/reopen, uniqueness, 40 transfer-split cases, cross-month FX/fees, ownership and reversals. `tests/reconciliation.test.ts` exercises Level 1 evidence confirmation and recovery.

## Round 5 persistence

The same journal validator gates the Worker commit. D1 enforces unique event/source IDs and transactionally persists the same confirmed journal through relational mirrors. Revision and idempotency constraints prevent multiple devices from duplicating actions while keeping the history append-only. See [database](DATABASE_SPEC.md), [API](API_SPEC.md) and the Workerd integration test.
