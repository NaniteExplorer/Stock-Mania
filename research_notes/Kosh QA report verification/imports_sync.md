# Imports and Wallet sync: checking QA findings 4–6 and the schema-guard failure

Sources are repository files (file:line) on branch redesign/v3, read 2026-12-24. Nothing was run against the database. Line numbers are approximate to ±2.

Correction to the report's framing: the "import batch", "Needs a look" and "Add all" screens belong to **bank-statement imports** (`app/(root)/imports/*`, `src/app/banking.usecases.ts`). They are not part of Wallet sync. Wallet sync (`src/app/wallet-sync.usecases.ts`) has no batches.

## (4) Import batches: a retry makes a new batch, statuses go stale, and the "346 confirmed, 0 added, Add all" screen

### Takeaway
PARTLY CONFIRMED, severity Medium (a UX and status-integrity problem, not data loss). Re-uploading a file creates a new batch. Nothing reconciles older batches' statuses against the ledger. One path can leave a batch stuck forever as "Needs a look" with N confirmed, 0 added and an "Add all" button that always fails. **Duplicate ledger postings are not possible on the fingerprint path**, because a unique database index and an application-level pre-check both block them.

### Cited Findings
- Status labels: PARTIAL → "Needs a look", COMPLETED → "Added" — `app/(root)/imports/page.tsx:26-31`.
- Staging always creates the batch as PARTIAL ("nothing has been posted yet") — `src/app/banking.usecases.ts:785-787`.
- At staging, a row is marked MATCHED ("Looks familiar") if its fingerprint already exists in the ledger or the matcher finds a transaction. Otherwise it is PARSED — `src/app/banking.usecases.ts:695-746`.
- On the review page, a row counts as "Added" only if `status === "CONFIRMED" && matchedTransactionId !== null`. "Confirmed" means CONFIRMED with no link. "Add all" covers ready + needsChoice + confirmed — `app/(root)/imports/[batchId]/page.tsx:111, 121-131`.
- The page text is fixed: "Nothing here is in your transactions yet", shown whatever the counts are — `app/(root)/imports/[batchId]/page.tsx:146-150`.
- PostImportBatch posts only CONFIRMED rows. It skips rows that already have `matchedTransactionId`, gives each posting a fingerprint, then sets the batch to COMPLETED only if there were no problems and nothing is still pending. Otherwise it sets PARTIAL — `src/app/banking.usecases.ts:1470-1592`.
- RecordTransaction.executeMany pre-checks fingerprints against the ledger and within the run. A seen fingerprint returns `ValidationError("This transaction is already recorded.")` — `src/app/ledger.usecases.ts:408-441, 516-519`. Single-row RecordTransaction treats it as a friendly no-op — `src/app/ledger.usecases.ts:343-346`.
- DB backstop: `transactions_fingerprint_uq` is unique on (user_id, fingerprint) where the fingerprint is not null and the row is not deleted — `src/infra/db/schema.ts:493-495`. The opening-balance posting also gets a per-batch fingerprint, so concurrent clicks are idempotent — `src/app/banking.usecases.ts:1510-1513`.
- When a duplicate fingerprint is refused, it is pushed as a "problem". The row stays CONFIRMED with no link, and the batch is set to PARTIAL — `src/app/banking.usecases.ts:1564-1592`.

### Inferences
- **Exact failure path for "N confirmed, 0 added, Add all":** (1) User uploads statement A, which creates batch 1. (2) User re-uploads (retry or an overlapping statement) before batch 1 is posted, which creates batch 2. Its rows stage as PARSED because the ledger does not yet hold their fingerprints. (3) Batch 1 is posted and becomes "Added". (4) The user confirms or clicks Add all on batch 2. Every row's fingerprint now exists, executeMany refuses each one as "already recorded", the rows stay CONFIRMED with no link, and the batch stays PARTIAL ("Needs a look"). The review shows "346 Confirmed, 0 Added, Nothing here is in your transactions yet, Add all 346", and clicking Add all just repeats the refusal. A related trigger: if a posted transaction is later deleted, the row's `matchedTransactionId` still points at it, so the row still shows as "Added". Nothing re-checks the link against live transactions. This is an inference from the code; I found no reconcile step.
- So the report's symptom is plausible and matches the code. The report's mechanism ("retry creates a new batch ID without reconciling older pending statuses") is broadly right. The real gap is that a refused-as-duplicate row is not turned into a link or into MATCHED/REJECTED.
- Duplicate postings: blocked when the fingerprint inputs are the same (account, date, amount, direction, description, occurrence). A re-export of the same statement with different description text or a different occurrence would produce a different fingerprint. Only the staging matcher (MATCHED, "Looks familiar") would then guard it, and the user can confirm past that.

### Gaps
- I did not run the scenario live and did not confirm the exact "346" batch in data.
- I did not read the matcher (`outcome.matchedTransactionId` logic) to judge how strong it is when descriptions differ.

## (5) Statement coverage counts rows that were never posted

### Takeaway
CONFIRMED, severity Medium. The "What's covered" month grid counts every non-deleted statement row in any non-UNDONE batch, whatever the row's status. PARSED, MATCHED and REJECTED rows, and rows in batches that failed to post, all make a month look covered.

