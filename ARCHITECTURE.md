# Architecture — v2

A **single-user personal finance manager** for the Indian market. All data is
entered manually (or imported from files you already have). Every dependency is
free. No AI, no brokers, no message queues, no schedulers.

This document is the contract. If code disagrees with it, the code is wrong.

---

## 1. What changed from v1, and why

v1 was a 20.6k-line, 26-module app with Kafka, Zookeeper, Redis, Inngest,
Kubernetes (HPA + ingress), Twilio and Gemini wired into a tracker used by one
person. Eleven pages were reachable; ten domains (`signals`, `watchlist`,
`stocks`, `orders`, `news`, `alerts`, `esops`, `gold-lease`, `analysis`,
`portfolio`) had no route and no caller.

Three defects mattered more than the bloat:

| v1 defect | v2 fix |
| --- | --- |
| Money as JS floats (`amount: Number`) | `Money` value object over `bigint` **paise**. No float touches money, ever. |
| Balances *stored* on accounts, transactions in an unrelated collection — the two can silently drift | **Double-entry ledger.** Balances are derived by summing postings. Drift is not representable. |
| `export const xService = { ... }` object literals, a `Repository<T>` interface nobody implemented, 5 files per domain with a pass-through repository layer | Classes with invariants, real ports/adapters, use-case objects. Layers exist only where they carry weight. |

Also removed: the net-worth figure's silent stubs — v1 hardcoded `dayChange: 0`,
`esops: 0` and `brokerage: 0` into the number shown on the dashboard.

---

## 2. Stack

| Concern | Choice | Why this one |
| --- | --- | --- |
| Framework | Next.js 16 App Router, React 19 | Already in use; server components keep the DB server-side with no API tier to maintain. |
| Database | **libSQL / Turso** via **Drizzle ORM** | The only genuinely free *hosted* SQL option available to us (Neon and Supabase free tiers are not). A real free tier, not a trial. Speaks HTTP, so it works from any serverless host. Identical schema code locally (a file) and in production (Turso URL + token). |
| Money storage | `INTEGER` minor units (paise) | SQLite has no `NUMERIC`. Integer minor units are the correct representation for money on any engine — the float column was the bug, so this is not a compromise. |
| Auth | better-auth (Drizzle adapter) | Free, self-hosted, already integrated. |
| Validation | Zod 4 | Parses at the process boundary only (see §6). |
| Styling | Tailwind v4 + the `globals.css` token system | Kept from v1 — it is the one part that was well built. |

**Deliberately absent:** Kafka, Zookeeper, Redis, Inngest, Kubernetes, Twilio,
Gemini, Alpaca, Zerodha, TradingView. A single user editing their own finances
needs none of it, and each was an unbounded failure mode.

### Why not Postgres

Postgres is the better engine for a ledger (native `NUMERIC`, richer
constraints). It is not available *free and hosted* under our constraints. The
schema targets a portable Drizzle subset, so moving to Postgres later is a
dialect swap plus a column-type change — the domain layer is untouched, because
it never sees a driver.

---

## 3. Folder structure

> **Amended.** This section previously described a four-layer tree under
> `src/modules/<context>/{domain,application,infrastructure,presentation}` and put
> the Next routes at `src/app/`. `_architecture/70-UPGRADE-PLAN.md` — the plan of
> record, written later — chose a consolidated layout instead: **one file per
> concept, not per class**, landing at ~30 files while adding far more capability.
> That decision wins, and this section now describes it. The layering did not go
> away; it moved from directory nesting to a dependency direction between files.

