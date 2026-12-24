# UI / copy / feature-readiness findings — repository verification

Method: static grep/read of repository only (no running app, no web). Sources are repo paths.

## 1. Internal terminology shown to users

### Takeaway
CONFIRMED (Medium/Low). Dashboard renders invariant ids "B02"/"B03" in visible UI; Projection renders "not verified". TASKS ids appear only in code comments, not UI. No "class B undo" string found in app/components.

### Cited Findings
- `<StatusBadge tone="gain">B02 holds</StatusBadge>` / `B02 fails` — [app/(root)/dashboard/page.tsx:194,201](app/(root)/dashboard/page.tsx)
- Visible sentence "Net worth is continuous month to month (B03): …" — [app/(root)/dashboard/page.tsx:212](app/(root)/dashboard/page.tsx)
- Assumption source label `` `${who} · not verified` `` — [app/(root)/projection/page.tsx:45](app/(root)/projection/page.tsx)
- "TASKS 1.4" / "TASKS 3.8" are in JSDoc comments only — [app/(root)/assets/page.tsx:40](app/(root)/assets/page.tsx), [app/(root)/standing/placement-section.tsx:18](app/(root)/standing/placement-section.tsx)

### Inferences
- "not verified" is arguably intentional disclosure (PRD requires refusing on unverified assumptions) but wording is terse; B02/B03 are genuine internal jargon.

### Gaps
- "class B undo" and "TASKS 5.6" not found in app/ or components/ .tsx; may come from server-action messages in src/ or from older build — not verified.

## 2. support@stockmania.app / brand

### Takeaway
NOT CONFIRMED in app UI. No `support@` or `stockmania.app` string in app/, components/, src/ .ts/.tsx. Brand split is real though: PRD titled "Stock-Mania" while body calls the product "Kosh".

### Cited Findings
- No grep hits for `support@|stockmania\.app` in app/ components/ (searched .ts/.tsx).
- Only "StockMania" string in src is outbound User-Agent `Mozilla/5.0 (compatible; StockMania/1.0)` — [src/infra/providers.ts:124,162](src/infra/providers.ts) (not user-facing)
- `# Product requirement — Stock-Mania` vs "Kosh may compute…" — [PRODUCT-REQUIREMENT.md:1,264](PRODUCT-REQUIREMENT.md); AGENTS.md is titled "Stock-Mania Multi-Agent Development Contract".

### Gaps
- Could be in non-TS assets (public/, metadata, MDX) or the live page; not searched beyond .ts/.tsx.

## 3. "Audit trail for everything" vs Activity undo caveat

### Takeaway
PARTLY. The marketing line exists; but Activity ships working Undo/Redo actions, so a "undo hasn't shipped" caveat was not found in source.

### Cited Findings
- `"An audit trail for everything", "Every entry in your ledger keeps a record of where it came from."` — [components/landing/SecurityBlock.tsx:6](components/landing/SecurityBlock.tsx)
- Activity page: "Every change in the 30-day window, one row per request, with Undo/Redo" — [app/(root)/activity/page.tsx:11,24](app/(root)/activity/page.tsx)
- `undoActivityAction` calls `UndoBatch` use case — [app/(root)/activity/actions.ts:21-29](app/(root)/activity/actions.ts)

### Inferences
- "for everything" is an absolute claim while Activity covers a 30-day window — overclaim (Low).

### Gaps
- Caveat text the QA saw may come from a component outside activity/page.tsx; not located.

## 4. Compare page contradictory empty state

### Takeaway
CONFIRMED (Low–Medium). With <2 holdings the page shows a banner demanding two, while the chart's empty state below says "at least one"; the "no common start date" message is a separate data-availability case.

### Cited Findings
- `chosen.length < 2` → Banner "Pick at least two holdings" — [app/(root)/investments/compare/page.tsx:237-243](app/(root)/investments/compare/page.tsx)
- Chart rendered unconditionally (`state kind: "ready"`) — same file ~245-249
- `series.length === 0` → "Choose at least one holding to compare…"; `data.length === 0` → "…no common start date to rebase from" — [app/(root)/investments/compare/comparison-chart.tsx:114-123](app/(root)/investments/compare/comparison-chart.tsx)

### Inferences
- With one holding chosen and no shared bars, user sees "pick two" + "no common start date" simultaneously; with zero, "two" and "one" together. Rules disagree (page=2, chart=1).

## 5. Signals and Projection refusal on missing inputs

### Takeaway
INTENDED-BY-DESIGN. PRD mandates refusal over guessing; quality of refusal copy not assessed.

### Cited Findings
- "Refuses rather than guesses. Under 12 months of history, thin categorisation coverage, an unresolved asset mix, or an unverified required assumption produces a refusal naming the cause — never a quietly smaller number." — [PRODUCT-REQUIREMENT.md:209-211](PRODUCT-REQUIREMENT.md)
- Composite "refuses to compute" when a pillar is unknown — [PRODUCT-REQUIREMENT.md:102](PRODUCT-REQUIREMENT.md)
- Refusal/missing handling present in signals-model.ts, signals-view.tsx, projection-model.ts, retirement-model.ts (grep hits) — [app/(root)/signals/](app/(root)/signals), [app/(root)/projection/](app/(root)/projection)

### Gaps
- Whether each refusal "names the cause" as required was not read line-by-line.

## 6. Narrow layout (390px) tables

### Takeaway
LIKELY CONFIRMED (Medium), static evidence only. Shared table cells are `white-space:nowrap` and `Table` adds no scroll wrapper; the only `overflow-x:auto` wrapper is `.tableBody` in page-shell, which Accounts/Transactions/Deposits do not reference.

### Cited Findings
- `.table th, .table td { … white-space:nowrap; }`, `.table { width:100% }` — [components/ui/data-display.module.css:1-2](components/ui/data-display.module.css)
- `Table` renders a bare `<table>` with no wrapper — [components/ui/table.tsx:6-7](components/ui/table.tsx)
- Only overflow wrapper: `.tableBody{overflow-x:auto}` — [components/ui/page-shell.module.css:14](components/ui/page-shell.module.css); no `tableBody`/`overflow-x` hits in app/(root)/accounts, transactions, deposits.
- DESIGN.md admits narrow widths are unchecked: "narrow widths, and dark-theme optical weight are all unchecked. Task D.3 owns this" — [DESIGN.md:171](DESIGN.md); also [DESIGN.md:1341](DESIGN.md)

### Gaps
- Not rendered at 390px; a parent container (e.g. Panel) may clip/scroll. Treat as known, documented open work rather than a surprise.