### Cited Findings
- `ImportRepository.coverage` counts `importRows.id` with filters on: user, `importRows.deletedAt IS NULL`, `importBatches.deletedAt IS NULL`, kind = BANK_STATEMENT, `status <> 'UNDONE'`, accountId not null, and year. It has **no filter on row status or matchedTransactionId**, and FAILED/PARTIAL batches are included — `src/infra/repositories.ts:2944-2973`.
- The page uses it as the "What's covered" grid (`repositories.imports.coverage`), with `covered.get(account:month) ?? 0` per cell — `app/(root)/imports/page.tsx:81, 99, 135, 175`.
- Separately, `AccountCoverageGaps` (the per-account gap check) is based on the ledger: it looks up the posted opening transaction by fingerprint — `src/app/banking.usecases.ts:2404-2471`. So it does not have the same weakness.

### Inferences
- A month whose statement is staged but never confirmed, or whose rows were all skipped, shows as covered. That can stop the user from noticing they never added it. Whether this is "intended" depends on whether the grid means "statements received" or "in the ledger". The comment at `page.tsx:46` says "which months of which account are already covered", which reads as the ledger meaning.

### Gaps
- I did not check whether the cell label or tooltip says "rows staged" rather than "imported".

## (6) A partial Wallet sync failure can still advance the revision, so a scheduled sync skips the retry

### Takeaway
CONFIRMED, severity Medium-High. `lastRev` is held back only when the whole pipeline fails (`posted.ok === false`). Problems with individual rows inside a successful pipeline run, or a failure to save insurance records, still advance `lastRev`. The next scheduled sync (force = false) then returns "Nothing changed" and does not retry those rows until Wallet's rev changes or the user forces a sync.

### Cited Findings
- Skip condition: `!force && !applyHeldRemovals && listed.rev === link.lastRev && !trackedNeedsFill(...)` returns `skippedNoChange: true`, "Nothing changed in Wallet since the last sync." — `src/app/wallet-sync.usecases.ts:428-437`.
- Finish: `...(posted.ok ? { lastRev: listed.rev } : {})`, with the comment "A failed pipeline must not mark this rev as done." — `src/app/wallet-sync.usecases.ts:493-498`.
- `result.ok` is `posted.ok && problems.length === 0`, and problems include `posted.value.problems` (per-row), `trackedProblem` and `depositProblems`. So a run can be ok = false while lastRev still advances — `src/app/wallet-sync.usecases.ts:468-476`.
- Saving tracked insurance records is wrapped in try/catch and only becomes `trackedProblem` — `src/app/wallet-sync.usecases.ts:449-453`. Retry is recovered only if the store is completely empty: `trackedNeedsFill` → `tracked.isEmpty` — `:400-408`. `replace` runs in a transaction (`src/infra/wallet/tracked-records.ts:36-39`), so a failed replace keeps the old set, which is not empty, and the skip applies.
- Deposit-link problems *are* retried on the skip path (afterPost runs there too) — `:430-434`.
- The scheduler calls `force: false` — `src/app/wallet-sync.usecases.ts:543`.
- A thrown exception, such as a network failure or a 401/429, does not set lastRev — `:500-509`.

### Inferences
- Exact path: Wallet rev R2 → the pipeline posts most rows but returns `problems` for some → ok overall → `lastRev = R2` → the next scheduled run sees rev R2 = lastRev → skip. The unposted rows wait until the Wallet data changes or the user presses "Sync now" with force. The same applies to a failed insurance-records save. Duplicate postings on a later forced run: Wallet entries are reconciled by externalId prefix "wallet" against live local entries (`:454`), so a re-run should replace rather than duplicate. I did not verify the pipeline internals.

### Gaps
- I did not read the pipeline to list which problems are per-row, or whether "held" rows are by design (held removals are deliberate: `applyHeldRemovals`).

## Schema-guard failure: `.delete(walletTrackedRecords)` in tracked-records.ts

### Takeaway
INTENDED-BY-DESIGN in behaviour (it works as a replaceable cache, not ledger data), but a REAL DOCUMENTATION/GUARD DEFECT. The code hard-deletes a table that `mutation-classes.ts` classes as "B … tombstoned", and the file is missing from the guard's allowlist. No ledger rows are deleted.

### Cited Findings
- `replace()` deletes all of the user's `insurance_wallet_records` and reinserts them in one transaction. The class comment says "stored outside the ledger … Posts nothing" — `src/infra/wallet/tracked-records.ts:9-13, 36-39`.
- Schema comment on `deletedAt`: "Unused: the set is replaced whole each sync (rows are a cache of Wallet, not owner data)" — `src/infra/db/schema.ts:3299-3311`.
- Contradiction: `insurance_wallet_records: classed("B", "Wallet insurance records tracked outside the ledger (0037); tombstoned, never posted.")` — `src/domain/mutation-classes.ts:93`. Real caches are class C (for example `projection_cache: C`, `:108`).
- An allowlist mechanism exists: `DELETE_ALLOWED` in `tests/schema-guard.spec.ts:52-55` currently lists only `unit-of-work.ts → projectionCache` and `tier-history-store.ts → db`. The rule says "Anything else deleting rows is a bug" — `:38-51`. The guard regex matches `.delete(walletTrackedRecords)` — `:60-64`.
- `isEmpty` filters on `deletedAt IS NULL` even though nothing sets it — `tracked-records.ts:17-20`.

### Inferences
- Fix options (for the owner to decide): (a) reclassify the table as C/cache in mutation-classes and add `"src/infra/wallet/tracked-records.ts": ["walletTrackedRecords"]` to DELETE_ALLOWED with a justification comment, or (b) switch to tombstoning to match class B. The QA report is right that this failure does not show ledger data loss.

### Gaps
- I did not check RULES.md/MEMORY.md for a recorded decision on table 0037, and I did not run the spec to see its exact output.
