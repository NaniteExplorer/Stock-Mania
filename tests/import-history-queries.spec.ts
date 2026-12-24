/**
 * The import screen's scalable queries, against a real libSQL file:
 * `pageBatches` (DB filters + keyset paging, no ceiling), `batchStats` (one
 * aggregate for remaining + row-date range) and `coverage` (accounts × months).
 */

import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Count, Ordinal } from "@/core/units";
import { CalendarDate } from "@/core/time";
import type { AccountId } from "@/domain/accounts";
import type { ImportBatchRecord, ImportBatchStatus, ImportRowStatus, StagedRow } from "@/domain/banking";
import { DrizzleAccountRepository, DrizzleImportRepository, DrizzleTransactionRepository } from "@/infra/repositories";
import { OpenAccount, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { OpenCashAccount } from "@/app/banking.usecases";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/import-history-queries.db";

function batch(id: string, accountId: AccountId | null, fileName: string, status: ImportBatchStatus): ImportBatchRecord {
  return {
    id,
    kind: "BANK_STATEMENT",
    accountId,
    fileName,
    fileHash: `hash-${id}`,
    rowsRead: Count(0),
    rowsImported: Count(0),
    rowsDuplicate: Count(0),
    rowsFailed: Count(0),
    status,
    diagnostics: null,
  };
}

function row(batchId: string, index: number, date: string, status: ImportRowStatus, matched: string | null = null): StagedRow {
  return {
    id: `${batchId}-r${index}`,
    batchId,
    rowIndex: Ordinal(index),
    status,
    date: CalendarDate.parse(date),
    description: `ROW ${index}`,
    reference: null,
    amount: Money.fromRupees("100"),
    direction: "DEBIT",
    balanceAfter: null,
    occurrence: Ordinal(1),
    raw: `raw ${index}`,
    proposedAccountId: null,
    intent: "SPEND",
    because: "test",
    matchedTransactionId: matched,
    matchPass: null,
    rejectedReason: null,
  };
}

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
      if (statement.trim()) await client.execute(statement.trim());
    }
  }

  const userId = UserId.from("user_import_history");
  const other = UserId.from("user_import_other");
  const now = new Date("2026-06-01T10:00:00Z");
  for (const u of [userId, other]) {
    await db.insert(users).values({ id: u.value, name: "T", email: `${u.value}@example.com`, emailVerified: true, createdAt: now, updatedAt: now });
  }

  const accountRepo = new DrizzleAccountRepository(db);
  const txnRepo = new DrizzleTransactionRepository(db);
  const repo = new DrizzleImportRepository(db);
  const openCash = new OpenCashAccount(accountRepo, new OpenAccount(accountRepo, txnRepo, new FixedClock(now)));
  await new SeedChartOfAccounts(accountRepo).execute({ userId });
  const open = async (name: string) => {
    const result = await openCash.execute({ userId, name, subtype: "BANK", institution: "Test Bank", openingBalance: Money.fromRupees("0"), openingBalanceOn: CalendarDate.parse("2024-01-01") });
    if (!result.ok) throw new Error("account did not open");
    return result.value.accountId;
  };
  const salary = await open("Salary");
  const spend = await open("Spend");

  // 60 batches: alternating accounts, one month each across 2025, mixed statuses.
  for (let i = 0; i < 60; i++) {
    const id = `b${String(i).padStart(3, "0")}`;
    const account = i % 2 === 0 ? salary : spend;
    const status: ImportBatchStatus = i % 10 === 0 ? "UNDONE" : i % 3 === 0 ? "PARTIAL" : "COMPLETED";
    const month = String((i % 12) + 1).padStart(2, "0");
    await repo.createBatch(userId, batch(id, account, `stmt-${id}${i === 7 ? "_100%" : ""}.csv`, status), [
      row(id, 1, `2025-${month}-03`, "PARSED"),
      row(id, 2, `2025-${month}-20`, "CONFIRMED"),
      row(id, 3, `2025-${month}-25`, "CONFIRMED", "txn-x"),
    ]);
  }
  await repo.createBatch(other, batch("foreign", null, "stmt-foreign.csv", "COMPLETED"), [row("foreign", 1, "2025-01-01", "PARSED")]);

  section("pageBatches — keyset paging walks every batch once, no ceiling");
  const seen: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page = await repo.pageBatches(userId, { before: cursor ?? undefined, limit: Count(25) });
    seen.push(...page.batches.map((b) => b.id));
    if (pages === 0) check("first page has no newer cursor", page.newerCursor, null);
    cursor = page.olderCursor;
    pages++;
  } while (cursor && pages < 10);
  check("pages walked", pages, 3);
  check("batches seen", seen.length, 60);
  check("no duplicates", new Set(seen).size, 60);
  check("newest first (ties broken by id desc)", seen[0], "b059");
  checkTrue("other user's batch never appears", !seen.includes("foreign"));

  const first = await repo.pageBatches(userId, { limit: Count(25) });
  const second = await repo.pageBatches(userId, { before: first.olderCursor!, limit: Count(25) });
  checkTrue("second page has a newer cursor", second.newerCursor !== null);
  const back = await repo.pageBatches(userId, { after: second.newerCursor!, limit: Count(25) });
  checkDeep("Newer from page 2 returns page 1", back.batches.map((b) => b.id), first.batches.map((b) => b.id));
  check("page 1 reached via Newer has no newer cursor", back.newerCursor, null);

  section("pageBatches — filters run in the database");
  const undone = await repo.pageBatches(userId, { status: "UNDONE", limit: Count(25) });
  check("status filter", undone.batches.length, 6);
  const bySalary = await repo.pageBatches(userId, { accountId: salary.value, limit: Count(100) });
  check("account filter", bySalary.batches.length, 30);
  const byName = await repo.pageBatches(userId, { q: "B05", limit: Count(100) });
  check("file name contains, case-insensitive", byName.batches.length, 10);
  const literal = await repo.pageBatches(userId, { q: "_100%", limit: Count(100) });
  checkDeep("LIKE wildcards are escaped", literal.batches.map((b) => b.id), ["b007"]);
  const byMonth = await repo.pageBatches(userId, { accountId: salary.value, month: "2025-03", limit: Count(100) });
  // Salary takes even i; month 03 is i%12==2 → i = 2,14,26,38,50.
  check("account + month filter", byMonth.batches.length, 5);

  section("batchStats — one aggregate");
  const stats = await repo.batchStats(userId, ["b001", "b002", "foreign", "missing"]);
  const b001 = stats.find((s) => s.batchId === "b001");
  check("stats only for own batches with rows", stats.length, 2);
  check("remaining = PARSED + CONFIRMED without transaction", b001?.remaining, 2);
  check("first row date", b001?.firstDate, "2025-02-03");
  check("last row date", b001?.lastDate, "2025-02-25");
  check("empty id list", (await repo.batchStats(userId, [])).length, 0);

  section("coverage — accounts × months, undone batches excluded");
  const cells = await repo.coverage(userId, Ordinal(2025));
  const cell = (account: AccountId, month: number) => cells.find((c) => c.accountId === account.value && c.month === month)?.rows ?? 0;
  const staged = (account: AccountId, month: number) => cells.find((c) => c.accountId === account.value && c.month === month)?.staged ?? 0;
  // 2026-12-24 (import-batch-reconciliation D5): only rows linked to a LIVE transaction are covered.
  // "txn-x" is not a transaction, so every seeded row is still waiting ("staged"), none covered.
  // Salary month 01 comes from i = 0 (UNDONE), 12, 24, 36, 48 → 4 live batches × 3 rows.
  check("salary January covered rows (none live-linked)", cell(salary, 1), 0);
  check("salary January staged rows (undone excluded)", staged(salary, 1), 12);
  check("spend February staged rows", staged(spend, 2), 15);
  check("salary never has February (odd i only)", cell(salary, 2), 0);
  check("another year is empty", (await repo.coverage(userId, Ordinal(2024))).length, 0);

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
