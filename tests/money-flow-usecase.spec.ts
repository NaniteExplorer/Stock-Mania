/**
 * "Where it went" read model against a real libSQL file with every migration
 * applied: owner scoping (another user's data contributes nothing), each source
 * (journal, ledger principal, reversals/forecasts/deleted ignored, interest
 * excluded, loan flags, premiums), and the query time on a ~38k-transaction ledger.
 * Made-up figures.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { UserId, newUuid } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import * as schema from "@/infra/db/schema";
import { DrizzleMoneyJournalRepository } from "@/infra/money-journal-store";
import { DrizzleMoneyFlowLedgerReader } from "@/infra/money-flow-store";
import { MoneyFlowQuery, type PremiumSource } from "@/app/money-flow.usecases";
import { check, checkTrue, done, section } from "./harness";

const client = createClient({ url: `file:tmp/money-flow-${newUuid()}.db` });
const db = drizzle(client, { schema });
const owner = UserId.from("flow-owner"), other = UserId.from("flow-other");
const asOf = CalendarDate.parse("2026-12-23");
const exec = (sql: string, args: (string | number | null)[] = []) => client.execute({ sql, args });

async function account(user: UserId, code: string, type: string, subtype: string | null) {
  const id = newUuid();
  await exec("INSERT INTO ledger_accounts(id,user_id,code,name,type,subtype,currency,is_system) VALUES(?,?,?,?,?,?,?,0)", [id, user.value, code, code, type, subtype, "INR"]);
  return id;
}
async function txn(user: UserId, date: string, type: string, legs: [string, "DEBIT" | "CREDIT", number][], o: { forecast?: boolean; reverses?: string | null; deleted?: boolean } = {}) {
  const t = newUuid();
  await exec("INSERT INTO transactions(id,user_id,txn_type,txn_date,description,is_forecast,reverses_transaction_id,deleted_at) VALUES(?,?,?,?,?,?,?,?)",
    [t, user.value, type, date, type, o.forecast ? 1 : 0, o.reverses ?? null, o.deleted ? 1 : null]);
  let seq = 0;
  for (const [acc, dir, rupees] of legs) {
    await exec("INSERT INTO postings(id,transaction_id,account_id,direction,amount_minor,currency,seq) VALUES(?,?,?,?,?,'INR',?)", [newUuid(), t, acc, dir, rupees * 100, seq++]);
  }
  return t;
}
async function journal(user: UserId, on: string, direction: string, category: string, rupees: number) {
  await exec("INSERT INTO money_journal_entries(id,user_id,occurred_on,direction,category,title,gross_minor,net_minor) VALUES(?,?,?,?,?,?,?,?)",
    [newUuid(), user.value, on, direction, category, category, rupees * 100, direction === "IN" ? rupees * 100 : null]);
}
const noPremiums: PremiumSource = { list: async () => [], expenseLegs: async () => [], walletLegs: async () => [] };

async function main() {
  const dir = "src/infra/db/migrations";
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const s of readFileSync(`${dir}/${name}`, "utf8").split("--> statement-breakpoint")) if (s.trim()) await client.execute(s);
  }
  for (const u of [owner, other]) await exec("INSERT INTO user(id,name,email) VALUES(?,?,?)", [u.value, u.value, `${u.value}@example.test`]);

  const bank = await account(owner, "Assets:Bank", "ASSET", "BANK");
  const salary = await account(owner, "Income:Salary", "INCOME", null);
  const interest = await account(owner, "Income:Interest", "INCOME", null);
  const food = await account(owner, "Expenses:Food", "EXPENSE", null);
  const loan = await account(owner, "Liabilities:Loan", "LIABILITY", "LOAN");
  const loanInt = await account(owner, "Expenses:Loan interest", "EXPENSE", null);
  const otherBank = await account(other, "Assets:Bank", "ASSET", "BANK");
  const otherIncome = await account(other, "Income:Salary", "INCOME", null);

  await journal(owner, "2025-05-01", "IN", "SALARY", 100000);
  await journal(owner, "2025-06-01", "OUT", "FAMILY_SUPPORT", 10000);
  await journal(other, "2025-05-01", "IN", "SALARY", 999999);
  await txn(owner, "2025-05-01", "DEPOSIT", [[bank, "DEBIT", 100000], [salary, "CREDIT", 100000]]);
  await txn(owner, "2025-06-01", "WITHDRAWAL", [[food, "DEBIT", 15000], [bank, "CREDIT", 15000]]);
  await txn(owner, "2025-07-01", "INTEREST", [[bank, "DEBIT", 700], [interest, "CREDIT", 700]]);
  const wrong = await txn(owner, "2025-07-02", "WITHDRAWAL", [[food, "DEBIT", 5000], [bank, "CREDIT", 5000]]);
  await txn(owner, "2025-07-03", "REVERSAL", [[bank, "DEBIT", 5000], [food, "CREDIT", 5000]], { reverses: wrong });
  await txn(owner, "2027-01-01", "WITHDRAWAL", [[food, "DEBIT", 1], [bank, "CREDIT", 1]], { forecast: true });
  await txn(owner, "2025-07-04", "WITHDRAWAL", [[food, "DEBIT", 3], [bank, "CREDIT", 3]], { deleted: true });
  await txn(owner, "2025-08-01", "TRANSFER", [[bank, "DEBIT", 20000], [loan, "CREDIT", 20000]]);
  await txn(owner, "2025-09-01", "TRANSFER", [[loan, "DEBIT", 1500], [loanInt, "DEBIT", 500], [bank, "CREDIT", 2000]]);
  await txn(other, "2025-05-01", "DEPOSIT", [[otherBank, "DEBIT", 999999], [otherIncome, "CREDIT", 999999]]);

  const query = new MoneyFlowQuery(new DrizzleMoneyJournalRepository(db), new DrizzleMoneyFlowLedgerReader(db), noPremiums);

  section("owner scoping");
  const res = await query.execute({ userId: owner, asOf });
  checkTrue("ok", res.ok);
  if (!res.ok) return done();
  const f = res.flow;
  check("received is the owner's only", f.received.minor, 10000000n);
  const saved = f.groups.find((g) => g.key === "SAVED")?.amount.minor;
  // 100000 − 15000 (food) + 20000 (loan in) − 2000 (EMI); interest, reversed pair, forecast and deleted rows ignored.
  check("bank principal", saved, 10300000n);
  check("net borrowed", f.borrowed.minor, 1850000n);
  check("loan interest tracked", f.groups.find((g) => g.key === "OBLIGATIONS")?.children.find((c) => c.key === "LOAN_INTEREST")?.amount.minor, 50000n);
  check("family support from journal", f.groups.find((g) => g.key === "FAMILY")?.amount.minor, 1000000n);
  checkTrue("identity balances", f.received.minor + f.borrowed.minor === f.groups.reduce((s, g) => s + g.amount.minor, 0n) + f.residual.minor);
  check("residual = untracked food (net of family entered in journal)", f.residual.minor, 1500000n - 1000000n);
  const stranger = await query.execute({ userId: UserId.from("nobody"), asOf });
  check("unknown user sees nothing", stranger.ok && stranger.flow.status, "NO_INCOME");

  section("premiums source");
  const withPremium: PremiumSource = {
    list: async () => [{ id: "p1", currency: Currency.INR, premiumLink: { accountId: "wallet:x", keyword: null } }],
    expenseLegs: async () => [],
    walletLegs: async () => [{ postingId: "w1", accountId: "wallet:x", on: CalendarDate.parse("2025-10-01"), description: "premium", amount: Money.fromMinor(1200000n, Currency.INR) }],
  };
  const p = await new MoneyFlowQuery(new DrizzleMoneyJournalRepository(db), new DrizzleMoneyFlowLedgerReader(db), withPremium).execute({ userId: owner, asOf });
  check("insurance child", p.ok && p.flow.groups.find((g) => g.key === "OBLIGATIONS")?.children.find((c) => c.key === "INSURANCE")?.amount.minor, 1200000n);
  const failing: PremiumSource = { ...noPremiums, list: async () => { throw new Error("down"); } };
  const partial = await new MoneyFlowQuery(new DrizzleMoneyJournalRepository(db), new DrizzleMoneyFlowLedgerReader(db), failing).execute({ userId: owner, asOf });
  checkTrue("premium failure is partial, said aloud", partial.ok && partial.premiumsUnavailable);

  section("query time on a ~38k-transaction ledger");
  const big = UserId.from("flow-big");
  await exec("INSERT INTO user(id,name,email) VALUES(?,?,?)", [big.value, big.value, "big@example.test"]);
  const bigBank = await account(big, "Assets:Bank", "ASSET", "BANK"), bigExp = await account(big, "Expenses:X", "EXPENSE", null);
  await client.execute("BEGIN");
  for (let i = 0; i < 38000; i++) {
    const t = `bt${i}`, day = new Date(Date.UTC(2023, 0, 1) + (i % 1400) * 86400000).toISOString().slice(0, 10);
    await exec("INSERT INTO transactions(id,user_id,txn_type,txn_date,description,is_forecast) VALUES(?,?,?,?,?,0)", [t, big.value, "WITHDRAWAL", day, "x"]);
    await exec("INSERT INTO postings(id,transaction_id,account_id,direction,amount_minor,currency,seq) VALUES(?,?,?,?,?,'INR',0)", [`${t}a`, t, bigExp, "DEBIT", 100]);
    await exec("INSERT INTO postings(id,transaction_id,account_id,direction,amount_minor,currency,seq) VALUES(?,?,?,?,?,'INR',1)", [`${t}b`, t, bigBank, "CREDIT", 100]);
  }
  await client.execute("COMMIT");
  const reader = new DrizzleMoneyFlowLedgerReader(db);
  await reader.flowRows(big, asOf);
  const t0 = performance.now();
  const bigRows = await reader.flowRows(big, asOf);
  const ms = performance.now() - t0;
  console.log(`      flowRows over 38,000 transactions / 76,000 postings: ${ms.toFixed(0)} ms, ${bigRows.rows.length} aggregate rows`);
  checkTrue("aggregated, not per row", bigRows.rows.length < 200);
  checkTrue("under 1.5 s", ms < 1500);
  done();
}
void main();
