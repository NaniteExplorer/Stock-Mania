/**
 * One-off Wallet reclassification (earned-income-and-wallet-reclassification.md).
 *
 *   node scripts/reclassify-wallet.mjs                 # dry run (default): writes nothing
 *   node scripts/reclassify-wallet.mjs --apply         # applies, then re-runs as a dry run
 *   node scripts/reclassify-wallet.mjs --lines         # also print every planned line
 *
 * Every user's uncategorised Wallet transactions are planned by ReclassifyWalletTransactions;
 * --apply replaces them in audited, atomic batches. Re-running finds nothing to do.
 * Prints counts and totals only — never env values.
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", quiet: true });
loadEnv({ path: ".env", quiet: true });

const { sql } = await import("drizzle-orm");
const { db } = await import("@/infra/db/client");
const { SystemClock, UserId } = await import("@/core/kernel");
const { DrizzleAccountRepository, DrizzleTransactionRepository } = await import("@/infra/repositories");
const { DrizzleUncategorisedWalletQuery } = await import("@/infra/wallet/uncategorised-wallet-query");
const { ReclassifyWalletTransactions } = await import("@/app/wallet-reclassification.usecases");

const apply = process.argv.includes("--apply");
const showLines = process.argv.includes("--lines");
const useCase = new ReclassifyWalletTransactions(
  new DrizzleUncategorisedWalletQuery(db),
  new DrizzleAccountRepository(db),
  new DrizzleTransactionRepository(db),
  new SystemClock(),
);

const ledgerBalance = async () =>
  (await db.all<{ n: number }>(sql.raw("select coalesce(sum(case direction when 'DEBIT' then amount_minor else -amount_minor end),0) as n from postings where deleted_at is null")))[0]?.n ?? 0;

const users = await db.all<{ user_id: string }>(sql.raw("select distinct user_id from transactions where external_id like 'wallet:%' and deleted_at is null"));
let failed = false;
for (const { user_id } of users) {
  const userId = UserId.from(user_id);
  for (const mode of apply ? (["apply", "dry-run"] as const) : (["dry-run"] as const)) {
    const result = await useCase.execute({ userId, mode });
    if (!result.ok) { console.error(`${mode}: ${result.error.message}`); failed = true; continue; }
    const r = result.value;
    console.log(`\n== ${mode} == scanned ${r.scanned}, reclassified ${r.reclassified}, left uncategorised ${r.leftUncategorised} (in ${r.leftUncategorisedAmount.inflows.toDecimalString()}, out ${r.leftUncategorisedAmount.outflows.toDecimalString()})`);
    console.table(r.totals.map((t) => ({ from: t.fromCode, to: t.toCode, treatment: t.treatment, count: t.count, amount: t.amount.toDecimalString(), netWorthEffect: t.netWorthEffect.toDecimalString() })));
    console.log(`net-worth effect: ${r.netWorthEffect.toDecimalString()}; batches written: ${r.requestIds.length}`);
    if (showLines) console.table(r.lines.map((l) => ({ date: l.date, to: l.toCode, amount: l.amount.toDecimalString(), description: l.description.slice(0, 60) })));
  }
}
console.log(`\nsum of live postings (must be 0): ${await ledgerBalance()}`);
process.exit(failed ? 1 : 0);