```
src/
  core/
    kernel.ts        Entity, AggregateRoot, ValueObject, UniqueId, Result, UseCase, AppError, Clock
    money.ts         Money, Currency, RoundingMode, ROUNDING, divideRounded, allocate
    numeric.ts       Quantity, Percentage, Rate
    time.ts          CalendarDate, DateRange, FinancialYear, MarketCalendar
    config.ts        validated, server-only environment configuration
  domain/
    accounts.ts      AccountType, AccountSubtype, AccountCode, Account, ChartOfAccounts
    transactions.ts  Posting, Transaction (abstract) + 13 subclasses, TransactionContext
    assets.ts        Asset (abstract) -> MarketInstrument / DepositProduct / CashProduct /
                     CreditProduct / PhysicalAsset hierarchies
    lots.ts          Lot, LotBook, LotSelectionStrategy (FIFO/LIFO/HIFO/Average/SpecificId)
    charges.ts       BrokerChargeModel (abstract) + Zerodha/Groww/Generic, ChargeBreakdown
    tax.ts           TaxEngine, TaxRegime, TaxRule (abstract) + ~14 rules, TaxAssessment
    pricing.ts       Quote, PriceBook, PriceResolution, FxBook, Valuation
    corporate.ts     CorporateAction (abstract) + Split/Bonus/Merger/Spinoff/Dividend/...
    portfolio.ts     Portfolio, Position, ReturnSeries, Xirr, Twr, RiskMetrics
    reports.ts       NetWorth, BalanceSheet, IncomeStatement, CashFlow, Allocation
  app/
    ledger.usecases.ts     open account, record transaction, reverse, seed chart
    banking.usecases.ts    statements, import, categorise, budgets, reconcile
    investing.usecases.ts  trades, lots, corporate actions, valuation, returns
    tax.usecases.ts        assess FY, harvest, export
  infra/
    auth/            better-auth instance, session, actions, mail
    db/schema.ts     all tables, grouped by section
    db/client.ts     libSQL connection + migration runner
    repositories.ts  every Drizzle repository, one class each
    providers.ts     PriceProvider (abstract) + concrete keyless providers + registry
  ui/
    tokens.css       the one global stylesheet (design system)
    primitives.tsx   Card, Stat, DataTable, MoneyText, Pill, Delta, Sheet, Field
    charts.tsx       Chart wrapper + Line/Bar/Donut/Candle/Drawdown
    format.ts        money and percentage formatting — takes Money, never number
```

`app/` (Next routes) and `components/` stay at the repository root.

**A trap worth naming.** Next ignores `src/app/` **only while a root `app/` exists**
(`next/dist/docs/01-app/03-api-reference/03-file-conventions/src-folder.md`). So
`src/app/*.usecases.ts` is safe today, but adding `src/app/page.tsx` would create
dead code that looks alive, and deleting the root `app/` would silently promote
`src/app/` to the router. `tests/layout.spec.ts` asserts both directions.

### Inside a concept file

The dependency arrows that the old per-module tree enforced by nesting are now
enforced between files, and the ordering *within* a file follows the same
direction — value objects, then entities, then services, then ports:

```
core/  <-  domain/  <-  app/  <-  infra/
                                 <-  ui/   (types only)
```

**Rules, enforced by ESLint `no-restricted-imports`:**

1. `domain/` imports only `core/` and other `domain/` files. No Drizzle, no Next,
   no Zod. Plain TypeScript, unit-testable with zero I/O.
2. `app/` imports `domain/` and `core/`. Never `infra/`.
3. `infra/` implements the ports declared in `domain/`. It is the only layer that
   knows `db/`.
4. `ui/` imports `core/` types for rendering (`Money`, `Percentage`) and nothing
   else from the domain.
5. Route handlers and server actions in `app/` (the Next one) import
   `src/app/*.usecases.ts`. Never a repository directly.

**Where the ports live.** A repository interface belongs in the `domain/` file that
owns its aggregate — `AccountRepository` in `domain/accounts.ts`,
`JournalRepository` in `domain/transactions.ts`. Putting them in
`infra/repositories.ts` would invert rule 1. The plan of record does not say this;
it is the one place its file list was under-specified.

Why this beats v1's five-files-per-domain: v1 mandated a repository file for every
domain even where it only forwarded to Mongoose, and let services import each
other's internals (`networth.service` reached into four sibling services and
hardcoded zeros for the rest). Why it also beats the per-class tree this section
used to describe: 52 files of one class each, for a domain whose classes are only
meaningful in clusters, made the shape of the domain harder to see, not easier.

### Composition root

`core/kernel.ts` carries the `UseCase` contract; the wiring itself is typed factory
functions, not a reflection framework:

```ts
const ledger = container.ledger()
await ledger.recordTransaction.execute(dto)
```

Server actions resolve from the container; nothing else constructs a repository.
Swapping libSQL for Postgres, or a repository for an in-memory fake in tests, is
one line there.

### Route folders and naming (amended 2026-12-28, owner; plan `dashboard-worth-disclosure-redesign.md` step 11)

Applied to `app/(root)/dashboard` and `app/(root)/worth`; new route work follows it.

