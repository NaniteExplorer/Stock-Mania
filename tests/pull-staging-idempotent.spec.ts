/**
 * Idempotent pull staging (import-batch-reconciliation step 0, D0).
 *
 * A pull source (Wallet) plans an entry with no live ledger transaction as
 * `create` on every run. Before D0 each re-run staged a brand-new batch with a
 * second copy of every row still held. Runs PostPullSource against the REAL
 * repositories on a scratch libSQL file with synthetic data only.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { and, eq, like } from "drizzle-orm";
import * as schema from "@/infra/db/schema";
import { auditEvents, importBatches, importRows, transactions, users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Ordinal } from "@/core/units";
import { AccountCode, AccountId, SystemAccountCodes } from "@/domain/accounts";
import type { PullSourceRun, StatementMovement } from "@/domain/banking";
import {
  DrizzleAccountRepository,
  DrizzleBalanceQuery,
  DrizzleCategoryRuleRepository,
  DrizzleImportRepository,
  DrizzleSelfPayeeQuery,
  DrizzleTransactionRepository,
} from "@/infra/repositories";
import { OpenAccount, RecordTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import {
  OpenCashAccount,
  PostAllRows,
  PostImportBatch,
  PostPullSource,
  SeedCategoryRules,
  SmartReviewImport,
  StageStatementImport,
  UndoImport,
} from "@/app/banking.usecases";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/pull-staging-idempotent.db";

const idOf = (value: unknown): string =>
  typeof value === "string" ? value : (value as { value: string }).value;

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

  const userId = UserId.from("user_pull_idem_1");
  const now = new Date("2026-06-01T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "QA", email: "pull-idem@example.com", emailVerified: true, createdAt: now, updatedAt: now });
  const clock = new FixedClock(now);

  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  const imports = new DrizzleImportRepository(db);
  const rules = new DrizzleCategoryRuleRepository(db);
  const selfPayees = new DrizzleSelfPayeeQuery(db);
  const record = new RecordTransaction(accounts, journal);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  await new SeedCategoryRules(accounts, rules).execute({ userId });
  const openCash = new OpenCashAccount(accounts, new OpenAccount(accounts, journal, clock));
  const bank = await openCash.execute({ userId, name: "QA Bank", subtype: "BANK", institution: "QA Bank" });
  if (!bank.ok) throw new Error("could not open account");
  const bankId = AccountId.from(idOf(bank.value.accountId));
  const expense = await accounts.findByCode(userId, AccountCode.parse(SystemAccountCodes.uncategorizedExpense));
  if (!expense) throw new Error("no uncategorised expense account");

  // A manually recorded ₹500 spend: a pulled ₹500 spend on the same day "looks familiar" and is held.
  const manual = await record.execute({
    userId, fromAccountId: bankId, toAccountId: expense.id, amount: Money.fromMinor(50_000n),
    postedOn: CalendarDate.parse("2026-05-10"), narration: "Manual coffee", source: "MANUAL",
  });
  if (!manual.ok) throw new Error("could not record manual spend");

  const pipeline = new PostPullSource(
    journal,
    new StageStatementImport(accounts, journal, imports, rules, selfPayees, undefined, undefined, balances),
    new PostAllRows(imports, accounts, new SeedChartOfAccounts(accounts), new SmartReviewImport(imports, accounts, rules, selfPayees), new PostImportBatch(imports, accounts, record, clock, balances)),
    clock,
  );

  const row = (index: number, externalId: string, minor: bigint, day: string, description: string): StatementMovement => ({
    rowIndex: Ordinal(index), date: CalendarDate.parse(day), description, reference: null, externalId,
    amount: Money.fromMinor(minor), direction: "DEBIT", balanceAfter: null, occurrence: Ordinal(1), raw: JSON.stringify({ externalId }),
  });
  const run = (rows: StatementMovement[]): PullSourceRun => ({
    capabilities: { mutable: true, externalIdPrefix: "wallet" },
    remove: [],
    batches: [{ accountId: bankId, label: "Wallet · QA Bank", statement: { rows, problems: [] } }],
  });
  const pullBatches = async () =>
    db.select().from(importBatches).where(and(eq(importBatches.userId, userId.value), like(importBatches.fileHash, "pull:wallet:%")));
  const rowsFor = async (externalId: string) =>
    (await db.select().from(importRows).where(eq(importRows.userId, userId.value)))
      .filter((r) => (r.parsedJson ?? "").includes(`"externalId":"${externalId}"`));
  const liveTxnCount = async () =>
    (await db.select().from(transactions).where(eq(transactions.userId, userId.value))).filter((t) => t.deletedAt === null).length;

  section("(a) a held row re-run does not create a second batch or row");
  const held = row(0, "wallet:held-1", 50_000n, "2026-05-10", "Cafe pulled");
  const first = await pipeline.execute(userId, run([held]));
  checkTrue("first run ok", first.ok);
  check("first run held the familiar row", first.ok ? first.value.held : -1, 1);
  check("one pull batch after first run", (await pullBatches()).length, 1);
  const txnsAfterFirst = await liveTxnCount();
  const second = await pipeline.execute(userId, run([held]));
  checkTrue("second run ok", second.ok);
  check("still one pull batch after re-run", (await pullBatches()).length, 1);
  check("still one staged row for wallet:held-1", (await rowsFor("wallet:held-1")).length, 1);
  const third = await pipeline.execute(userId, run([held]));
  checkTrue("third run ok", third.ok);
  check("still one staged row after a third run", (await rowsFor("wallet:held-1")).length, 1);

  check("no new transactions from held re-runs", await liveTxnCount(), txnsAfterFirst);

  section("a changed entry supersedes its unposted older copy");
  const edited = { ...held, description: "Cafe pulled (edited)" };
  const edit = await pipeline.execute(userId, run([edited]));
  checkTrue("edit run ok", edit.ok);
  const heldRows = await rowsFor("wallet:held-1");
  check("old and new copy both kept (audit trail)", heldRows.length, 2);
  check("exactly one copy is waiting", heldRows.filter((r) => r.status !== "REJECTED").length, 1);
  const again = await pipeline.execute(userId, run([edited]));
  checkTrue("re-run after edit ok", again.ok);
  check("re-running the edited entry adds nothing", (await rowsFor("wallet:held-1")).length, 2);

  section("(b) an open batch with waiting rows is reused; new ids are appended to it");
  const bank2 = await openCash.execute({ userId, name: "QA Bank Two", subtype: "BANK", institution: "QA Bank" });
  if (!bank2.ok) throw new Error("could not open second account");
  const bank2Id = AccountId.from(idOf(bank2.value.accountId));
  const run2 = (rows: StatementMovement[]): PullSourceRun => ({
    capabilities: { mutable: true, externalIdPrefix: "wallet" },
    remove: [],
    batches: [{ accountId: bank2Id, label: "Wallet · QA Bank Two", statement: { rows, problems: [] } }],
  });
  const batchesOf = async (accountId: AccountId) =>
    (await pullBatches()).filter((b) => b.accountId === accountId.value);
  // A broken running balance makes "add all" refuse: the batch stays open with PARSED rows.
  const b1 = { ...row(0, "wallet:b2-1", 10_000n, "2026-05-11", "Shop one"), balanceAfter: Money.fromMinor(100_000n) };
  const b2 = { ...row(1, "wallet:b2-2", 10_000n, "2026-05-12", "Shop two"), balanceAfter: Money.fromMinor(500_000n) };
  const open1 = await pipeline.execute(userId, run2([b1, b2]));
  checkTrue("open run ok", open1.ok);
  checkTrue("open run reports the refusal", open1.ok && open1.value.problems.length > 0);
  const openBatches = await batchesOf(bank2Id);
  check("one open batch", openBatches.length, 1);
  check("it is PARTIAL", openBatches[0]?.status, "PARTIAL");
  const txnsBefore = await liveTxnCount();
  const open2 = await pipeline.execute(userId, run2([b1, b2]));
  checkTrue("re-run ok", open2.ok);
  check("still one batch for the account", (await batchesOf(bank2Id)).length, 1);
  check("still one row for wallet:b2-1", (await rowsFor("wallet:b2-1")).length, 1);
  check("still one row for wallet:b2-2", (await rowsFor("wallet:b2-2")).length, 1);
  const b3 = row(0, "wallet:b2-3", 5_000n, "2026-05-13", "Shop three");
  const open3 = await pipeline.execute(userId, run2([b1, b2, b3]));
  checkTrue("append run ok", open3.ok);
  const afterAppend = await batchesOf(bank2Id);
  check("still one batch after a new id arrives", afterAppend.length, 1);
  const appended = await rowsFor("wallet:b2-3");
  check("new id staged once", appended.length, 1);
  check("new id is in the open batch", appended[0]?.batchId, openBatches[0]?.id);
  check("appended row index follows the last", appended[0]?.rowIndex, 2);
  check("batch rowsRead counts all three rows", afterAppend[0]?.rowsRead, 3);

  section("(d) ledger entry count unchanged across refused re-runs");
  check("no transactions from the refused runs", await liveTxnCount(), txnsBefore);

  section("(e) the append is audited");
  const audits = await db.select().from(auditEvents).where(and(eq(auditEvents.userId, userId.value), eq(auditEvents.entityType, "import_batches")));
  checkTrue("an import_batches UPDATE audit entry exists for the append", audits.some((a) => a.entityId === openBatches[0]?.id && a.action === "UPDATE"));

  section("(c) after the open batch is UNDONE, the next run opens a new batch");
  const undo = await new UndoImport(imports, journal, clock).execute({ userId, batchId: openBatches[0]!.id });
  checkTrue("undo ok", undo.ok);
  const fresh = row(0, "wallet:b2-4", 7_700n, "2026-05-25", "Fuel pulled");
  const afterUndoRun = await pipeline.execute(userId, run2([fresh]));
  checkTrue("run after undo ok", afterUndoRun.ok);
  check("posted the fresh row", afterUndoRun.ok ? afterUndoRun.value.posted : -1, 1);
  const afterUndo = await batchesOf(bank2Id);
  check("a second batch exists for the account", afterUndo.length, 2);
  const second2 = afterUndo.find((b) => b.id !== openBatches[0]!.id)!;
  check("the new batch completed", second2.status, "COMPLETED");

  section("(c) after the batch is COMPLETED, the next run opens a new batch");
  const later = row(0, "wallet:b2-5", 3_300n, "2026-05-26", "Toll pulled");
  // The source no longer plans the posted id (its transaction is live), only the new one.
  const laterRun = await pipeline.execute(userId, run2([later]));
  checkTrue("later run ok", laterRun.ok);
  check("a third batch exists for the account", (await batchesOf(bank2Id)).length, 3);
  check("the posted id keeps its single row", (await rowsFor("wallet:b2-4")).length, 1);

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
