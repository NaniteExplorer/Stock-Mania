/**
 * Wallet reclassification + Wallet category routing against a scratch libSQL file
 * (earned-income-and-wallet-reclassification.md). Every migration is applied to
 * ./tmp/wallet-reclassification.db; synthetic user and data only.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { CalendarDate, DateRange } from "@/core/time";
import { Money } from "@/core/money";
import { Account, AccountCode, SystemAccountCodes } from "@/domain/accounts";
import { accountRef } from "@/domain/transactions";
import { DrizzleAccountRepository, DrizzleBalanceQuery, DrizzleTransactionRepository } from "@/infra/repositories";
import { OpenAccount, RecordTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { OpenCashAccount } from "@/app/banking.usecases";
import { BuildStatements } from "@/app/reports.usecases";
import { ReclassifyWalletTransactions } from "@/app/wallet-reclassification.usecases";
import { DrizzleUncategorisedWalletQuery } from "@/infra/wallet/uncategorised-wallet-query";
import { WalletSource } from "@/infra/statement-readers/wallet-source";
import type { WalletAccount, WalletRecord } from "@/domain/wallet-sync";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/wallet-reclassification.db";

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
  const userId = UserId.from("user_reclass_qa_1");
  const now = new Date("2026-06-30T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "QA", email: "reclass-qa@example.com", emailVerified: true, createdAt: now, updatedAt: now });
  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  const opened = await new OpenCashAccount(accounts, new OpenAccount(accounts, journal, clock)).execute({ userId, name: "QA Bank", subtype: "BANK", institution: "QA Bank" });
  if (!opened.ok) throw new Error("could not open bank");
  const bank = (await accounts.list(userId)).find((a) => a.displayName === "QA Bank") as Account;
  const byCode = async (code: string) => (await accounts.findByCode(userId, AccountCode.parse(code))) as Account;
  const incomeUncat = await byCode(SystemAccountCodes.uncategorizedIncome);
  const expenseUncat = await byCode(SystemAccountCodes.uncategorizedExpense);
  const salary = await byCode("Income:Salary");
  const receivables = await byCode("Assets:Receivables");
  const transit = await byCode(SystemAccountCodes.transfersInTransit);

  // Synthetic Wallet-synced rows, posted the way the pipeline posts them.
  let n = 0;
  const post = async (description: string, rupees: string, day: string, inflow: boolean, externalId = `wallet:rec-${++n}`) => {
    const from = inflow ? incomeUncat : bank;
    const to = inflow ? bank : expenseUncat;
    const built = RecordTransaction.build(from, to, {
      userId, txnDate: CalendarDate.parse(day), description, source: accountRef(from), destination: accountRef(to),
      txnSource: "IMPORT", externalId, fingerprint: `fp-${externalId}`, importBatchId: null,
    }, { amount: Money.fromRupees(rupees), categoryId: null }, undefined);
    if (!built.ok) throw new Error(built.error.message);
    await journal.saveBatch(userId, [built.value], now);
  };
  await post("Income", "71050.00", "2026-01-01", true);
  await post("EVA Bonus FY 2025 · Income", "100000.00", "2026-03-25", true);
  await post("MB PAYMENT #X · Income", "1000.00", "2026-03-26", true);
  await post("IMPS self · Move within my account", "50000.00", "2026-04-06", true);
  await post("IMPS self · Move within my account", "50000.00", "2026-04-06", false);
  await post("Dinner · Split/Share with friends", "3000.00", "2026-04-10", false);
  await post("Dinner back · Split/Share with friends", "2000.00", "2026-04-12", true);
  await post("Groceries for mom · Share within Family", "5000.00", "2026-05-01", false);
  await post("x · Others", "700.00", "2026-05-02", false);
  await post("Swiggy", "300.00", "2026-05-03", false, "manual-not-wallet");

  const bankBefore = await balances.balanceOf(userId, bank.id, CalendarDate.parse("2026-06-30"));
  const sumPostings = async () => Number((await client.execute("select coalesce(sum(case direction when 'DEBIT' then amount_minor else -amount_minor end),0) n from postings where deleted_at is null")).rows[0].n);
  const period = DateRange.of(CalendarDate.parse("2026-01-01"), CalendarDate.parse("2026-06-30"));
  const statements = new BuildStatements(balances);
  const before = await statements.execute({ userId, asOf: CalendarDate.parse("2026-06-30"), period });
  if (!before.ok) throw new Error(before.error.message);

  section("statements — earnings is additive");
  check("legacy income still sums every INCOME account", before.value.incomeStatement.income.total.toDecimalString(), "224050.00");
  check("earned income before reclass (nothing allow-listed yet)", before.value.earnings.earnedIncome.toDecimalString(), "0.00");
  check("unclassified inflows before", before.value.earnings.unclassifiedInflows.toDecimalString(), "224050.00");

  const useCase = new ReclassifyWalletTransactions(new DrizzleUncategorisedWalletQuery(db), accounts, journal, clock);

  section("dry run writes nothing");
  const dry = await useCase.execute({ userId, mode: "dry-run" });
  if (!dry.ok) throw new Error(dry.error.message);
  check("scanned only wallet rows", dry.value.scanned, 9);
  check("reclassified", dry.value.reclassified, 7);
  check("left uncategorised (card payment tagged Income, Others)", dry.value.leftUncategorised, 2);
  check("left inflows", dry.value.leftUncategorisedAmount.inflows.toDecimalString(), "1000.00");
  check("left outflows", dry.value.leftUncategorisedAmount.outflows.toDecimalString(), "700.00");
  check("no batches", dry.value.requestIds.length, 0);
  // transit: +50000 − 50000; receivables: +3000 − 2000 + 5000.
  check("net-worth effect", dry.value.netWorthEffect.toDecimalString(), "6000.00");
  check("salary planned", dry.value.totals.filter((t) => t.toCode === "Income:Salary").map((t) => t.amount.toDecimalString()).join(), "171050.00");
  check("still 9 uncategorised wallet rows", (await new DrizzleUncategorisedWalletQuery(db).uncategorisedWalletTransactionIds(userId)).length, 9);

  section("apply");
  const applied = await useCase.execute({ userId, mode: "apply", batchSize: 3 });
  if (!applied.ok) throw new Error(applied.error.message);
  check("applied count", applied.value.reclassified, 7);
  check("atomic batches of 3", applied.value.requestIds.length, 3);
  check("postings still balance to zero", await sumPostings(), 0);
  check("bank balance unchanged", (await balances.balanceOf(userId, bank.id, CalendarDate.parse("2026-06-30"))).toDecimalString(), bankBefore.toDecimalString());
  check("receivables", (await balances.balanceOf(userId, receivables.id, CalendarDate.parse("2026-06-30"))).toDecimalString(), "6000.00");
  check("transit nets to zero", (await balances.balanceOf(userId, transit.id, CalendarDate.parse("2026-06-30"))).toDecimalString(), "0.00");
  check("salary", (await balances.balanceOf(userId, salary.id, CalendarDate.parse("2026-06-30"))).toDecimalString(), "171050.00");
  const live = await journal.findLiveByExternalIdPrefix(userId, "wallet");
  check("every wallet externalId still live exactly once", live.length, 9);
  checkTrue("fingerprints preserved (sync sees no edit)", live.every((row) => row.fingerprint === `fp-${row.externalId}`));
  const tombstoned = Number((await client.execute("select count(*) n from transactions where deleted_at is not null")).rows[0].n);
  check("originals tombstoned, not destroyed", tombstoned, 7);
  const audits = Number((await client.execute("select count(*) n from audit_events where action = 'SOFT_DELETE'")).rows[0].n);
  checkTrue("tombstones audited", audits >= 7);

  section("re-run changes nothing");
  const again = await useCase.execute({ userId, mode: "apply" });
  if (!again.ok) throw new Error(again.error.message);
  check("nothing reclassified", again.value.reclassified, 0);
  check("no batch written", again.value.requestIds.length, 0);
  check("two still uncategorised", again.value.leftUncategorised, 2);

  section("statements after");
  const after = await statements.execute({ userId, asOf: CalendarDate.parse("2026-06-30"), period });
  if (!after.ok) throw new Error(after.error.message);
  check("earned income", after.value.earnings.earnedIncome.toDecimalString(), "171050.00");
  check("unclassified inflows", after.value.earnings.unclassifiedInflows.toDecimalString(), "1000.00");
  check("unclassified outflows (Others + the non-Wallet row)", after.value.earnings.unclassifiedOutflows.toDecimalString(), "1000.00");
  checkTrue("accounting identity holds", after.value.identityHolds);
  const months = await balances.monthlyFlows(userId, period);
  check("monthly earned sums to the statement", months.reduce((sum, m) => sum.plus(m.earnedIncome ?? Money.zero()), Money.zero()).toDecimalString(), "171050.00");

  section("future imports — WalletSource routes Wallet categories");
  const walletAccount: WalletAccount = { id: "w-bank", name: "Bank", accountType: "CurrentAccount", archived: false, currencyCode: "INR", initial: "0", currentBalance: "0", creditBalance: null, balanceMode: null };
  const record = (id: string, amount: string, note: string, categoryName: string | null): WalletRecord => ({
    id, accountId: "w-bank", note, amount, currencyCode: "INR", recordDate: "2026-06-10T06:00:00Z", recordType: "x", categoryName, updatedAt: "2026-06-10T06:00:00Z", transfer: null,
  });
  const categoryAccounts = new Map((await accounts.list(userId)).map((a) => [a.code.toString(), a.id.value] as const));
  const read = new WalletSource().read({
    accounts: [walletAccount],
    records: [
      record("a", "-2500.00", "Movie", "Split/Share with friends"),
      record("b", "90000.00", "", "Income"),
      record("c", "-400.00", "Cafe", "Restaurant"),
      record("d", "-1000.00", "To savings", "Savings"),
    ],
    local: [],
    mapping: new Map([["w-bank", bank.id.value]]),
    openingAccountId: null,
    categoryAccounts,
  });
  const rows = read.run.batches.flatMap((b) => b.statement.rows);
  const rowOf = (externalId: string) => rows.find((r) => r.externalId === externalId);
  check("friend split → receivable counterpart", rowOf("wallet:a")?.counterpart?.accountId?.value, receivables.id.value);
  check("Income → salary classification", rowOf("wallet:b")?.classification?.accountId.value, salary.id.value);
  checkTrue("salary is not a transfer", !rowOf("wallet:b")?.counterpart);
  check("unknown category untouched", rowOf("wallet:c")?.counterpart ?? rowOf("wallet:c")?.classification ?? null, null);
  check("savings → transit counterpart", rowOf("wallet:d")?.counterpart?.accountId?.value, transit.id.value);
  const legacy = new WalletSource().read({ accounts: [walletAccount], records: [record("a", "-2500.00", "Movie", "Split/Share with friends")], local: [], mapping: new Map([["w-bank", bank.id.value]]), openingAccountId: null });
  check("without categoryAccounts nothing changes", legacy.run.batches[0].statement.rows[0].counterpart ?? null, null);

  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