- **One level of nesting, no deeper.** Route-level files stay flat in the route folder: `page.tsx`, `loading.tsx`/`error.tsx`, `actions.ts` and other `"use server"` files, and server-only helpers they call. `_model/` holds plain TypeScript classes (no React imports); `_components/` holds React components with their `*.module.css`; a self-contained feature is one flat `_<feature>/` (e.g. `dashboard/_net-worth-age/`). Code used by more than one route lives in `app/(root)/_shared/<feature>/` (e.g. `_shared/worth-chart/`). `_` folders are Next private folders and never route.
- **Names.** `<Domain><Concept><Role>` (e.g. `HorizonReallocationCalculator`, `LiquidityBucketBuilder`, `KpiAssessmentPolicy`); a file is kebab-case after its main class. UI words (Sheet, Card, Dialog) only in `_components/`. Informal words ("vault", "move", "disclosure", "stuff") are not used for concepts. URL state uses `?panel=` and `?reallocate=`.
- **Server actions export plain data only.** Logic returning `Money` or other class instances lives in a non-action server class (e.g. `worth/horizon-reallocation-command.ts`) that the actions call.
- **Not renamed by this rule:** DB tables/columns, persisted audit JSON and outcome strings, `components/ui` primitives.

## 4. The accounting core

Everything financial in the app is a projection of one immutable table of
postings.

### Chart of accounts

Five account types, each with a **normal balance**. This one rule is what makes
signs unambiguous across the entire app:

| Type | Normal balance | Increases with | Examples |
| --- | --- | --- | --- |
| `ASSET` | Debit | Debit | HDFC Savings, Zerodha Holdings, Gold, Home |
| `LIABILITY` | Credit | Credit | ICICI Credit Card, Home Loan |
| `EQUITY` | Credit | Credit | Opening Balances, Retained Earnings |
| `INCOME` | Credit | Credit | Salary, Interest, Dividends |
| `EXPENSE` | Debit | Debit | Groceries, Rent, Brokerage & Charges |

Accounts form a tree via `parentId` (`Assets:Bank:HDFC`), so reports roll up at
any depth.

### Journal entries

A `JournalEntry` is an aggregate root holding ≥2 `Posting`s. Its invariant is
checked in the constructor, so an unbalanced entry **cannot be instantiated**:

```
2026-08-05  "Big Bazaar — groceries"
  DEBIT   Expenses:Food:Groceries      1,240.00
  CREDIT  Assets:Bank:HDFC             1,240.00
                       Σ debits − Σ credits = 0   ✔
```

Postings are append-only. Corrections are *reversing entries*, never updates — so
history is auditable and a report run twice gives the same answer.

This removes v1's whole bug class:

- A **transfer** (HDFC → credit-card payment) is one entry touching two of your
  own accounts. It nets to zero across net worth automatically, instead of being
  double-counted or special-cased.
- **Book net worth** = `Σ ASSET − Σ LIABILITY`, summed from postings (holdings at
  cost, Transfers in Transit left out). There is no second copy of a balance
  available to disagree with it. See "Worth figures" below for the market-valued
  figures every headline uses.
- **Income and expense** for a period are that same sum restricted by date, so
  the dashboard and the reports page cannot print different numbers.

### Worth figures (owner, 2026-12-24 — worth-basis-consistency.md)

Exactly two named figures exist, and every screen label names which one it shows:

| Figure | Definition | Where |
|---|---|---|
| **Total worth** (and its part **Net worth**) | Horizon-classified, holdings at market (`worth()`, `src/domain/horizon.ts`): Net = Short + Mid − near liabilities; Total = Net + Long − long liabilities. Unclassified assets are left out and reported. | Dashboard headline/change/trend (Total; Net secondary), Worth, Retirement readiness (`independence-multiple`) |
| **Book net worth** | Ledger assets − liabilities, holdings at cost | History screen (with a Book → Total line for today), B03 continuity, "Peak book net worth" |

One shared app-layer measure: `ViewWorth` (`src/app/investment-plans.usecases.ts`,
`services().plans.worth`) returns the breakdown, `book` and a `reconciliation`
(`reconcile()` in horizon.ts): `total = book + valuation − unclassified + residual`,
plus at-cost holdings and physical assets carried at book as notes. Worth, the
Dashboard, History and Standing all read it; no screen recomputes a figure inline.
Net worth excludes LONG by definition and is never compared with book — comparisons
use Total vs Book only. History stays at book because dated quotes do not exist for
every market kind (a past date uses the latest quote on or before it, else cost).

