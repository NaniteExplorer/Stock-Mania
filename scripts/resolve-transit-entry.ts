/**
 * Transit resolution (earned-income-and-wallet-reclassification.md, amendment 2026-12-29).
 *
 *   node scripts/resolve-transit.mjs              # dry run (default): writes nothing
 *   node scripts/resolve-transit.mjs --apply      # applies, then re-runs as a dry run
 *   node scripts/resolve-transit.mjs --lines      # also print every unmatched leg
 *
 * Kosh ledger only — never writes to Wallet. Prints counts and totals only, never env values.
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", quiet: true });
loadEnv({ path: ".env", quiet: true });

const { sql } = await import("drizzle-orm");
const { db } = await import("@/infra/db/client");
const { SystemClock, UserId } = await import("@/core/kernel");
const { Money } = await import("@/core/money");
const { SystemAccountCodes } = await import("@/domain/accounts");
const { DrizzleAccountRepository, DrizzleTransactionRepository } = await import("@/infra/repositories");
const { DrizzleTransitLedgerQuery } = await import("@/infra/wallet/transit-ledger-query");
const { ResolveTransitTransfers } = await import("@/app/transit-resolution.usecases");

const apply = process.argv.includes("--apply");
const showLines = process.argv.includes("--lines");
const useCase = new ResolveTransitTransfers(new DrizzleTransitLedgerQuery(db), new DrizzleAccountRepository(db), new DrizzleTransactionRepository(db), new SystemClock());

const scalar = async (query: string) => BigInt((await db.all<{ n: number | bigint }>(sql.raw(query)))[0]?.n ?? 0);
const rupees = (minor: bigint) => Money.fromMinor(minor).toDecimalString();
const transitMinor = (userId: string) => scalar(`select coalesce(sum(case p.direction when 'DEBIT' then p.amount_minor else -p.amount_minor end),0) n from postings p join ledger_accounts a on a.id = p.account_id join transactions t on t.id = p.transaction_id where p.deleted_at is null and t.deleted_at is null and a.user_id = '${userId}' and a.code = '${SystemAccountCodes.transfersInTransit}'`);
/** Book net worth: assets − liabilities, transit excluded (net-worth-exclude-transit.md). */
const bookNetWorthMinor = (userId: string) => scalar(`select coalesce(sum(case p.direction when 'DEBIT' then p.amount_minor else -p.amount_minor end),0) n from postings p join ledger_accounts a on a.id = p.account_id join transactions t on t.id = p.transaction_id where p.deleted_at is null and t.deleted_at is null and a.user_id = '${userId}' and a.type in ('ASSET','LIABILITY') and a.code <> '${SystemAccountCodes.transfersInTransit}'`);
const ledgerBalance = () => scalar("select coalesce(sum(case direction when 'DEBIT' then amount_minor else -amount_minor end),0) n from postings where deleted_at is null");

const users = await db.all<{ user_id: string }>(sql.raw("select distinct user_id from transactions where external_id like 'wallet:%' and deleted_at is null"));
let failed = false;
for (const { user_id } of users) {
  const userId = UserId.from(user_id);
  const transitBefore = await transitMinor(user_id);
  const worthBefore = await bookNetWorthMinor(user_id);
  for (const mode of apply ? (["apply", "dry-run"] as const) : (["dry-run"] as const)) {
    const result = await useCase.execute({ userId, mode });
    if (!result.ok) { console.error(`${mode}: ${result.error.message}`); failed = true; continue; }
    const r = result.value;
    console.log(`\n== ${mode} == pairs ${r.pairs.count} (${r.pairs.amount.toDecimalString()}), duplicates ${r.duplicates.count} (${r.duplicates.amount.toDecimalString()}), unmatched ${r.unmatched.count} (transit net ${r.unmatched.transitNet.toDecimalString()}), stale ${r.staleRemoved}, batches ${r.requestIds.length}`);
    if (r.problems.length) console.log("problems:", r.problems);
    const byAccount = new Map<string, { count: number; minor: bigint }>();
    for (const leg of r.unmatched.legs) {
      const prior = byAccount.get(leg.accountName) ?? { count: 0, minor: BigInt(0) };
      byAccount.set(leg.accountName, { count: prior.count + 1, minor: prior.minor + leg.transitAmount.minor });
    }
    console.table([...byAccount.entries()].sort((a, b) => b[1].count - a[1].count).map(([account, v]) => ({ account, legs: v.count, transitNet: rupees(v.minor) })));
    if (showLines) console.table(r.unmatched.legs.map((l) => ({ date: l.date, account: l.accountName, transit: l.transitAmount.toDecimalString(), description: l.description.slice(0, 50) })));
    if (mode === "dry-run" && !apply) {
      // Projected: pairs leave transit and worth unchanged; each duplicate reversal removes its leg.
      const dup = r.duplicates.transitNet.minor;
      console.log(`projected after apply: transit ${rupees(transitBefore)} → ${rupees(transitBefore - dup)}; book net worth ${rupees(worthBefore)} → ${rupees(worthBefore + dup)}`);
    }
  }
  console.log(`transit ${rupees(transitBefore)} → ${rupees(await transitMinor(user_id))}; book net worth ${rupees(worthBefore)} → ${rupees(await bookNetWorthMinor(user_id))}`);
}
console.log(`\nsum of live postings (must be 0): ${await ledgerBalance()}`);
process.exit(failed ? 1 : 0);
