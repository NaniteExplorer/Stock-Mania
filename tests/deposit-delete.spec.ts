/**
 * Deposits slice 2b — deleting a deposit through the account delete.
 *
 * Runs on a migrated libSQL file with synthetic data: the deposit disappears from
 * ListDeposits, its deposit_terms, contributions, NPS holdings, account-scoped
 * rates and deposit_events are tombstoned (never hard-deleted), the ledger still
 * balances. Slice 2b repair (D2b-1): a funded deposit deletes too — every live
 * transfer is reversed by a mirror entry in the same transaction, reversed pairs
 * never block, a failure part-way changes nothing, and instalment removal is atomic.
 */

import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Quantity, Rate } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import {
  DrizzleAccountMovementQuery,
  DrizzleAccountRepository,
  DrizzleBalanceQuery,
  DrizzleDepositEventRepository,
  DrizzleDepositRepository,
  DrizzleImportRepository,
  DrizzleTransactionRepository,
} from "@/infra/repositories";
import { DrizzleAccountResetStore } from "@/infra/account-reset-store";
import { OpenAccount, RecordTransaction, ReverseTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { RecomputeBalanceAdjustments, UndoImport } from "@/app/banking.usecases";
import { ClearAccountImports, DeleteAccount, PreviewAccountReset } from "@/app/account-reset.usecases";
import { ListDeposits, MarkRdInstalmentMissed, OpenDeposit, PayRdInstalment, RemoveRdInstalmentRecord } from "@/app/lending.usecases";
import { deletionRefusal, describeDepositFootprint, describeReversal } from "@/domain/account-reset";
import { editDepositSchema, isRealIsoDate } from "../app/(root)/deposits/lifecycle-schema";
import type { AccountId } from "@/domain/accounts";
import { Count } from "@/core/units";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/deposit-delete.db";
const rupees = (value: string) => Money.fromRupees(value);
const on = (value: string) => CalendarDate.parse(value);

section("delete copy");
check("empty footprint says nothing", describeDepositFootprint({ terms: Count(0), contributions: Count(0), holdings: Count(0), rates: Count(0), events: Count(0) }), null);
check(
  "footprint copy",
  describeDepositFootprint({ terms: Count(1), contributions: Count(2), holdings: Count(0), rates: Count(1), events: Count(3) }),
  "Deposit terms · 2 contributions · 1 own rate · 3 lifecycle events",
);

section("reversal copy and refusal");
check("returns to", describeReversal({ transactionId: "x", txnDate: on("2027-01-01"), amount: rupees("10000"), direction: "IN", counterparty: "HDFC Savings" }), "₹10,000.00 returns to HDFC Savings");
check("taken back", describeReversal({ transactionId: "x", txnDate: on("2027-01-01"), amount: rupees("1500.5"), direction: "OUT", counterparty: "Bank" }), "₹1,500.50 is taken back from Bank");
const fp = { imports: Count(0), importedEntries: Count(0), manualEntries: Count(0), trades: Count(0), transfers: Count(2) };
checkTrue("non-deposit still refuses transfers", /transfer/.test(deletionRefusal("Bank", fp) ?? ""));
check("deposit: transfers never refuse", deletionRefusal("FD", fp, { transfersReversible: true }), null);
checkTrue("deposit: hand entries still refuse", /by hand/.test(deletionRefusal("FD", { ...fp, manualEntries: Count(1) }, { transfersReversible: true }) ?? ""));

section("edit deposit: impossible date is a field error, not a throw");
checkTrue("2027-02-28 is real", isRealIsoDate("2027-02-28"));
checkTrue("2027-02-30 is not", !isRealIsoDate("2027-02-30"));
const badEdit = editDepositSchema.safeParse({ accountId: "6f1c3c2e-8a1b-4c3d-9e2f-1a2b3c4d5e6f", name: "FD", maturesOn: "2027-02-30" });
checkTrue("schema rejects 2027-02-30", !badEdit.success && badEdit.error.issues.some((i) => i.path[0] === "maturesOn"));
checkTrue("schema accepts blank date", editDepositSchema.safeParse({ accountId: "6f1c3c2e-8a1b-4c3d-9e2f-1a2b3c4d5e6f", name: "FD", maturesOn: "" }).success);

async function main() {
  for (const suffix of ["", "-shm", "-wal"]) {
    try {
      rmSync(DB_FILE + suffix);
    } catch {
      /* not there */
    }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      const trimmed = statement.trim();
      if (trimmed) await client.execute(trimmed);
    }
  }
  const userId = UserId.from("user_deposit_delete");
  const now = new Date("2027-06-01T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "T", email: "dd@example.com", emailVerified: true, createdAt: now, updatedAt: now });

  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  const lending = new DrizzleDepositRepository(db);
  const events = new DrizzleDepositEventRepository(db);
  const record = new RecordTransaction(accounts, journal);
  const openAccount = new OpenAccount(accounts, journal, clock);
  const openDeposit = new OpenDeposit(openAccount, lending, record);
  const deps = [accounts, lending, events, balances, record, clock] as const;
  const pay = new PayRdInstalment(...deps);
  const miss = new MarkRdInstalmentMissed(...deps);
  const list = new ListDeposits(accounts, lending, balances, events);
  const imports = new DrizzleImportRepository(db);
  const store = new DrizzleAccountResetStore(db, clock);
  const recompute = new RecomputeBalanceAdjustments(accounts, imports, new DrizzleAccountMovementQuery(db), journal, clock);
  const clear = new ClearAccountImports(accounts, store, new UndoImport(imports, journal, clock), recompute);
  const remove = new DeleteAccount(accounts, store, clear, () => now);
  const preview = new PreviewAccountReset(accounts, store);

  await new SeedChartOfAccounts(accounts).execute({ userId });
  const bank = await openAccount.execute({ userId, name: "Bank", type: "ASSET", subtype: "BANK", openingBalance: rupees("500000"), openingBalanceOn: on("2026-03-31") });
  if (!bank.ok) throw new Error("bank");
  const bankId = bank.value.accountId;
  const listed = async () => {
    const r = await list.execute({ userId, asOf: on("2027-06-01") });
    return r.ok ? r.value.positions.map((p) => p.deposit.id.value) : [];
  };
  const live = async (table: string, accountId: AccountId, column = "account_id") =>
    Number((await client.execute({ sql: `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ? AND deleted_at IS NULL`, args: [accountId.value] })).rows[0].n);
  const all = async (table: string, accountId: AccountId, column = "account_id") =>
    Number((await client.execute({ sql: `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`, args: [accountId.value] })).rows[0].n);

  section("a dummy RD (no money, one missed instalment) deletes cleanly");
  const rd = await openDeposit.execute({ userId, name: "Dummy RD", kind: "RECURRING_DEPOSIT", openedOn: on("2027-01-01"), instalment: rupees("1000"), months: 12, rate: Rate.annual("7") });
  if (!rd.ok) throw new Error("rd");
  const rdId = rd.value.accountId;
  checkTrue("missed 1", (await miss.execute({ userId, accountId: rdId, instalmentNo: 1 })).ok);
  await lending.saveSchemeRate(userId, rdId.value, "2026-27", Rate.annual("7.1"));
  checkTrue("listed before", (await listed()).includes(rdId.value));
  const pv = await preview.execute({ userId, accountId: rdId });
  checkTrue("preview ok", pv.ok);
  if (pv.ok) {
    check("preview counts terms", Number(pv.value.deposit.terms), 1);
    check("preview counts deposit events", Number(pv.value.deposit.events), 1);
    check("preview counts own rate", Number(pv.value.deposit.rates), 1);
    check("not refused", pv.value.deletionRefusal, null);
  }
  const wrongName = await remove.execute({ userId, accountId: rdId, confirmName: "dummy rd" });
  checkTrue("typed name must match", !wrongName.ok);
  const deleted = await remove.execute({ userId, accountId: rdId, confirmName: "Dummy RD" });
  checkTrue("deleted", deleted.ok);
  checkTrue("gone from ListDeposits", !(await listed()).includes(rdId.value));
  check("terms tombstoned", await live("deposit_terms", rdId), 0);
  check("events tombstoned", await live("deposit_events", rdId), 0);
  check("own rate tombstoned", await live("scheme_rates", rdId, "scheme_key"), 0);
  check("rows kept (soft delete, not hard)", (await all("deposit_terms", rdId)) + (await all("deposit_events", rdId)) + (await all("scheme_rates", rdId, "scheme_key")), 3);

  section("PPF with contributions and an NPS account with holdings");
  const ppf = await openDeposit.execute({ userId, name: "Dummy PPF", kind: "PPF", openedOn: on("2026-04-01") });
  if (!ppf.ok) throw new Error("ppf");
  await lending.saveContribution(userId, { accountId: ppf.value.accountId, financialYear: "2026-27", amount: rupees("50000") });
  const nps = await openDeposit.execute({ userId, name: "Dummy NPS", kind: "NPS", openedOn: on("2026-04-01"), npsTier: "TIER_I" });
  if (!nps.ok) throw new Error("nps");
  await lending.saveNpsHolding(userId, nps.value.accountId, "E", Quantity.fromString("12.5"));
  checkTrue("PPF deleted", (await remove.execute({ userId, accountId: ppf.value.accountId, confirmName: "Dummy PPF" })).ok);
  check("contributions tombstoned", await live("deposit_contributions", ppf.value.accountId), 0);
  check("PPF terms tombstoned", await live("deposit_terms", ppf.value.accountId), 0);
  checkTrue("NPS deleted", (await remove.execute({ userId, accountId: nps.value.accountId, confirmName: "Dummy NPS" })).ok);
  check("holdings tombstoned", await live("nps_holdings", nps.value.accountId), 0);
  checkTrue("PPF gone from ListDeposits", !(await listed()).includes(ppf.value.accountId.value));

  section("an FD with an opening balance deletes; its opening entry goes with it");
  const fd = await openDeposit.execute({ userId, name: "Old FD", kind: "FIXED_DEPOSIT", openedOn: on("2026-04-01"), principal: rupees("25000"), maturesOn: on("2028-04-01"), rate: Rate.annual("7") });
  if (!fd.ok) throw new Error("fd");
  checkTrue("Old FD deleted", (await remove.execute({ userId, accountId: fd.value.accountId, confirmName: "Old FD" })).ok);
  checkTrue("Old FD gone", !(await listed()).includes(fd.value.accountId.value));

  const reverseTx = new ReverseTransaction(journal, clock);
  const removeRec = new RemoveRdInstalmentRecord(...deps, reverseTx);
  const bankBal = async () => (await balances.balanceOf(userId, bankId, on("2027-06-01"))).toDecimalString();
  const liveTxnsOf = async (accountId: AccountId) =>
    Number((await client.execute({ sql: "SELECT COUNT(DISTINCT t.id) AS n FROM postings p JOIN transactions t ON t.id = p.transaction_id WHERE p.account_id = ? AND p.deleted_at IS NULL AND t.deleted_at IS NULL", args: [accountId.value] })).rows[0].n);
  const counts = async () => {
    const r = await client.execute("SELECT (SELECT COUNT(*) FROM transactions) AS t, (SELECT COUNT(*) FROM postings) AS p, (SELECT COUNT(*) FROM ledger_accounts WHERE deleted_at IS NULL) AS a, (SELECT COUNT(*) FROM deposit_events WHERE deleted_at IS NULL) AS e, (SELECT COUNT(*) FROM audit_events) AS au");
    return JSON.stringify(r.rows[0]);
  };

  section("D2b-1: a funded FD deletes; its money returns to the bank");
  check("bank before", await bankBal(), "500000.00");
  const ffd = await openDeposit.execute({ userId, name: "Funded FD", kind: "FIXED_DEPOSIT", openedOn: on("2027-01-01"), principal: rupees("10000"), maturesOn: on("2028-01-01"), rate: Rate.annual("7"), fundedFromAccountId: bankId });
  if (!ffd.ok) throw new Error("ffd");
  check("bank after funding", await bankBal(), "490000.00");
  const ffdPv = await preview.execute({ userId, accountId: ffd.value.accountId });
  checkTrue("preview ok", ffdPv.ok);
  if (ffdPv.ok) {
    check("not refused", ffdPv.value.deletionRefusal, null);
    check("one reversal listed", ffdPv.value.reversals.map(describeReversal), ["₹10,000.00 returns to Bank"]);
  }
  checkTrue("funded FD deleted", (await remove.execute({ userId, accountId: ffd.value.accountId, confirmName: "Funded FD" })).ok);
  check("bank restored", await bankBal(), "500000.00");
  checkTrue("funded FD gone", !(await listed()).includes(ffd.value.accountId.value));
  check("terms tombstoned", await live("deposit_terms", ffd.value.accountId), 0);
  const orig = await client.execute({ sql: "SELECT COUNT(*) AS n FROM transactions t JOIN postings p ON p.transaction_id = t.id WHERE p.account_id = ? AND t.deleted_at IS NULL AND t.reverses_transaction_id IS NULL", args: [ffd.value.accountId.value] });
  checkTrue("original transfer kept, not edited or deleted", Number(orig.rows[0].n) > 0);
  const rev = await client.execute({ sql: "SELECT COUNT(DISTINCT t.id) AS n FROM transactions t JOIN postings p ON p.transaction_id = t.id WHERE p.account_id = ? AND t.reverses_transaction_id IS NOT NULL", args: [ffd.value.accountId.value] });
  check("one mirror reversal posted", Number(rev.rows[0].n), 1);

  section("D2b-1: a paid RD deletes");
  const funded = await openDeposit.execute({ userId, name: "Funded RD", kind: "RECURRING_DEPOSIT", openedOn: on("2027-01-01"), instalment: rupees("1000"), months: 12, rate: Rate.annual("7"), autoDebit: false });
  if (!funded.ok) throw new Error("funded");
  checkTrue("pay 1", (await pay.execute({ userId, accountId: funded.value.accountId, instalmentNo: 1, fromAccountId: bankId })).ok);
  checkTrue("pay 2", (await pay.execute({ userId, accountId: funded.value.accountId, instalmentNo: 2, fromAccountId: bankId })).ok);
  check("bank after 2 instalments", await bankBal(), "498000.00");
  const rdPv = await preview.execute({ userId, accountId: funded.value.accountId });
  if (rdPv.ok) check("two reversals listed", rdPv.value.reversals.length, 2);
  checkTrue("paid RD deleted", (await remove.execute({ userId, accountId: funded.value.accountId, confirmName: "Funded RD" })).ok);
  check("bank restored after RD", await bankBal(), "500000.00");
  check("RD events tombstoned", await live("deposit_events", funded.value.accountId), 0);

  section("atomic instalment removal; a reversed instalment never blocks delete");
  const rr = await openDeposit.execute({ userId, name: "Reversed RD", kind: "RECURRING_DEPOSIT", openedOn: on("2027-01-01"), instalment: rupees("1000"), months: 12, rate: Rate.annual("7"), autoDebit: false });
  if (!rr.ok) throw new Error("rr");
  const rrId = rr.value.accountId;
  checkTrue("pay 1", (await pay.execute({ userId, accountId: rrId, instalmentNo: 1, fromAccountId: bankId })).ok);
  checkTrue("pay 2", (await pay.execute({ userId, accountId: rrId, instalmentNo: 2, fromAccountId: bankId })).ok);
  // Injected failure inside the removal transaction: the event tombstone aborts.
  await client.execute("CREATE TRIGGER fail_event_tombstone BEFORE UPDATE ON deposit_events WHEN NEW.deleted_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'injected'); END");
  const before1 = await counts();
  let threw = false;
  try {
    const r = await removeRec.execute({ userId, accountId: rrId, instalmentNo: 1 });
    threw = !r.ok;
  } catch {
    threw = true;
  }
  await client.execute("DROP TRIGGER fail_event_tombstone");
  checkTrue("removal failed under injected fault", threw);
  check("nothing written by the failed removal", await counts(), before1);
  check("bank unchanged by failed removal", await bankBal(), "498000.00");
  const removed = await removeRec.execute({ userId, accountId: rrId, instalmentNo: 1 });
  checkTrue("retry removes instalment 1", removed.ok);
  check("bank refunded once", await bankBal(), "499000.00");
  const again = await removeRec.execute({ userId, accountId: rrId, instalmentNo: 1 });
  checkTrue("second remove refused (no double reversal)", !again.ok);
  check("bank still refunded once", await bankBal(), "499000.00");
  // Concurrent double reversal: both calls race; exactly one may reverse instalment 2.
  // Two separate connections, as two server requests would be.
  const client2 = createClient({ url: "file:" + DB_FILE });
  const db2 = drizzle(client2, { schema }) as unknown as Database;
  const accounts2 = new DrizzleAccountRepository(db2);
  const journal2 = new DrizzleTransactionRepository(db2);
  const removeRec2 = new RemoveRdInstalmentRecord(
    accounts2, new DrizzleDepositRepository(db2), new DrizzleDepositEventRepository(db2), new DrizzleBalanceQuery(db2),
    new RecordTransaction(accounts2, journal2), clock, new ReverseTransaction(journal2, clock),
  );
  const race = await Promise.allSettled([
    removeRec.execute({ userId, accountId: rrId, instalmentNo: 2 }),
    removeRec2.execute({ userId, accountId: rrId, instalmentNo: 2 }),
  ]);
  client2.close();
  const wins = race.filter((r) => r.status === "fulfilled" && r.value.ok).length;
  check("concurrent removes: exactly one wins", wins, 1);
  check("bank refunded exactly once for #2", await bankBal(), "500000.00");
  const doubles = await client.execute("SELECT COUNT(*) AS n FROM (SELECT reverses_transaction_id FROM transactions WHERE reverses_transaction_id IS NOT NULL AND deleted_at IS NULL GROUP BY reverses_transaction_id HAVING COUNT(*) > 1)");
  check("no original has two live reversals", Number(doubles.rows[0].n), 0);
  checkTrue("re-pay 2 after removal", (await pay.execute({ userId, accountId: rrId, instalmentNo: 2, fromAccountId: bankId })).ok);
  check("bank after re-pay", await bankBal(), "499000.00");
  const rrPv = await preview.execute({ userId, accountId: rrId });
  if (rrPv.ok) check("only the live re-payment is listed (reversed pairs net to zero)", rrPv.value.reversals.map(describeReversal), ["₹1,000.00 returns to Bank"]);

  section("injected failure part-way through delete: nothing changes, retry works");
  // Aborts the final account tombstone, after the reversal has been inserted.
  await client.execute("CREATE TRIGGER fail_account_delete BEFORE UPDATE ON ledger_accounts WHEN NEW.deleted_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'injected'); END");
  const before2 = await counts();
  let deleteThrew = false;
  try {
    const r = await remove.execute({ userId, accountId: rrId, confirmName: "Reversed RD" });
    deleteThrew = !r.ok;
  } catch {
    deleteThrew = true;
  }
  await client.execute("DROP TRIGGER fail_account_delete");
  checkTrue("delete failed under injected fault", deleteThrew);
  check("no row written or tombstoned", await counts(), before2);
  check("bank unchanged", await bankBal(), "499000.00");
  checkTrue("still listed", (await listed()).includes(rrId.value));
  checkTrue("retry deletes the RD with a reversed instalment", (await remove.execute({ userId, accountId: rrId, confirmName: "Reversed RD" })).ok);
  check("bank fully restored", await bankBal(), "500000.00");
  checkTrue("gone", !(await listed()).includes(rrId.value));
  checkTrue("its transfers stay as history", (await liveTxnsOf(rrId)) > 0);

  section("hand entries still refuse a deposit delete");
  const hand = await openDeposit.execute({ userId, name: "Hand FD", kind: "FIXED_DEPOSIT", openedOn: on("2026-04-01"), principal: rupees("5000"), maturesOn: on("2028-04-01"), rate: Rate.annual("7") });
  if (!hand.ok) throw new Error("hand");
  const incomeAcc = await client.execute({ sql: "SELECT id FROM ledger_accounts WHERE user_id = ? AND type = 'INCOME' AND deleted_at IS NULL LIMIT 1", args: [userId.value] });
  const handTxn = "11111111-2222-4333-8444-555555555555";
  await client.execute({ sql: "INSERT INTO transactions (id, user_id, txn_type, txn_date, description, source, is_forecast, created_at, updated_at) VALUES (?, ?, 'INCOME', '2027-01-15', 'interest by hand', 'MANUAL', 0, 0, 0)", args: [handTxn, userId.value] }).catch(async () => {
    await client.execute({ sql: "INSERT INTO transactions (id, user_id, txn_type, txn_date, description, source, is_forecast) VALUES (?, ?, 'INCOME', '2027-01-15', 'interest by hand', 'MANUAL', 0)", args: [handTxn, userId.value] });
  });
  await client.execute({ sql: "INSERT INTO postings (id, transaction_id, account_id, direction, amount_minor, currency, seq, status) VALUES (?, ?, ?, 'DEBIT', 10000, 'INR', 0, 'CLEARED')", args: ["21111111-2222-4333-8444-555555555555", handTxn, hand.value.accountId.value] });
  await client.execute({ sql: "INSERT INTO postings (id, transaction_id, account_id, direction, amount_minor, currency, seq, status) VALUES (?, ?, ?, 'CREDIT', 10000, 'INR', 1, 'CLEARED')", args: ["31111111-2222-4333-8444-555555555555", handTxn, String(incomeAcc.rows[0].id)] });
  const handRefused = await remove.execute({ userId, accountId: hand.value.accountId, confirmName: "Hand FD" });
  checkTrue("hand entry refuses", !handRefused.ok && /by hand/.test(handRefused.error.message));
  checkTrue("hand FD still listed", (await listed()).includes(hand.value.accountId.value));

  section("the ledger balances");
  const trial = await client.execute("SELECT SUM(CASE WHEN direction='DEBIT' THEN amount_minor ELSE -amount_minor END) AS s FROM postings WHERE deleted_at IS NULL");
  check("debits = credits across live postings", Number(trial.rows[0].s), 0);
  check("bank whole again after every funded delete", await bankBal(), "500000.00");

  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
