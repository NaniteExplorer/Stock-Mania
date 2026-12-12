/**
 * Accounts analytics queries (`src/infra/account-analytics.ts`) and the use case
 * against a real libSQL file with every migration applied, including 0031.
 *
 *  - scope: bank/savings/cash INR accounts only; Transfers in Transit, wallets,
 *    cards, soft-deleted accounts and other users are out;
 *  - soft-deleted transactions/postings are ignored;
 *  - `external` is true only when every counterpart is INCOME/EXPENSE;
 *  - openings + daily deltas reproduce the balance; min balance round-trips.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { ledgerAccounts, postings, transactions, users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { UserId, newUuid } from "@/core/kernel";
import { DrizzleAccountAnalyticsQuery } from "@/infra/account-analytics";
import { buildAccountsAnalytics } from "@/app/account-analytics.usecases";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/account-analytics-db.db";

async function main() {
  for (const suffix of ["", "-shm", "-wal"]) {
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

  const now = new Date();
  const me = UserId.from("user_an_1");
  const other = UserId.from("user_an_2");
  for (const id of [me, other]) {
    await db.insert(users).values({ id: id.value, name: "T", email: `${id.value}@example.com`, emailVerified: true, createdAt: now, updatedAt: now });
  }
  const account = async (user: UserId, code: string, type: "ASSET" | "INCOME" | "EXPENSE" | "LIABILITY" | "EQUITY", subtype: string | null, extra: Partial<typeof ledgerAccounts.$inferInsert> = {}) => {
    const id = newUuid();
    await db.insert(ledgerAccounts).values({ id, userId: user.value, code, name: code.split(":").pop() ?? code, type, subtype: subtype as never, ...extra });
    return id;
  };
  const txn = async (user: UserId, date: string, description: string, legs: [string, "DEBIT" | "CREDIT", number][], deleted = false) => {
    const id = newUuid();
    await db.insert(transactions).values({ id, userId: user.value, txnType: "DEPOSIT" as never, txnDate: date, description, deletedAt: deleted ? now : null } as never);
    let seq = 0;
    for (const [accountId, direction, amountMinor] of legs) {
      await db.insert(postings).values({ id: newUuid(), transactionId: id, accountId, direction, amountMinor, seq: seq++ } as never);
    }
  };

  const hdfc = await account(me, "Assets:Bank:HDFC", "ASSET", "BANK");
  const cash = await account(me, "Assets:Cash:Wallet", "ASSET", "CASH");
  const transit = await account(me, "Assets:Transfers in Transit", "ASSET", "BANK");
  const paytm = await account(me, "Assets:Wallets:Paytm", "ASSET", "WALLET");
  const gone = await account(me, "Assets:Bank:Old", "ASSET", "BANK", { deletedAt: now });
  const usd = await account(me, "Assets:Bank:Chase", "ASSET", "BANK", { currency: "USD" });
  const salary = await account(me, "Income:Salary", "INCOME", null);
  const interest = await account(me, "Income:Investing:Interest", "INCOME", null);
  const food = await account(me, "Expenses:Food", "EXPENSE", null);
  const opening = await account(me, "Equity:Opening Balances", "EQUITY", null);
  const theirs = await account(other, "Assets:Bank:Theirs", "ASSET", "BANK");
  const theirIncome = await account(other, "Income:Salary", "INCOME", null);

  await txn(me, "2026-09-30", "Opening", [[hdfc, "DEBIT", 1_000_00], [opening, "CREDIT", 1_000_00]]);
  await txn(me, "2026-10-01", "ACME PAYROLL", [[hdfc, "DEBIT", 50_000_00], [salary, "CREDIT", 50_000_00]]);
  await txn(me, "2026-11-01", "ACME PAYROLL", [[hdfc, "DEBIT", 50_000_00], [salary, "CREDIT", 50_000_00]]);
  await txn(me, "2026-11-02", "ATM WDL", [[cash, "DEBIT", 5_000_00], [hdfc, "CREDIT", 5_000_00]]);
  await txn(me, "2026-11-03", "Groceries", [[food, "DEBIT", 1_200_00], [cash, "CREDIT", 1_200_00]]);
  await txn(me, "2026-11-04", "To Paytm via transit", [[transit, "DEBIT", 2_000_00], [hdfc, "CREDIT", 2_000_00]]);
  await txn(me, "2026-11-30", "Interest", [[hdfc, "DEBIT", 150_00], [interest, "CREDIT", 150_00]]);
  await txn(me, "2026-12-05", "Swiggy", [[food, "DEBIT", 800_00], [hdfc, "CREDIT", 800_00]]);
  await txn(me, "2026-12-06", "Deleted spend", [[food, "DEBIT", 99_999_00], [hdfc, "CREDIT", 99_999_00]], true);
  await txn(me, "2026-12-06", "Paytm spend", [[food, "DEBIT", 100_00], [paytm, "CREDIT", 100_00]]);
  await txn(other, "2026-12-01", "Not mine", [[theirs, "DEBIT", 7_777_00], [theirIncome, "CREDIT", 7_777_00]]);

  const q = new DrizzleAccountAnalyticsQuery(db);

  section("scope");
  const scoped = await q.accounts(me);
  checkDeep("bank + cash INR, live, net-worth only", scoped.map((a) => a.code).sort(), ["Assets:Bank:HDFC", "Assets:Cash:Wallet"]);
  checkTrue("other users invisible", !(await q.accounts(other)).some((a) => a.id === hdfc));
  void gone; void usd; void theirs;

  section("load");
  const ids = scoped.map((a) => a.id);
  const loaded = await q.load(me, ids, { seriesStart: "2026-11-01", movementsStart: "2026-10-01", end: "2026-12-13" });
  check("opening before window (HDFC)", loaded.openings.get(hdfc), 51_000_00n);
  const deltaSum = loaded.deltas.filter((d) => d.accountId === hdfc).reduce((a, d) => a + d.delta, 0n);
  check("HDFC balance = opening + deltas (deleted ignored)", 51_000_00n + deltaSum, 93_350_00n);
  check("first posting date", loaded.firstDate, "2026-09-30");
  const byDesc = new Map(loaded.movements.map((m) => [`${m.accountId}:${m.description}`, m]));
  check("salary is external", byDesc.get(`${hdfc}:ACME PAYROLL`)?.external, true);
  check("ATM transfer is not external", byDesc.get(`${hdfc}:ATM WDL`)?.external, false);
  check("transit hop is not external", byDesc.get(`${hdfc}:To Paytm via transit`)?.external, false);
  check("cash spend external with category", byDesc.get(`${cash}:Groceries`)?.categoryCode, "Expenses:Food");
  check("signed amount: spend negative", byDesc.get(`${hdfc}:Swiggy`)?.amount, -800_00n);
  checkTrue("deleted txn absent", !byDesc.has(`${hdfc}:Deleted spend`));
  checkTrue("wallet movement absent", !loaded.movements.some((m) => m.accountId === paytm));
  check("opening outside movement window", byDesc.has(`${hdfc}:Opening`), false);
  checkDeep("empty id list", await q.load(me, [], { seriesStart: "2026-11-01", movementsStart: "2026-10-01", end: "2026-12-13" }), { openings: new Map(), deltas: [], movements: [], firstDate: null });

  section("min balance (migration 0031)");
  check("unset → null", await q.minBalance(me, hdfc), null);
  await q.setMinBalance(me, hdfc, 10_000_00n);
  check("round-trips", await q.minBalance(me, hdfc), 10_000_00n);
  await q.setMinBalance(other, hdfc, 1n);
  check("another user cannot set it", await q.minBalance(me, hdfc), 10_000_00n);
  check("another user cannot read it", await q.minBalance(other, hdfc), null);

  section("use case");
  const view = await buildAccountsAnalytics(q, me, "2026-12-13", "6M");
  check("total", view.total, (93_350_00 + 3_800_00).toString());
  check("interest 12M", view.insights.interest12m, "15000");
  const nov = view.cashFlow.find((f) => f.month === "2026-11");
  checkDeep("Nov in/out: transfers excluded", [nov?.in, nov?.out], ["5015000", "120000"]);
  check("cash withdrawn Nov", view.cash.find((c) => c.month === "2026-11")?.withdrawn, "500000");
  check("untracked cash Nov", view.cash.find((c) => c.month === "2026-11")?.untracked, "380000");
  checkTrue("series <= 400 points", view.series.length <= 400 && view.series.length > 0);
  check("MAB min carried", view.mab.find((m) => m.accountId === hdfc)?.minBalance, "1000000");
  check("salary day", view.salary?.dayOfMonth, 1);
  check("health score present", typeof view.health.score, "number");
  const all = await buildAccountsAnalytics(q, me, "2026-12-13", "All");
  check("All starts at first posting", all.series[0]?.x, "2026-09-30");
  const nobody = await buildAccountsAnalytics(q, UserId.from("user_none"), "2026-12-13");
  check("no accounts → empty view", nobody.accounts.length, 0);
  check("no accounts → no health score", nobody.health.score, null);

  client.close();
  done();
}

void main();