### Derived, never stored

`BalanceProjector` computes balances with one windowed query:

```sql
SUM(amount_minor) OVER (PARTITION BY account_id ORDER BY posted_at, seq)
```

Stored balances were the drift. Monthly snapshots exist only as a *cache*,
rebuildable from the journal at any time.

---

## 5. Investments — invested capital, charges, and true return

Requirement: charges and taxes must come out of the amount actually committed,
and unrealized return must be a real XIRR.

### Trades carry a full Indian charge breakdown

Every `Trade` (BUY/SELL) records quantity, price, and each statutory component
separately rather than one lumped "fees" number:

`brokerage`, `stt`, `exchangeTxnCharge`, `sebiTurnoverFee`, `stampDuty`, `gst`,
`dpCharges`

Recording a trade writes a journal entry, so the portfolio and the ledger are
the same truth:

```
BUY 10 INFY @ 1,500.00, charges 23.60
  DEBIT   Assets:Investments:Zerodha:INFY   15,000.00
  DEBIT   Expenses:Investing:Charges            23.60
  CREDIT  Assets:Bank:HDFC                  15,023.60
```

### Definitions used everywhere (one source, no drift)

- **Invested (total amount given)** = `Σ (qty × price) + buy charges` over open
  lots. Buy charges are capitalized into cost basis — they are money you gave up,
  so they belong in the denominator of your return.
- **Market value** = `open units × latest price`.
- **Unrealized return** = `market value − invested`.
- **Realized P&L** = FIFO-matched proceeds `− (matched cost basis + buy charges
  on matched lots + sell charges)`.
- **Tax** comes from the tax engine (§7) and is deducted to give **post-tax
  realized P&L**. Open positions carry an *estimated* liability, shown separately
  and never mixed into realized figures.

### XIRR

Computed over **actual dated cash flows**, not a simplified CAGR:

- every BUY → outflow of `(qty × price + buy charges)`
- every SELL → inflow of `proceeds − sell charges − tax`
- dividends / interest → inflow on receipt
- current market value → terminal inflow dated today

Solved by Newton–Raphson with a bisection fallback over `[-0.9999, 10]`, so it
converges on the flow sets where Newton alone diverges. Available per holding,
per instrument kind, and portfolio-wide.
#### Income received in kind

An asset that pays in units rather than cash — a digital-gold lease credits
**grams** — breaks the rule above, because by the time the credit reaches the
holding it is indistinguishable from a purchase. The convention, chosen after
measuring all three candidates against the real solver rather than arguing them:

- **The credit is not a cashflow.** It raises units held and surfaces in the
  terminal inflow. Treating it instead as a synthetic dividend plus an immediate
  repurchase yields a **bit-identical** rate (measured: `|A − B| = 0`), so the
  synthetic form is used only to produce the rupee ledger the FY tax statement
  needs — the rate and the ledger can never disagree.
- **The terminal inflow uses the realisable price**, not the published benchmark.
  Where a platform quotes a buy-back spread, valuing at the benchmark overstates
  the annualised return — measured at 3.99 pp on a 2.5-year holding with a 5%
  spread. The overstatement is horizon-dependent, so no fixed figure is quoted.
- A **price-only** rate, excluding in-kind units from the terminal value, is
  reported beside the blended one. It sits strictly below it whenever anything
  has been credited.

Full specification, including the long-term-eligibility boundary and why GST is
not derivable from the current trade schema: `_architecture/30-CALCULATIONS.md` §4.5.

### FIFO lots

`Lot` is a domain entity with remaining units; `FifoMatcher` is a pure domain
service. Selling consumes lots oldest-first and records each match, so the
holding period — and therefore short- vs long-term tax treatment — is exact.

---

## 6. Cross-cutting decisions

**Value objects, not primitives.** `Money`, `CalendarDate`, `AccountCode`,
`Quantity`, `Percentage`. Each validates on construction and is immutable, so an
invalid value has no path to the database.

```ts
Money.fromRupees('1240.50')      // 124050n paise
a.plus(b)                        // throws on currency mismatch
m.allocate([1, 1, 1])            // splits 100 paise losing no paisa
```

