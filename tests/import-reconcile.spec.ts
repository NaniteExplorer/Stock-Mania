/**
 * Import batch reconciliation (import-batch-reconciliation steps 2-7).
 *
 * Real repositories on a scratch libSQL file, synthetic data only: the same
 * statement staged twice, posted once, then the other copy posted; a later
 * deletion; undo; overlap; coverage; and the review-page summary.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { and, eq } from "drizzle-orm";
import * as schema from "@/infra/db/schema";
import { auditEvents, users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Ordinal } from "@/core/units";
import { AccountCode, AccountId, SystemAccountCodes } from "@/domain/accounts";
import { isRecognisedDuplicate, planBatchReconciliation, type ImportRepository, type StagedRow, type StatementMovement } from "@/domain/banking";
import { TransactionId } from "@/domain/transactions";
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
  FindBatchOverlap,
  OpenCashAccount,
  PostAllRows,
  PostImportBatch,
  ReconcileBatch,
  SeedCategoryRules,
  SmartReviewImport,
  StageStatementImport,
  UndoImport,
} from "@/app/banking.usecases";
import { batchSummary } from "../app/(root)/imports/[batchId]/summary";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/import-reconcile.db";
const idOf = (value: unknown): string => (typeof value === "string" ? value : (value as { value: string }).value);

/** Counts calls per repository method, to prove reconciliation is set-based. */
function counting(repo: ImportRepository): { repo: ImportRepository; calls: Map<string, number>; reset(): void } {
  const calls = new Map<string, number>();
  const proxy = new Proxy(repo, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.set(String(prop), (calls.get(String(prop)) ?? 0) + 1);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { repo: proxy, calls, reset: () => calls.clear() };
}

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
  const userId = UserId.from("user_import_reconcile_1");
  const now = new Date("2026-06-01T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "QA", email: "import-reconcile@example.com", emailVerified: true, createdAt: now, updatedAt: now });
  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  const realImports = new DrizzleImportRepository(db);
  const counted = counting(realImports);
  const imports = counted.repo;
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
  if (!expense) throw new Error("no expense account");

  const stage = new StageStatementImport(accounts, journal, imports, rules, selfPayees, undefined, undefined, balances);
  const postBatch = new PostImportBatch(imports, accounts, record, clock, balances);
  const postAll = new PostAllRows(imports, accounts, new SeedChartOfAccounts(accounts), new SmartReviewImport(imports, accounts, rules, selfPayees), postBatch);
  const reconcile = new ReconcileBatch(imports, clock);
  const overlap = new FindBatchOverlap(imports);

  const movement = (index: number, day: string, minor: bigint, description: string): StatementMovement => ({
    rowIndex: Ordinal(index), date: CalendarDate.parse(day), description, reference: null, externalId: null,
    amount: Money.fromMinor(minor), direction: "DEBIT", balanceAfter: null, occurrence: Ordinal(1), raw: description,
  });
  const statement = [
    movement(0, "2026-04-02", 11_100n, "Alpha store"),
    movement(1, "2026-04-03", 22_200n, "Beta store"),
    movement(2, "2026-04-04", 33_300n, "Gamma store"),
  ];
  const stageFile = async (hash: string, rows = statement) => {
    const out = await stage.execute({ userId, accountId: bankId, fileName: `stmt-${hash}.csv`, fileHash: hash, statement: { rows, problems: [] }, allowReimport: true });
    if (!out.ok) throw new Error(out.error.message);
    return out.value.batchId;
  };
  const audits = async (batchId: string) =>
    (await db.select().from(auditEvents).where(and(eq(auditEvents.userId, userId.value), eq(auditEvents.entityType, "import_batches"), eq(auditEvents.entityId, batchId)))).length;

  section("step 2: repository set lookups");
  {
    const one = await record.execute({ userId, fromAccountId: bankId, toAccountId: expense.id, amount: Money.fromMinor(100n), postedOn: CalendarDate.parse("2026-01-01"), narration: "fp probe", source: "MANUAL", fingerprint: "probe-live" });
    const two = await record.execute({ userId, fromAccountId: bankId, toAccountId: expense.id, amount: Money.fromMinor(200n), postedOn: CalendarDate.parse("2026-01-02"), narration: "fp probe 2", source: "MANUAL", fingerprint: "probe-dead" });
    if (!one.ok || !two.ok) throw new Error("probe failed");
    await journal.softDelete(userId, TransactionId.from(idOf(two.value.transactionId)), now);
    const many = Array.from({ length: 1000 }, (_, i) => `nope-${i}`).concat(["probe-live", "probe-dead"]);
    const found = await realImports.liveTransactionsByFingerprint(userId, many);
    check("1002 fingerprints, only the live one found", found.size, 1);
    checkTrue("live fingerprint maps to its transaction", found.get("probe-live") === idOf(one.value.transactionId));
    const ids = await realImports.liveTransactionIds(userId, [idOf(one.value.transactionId), idOf(two.value.transactionId), "missing"]);
    check("only the live id is live", ids.size, 1);
  }

  section("step 5: the same statement staged twice is flagged on both");
  const batchA = await stageFile("hash-a");
  const batchB = await stageFile("hash-b");
  const rowsB0 = await realImports.listRows(userId, batchB);
  const flagged = await overlap.execute({ userId, batchId: batchB, rows: rowsB0 });
  check("every row of B is also in A", flagged.size, 3);
  checkTrue("names the other batch", [...flagged.values()].every((hit) => hit.fileName === "stmt-hash-a.csv" && hit.batchId === batchA));

  section("step 3: post A, then B — B's rows are recognised, B completes, nothing fails");
  const postedA = await postAll.execute({ userId, batchId: batchA, decision: "CONFIRM" });
  check("A posted 3", postedA.ok ? postedA.value.posted : -1, 3);
  const flaggedAfter = await overlap.execute({ userId, batchId: batchB, rows: await realImports.listRows(userId, batchB) });
  check("posted rows are no longer flagged as overlap", flaggedAfter.size, 0);
  const postedB = await postAll.execute({ userId, batchId: batchB, decision: "CONFIRM" });
  check("B posts nothing new", postedB.ok ? postedB.value.posted : -1, 0);
  check("B reports no problems", postedB.ok ? postedB.value.problems.length : -1, 0);
  check("B holds nothing (recognised rows are not 'held')", postedB.ok ? postedB.value.held : -1, 0);
  const b = await realImports.findBatch(userId, batchB);
  check("B is COMPLETED", b?.status, "COMPLETED");
  const rowsB = await realImports.listRows(userId, batchB);
  checkTrue("every B row is linked as already recorded", rowsB.every(isRecognisedDuplicate));
  check("B rowsDuplicate", b?.rowsDuplicate, 3);
  checkTrue("audited reconciliation for B", (await audits(batchB)) > 0);

  section("step 3: race backstop — a refusal whose fingerprint became live is not a problem");
  {
    const batchC = await stageFile("hash-c", [movement(0, "2026-04-10", 44_400n, "Delta store")]);
    // Make the pre-check blind (as if a concurrent run had not committed yet), then let the ledger refuse.
    let first = true;
    const blind = new Proxy(imports, {
      get(target, prop, receiver) {
        if (prop === "liveTransactionsByFingerprint") {
          return async (u: UserId, fps: readonly string[]) => {
            if (first) { first = false; return new Map(); }
            return target.liveTransactionsByFingerprint(u, fps);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as ImportRepository;
    const batchD = await stageFile("hash-d", [movement(0, "2026-04-10", 44_400n, "Delta store")]);
    const okC = await postAll.execute({ userId, batchId: batchC, decision: "CONFIRM" });
    check("C posted the row", okC.ok ? okC.value.posted : -1, 1);
    const racedPost = new PostImportBatch(blind, accounts, record, clock, balances);
    const racedAll = new PostAllRows(blind, accounts, new SeedChartOfAccounts(accounts), new SmartReviewImport(blind, accounts, rules, selfPayees), racedPost);
    const raced = await racedAll.execute({ userId, batchId: batchD, decision: "CONFIRM" });
    check("raced batch reports no problems", raced.ok ? raced.value.problems.length : -1, 0);
    check("raced batch is COMPLETED", (await realImports.findBatch(userId, batchD))?.status, "COMPLETED");
    checkTrue("raced row linked as recognised", (await realImports.listRows(userId, batchD)).every(isRecognisedDuplicate));
  }

  section("step 4: reconcile — no write when nothing changed");
  {
    const before = await audits(batchB);
    const again = await reconcile.execute({ userId, batchId: batchB });
    checkTrue("plan reports unchanged", again.ok && again.value !== null && again.value.changed === false);
    check("no new audit entry", await audits(batchB), before);
  }

  section("step 4: a removed transaction sends the row back to review (relink when possible)");
  {
    const rowsA = await realImports.listRows(userId, batchA);
    const victim = rowsA.find((row) => row.description === "Beta store")!;
    await journal.softDelete(userId, TransactionId.from(victim.matchedTransactionId!), now);
    const plannedA = await reconcile.plan({ userId, batchId: batchA });
    checkTrue("A plan: changed, PARTIAL", plannedA.ok && !!plannedA.value && plannedA.value.changed && plannedA.value.status === "PARTIAL");
    await reconcile.execute({ userId, batchId: batchA });
    const a = await realImports.findBatch(userId, batchA);
    check("A is PARTIAL again", a?.status, "PARTIAL");
    const back = (await realImports.listRows(userId, batchA)).find((row) => row.id === victim.id)!;
    check("its row is waiting again", back.status, "PARSED");
    check("A rowsImported drops to 2", a?.rowsImported, 2);
    await reconcile.execute({ userId, batchId: batchB });
    check("B recomputes to PARTIAL too", (await realImports.findBatch(userId, batchB))?.status, "PARTIAL");
    // Re-add through B: A's waiting row then relinks to B's new transaction as recognised.
    const readd = await postAll.execute({ userId, batchId: batchB, decision: "CONFIRM" });
    check("B re-adds the one removed row", readd.ok ? readd.value.posted : -1, 1);
    await reconcile.execute({ userId, batchId: batchA });
    const relinked = (await realImports.listRows(userId, batchA)).find((row) => row.id === victim.id)!;
    checkTrue("A's row relinks as recognised", isRecognisedDuplicate(relinked));
    check("A completes again", (await realImports.findBatch(userId, batchA))?.status, "COMPLETED");
  }

  section("step 4: undo recomputes batches recognised against the undone batch");
  {
    const undo = await new UndoImport(imports, journal, clock).execute({ userId, batchId: batchA });
    checkTrue("undo A ok", undo.ok);
    const rowsB2 = await realImports.listRows(userId, batchB);
    const bAfter = await realImports.findBatch(userId, batchB);
    check("B goes PARTIAL after A is undone", bAfter?.status, "PARTIAL");
    check("B's rows that pointed at A are waiting again", rowsB2.filter((row) => row.status === "PARSED").length, 2);
  }

  section("step 4: set-based — a 346-row batch reconciles in a constant number of queries");
  {
    const big = Array.from({ length: 346 }, (_, i) => movement(i, `2026-03-${String((i % 28) + 1).padStart(2, "0")}`, BigInt(1000 + i), `Bulk row ${i}`));
    const bigId = await stageFile("hash-big", big);
    counted.reset();
    await reconcile.execute({ userId, batchId: bigId });
    const calls = [...counted.calls.values()].reduce((sum, n) => sum + n, 0);
    checkTrue(`repository calls are constant (${calls})`, calls <= 6);
    check("fingerprint lookup called once", counted.calls.get("liveTransactionsByFingerprint"), 1);
  }

  section("step 7: coverage counts only rows linked to a live transaction");
  {
    const cells = await realImports.coverage(userId, Ordinal(2026));
    const april = cells.find((c) => c.accountId === bankId.value && c.month === 4);
    // April: A undone (excluded). B: Alpha/Gamma waiting (their transactions were A's), Beta live (re-added by B).
    // C: Delta live. D: Delta recognised (live).
    // Delta is posted by C and recognised by D: one transaction, counted once.
    check("April covered transactions (distinct)", april?.rows, 2);
    check("April nothing from Wallet sync", april?.synced, 0);
    check("April staged rows", april?.staged, 2);
    const march = cells.find((c) => c.accountId === bankId.value && c.month === 3);
    check("March (staged only) covered", march?.rows, 0);
    check("March staged", march?.staged, 346);
    const rowsBig = await realImports.listRows(userId, (await realImports.listBatches(userId, 1))[0].id);
    await realImports.setRowStatus(userId, rowsBig[0].id, { status: "REJECTED", rejectedReason: "test" });
    const march2 = (await realImports.coverage(userId, Ordinal(2026))).find((c) => c.accountId === bankId.value && c.month === 3);
    check("REJECTED counts as skipped", march2?.skipped, 1);
    check("and not as staged", march2?.staged, 345);
  }

  section("coverage: Wallet sync months are told apart and re-syncs are not double-counted");
  {
    const synced = (index: number, day: string, minor: bigint, description: string): StatementMovement => ({
      ...movement(index, day, minor, description),
      externalId: `wallet-${index}`,
      raw: JSON.stringify({ source: "wallet", externalId: `wallet-${index}` }),
    });
    const walletRows = [synced(0, "2026-05-02", 41_000n, "Sync one"), synced(1, "2026-05-03", 42_000n, "Sync two")];
    const first = await stageFile("wallet-1", walletRows);
    const okFirst = await postAll.execute({ userId, batchId: first, decision: "CONFIRM" });
    if (!okFirst.ok) throw new Error("first sync did not post");
    // A re-sync stages the same two entries again: they are recognised, not re-added.
    await stageFile("wallet-2", walletRows);
    const may = (await realImports.coverage(userId, Ordinal(2026))).find((c) => c.accountId === bankId.value && c.month === 5);
    check("May has no statement-backed transactions", may?.rows, 0);
    check("May has 2 synced transactions, not 4", may?.synced, 2);
  }

  section("pure: planBatchReconciliation leaves skipped rows alone");
  {
    const rows = await realImports.listRows(userId, batchB);
    const skipped: StagedRow = { ...rows[0], status: "REJECTED", matchedTransactionId: null, matchPass: null };
    const plan = planBatchReconciliation(bankId, [skipped], new Set(), new Map());
    check("no patch for a skipped row", plan.patches.length, 0);
  }

  section("step 6: review summary copy");
  check("all already recorded", batchSummary({ posted: 0, recorded: 3, toAdd: 0, flagged: 0, rejected: 0, into: "QA Bank" }), "Into QA Bank. 3 already in your transactions. Nothing is waiting.");
  check("mixed", batchSummary({ posted: 2, recorded: 1, toAdd: 4, flagged: 1, rejected: 1, into: null }),
    "2 rows added · 1 already in your transactions · 4 waiting to be added · 1 held as possible duplicates · 1 skipped. Confirm what is real, skip what you already have, then add the rest.");
  check("empty", batchSummary({ posted: 0, recorded: 0, toAdd: 0, flagged: 0, rejected: 0, into: null }), "No rows were staged from this file.");

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
