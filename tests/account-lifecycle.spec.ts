/**
 * Account lifecycle writes are atomic, audited and refuse with typed codes
 * (money-pages-v3-redesign 1.1, RULES.md §11.3).
 *
 * Real repositories on a scratch libSQL file, synthetic data only. Failure is
 * injected with a trigger that aborts every audit insert: a purge must then
 * leave the account, its transactions and its imports exactly as they were.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/infra/db/schema";
import { auditEvents, ledgerAccounts, transactions, users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import { AccountClosurePolicy } from "@/domain/account-closure";
import { DrizzleAccountRepository, DrizzleTransactionRepository } from "@/infra/repositories";
import { OpenAccount, RecordTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { OpenCashAccount } from "@/app/banking.usecases";
import {
  AccountClosure,
  AccountDetailsUpdate,
  AccountHistoryPurge,
  BulkAccountClosure,
  EmptyAccountRemoval,
} from "@/app/account-lifecycle.usecases";
import { DrizzleAccountLifecycleStore } from "@/infra/account-lifecycle-store";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/account-lifecycle.db";
const idOf = (value: unknown): string => (typeof value === "string" ? value : (value as { value: string }).value);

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
  const userId = UserId.from("user_account_lifecycle_1");
  const now = new Date("2026-06-01T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "QA", email: "account-lifecycle@example.com", emailVerified: true, createdAt: now, updatedAt: now });
  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const record = new RecordTransaction(accounts, journal);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  const openCash = new OpenCashAccount(accounts, new OpenAccount(accounts, journal, clock));
  const open = async (name: string, rupees?: string) => {
    const out = await openCash.execute({ userId, name, subtype: "BANK", institution: "QA", openingBalance: rupees ? Money.fromRupees(rupees) : null, openingBalanceOn: CalendarDate.parse("2026-05-01") });
    if (!out.ok) throw new Error(`could not open ${name}`);
    return AccountId.from(idOf(out.value.accountId));
  };

  const store = new DrizzleAccountLifecycleStore(db, clock);
  const policy = new AccountClosurePolicy();
  const today = () => CalendarDate.parse("2026-06-01");
  const closure = new AccountClosure(store, policy, today);
  const bulk = new BulkAccountClosure(store, policy, today);
  const removeEmpty = new EmptyAccountRemoval(store, policy, () => now);
  const purge = new AccountHistoryPurge(store, policy, () => now);
  const update = new AccountDetailsUpdate(store);

  const auditCount = async () => (await db.select().from(auditEvents).where(eq(auditEvents.userId, userId.value))).length;
  const liveTxns = async () => (await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt)))).length;
  const isLive = async (id: AccountId) => (await db.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.id, id.value), isNull(ledgerAccounts.deletedAt)))).length === 1;
  const codeOf = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error?.code);

  section("close refuses a nonzero balance with a typed code, and writes nothing");
  const funded = await open("Funded", "100");
  const auditBefore = await auditCount();
  check("NONZERO_BALANCE", codeOf(await closure.close({ userId, accountId: funded })), "NONZERO_BALANCE");
  check("no audit row on refusal", await auditCount(), auditBefore);

  section("empty account removal: one transaction, idempotent on repeat");
  const empty = await open("Empty");
  check("removed", codeOf(await removeEmpty.execute({ userId, accountId: empty })), "OK");
  check("account gone", await isLive(empty), false);
  check("repeat refuses NOT_FOUND", codeOf(await removeEmpty.execute({ userId, accountId: empty })), "NOT_FOUND");
  check("account with postings refuses HAS_POSTINGS", codeOf(await removeEmpty.execute({ userId, accountId: funded })), "HAS_POSTINGS");

  section("purge rolls back completely when the audit insert fails");
  const doomed = await open("Doomed", "50");
  const sink = await open("Sink");
  const moved = await record.execute({ userId, fromAccountId: doomed, toAccountId: sink, amount: Money.fromRupees("50"), postedOn: CalendarDate.parse("2026-05-10"), narration: "empty it", source: "MANUAL" });
  checkTrue("transfer posted", moved.ok);
  check("open account refuses purge NOT_CLOSED", codeOf(await purge.execute({ userId, accountId: doomed })), "NOT_CLOSED");
  check("zero balance closes", codeOf(await closure.close({ userId, accountId: doomed })), "OK");

  const txnsBefore = await liveTxns();
  await client.execute("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END;");
  let threw = false;
  try { await purge.execute({ userId, accountId: doomed }); } catch { threw = true; }
  checkTrue("purge surfaced the failure", threw);
  check("account still live after failed purge", await isLive(doomed), true);
  check("no transaction tombstoned after failed purge", await liveTxns(), txnsBefore);
  await client.execute("DROP TRIGGER fail_audit");

  const auditPrePurge = await auditCount();
  const purged = await purge.execute({ userId, accountId: doomed });
  check("purge succeeds", codeOf(purged), "OK");
  check("purge removed 2 transactions (opening + transfer)", purged.ok ? Number(purged.value.transactions) : -1, 2);
  check("account gone", await isLive(doomed), false);
  check("one audit row for the purge", await auditCount(), auditPrePurge + 1);
  check("repeat purge refuses NOT_FOUND", codeOf(await purge.execute({ userId, accountId: doomed })), "NOT_FOUND");

  section("bulk close: eligible in one transaction, refused ones named");
  const zero = await open("Zero");
  const out = await bulk.execute({ userId, accountIds: [zero, funded] });
  check("bulk ok", codeOf(out), "OK");
  check("closed Zero", out.ok ? out.value.closed.join() : "", "Zero");
  check("refused Funded", out.ok ? out.value.refused.join() : "", "Funded (balance not zero)");

  section("details update: minimum balance in the same transaction; stale revision refused");
  const edited = await update.execute({ userId, accountId: funded, change: { edit: (a) => a.rename("Funded Renamed"), minBalanceRupees: "2500" } });
  check("update ok", codeOf(edited), "OK");
  const [row] = await db.select({ name: ledgerAccounts.name, min: ledgerAccounts.minBalanceMinor, revision: ledgerAccounts.revision }).from(ledgerAccounts).where(eq(ledgerAccounts.id, funded.value));
  check("renamed", row?.name, "Funded Renamed");
  check("minimum balance saved in paise", Number(row?.min), 250000);
  check("stale revision refused", codeOf(await update.execute({ userId, accountId: funded, expectedRevision: Number(row?.revision ?? 0) + 7, change: { edit: (a) => a.rename("Lost edit") } })), "STALE");
  check("current revision accepted", codeOf(await update.execute({ userId, accountId: funded, expectedRevision: Number(row?.revision ?? 0), change: { edit: (a) => a.rename("Funded Final") } })), "OK");

  client.close();
  done();
}

void main();