**`Result<T, E>` for expected failures, exceptions for bugs.** A duplicate import
row or an unbalanced entry is a `Result` the UI renders. A null repository
response where the type promised otherwise throws.

**Validation at the boundary only.** Zod parses `FormData` in server actions and
external JSON in gateways. Inside the domain, types are already proven — no
re-parsing.

**Time is injected.** A `Clock` port, never a bare `new Date()`, so
financial-year boundaries and XIRR terminal dates are testable.

**Auth on every server function.** Server actions are public POST endpoints. Each
resolves the session and scopes every query by `userId`; `proxy.ts` stays an
optimistic redirect, not a security boundary.

**Next.js 16 specifics.** `params`/`searchParams` are awaited; mutations use
`updateTag` for read-your-writes and pass `revalidateTag`'s now-required second
argument; `proxy.ts`, not `middleware.ts`.

---

## 7. Tax engine

Ported from v1 — the one genuinely valuable non-trivial piece — into a rules
pipeline: a `TaxRegime` (India FY 2025-26) holds versioned slab and
capital-gains `Rule` objects; the engine applies them to realized events and
returns a per-rule audit trail rather than one opaque number. Regimes are keyed
by financial year, so past years keep computing under the law that applied then.

## 8. Analytics

`analytics/` is read-only and owns no tables. It projects from the ledger and
investment modules:

- net worth over time (monthly, rebuilt from postings)
- asset allocation and liability composition
- income vs expense per month, and savings rate
- category spend: month-over-month and year-over-year
- per-holding invested vs market value vs XIRR
- realized vs unrealized, pre- and post-tax

## 9. Pricing

Manual price entry is always authoritative and always available. On-demand
refresh uses keyless public sources (AMFI's published NAV file for mutual funds,
NSE public quotes for equities, a public metals feed for digital gold) behind one
`QuoteGateway` port with per-source adapters. No API keys, no scheduler, no
background jobs — you press refresh. A failed source degrades to the last known
price with its timestamp shown, never to a silent zero.

---

## 10. Mutation classes (added 2026-10-22)

**Status correction (2026-10-24):** this section specifies the target mutation model,
not verified shipped capability. TASKS.md P2 tracks implementation. After DOC-R1 the
owner explicitly approved D1–D6: atomic bulk changes, 30-day undo window, the redo
model in §10.3, separately confirmed header restatement, filter-required remove-all,
and a navigation-only command palette. D7's saved-view contract remains unspecified.
An undo window never authorises hard deletion of evidence (RULES.md §2.3).

Full CRUD verbs — edit, undo, redo, remove one, remove all — sit over an append-only
ledger without weakening it, because the verbs are a *presentation* over three different
storage disciplines. Every table belongs to exactly one class, declared in a typed
registry (`src/domain/mutation-classes.ts`), and a new table without a class does not
compile.

| Class | Storage discipline | Verbs compile to | Examples |
|---|---|---|---|
| **A — ledger** | append-only | post / reverse / tombstone / restore | `transactions`, `postings`, `trades`, `lots`, `lot_matches`, `corporate_actions`, `import_batches`, `import_rows`, `deposit_contributions`, `instrument_incomes` |
| **B — reference** | mutable in place | `UPDATE` + tombstone | `category_rules`, `budgets`, `instruments`, `deposit_terms`, `loan_terms`, `credit_card_terms`, `tax_settings`, `institutions`, `counterparties`, `documents`, and the four new domains |
| **C — system** | derived or ingested | no user verbs at all | `price_quotes`, `fx_rates`, `price_bars`, `audit_events`, `ledger_events`, `tax_rules`, `cost_inflation_index`, `net_worth_snapshots`, `projection_cache` |

**The straddling rule.** A class B header that *generates* postings stays B; its postings
are A. Editing a loan's interest rate is effective-dated, never a retroactive rewrite of
the postings already made from it.

### 10.1 Undo

Undo is **tombstone and restore, never reverse-a-reversal**. Reversing a reversal stays
blocked — it makes the current state unreadable — but a reversal is itself a row, and a
row can be tombstoned. Undoing an edit tombstones the reversal *and* the replacement: the
original returns to every balance and the evidence remains behind a filter.

This requires exactly **one** new repository primitive: `restore()`, the inverse of
`softDelete`. Nothing about append-only is weakened.

### 10.2 The undo unit

`audit_events.request_id` — which already "groups every event from one request, so a
multi-aggregate change is one story" — **is** the batch identity. One row edited, fifteen
removed, or a whole import undone are the same unit. No new table.

