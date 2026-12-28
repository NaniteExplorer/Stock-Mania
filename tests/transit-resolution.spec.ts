/**
 * ResolveTransitTransfers against a scratch libSQL file (earned-income-and-wallet-reclassification.md,
 * amendment 2026-12-29). Synthetic user and data only.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import { Money } from "@/core/money";
import { Account, AccountCode, SystemAccountCodes } from "@/domain/accounts";
import { TransactionId, accountRef } from "@/domain/transactions";
import { DrizzleAccountRepository, DrizzleBalanceQuery, DrizzleTransactionRepository } from "@/infra/repositories";
import { OpenAccount, RecordTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { OpenCashAccount } from "@/app/banking.usecases";
import { ResolveTransitTransfers } from "@/app/transit-resolution.usecases";
import { DrizzleTransitLedgerQuery } from "@/infra/wallet/transit-ledger-query";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/transit-resolution.db";

async function main() {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try { rmSync(DB_FILE + suffix); } catch { /* not there */ }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await client.execute(statement.trim());
    }
  }
  const userId = UserId.from("user_transit_qa_1");
  const now = new Date("2026-06-30T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "QA", email: "transit-qa@example.com", emailVerified: true, createdAt: now, updatedAt: now });
  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  const open = async (name: string) => {
    const r = await new OpenCashAccount(accounts, new OpenAccount(accounts, journal, clock)).execute({ userId, name, subtype: "BANK", institution: name });
    if (!r.ok) throw new Error(r.error.message);
    return (await accounts.list(userId)).find((a) => a.displayName === name) as Account;
  };
  const axis = await open("QA Axis");
  const hdfc = await open("QA HDFC");
  const sbi = await open("QA SBI");
  const transit = (await accounts.findByCode(userId, AccountCode.parse(SystemAccountCodes.transfersInTransit))) as Account;

  let n = 0;
  const post = async (from: Account, to: Account, rupees: string, day: string, wallet = true) => {
    const externalId = wallet ? `wallet:tr-${++n}` : null;
    const built = RecordTransaction.build(from, to, {
      userId, txnDate: CalendarDate.parse(day), description: `row ${n}`, source: accountRef(from), destination: accountRef(to),
      txnSource: "IMPORT", externalId, fingerprint: externalId ? `fp-${externalId}` : null, importBatchId: null,
    }, { amount: Money.fromRupees(rupees), categoryId: null }, undefined);
    if (!built.ok) throw new Error(built.error.message);
    await journal.saveBatch(userId, [built.value], now);
    return built.value.id.value;
  };
  // Pair: Axis → transit, transit → HDFC two days later.
  const out1 = await post(axis, transit, "5000.00", "2026-04-01");
  await post(transit, hdfc, "5000.00", "2026-04-03");
  // Duplicate: transit → SBI, but Axis → SBI is already recorded directly.
  await post(transit, sbi, "1200.00", "2026-05-10");
  await post(axis, sbi, "1200.00", "2026-05-11", false);
  // Unmatched: Axis → transit, no counterpart within 5 days.
  await post(axis, transit, "700.00", "2026-06-01");
  await post(transit, hdfc, "700.00", "2026-06-20");

  const at = CalendarDate.parse("2026-06-30");
  const bal = async (a: Account) => (await balances.balanceOf(userId, a.id, at)).toDecimalString();
  const sumPostings = async () => Number((await client.execute("select coalesce(sum(case direction when 'DEBIT' then amount_minor else -amount_minor end),0) n from postings where deleted_at is null")).rows[0].n);
  const realNet = async () => Money.fromRupees((await bal(axis))).plus(Money.fromRupees(await bal(hdfc))).plus(Money.fromRupees(await bal(sbi))).toDecimalString();
  const netBefore = await realNet();
  const transitBefore = await bal(transit);
  const hdfcBefore = await bal(hdfc);

  const useCase = new ResolveTransitTransfers(new DrizzleTransitLedgerQuery(db), accounts, journal, clock);

  section("dry run");
  const dry = await useCase.execute({ userId, mode: "dry-run" });
  if (!dry.ok) throw new Error(dry.error.message);
  check("pairs", dry.value.pairs.count, 1);
  check("pair amount", dry.value.pairs.amount.toDecimalString(), "5000.00");
  check("duplicates", dry.value.duplicates.count, 1);
  check("unmatched", dry.value.unmatched.count, 2);
  check("unmatched transit net", dry.value.unmatched.transitNet.toDecimalString(), "0.00");
  check("writes nothing", dry.value.requestIds.length, 0);
  check("transit unchanged by dry run", await bal(transit), transitBefore);

  section("apply");
  const applied = await useCase.execute({ userId, mode: "apply" });
  if (!applied.ok) throw new Error(applied.error.message);
  check("one batch per pair + duplicate", applied.value.requestIds.length, 2);
  check("no problems", applied.value.problems.length, 0);
  check("postings sum to zero", await sumPostings(), 0);
  check("transit moves only by the duplicate leg", await bal(transit), Money.fromRupees(transitBefore).plus(Money.fromRupees("1200.00")).toDecimalString());
  check("hdfc unchanged by pairing", await bal(hdfc), hdfcBefore);
  check("real-account total moves only by the removed duplicate", await realNet(), Money.fromRupees(netBefore).minus(Money.fromRupees("1200.00")).toDecimalString());
  const pairBatch = await journal.batch(userId, applied.value.requestIds[0]);
  check("pair batch is atomic: 2 reversals + 1 transfer", pairBatch.length, 3);
  const live = await journal.findLiveByExternalIdPrefix(userId, "wallet");
  check("every wallet original still live (sync stays quiet)", live.length, 5);

  section("re-run is idempotent");
  const again = await useCase.execute({ userId, mode: "apply" });
  if (!again.ok) throw new Error(again.error.message);
  check("no batch", again.value.requestIds.length, 0);
  check("pairs 0", again.value.pairs.count, 0);
  check("duplicates 0", again.value.duplicates.count, 0);
  check("unmatched still 2", again.value.unmatched.count, 2);

  section("stale sweep after the sync tombstones a paired original");
  await journal.softDeleteMany(userId, [TransactionId.from(out1)], now);
  const swept = await useCase.execute({ userId, mode: "apply" });
  if (!swept.ok) throw new Error(swept.error.message);
  check("orphan reversal, pair transfer and sibling reversal removed", swept.value.staleRemoved, 3);
  check("surviving leg is open again (unmatched now)", swept.value.unmatched.count, 3);
  check("postings sum to zero", await sumPostings(), 0);
  checkTrue("hdfc holds the surviving leg only once", (await bal(hdfc)) === hdfcBefore);
  done();
}

main().catch((error) => { console.error(error); process.exit(1); });
