# Kosh QA report — automated-check claims verification (2026-12-24)

All checks were run locally on branch redesign/v3, which has uncommitted changes staged. Sources are local command output, cited as [cmd](local).

## TypeScript
### Takeaway
CONFIRMED: the typecheck passes.
### Cited Findings
- `npx tsc --noEmit -p .` exited 0 with no diagnostics — [cmd](local)
### Inferences
- None.
### Gaps
- None.

## Shared UI conformance
### Takeaway
CONFIRMED: the check passes with 0 violations.
### Cited Findings
- `node scripts/ui-conformance.mjs` printed "UI conformance: PASS (0 violation(s))" and exited 0 — [cmd](local)
### Inferences
- None.
### Gaps
- None.

## Route conformance (52 diagnostics)
### Takeaway
NOT CONFIRMED: no route-conformance script exists. The closest check, architecture-conformance, reports 232 violations, and none of them are in route files.
### Cited Findings
- scripts/ has no route-conformance script, and package.json has no such entry. The only conformance scripts are ui-conformance.mjs and architecture-conformance.mjs — [scripts/](local)
- `node scripts/architecture-conformance.mjs` reported "FAIL (232 violation(s))". By category: 202 domain-raw-number, 28 domain-tag-dispatch and 2 domain-instanceof. All are in src/domain/* and none are under app/ — [cmd](local)
### Inferences
- These are internal type-branding and style rules, not defects a user would see. The report's figure of 52 may come from a different tree state or a filtered run.
### Gaps
- I could not find where the figure of 52 came from.

## ESLint
### Takeaway
CONFIRMED exactly: 7 errors and 278 warnings across 33 files. However, 5 of the 7 errors are in a generated experiment file.
### Cited Findings
- `npx eslint .` reported 7 errors, 278 warnings and 33 files with findings — [cmd](local)
- The 7 errors:
  - manual-entry.tsx:44, react-hooks/set-state-in-effect
  - components/ui/wallet-connections.tsx:90, @next/next/no-html-link-for-pages
  - experiments/deposit-control-20261221/probe.generated.mjs: 1 no-instanceof and 4 @typescript-eslint/no-this-alias
  
  — [cmd](local)
### Inferences
- Only 2 errors are in product code. Ignoring the experiments/ folder in lint would remove the other 5.
### Gaps
- I did not break the warnings down by rule.

## Failing specs
### Takeaway
CONFIRMED: both failures reproduce as the report describes.
### Cited Findings
- schema-guard: 1 of 28 assertions failed. The failing check is "no source file hard-deletes a user-facing row", and its output was `src/infra/wallet/tracked-records.ts: .delete(walletTrackedRecords)` — [cmd](local)
- f7-migration-part3: 1 of 7 assertions failed. The failing check is "no inline style= attribute", and it flags app/(root)/dashboard/dashboard-view.tsx — [cmd](local)
### Inferences
- The schema-guard failure is a policy conflict over a Wallet cache table. It is not proof that ledger data was lost, which matches the report's own caveat.
- The report links the inline-style failure to "UI progress". The file actually flagged is dashboard-view.tsx.
### Gaps
- I did not run the full suite of 264 specs. The repo's own recent result was 262/264, which fits these 2 failures.

## E2E, accessibility and CI
### Takeaway
CONFIRMED: there is no end-to-end or accessibility automation, and the audit step runs with continue-on-error.
### Cited Findings
- There is no playwright.config file, and package.json has no playwright or axe dependency — [cmd](local)
- .github/workflows/ci.yml contains these jobs:
  - gitleaks
  - tsc, lint, test and build
  - an audit job running `npm audit --audit-level=high` with `continue-on-error: true` (lines 77–78)
  
  — [.github/workflows/ci.yml](local)
### Inferences
- CI does gate on lint and test. Because lint currently has errors and 2 specs fail, CI would be red. The report says the checks are not "meaningful gates", which overstates the problem. The real problem is that the gates are failing.
### Gaps
- None.

## Build
### Takeaway
The build PASSES. The report did not run it.
### Cited Findings
- `npm run build` exited 0 and listed the routes, the last being /worth — [cmd](local)
### Inferences
- None.
### Gaps
- None.