### 10.3 Redo

Approved by owner decision D3 on 2026-10-24, class A gets a **one-step cursor**, not a stack: session- and user-scoped, invalidated the
instant any newer mutation touches an entity in the undone batch, and disabled *with a
reason* rather than hidden. Class B gets an ordinary bounded stack, depth 20.

A true multi-step ledger redo stack is **rejected**: it requires a command log that does
not exist, and it would become a second source of truth beside the ledger.

---

## 11. The four manual domains (added 2026-10-22)

Insurance, recurring commitments, physical assets and income streams. All class B, all
manually entered — statement parsing stays bank-account only.

They share one new value type, `recurrence` (`src/core/recurrence.ts`), carrying cadence,
next-due, cancel-by and price-change-at-renewal. Today cadence exists only *inside* credit
products (`loan_terms`, `deposit_terms`, gold-lease payout); this generalises it.

**One constraint shapes the expense-to-asset link.** A posting may carry a `categoryId` or
an `instrumentId`, never both — CHECK `postings_no_category_on_commodity`, invariant L12.
So a major spend that acquires an asset is linked through a **side table**, never a second
column on the posting.

**`counterparties.normalisedName`, unique per user, is the stable key** that recurrence
detection needs, and it already exists.

**Supersession (2026-10-29, Claude): price steps are non-negative; income receipts are inflows.**
The 1.0 packet allowed signed price steps only because `PriceSteps` did not then refuse them; no
decision made negatives meaningful, and none is (a premium, subscription or expected salary is
never below zero; zero is real, e.g. a free tier). Now binding: `PriceSteps` refuses a negative
amount; `*_price_steps.amount_minor` is `NULL OR >= 0`; an `IncomeReceipt` links the **bank-side
inflow**: a posting with `direction = DEBIT` on an ASSET account whose role is cash-like
(`ASSET_BANK`, `ASSET_SAVINGS`, `ASSET_CASH`) *(direction rule added 2026-10-29 answering Codex:
posting amounts are unsigned magnitudes, so "amount > 0" alone would admit a CREDIT outflow)*. The
read adapter returns the receipt amount **signed by direction** (DEBIT +, CREDIT −), so a wrong-leg
link reaches `IncomeStream` as negative and is refused there too.
Affected: `src/core/recurrence.ts`, `src/domain/income.ts` + their specs (done, Claude); the three
`*_price_steps` CHECKs, the 1.6 receipt write path, and `tests/manual-finance-reads.spec.ts`'s
negative fixture (Codex). `sum_insured_minor` was already positive-only.

