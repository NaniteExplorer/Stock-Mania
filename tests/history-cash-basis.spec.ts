/**
 * Amendment H10 — History cash basis.
 *
 * `DrizzleBalanceQuery.monthlyCashFlows` counts each transaction's net effect on
 * the owner's own money accounts: in → income, out → expense, own-to-own → neither.
 * Outside the boundary: Income/Expense/Equity accounts, Transfers in Transit and
 * Receivables (CashBoundaryPolicy).
 */
import { readFileSync, readdirSync, rmSync, mkdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { ledgerAccounts, postings, transactions, users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { Ok, UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate, DateRange } from "@/core/time";
import { CashBoundaryPolicy } from "@/domain/cash-boundary";
import { DrizzleBalanceQuery } from "@/infra/repositories";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/history-cash-basis.db";
type Kind = "ASSET" | "LIABILITY" | "INCOME" | "EXPENSE" | "EQUITY";
type Leg = [code: string, side: "DEBIT" | "CREDIT", rupees: number];

async function main() {
  mkdirSync("./tmp", { recursive: true });
  for (const suffix of ["", "-shm", "-wal"]) {
    try { rmSync(DB_FILE + suffix); } catch { /* not there */ }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  for (const file of readdirSync("./src/infra/db/migrations").filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`./src/infra/db/migrations/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await client.execute(statement.trim());
    }
  }

  const now = new Date("2026-03-01T00:00:00Z");
  const owner = UserId.from("user_cash_owner");
  const other = UserId.from("user_cash_other");
  for (const user of [owner, other]) {
    await db.insert(users).values({ id: user.value, name: "T", email: `${user.value}@example.com`, emailVerified: true, createdAt: now, updatedAt: now });
  }

  const accounts: [string, Kind][] = [
    ["Assets:Bank:HDFC", "ASSET"], ["Assets:Cash", "ASSET"], ["Assets:Jewellery:Gold", "ASSET"],
    ["Assets:Transfers in Transit", "ASSET"], ["Assets:Receivables", "ASSET"],
    ["Liabilities:Credit Cards:Axis", "LIABILITY"], ["Liabilities:Credit Cards:HDFC", "LIABILITY"],
    ["Assets:Bank:Chase USD", "ASSET"],
    ["Income:Salary", "INCOME"], ["Expenses:Food", "EXPENSE"], ["Equity:Opening Balances", "EQUITY"],
  ];
  const ids = new Map<string, string>();
  for (const user of [owner, other]) {
    for (const [code, type] of accounts) {
      const id = `${user.value}:${code}`;
      ids.set(id, id);
      await db.insert(ledgerAccounts).values({ id, userId: user.value, code, name: code, type });
    }
  }

  let seq = 0;
  async function post(user: UserId, date: string, legs: Leg[], flags: { deleted?: boolean; forecast?: boolean; deletedLeg?: boolean; currency?: string } = {}) {
    const txnId = `t${++seq}`;
    await db.insert(transactions).values({
      id: txnId, userId: user.value, txnType: "TRANSFER", txnDate: date, description: txnId,
      isForecast: flags.forecast ?? false, deletedAt: flags.deleted ? now : null,
    });
    let index = 0;
    for (const [code, side, rupees] of legs) {
      await db.insert(postings).values({
        id: `${txnId}p${index}`, transactionId: txnId, accountId: `${user.value}:${code}`,
        direction: side, amountMinor: rupees * 100, seq: index, currency: flags.currency ?? "INR",
        deletedAt: flags.deletedLeg ? now : null,
      });
      index += 1;
    }
  }

  const bank = "Assets:Bank:HDFC";
  const card = "Liabilities:Credit Cards:Axis";
  // January
  await post(owner, "2026-01-05", [[bank, "DEBIT", 50000], ["Income:Salary", "CREDIT", 50000]]); // salary: in 50,000
  await post(owner, "2026-01-06", [["Expenses:Food", "DEBIT", 1200], [card, "CREDIT", 1200]]); // card spend: out 1,200
  await post(owner, "2026-01-20", [[card, "DEBIT", 1200], [bank, "CREDIT", 1200]]); // card bill: neither
  await post(owner, "2026-01-21", [["Assets:Jewellery:Gold", "DEBIT", 7000], [bank, "CREDIT", 7000]]); // gold buy: neither
  await post(owner, "2026-01-22", [["Assets:Cash", "DEBIT", 500], [bank, "CREDIT", 500]]); // bank → cash: neither
  // H11: same-month transit pair (bank → transit, transit → cash): nets to zero in January
  await post(owner, "2026-01-10", [["Assets:Transfers in Transit", "DEBIT", 10000], [bank, "CREDIT", 10000]]);
  await post(owner, "2026-01-11", [["Assets:Cash", "DEBIT", 10000], ["Assets:Transfers in Transit", "CREDIT", 10000]]);
  // February
  await post(owner, "2026-02-01", [[bank, "DEBIT", 10000], ["Equity:Opening Balances", "CREDIT", 10000]]); // opening: in 10,000
  await post(owner, "2026-02-02", [[bank, "DEBIT", 3000], ["Assets:Transfers in Transit", "CREDIT", 3000]]); // transit inbound: in 3,000
  await post(owner, "2026-02-03", [["Assets:Receivables", "DEBIT", 2000], [bank, "CREDIT", 2000]]); // lend: own → own, neither (H12)
  await post(owner, "2026-02-10", [[bank, "DEBIT", 1500], ["Assets:Receivables", "CREDIT", 1500]]); // repaid: own → own, neither (H12)
  // H11: cross-month transit pair: March shows the out-half, April the in-half
  await post(owner, "2026-03-28", [["Assets:Transfers in Transit", "DEBIT", 4000], [bank, "CREDIT", 4000]]);
  await post(owner, "2026-04-02", [["Assets:Cash", "DEBIT", 4000], ["Assets:Transfers in Transit", "CREDIT", 4000]]);
  // Must be ignored
  await post(owner, "2026-02-11", [[bank, "DEBIT", 99999], ["Income:Salary", "CREDIT", 99999]], { deleted: true });
  await post(owner, "2026-02-12", [[bank, "DEBIT", 88888], ["Income:Salary", "CREDIT", 88888]], { deletedLeg: true });
  await post(owner, "2026-02-13", [["Expenses:Food", "DEBIT", 7777], [bank, "CREDIT", 7777]], { forecast: true });
  await post(other, "2026-01-05", [[bank, "DEBIT", 66666], ["Income:Salary", "CREDIT", 66666]]);
  await post(other, "2026-02-05", [["Expenses:Food", "DEBIT", 5555], [bank, "CREDIT", 5555]]);

  const balances = new DrizzleBalanceQuery(db);
  const flows = await balances.monthlyCashFlows(owner, DateRange.of(CalendarDate.parse("2026-01-01"), CalendarDate.parse("2026-04-30")));
  const jan = flows.find((f) => f.month === "2026-01")!;
  const feb = flows.find((f) => f.month === "2026-02")!;
  const mar = flows.find((f) => f.month === "2026-03")!;
  const apr = flows.find((f) => f.month === "2026-04")!;
  const r = (rupees: number) => Money.fromMinor(rupees * 100, Currency.of("INR")).toString();

  section("H10 — cash-basis month flows");
  check("four months", flows.length, 4);
  check("Jan income = salary only", jan.income.toString(), r(50000));
  check("Jan expense = card spend only (bill, gold, cash moves are neither)", jan.expense.toString(), r(1200));
  check("Feb income = opening 10,000 + transit 3,000 (repayment is neither, H12)", feb.income.toString(), r(13000));
  check("Feb expense = 0: lending is neither (H12); deleted, forecast, other user ignored", feb.expense.toString(), r(0));

  section("H11 — transit halves netted per month");
  // Same-month pair (Jan 10/11) already covered: Jan income/expense above are unchanged by it.
  // Unmatched inbound half (Feb 2, 3,000) still counts in Feb income above.
  check("Mar: cross-month out-half is expense", mar.expense.toString(), r(4000));
  check("Mar: no income", mar.income.toString(), r(0));
  check("Apr: cross-month in-half is income", apr.income.toString(), r(4000));
  check("Apr: no expense", apr.expense.toString(), r(0));

  section("H10 — CashBoundaryPolicy");
  const policy = new CashBoundaryPolicy();
  checkTrue("bank is own money", policy.isOwnMoney(bank, "ASSET"));
  checkTrue("card is own money", policy.isOwnMoney(card, "LIABILITY"));
  checkTrue("transit is outside", !policy.isOwnMoney("Assets:Transfers in Transit", "ASSET"));
  checkTrue("receivables (and TDS) are inside the boundary (H12)", policy.isOwnMoney("Assets:Receivables:TDS", "ASSET"));
  checkTrue("transit stays outside", !policy.isOwnMoney("Assets:Transfers in Transit", "ASSET"));
  checkTrue("transit is a transit leg", policy.isTransitLeg("Assets:Transfers in Transit"));
  checkTrue("transit child is a transit leg", policy.isTransitLeg("Assets:Transfers in Transit:Paytm"));
  checkTrue("bank is not a transit leg", !policy.isTransitLeg(bank));
  checkTrue("equity is outside", !policy.isOwnMoney("Equity:Opening Balances", "EQUITY"));

  section("Gap cover — empty months, liability-only moves at month edges, non-INR");
  const card2 = "Liabilities:Credit Cards:HDFC";
  const usd = "Assets:Bank:Chase USD";
  // May 31: card spend on the last day of May → May expense.
  await post(owner, "2026-05-31", [["Expenses:Food", "DEBIT", 900], [card, "CREDIT", 900]]);
  // Jun 1: card-to-card balance transfer (liability only) → neither, even on a month's first day.
  await post(owner, "2026-06-01", [[card, "DEBIT", 900], [card2, "CREDIT", 900]]);
  // Jun 30: second card refunds a spend (liability only + expense) → money in on the month's last day.
  await post(owner, "2026-06-30", [[card2, "DEBIT", 300], ["Expenses:Food", "CREDIT", 300]]);
  // Aug: USD salary into a USD account, converted at month-end.
  await post(owner, "2026-08-15", [[usd, "DEBIT", 100], ["Income:Salary", "CREDIT", 100]], { currency: "USD" });

  const asOfSeen: string[] = [];
  const fx = {
    async convert(amount: Money, into: Currency, asOf: CalendarDate) {
      asOfSeen.push(`${amount.currency.code}@${asOf.toISO()}`);
      return Ok({ amount: Money.fromMinor(amount.toMinorNumber() * 83, into) });
    },
  };
  const gap = await new DrizzleBalanceQuery(db, Currency.of("INR"), fx).monthlyCashFlows(
    owner, DateRange.of(CalendarDate.parse("2026-05-01"), CalendarDate.parse("2026-08-31")),
  );
  const at = (m: string) => gap.find((f) => f.month === m)!;
  check("range May–Aug gives four months, empty ones included", gap.map((f) => f.month).join(","), "2026-05,2026-06,2026-07,2026-08");
  check("May 31 card spend is May expense", at("2026-05").expense.toString(), r(900));
  check("May has no income", at("2026-05").income.toString(), r(0));
  check("Jun: card-to-card transfer is neither; Jun 30 refund is income 300", at("2026-06").income.toString(), r(300));
  check("Jun: no expense from the card-to-card transfer", at("2026-06").expense.toString(), r(0));
  check("Jul (no rows) is zero-filled: income", at("2026-07").income.toString(), r(0));
  check("Jul (no rows) is zero-filled: expense", at("2026-07").expense.toString(), r(0));
  check("Aug USD 100 salary converts to INR 8,300", at("2026-08").income.toString(), r(8300));
  check("Aug income is in reporting currency", at("2026-08").income.currency.code, "INR");
  checkTrue("USD converted at month-end of August", asOfSeen.includes("USD@2026-08-31"));
  let threw = false;
  try {
    await new DrizzleBalanceQuery(db, Currency.of("INR")).monthlyCashFlows(owner, DateRange.of(CalendarDate.parse("2026-08-01"), CalendarDate.parse("2026-08-31")));
  } catch { threw = true; }
  checkTrue("non-INR without a converter fails loudly instead of mixing currencies", threw);

  client.close();
  for (const suffix of ["", "-shm", "-wal"]) {
    try { rmSync(DB_FILE + suffix); } catch { /* gone */ }
  }
  done();
}

main().catch((error) => { console.error(error); process.exit(1); });
