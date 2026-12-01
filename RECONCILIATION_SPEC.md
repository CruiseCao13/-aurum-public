# Reconciliation

Level 1 always requires explicit batch confirmation. Deterministic classification and ready matching run as part of that confirmation. A tentative import has no balance effect. Level 2 permits only owner-approved verified rules. Level 3 would require explicit scope and end-to-end authorization. Levels 2 and 3 do not run in this demo.

| Condition | Accounting and review result |
| --- | --- |
| Identical, stable account/institution bank reference and normalized details | Same event. Add evidence link if the file differs. |
| Same identifier with conflicting fields | Unresolved conflict. Keep prior admitted data. Unrelated valid rows can post. |
| Unique two-sided owned transfer: explicit shared reference, reciprocal counterparties, opposite exact signed amount, same currency, direction and date lag of 0–7 days | Matched. Send and receipt stay on their bank dates. If one side previously entered suspense, add a reclassification instead of reposting the bank change. |
| Payroll and bank receipt share reference, account, currency, exact net, payroll type and date within 7 days | One wage entry with two source links. Payslip alone remains an exception. Work-month projections use the distinct payroll lines. |
| Unknown/refund/unmatched transfer | Known bank delta is posted to suspense after explicit batch confirmation. The shape of selection is transfer awaiting evidence, loan account, expense/income or defer. A dated reclassification can be undone. |
| Reported statement | Opening + journal movement = calculated closing, compared separately against reported closing. Also compare the opening with reconstructed ledger opening. A one-cent discrepancy remains visible. |

Flow IDs, posting groups and source links can represent one-to-many, many-to-one and cross-currency. Automated matching of those shapes and bank refunds beyond the explicitly modeled flow operations remains unimplemented. Date and amount by themselves are insufficient. Stable user-rule editing, bulk exception resolution, provider statement opening acceptance and typed statuses for separately adjudicated suggestions/rejections remain work. The UI shows verified balances, matched event relationships and unresolved exceptions. No generated adjustments reconcile a difference.

`src/finance/reconciliation.ts` does batch confirmation, comparison, classification and reversal. `tests/reconciliation.test.ts` covers cross-batch matching, failed-link handling, replay, missing coverage months, evidence/decision restore, whole-batch reversal and exact statement reconciliation.

## V0.2.4 grouped matching and Level 1 review

Transfer groups are keyed by explicit shared reference, with reciprocal account IDs, full ownership, chronology and a maximum ten calendar day span. Match one debit to several credits or several debits to one credit when the original-currency sums agree exactly. For cross-currency groups a single debit supplies the explicit positive execution rate and provenance via the optional CSV columns `fx_rate,fx_source`. The exact rounded result must equal the sum of credits. The supplied execution quote belongs to the outbound posting date for this profile. Processing creates dated send/receive and FX clearing events. The adapter leaves many-to-many, inferred rates, unmarked fees, partial sets and nonreciprocal or ambiguous groups for review.

Bulk confirmation and deferral produce one atomic application state update. A rule saved from a recorded manual decision uses an exact institution, account, currency, direction and normalized description scope. Conflicting or disabled rules and rules whose source decision was reversed yield no suggestion. Level 1 requires users to confirm the suggestions. The app records classifications as separately reversible ledger events. Distinct bank references remain distinct even when date, merchant and amount are identical.

## Round 5 durability

Review decisions, batch states, source links and rules travel with the guarded workspace revision. A failed or competing commit leaves the last confirmed revision intact. Workerd tests restore evidence links and exception decisions into another workspace and reevaluate balances and valuation. Hosted validation is pending. See [backup](BACKUP_RECOVERY_SPEC.md).
