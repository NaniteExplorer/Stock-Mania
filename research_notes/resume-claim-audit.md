# Kosh résumé claim audit

Date: 2026-12-26
Path: Research only. Primary mode: Research.
Baseline: HEAD `26e5d5f`, clean before research. Static repository inspection; no deployment, runtime tests or production changes.

## Findings

| Claim | Evidence | Assessment |
|---|---|---|
| Next.js 16, React 19, TypeScript, Better Auth | `package.json`, `src/infra/auth/server.ts`, root `app/` | Current |
| MongoDB/Mongoose | `src/infra/db/client.ts`, `ARCHITECTURE.md` sections 1–2 | Retired v1; current libSQL/Turso + Drizzle |
| Actions, route handlers, repositories and services | `app/api/`, `src/app/`, `src/infra/repositories.ts`, `src/infra/container.ts` | Current; domain/use-case/port-adapter layering |
| Zerodha/Alpaca broker integration | `src/infra/providers.ts`, `src/infra/container.ts`, `package.json` | Zerodha optional market data/catalog enrichment; no active Alpaca broker workflow established |
| Encrypted tokens | `src/infra/wallet/wallet-link-store.ts`, `src/infra/secret-box.ts`, `src/infra/statement-passwords.ts` | Current Wallet API tokens and statement passwords, AES-256-GCM with context binding |
| SSE, Redis, Lua | `app/api/public/rate-limit.ts`, `app/api/public/quotes/route.ts`, `vercel.json` | Current JSON endpoints, TTL caching and cron refresh; in-memory fixed-window public limiter |
| Gmail/Drive imports | `src/infra/auth/mail.ts`, `src/infra/statements.ts`, `src/app/wallet-sync.usecases.ts` | No current import pipeline established; email is auth mail |
| PDF/Excel | `src/infra/pdf-statements.ts`, `src/infra/statements.ts`, `src/app/banking.usecases.ts` | Active upload parsing, review, duplicate detection and reconciliation |
| Kafka/Inngest/Kubernetes | `ARCHITECTURE.md`, `package.json`, `k8s/deployment.yaml`, `k8s/configmap.yaml` | Retired v1 infrastructure; tracked legacy manifests have placeholder deployment image and stale config |

## Stronger current achievements

- Auditable double-entry ledger, integer minor-unit money and transactional writes (`src/core/money.ts`, `src/domain/transactions.ts`, `src/infra/unit-of-work.ts`).
- Lot-based investment accounting, XIRR/TWR, taxation, charges and corporate actions (`src/domain/lots.ts`, `src/domain/portfolio.ts`, `src/domain/tax.ts`, `src/domain/corporate.ts`).
- Wallet by BudgetBakers synchronization and statement reconciliation; encrypted credentials (`src/app/wallet-sync.usecases.ts`, `src/app/banking.usecases.ts`, `src/infra/wallet/wallet-link-store.ts`).
- Market data provider orchestration and scheduled refresh (`src/market-data/engine/chain.ts`, `src/infra/providers.ts`, `vercel.json`).
- Repository inventory: 61 tracked `page.tsx` routes, 54 forward SQL migration files, 308 tracked `tests/*.spec.ts` files. These are file counts, not results from executing tests.

## Recommendation

Describe Kosh as a full-stack personal finance and investment management platform. Replace the retired infrastructure stack with current data storage, precise ledger, financial calculation engines, reconciliation and scheduled multi-provider data. If describing the historical architecture, distinguish v1 and v2 explicitly and avoid claiming live deployment or integrations without runtime evidence. README.md still describes v1 and is not reliable as current implementation evidence.

## Research handoff and verification

Static evidence gathered via `git status --short`, `git log -1 --oneline`, `git ls-files`, targeted `rg` searches and direct reads of the files above. `git show f7966e7:package.json` and `git ls-tree -r --name-only f7966e7` confirm historical MongoDB, Redis, Kafka, Inngest and broker-client artifacts. No runtime or production deployment validation was performed. Independent implementation QA is inapplicable to this research-only task.
