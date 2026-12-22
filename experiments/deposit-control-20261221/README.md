# Deposit control synthetic experiment

Path: Research then experiment. Primary mode: Experiment. No production changes.

## Predeclared hypothesis and thresholds

The current production use cases do not satisfy combined manual/automatic early-or-late installment control or funded-deposit deletion. Before executing the probe, predict these observable results:

1. Auto ON removes the manual action; toggling one RD does not alter another.
2. Bulk payment of a future-due installment paid today is refused, while the single-payment use case accepts it.
3. Late actual dates are stored, and retry does not transfer the money twice.
4. Equal paid ordinals with different actual payment dates produce equal domain values (the contractual date determines accrual).
5. Auto ON assumes due principal without bank transfers; manually recording one moves bank money without adding that principal twice to domain value. Toggling OFF discards unrecorded assumptions.
6. Funded FD deletion is refused. Removing an RD payment refunds its bank transfer but still leaves deletion blocked by reversal-pair footprint.

Success threshold: all six observations measured against actual production classes using a fresh, migrated synthetic libSQL database. The probe exits nonzero if any asserted observation differs. This is a diagnosis experiment, not an implementation acceptance suite or approval of current behavior. Database, generated bundle and result JSON remain in this folder. No credentials or real account data are used.

## Reproduce

From repository root: `node experiments/deposit-control-20261221/run.mjs`.

The script imports installed esbuild, bundles the probe, and opens only this folder's generated synthetic database. It does not import the application's runtime service container or read `.env`. Every run creates a uniquely named DB; no existing DB is deleted.

## Results

Command executed: `node experiments/deposit-control-20261221/run.mjs` (exit 0).

All 26 assertions matched the predeclared observations, plus one diagnostic refusal-message row (27 result rows total). See results.json for exact values. A fresh synthetic DB was migrated and used, with a fixed test date of 2027-02-15.

| Question | Measured production behavior |
|---|---|
| Can auto and manual coexist? | Auto ON hides the payment action. Two due installments create a domain value of 2,000.00 with ledger balance 0.00. Explicitly recording one makes ledger balance 1,000.00 while domain value remains 2,000.00. Switching OFF changes domain value to 1,000.00 without a bank movement. |
| Can next month's installment be paid today? | Bulk refuses installment 3 due 1 March when paid 15 February. Single-payment use case accepts it, but current domain value remains 0.00 despite a 1,000.00 ledger balance until its scheduled due date. |
| Can a late payment be recorded safely? | Bulk accepts installment 1 paid 15 February and stores that actual date. Retry moves no additional bank money. |
| Does valuation honor the actual date? | Two identical 7% RDs with installment 1 paid on 1 January versus 15 February both value at 1,008.63 on 15 February. Actual payment dates are not used in accrual. |
| Can funded deposits be deleted? | FD funded with 10,000.00 is refused; bank and FD balances stay unchanged. No reversal preview is implemented. |
| Does an already removed/reversed payment stop blocking? | Removal refunds the bank exactly and zeroes the RD balance, but the original plus reversal count as two transfers and deletion is still refused. |

The final synthetic ledger balances (debits minus credits = 0). The late retry check and scoped edit show useful existing safeguards; they do not establish all concurrency or rollback properties.

## Recommendation: revise

Keep the per-account toggle, ordinal idempotency and balanced transfer infrastructure. Revise the contract before production work: keep manual recording available regardless of auto setting, distinguish contractual due date from actual paid date, and treat automatic scheduling as optional assistance whose execution never duplicates an already paid ordinal. Define effective-date behavior for automation changes so toggling does not silently rewrite assumed historical contributions. Actual-date valuation needs a deliberate domain contract rather than simply exposing the existing single-payment path.

Funded deletion needs a dedicated reversal-aware preview and one transactional unit containing reversals plus deposit tombstones. A separate spike or implementation assignment must prove failure rollback, already reversed transfer filtering, destination/source handling and audit links. This experiment confirms the current blockers; it does not implement or validate that proposed deletion algorithm.

No browser or CRED visual verification is performed; all UI, styles, production files and live databases remain unchanged. The tested flag is an accounting assumption, not a bank-payment integration. Results apply to recurring deposits; investment SIP contribution schedules are a separate subsystem. Existing slice QA reports remain historical, and this experiment does not approve production changes.