**Physical assets and depreciation (2026-10-28, 1.4, answering Codex).** A modelled value is
never stored. Each REAL_ESTATE / VEHICLE / OTHER asset carries a nullable **current** model:
kind (DECLINING / STRAIGHT / SCHEDULE) plus `rate_percent_scaled` and `floor_percent_scaled`
(the exact `Percentage` scaled integer, never basis points, so values round-trip), a required
non-empty `basis` text for DECLINING / STRAIGHT (the owner's stated reason), and `schedule_id`
for SCHEDULE, **restricted to shipped schedules** (today only `MOTOR_IDV`), whose name, bands and
basis come from code by id. Owner-defined age schedules are not persisted; the product does not
ask for them. *(Clarified 2026-10-29, answering Codex.)* The repository rehydrates a `DepreciationModel` beside the asset. Age bands
are whole months, stored as integers. Changing the model is a class B update recorded in
`audit_events`; there is no model-history table, because no past value depends on it. **Gold,
ESOP grants and gold leases take no depreciation model** and are out of 1.4: they keep their
existing storage (a metal rate, a vesting schedule, lease terms).

**Physical aggregate and receipt dates (2026-10-30, Claude, answering Codex's two contract questions).**
*Income `receivedOn`:* always the **accounting date of the linked posting's transaction**. It is
never owner-entered. `income_receipts.received_on` is a stored copy the write path takes from that
transaction; a write whose date differs is refused, and the reads may keep using the column. One
source, because a second date invites "arrived on the 1st" beside a bank line dated the 3rd.
*Physical assets:* the persisted aggregate covers REAL_ESTATE, VEHICLE and **OTHER** (gadgets,
appliances: PRODUCT §4.3 "major spends"); task 1.4 adds the `OTHER` domain subtype. Gold, ESOP
grants and gold leases are still excluded. Its shape:
- **Header** (one row per asset ledger account): kind; an optional **purchase** `{on, price_minor}`
  for all three kinds, both present or both null, with price > 0, in the account's currency; and the
  current depreciation model above. Only an asset with a purchase can yield a modelled value.
- **Asserted valuations** in their own table, as history: `{on, value_minor >= 0, source, note}`.
  Zero is real (a scrapped car). The source is one of `ValuationSource`. They are unique per
  `(asset, on)`: a second assertion on the same date updates that row (class B), so no precedence
  rule is needed. An assertion dated before a known purchase date is refused. These are
  **observations only**. A modelled value is never written here or anywhere else.
- **Linked purchase (1.8):** when the side table links an acquisition posting, the posting is
  authoritative. The header's `on` and `price_minor` must equal that posting's transaction date and
  amount, and the write path refuses a mismatch, the same rule as `receivedOn`. Unlinked assets keep
  owner-entered purchase terms.
- `valueOn` stays assertion-only. A screen offers `modelledValueOn` separately, labelled a model.

**`net_worth_snapshots` already stores assets, liabilities, net worth, investments, income
and expense per month** — the whole spine of the lifetime chart. What is missing is only a
date of birth; the `user` table is Better-Auth shaped and has none.

---

## 12. Document map (added 2026-10-22)

This file is the mechanism contract. Four companions carry what does not belong here:

| Document | Holds | Wins when |
|---|---|---|
| [`PRODUCT-REQUIREMENT.md`](PRODUCT-REQUIREMENT.md) | What the product is for; the domains, the rating system, the refusals and their reasons | It and the code disagree about **intent** |
| **`ARCHITECTURE.md`** (this file) | Layer boundaries, the ledger model, mutation classes, contracts between modules | It and the code disagree about **mechanism** |
| [`RULES.md`](RULES.md) | The invariants both agents are bound by, and the anti-collision rules | Always — a rule there is not open to interpretation |
| [`DESIGN.md`](DESIGN.md) | Tokens, component contracts, state coverage, accessibility floors | Any question of visual or interaction detail |
| [`TASKS.md`](TASKS.md) | The board: owner, file scope, acceptance check, dependencies | Deciding what to do next |
| [`MEMORY.md`](MEMORY.md) | Decisions already settled, with their reasons | Someone is about to reopen a settled question |

Reasoning and evidence live in `_architecture/requirements/`. Published mockups are
indexed in [`artifacts.md`](artifacts.md).

## Wallet grouped connections amendment (2026-12-14)
The owner approved many Wallet debt sources to one Kosh liability destination through the existing pulled-source/shared statement-import pipeline. Remote source assignment remains unique; destination reuse is permitted only after whole-draft validation for eligible same-currency debt groups. Internal group transfers net to zero; cross-account transfers retain ledger semantics. Balances are derived, summed exactly and compared once per group. Historic moves that cannot preserve audited openings/history must be refused explicitly. No synthetic billing/loan contract is inferred. This supersedes prior one-to-one Wallet destination assumptions; see _architecture/requirements/wallet-sync.md.

## Cost views — Net vs Gross (2026-12-26, plan `avg-buy-price-incl-excl-tax.md`)
- A trade keeps its charges per component (`trades.*_minor`) plus `breakdown_status` (ENTERED | CONTRACT_NOTE | FUSED | UNKNOWN) and an INR `tax_credit_minor/kind` (TCS/TDS — never cost). Migration 0051, class A, additive.
- A lot keeps `buy_charges_minor` (all-in) and `non_deductible_buy_charges_minor` (its STT). A lot match keeps the deductible sell charges in `sell_charges_minor` and the STT of both sides in `non_deductible_{buy,sell}_charges_minor`. The stored `realized_gain_minor` is the taxable gain (STT excluded both sides).
- `src/domain/cost-views.ts` is the one place the views are computed: CostGross = ΣC, CostNet = Σ(C+B), averages HALF_EVEN for display only, Unrealised Net = MV − CostNet (sell charges never estimated), Realised Gross = P − C, Realised Net = P − all charges − C. `returnFigures()` gains an optional `gross` block; without gross inputs its output is unchanged.
- Labels live in `src/domain/pl-labels.ts` ("Gross P/L · before charges", never "Total").
