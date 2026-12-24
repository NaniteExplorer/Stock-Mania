# Kosh QA report verification — valuation / net worth

Repository evidence only (branch redesign/v3, read 2026-12-24). No code was changed and the database was not touched.

## (1) Worth vs History vs Dashboard net worth

### Takeaway
CONFIRMED, High. Worth mixes book ledger balances for accounts with market values for holdings, then splits the result by horizon. History is a pure book ledger (assets − liabilities). The Dashboard takes its headline, change and trend from three different series. The report's synthetic 170 vs 240 does hold, but it compares Worth's **Net** with History's whole-ledger figure. Like for like, Total worth is 220 and History is 240, so the valuation gap alone is 20.

### Cited Findings
- `worth()`: Net = Short + Mid − near liabilities; Total = Net + Long − long liabilities — [src/domain/horizon.ts:119-120](src/domain/horizon.ts)
- ViewWorth reads account rows from `balanceSheet` (book). It replaces a holding's own brokerage account with `reportingMarketValue ?? reportingCostBasis` — [src/app/investment-plans.usecases.ts:134-174](src/app/investment-plans.usecases.ts)
- Default horizons: RETIREMENT → LONG; REAL_ESTATE/VEHICLE/PRECIOUS_METAL → LONG ("owner, 2026-12-13"); MARKET → MID — [src/app/investment-plans.usecases.ts:115-118](src/app/investment-plans.usecases.ts), [src/domain/horizon.ts:59-60](src/domain/horizon.ts)
- History series: month-end ledger totals, `netWorth: assets.minus(liabilities)` — [src/infra/repositories.ts:1371-1485](src/infra/repositories.ts); used by [src/app/reports.usecases.ts:244](src/app/reports.usecases.ts)
- Dashboard headline = `plans.worth` breakdown. `change` = book `balanceSheet.netWorth` − the previous book series point. The trend chart = `plans.worthHistory` — [app/(root)/dashboard/page.tsx:53-78,104-107,137](app/(root)/dashboard/page.tsx)
- MEMORY settles the Net/Total horizon formula as deliberate. It does not settle book vs market reconciliation — [MEMORY.md:343](MEMORY.md)

### Inferences
- Worked example: cash 100 (SHORT), pension 50 (LONG), gold market holding 80 (MID), debt 10 (near). Worth Net = 100 + 80 − 10 = **170**, Total = 170 + 50 = **220**. History = 100 + 50 + 100 − 10 = **240**. The report's arithmetic is correct, but 70 of the gap mixes a definition difference (50, the LONG pension left out of Net) with a valuation difference (20).
- If the gold were instead a physical PRECIOUS_METAL account, Worth would use its book balance (100, LONG). Total would then be 240, matching History.
- On the Dashboard, the headline uses horizon/market values while the "change" figure is a book-ledger delta. That is a genuine inconsistency on one screen.

### Gaps
- worthHistory internals were not read. I did not check whether it reprices past months.

## (2) Retirement readiness valuation basis

### Takeaway
CONFIRMED, High. The "Retirement funding" indicator (independence-multiple) uses book balance-sheet assets − liabilities. It cites the 2026-11-03 decision, which MEMORY explicitly says is superseded: readiness should read **Total worth**.

### Cited Findings
- `independence()` sums `balanceSheet` ASSET − LIABILITY rows — [src/app/standing.usecases.ts:179,451-461](src/app/standing.usecases.ts)
- The indicator comment reads "Owner decision 2026-11-03 … total net worth"; the formula is "every asset less every liability" — [src/domain/scoring/indicators.ts:167-171](src/domain/scoring/indicators.ts)
- MEMORY: "This supersedes the 2026-11-03 'retirement funding uses total net worth' decision: retirement readiness reads Total worth" — [MEMORY.md:343](MEMORY.md)

### Inferences
- This is a documentation-vs-code drift, not an intended design. The code and the indicator metadata were never updated after the supersession.

### Gaps
- None material.

## (3) Physical assets, Assets total, Assets performance

### Takeaway
PARTLY. Physical assets do reach Worth, but only as ledger accounts at book balance (defaulted LONG). Their asserted valuations do not appear to feed Worth. The Assets page total is a partial sum of valued items, against the DESIGN pattern "em-dash … never a partial sum": CONFIRMED. A sequential N+1 query loop on the Assets page is CONFIRMED and plausibly slow. I did not prove that it caused the timeout.

### Cited Findings
- Assets page: `valued = rows.flatMap(latest ? value : [])`; `total = valued.length > 0 ? Money.total(valued) : null`. The total becomes unknown only when *nothing* is valued — [app/(root)/assets/page.tsx:70-72,83,87](app/(root)/assets/page.tsx)
- DESIGN rule pattern: "the em-dash when any … is unknown, never a partial sum" (Income and Commitments) — [DESIGN.md:999-1001,1052-1053](DESIGN.md). I found no Assets-specific clause, so it applies by analogy and is not an explicit rule.
- N+1: a `for (const record of records) await links.forAsset.execute(...)`, run serially per asset — [app/(root)/assets/page.tsx:56-59](app/(root)/assets/page.tsx)
- Worth only takes account `balanceSheet` rows plus market holdings; the physical-asset valuation store is not read — [src/app/investment-plans.usecases.ts:134-140](src/app/investment-plans.usecases.ts); physical assets wired separately at [src/infra/container.ts:545-556](src/infra/container.ts)

### Inferences
- A physical asset revalued from ₹X cost to ₹Y shows Y on Assets but X (book) on Worth. I did not confirm that AssertPhysicalValuation never posts to the ledger.

### Gaps
- The timeout cause was not measured. The repository queries inside `forAsset` were not profiled.

## (4) Secondary items

### Takeaway
Mixed. The B03 check is effectively tautological (CONFIRMED). The future-dated month-end snapshot is CONFIRMED. The Worth formula title is NOT CONFIRMED as an omission. Worth's warning covers at-cost holdings but not stale prices (PARTLY). Accounts metrics and sign conventions were not verified.

### Cited Findings
- B03 `checkContinuity`: expected = prev.netWorth + Δassets − Δliabilities. Every producer sets netWorth = assets − liabilities, so it always holds, except for a cached snapshot whose `netWorthMinor` is stored inconsistently — [src/domain/reports.ts:421-436](src/domain/reports.ts), [src/infra/repositories.ts:1423,1482](src/infra/repositories.ts). The Dashboard presents it as proof of continuity at [app/(root)/dashboard/page.tsx:212](app/(root)/dashboard/page.tsx).
- Series points are dated `endOfMonth()`, including the current month: `lte(txnDate, asOf.endOfMonth())`, so future-dated entries in the current month are included — [src/infra/repositories.ts:1444,1467](src/infra/repositories.ts)
- Worth Total KPI and Formula panel *do* show "− Long liabilities" when non-zero. The KPI label "Total worth · Net + Long" leaves it out — [app/(root)/worth/page.tsx:91-96,113-123](app/(root)/worth/page.tsx)
- Worth banner: unclassified items and at-cost holdings only, no stale-price notice — [app/(root)/worth/page.tsx:76-87](app/(root)/worth/page.tsx)

### Inferences
- The finding about the long-liabilities title is largely cosmetic (the label only).

### Gaps
- Accounts in/out vs external cash-flow scope, and card vs bank sign conventions: not inspected within budget.
