import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Rate } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import type { AccountId } from "@/domain/accounts";
import { DrizzleAccountMovementQuery, DrizzleAccountRepository, DrizzleBalanceQuery, DrizzleDepositEventRepository, DrizzleDepositRepository, DrizzleImportRepository, DrizzleTransactionRepository } from "@/infra/repositories";
import { DrizzleAccountResetStore } from "@/infra/account-reset-store";
import { OpenAccount, RecordTransaction, ReverseTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { RecomputeBalanceAdjustments, UndoImport } from "@/app/banking.usecases";
import { ClearAccountImports, DeleteAccount, PreviewAccountReset } from "@/app/account-reset.usecases";
import { EditDeposit, ListDeposits, OpenDeposit, PayRdInstalment, PayRdInstalments, RemoveRdInstalmentRecord } from "@/app/lending.usecases";

const folder = "experiments/deposit-control-20261221";
const database = `${folder}/synthetic-${randomUUID()}.db`;
const on = CalendarDate.parse;
const money = Money.fromRupees;
const rows: { name: string; passed: boolean; actual: unknown; expected: unknown }[] = [];
function assert(name: string, actual: unknown, expected: unknown) {
  const passed = JSON.stringify(actual) === JSON.stringify(expected);
  rows.push({ name, passed, actual, expected });
  console.log(`${passed ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(actual)}`);
}
function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}
const client = createClient({ url: "file:" + database });
try {
  const db = drizzle(client, { schema }) as unknown as Database;
  for (const file of readdirSync("src/infra/db/migrations").filter(f => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`src/infra/db/migrations/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await client.execute(statement.trim());
    }
  }
  const userId = UserId.from("synthetic_deposit_control");
  const now = new Date("2027-02-15T10:00:00Z");
  await db.insert(schema.users).values({ id: userId.value, name: "Synthetic", email: "synthetic@example.invalid", emailVerified: true, createdAt: now, updatedAt: now });
  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  const deposits = new DrizzleDepositRepository(db);
  const events = new DrizzleDepositEventRepository(db);
  const record = new RecordTransaction(accounts, journal);
  const openAccount = new OpenAccount(accounts, journal, clock);
  const openDeposit = new OpenDeposit(openAccount, deposits, record);
  const deps = [accounts, deposits, events, balances, record, clock] as const;
  const pay = new PayRdInstalment(...deps);
  const bulk = new PayRdInstalments(...deps);
  const edit = new EditDeposit(accounts, deposits, events);
  const removePayment = new RemoveRdInstalmentRecord(...deps, new ReverseTransaction(journal, clock));
  const list = new ListDeposits(accounts, deposits, balances, events);
  const imports = new DrizzleImportRepository(db);
  const store = new DrizzleAccountResetStore(db, clock);
  const clear = new ClearAccountImports(accounts, store, new UndoImport(imports, journal, clock), new RecomputeBalanceAdjustments(accounts, imports, new DrizzleAccountMovementQuery(db), journal, clock));
  const remove = new DeleteAccount(accounts, store, clear, () => now);
  const preview = new PreviewAccountReset(accounts, store);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  const bankId = unwrap(await openAccount.execute({ userId, name: "Synthetic bank", type: "ASSET", subtype: "BANK", openingBalance: money("100000"), openingBalanceOn: on("2026-01-01") })).accountId;
  const balance = async (id: AccountId) => (await balances.balanceOf(userId, id, on("2027-02-15"))).toDecimalString();
  const position = async (id: AccountId) => unwrap(await list.execute({ userId, asOf: on("2027-02-15") })).positions.find(p => p.deposit.id.equals(id))!;
  const rd = async (name: string, autoDebit: boolean, rate = "0") => unwrap(await openDeposit.execute({ userId, name, kind: "RECURRING_DEPOSIT", openedOn: on("2027-01-01"), instalment: money("1000"), months: 12, rate: Rate.annual(rate), autoDebit })).accountId;
  const auto = await rd("Auto", true);
  const manual = await rd("Manual", false);
  assert("auto ON hides manual payment action", (await position(auto)).actions.nextInstalment, null);
  assert("manual account exposes unpaid installment", (await position(manual)).actions.nextInstalment, 1);
  assert("auto assumes two due principal payments", (await position(auto)).value.toDecimalString(), "2000.00");
  assert("auto assumption has no ledger transfer", await balance(auto), "0.00");
  const bulkEarly = await bulk.execute({ userId, accountId: manual, fromAccountId: bankId, instalments: [{ instalmentNo: 3, paidOn: on("2027-02-15") }] });
  assert("bulk refuses early future-due ordinal", bulkEarly.ok, false);
  if (!bulkEarly.ok) rows.push({ name: "bulk early refusal message", passed: true, actual: bulkEarly.error.message, expected: "diagnostic" });
  const early = await pay.execute({ userId, accountId: manual, fromAccountId: bankId, instalmentNo: 3, paidOn: on("2027-02-15") });
  assert("single use case accepts same early ordinal", early.ok, true);
  assert("early money exists in ledger", await balance(manual), "1000.00");
  assert("early money omitted from domain current value until due", (await position(manual)).value.toDecimalString(), "0.00");
  const late = await bulk.execute({ userId, accountId: manual, fromAccountId: bankId, instalments: [{ instalmentNo: 1, paidOn: on("2027-02-15") }] });
  assert("bulk accepts late actual payment", late.ok, true);
  const lateEvent = (await events.listEvents(userId, manual)).find(e => e.instalmentNo === 1);
  assert("late event retains actual payment date", lateEvent?.effectiveOn.toISO(), "2027-02-15");
  const bankBeforeRetry = await balance(bankId);
  const lateRetry = await bulk.execute({ userId, accountId: manual, fromAccountId: bankId, instalments: [{ instalmentNo: 1, paidOn: on("2027-02-15") }] });
  assert("late retry succeeds", lateRetry.ok, true);
  assert("late retry moves no duplicate money", await balance(bankId), bankBeforeRetry);
  const dateA = await rd("Date A", false, "7");
  const dateB = await rd("Date B", false, "7");
  unwrap(await pay.execute({ userId, accountId: dateA, fromAccountId: bankId, instalmentNo: 1, paidOn: on("2027-01-01") }));
  unwrap(await pay.execute({ userId, accountId: dateB, fromAccountId: bankId, instalmentNo: 1, paidOn: on("2027-02-15") }));
  assert("different actual dates produce identical accrued value", (await position(dateA)).value.toDecimalString(), (await position(dateB)).value.toDecimalString());
  unwrap(await pay.execute({ userId, accountId: auto, fromAccountId: bankId, instalmentNo: 1, paidOn: on("2027-02-15") }));
  assert("manual record on auto moves only recorded principal into ledger", await balance(auto), "1000.00");
  assert("manual record on auto does not double-count domain principal", (await position(auto)).value.toDecimalString(), "2000.00");
  unwrap(await edit.execute({ userId, accountId: auto, autoDebit: false }));
  assert("toggle OFF removes unrecorded past assumptions", (await position(auto)).value.toDecimalString(), "1000.00");
  assert("toggle is account scoped", (await position(manual)).actions.nextInstalment, 2);
  const fd = unwrap(await openDeposit.execute({ userId, name: "Funded FD", kind: "FIXED_DEPOSIT", openedOn: on("2027-01-01"), principal: money("10000"), maturesOn: on("2028-01-01"), rate: Rate.annual("7"), fundedFromAccountId: bankId })).accountId;
  const fundedPreview = unwrap(await preview.execute({ userId, accountId: fd }));
  assert("funded FD preview refuses transfers", !!fundedPreview.deletionRefusal?.includes("transfer"), true);
  const bankBeforeDelete = await balance(bankId);
  assert("funded FD delete refused", (await remove.execute({ userId, accountId: fd, confirmName: "Funded FD" })).ok, false);
  assert("refused FD delete leaves bank unchanged", await balance(bankId), bankBeforeDelete);
  assert("refused FD delete leaves deposit balance", await balance(fd), "10000.00");
  const reversed = await rd("Reversed RD", false);
  const beforePay = await balance(bankId);
  unwrap(await pay.execute({ userId, accountId: reversed, fromAccountId: bankId, instalmentNo: 1, paidOn: on("2027-02-15") }));
  unwrap(await removePayment.execute({ userId, accountId: reversed, instalmentNo: 1 }));
  assert("remove payment returns bank money exactly", await balance(bankId), beforePay);
  assert("remove payment zeroes deposit ledger", await balance(reversed), "0.00");
  const reversedFootprint = await store.footprint(userId, reversed);
  assert("reversal pair still counts as two transfers", Number(reversedFootprint.transfers), 2);
  assert("already reversed payment still blocks deletion", (await remove.execute({ userId, accountId: reversed, confirmName: "Reversed RD" })).ok, false);
  const trial = await client.execute("SELECT SUM(CASE WHEN direction='DEBIT' THEN amount_minor ELSE -amount_minor END) AS s FROM postings WHERE deleted_at IS NULL");
  assert("synthetic ledger remains balanced", Number(trial.rows[0].s), 0);
  const results = { hypothesis: "Current production behavior cannot satisfy mixed manual/auto early-late control or funded deletion", database, fixedToday: "2027-02-15", passed: rows.filter(r => r.passed).length, total: rows.length, observations: rows, limitations: ["No production changes", "No funded-delete candidate implementation or failure-injection acceptance proof", "No browser, design or real-bank automation check", "RD only; investment contribution_schedules are a separate subsystem"] };
  writeFileSync(`${folder}/results.json`, JSON.stringify(results, null, 2) + "\n");
  if (rows.some(r => !r.passed)) process.exitCode = 1;
} finally {
  client.close();
}
