/** Wrong-account imports are refused before staging, using synthetic identities only. */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Count } from "@/core/units";
import { Currency, Money } from "@/core/money";
import type { AccountId } from "@/domain/accounts";
import type { ImportBatchRecord, ImportBatchStatus, ImportDiagnostics } from "@/domain/banking";
import { OpenAccount, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { OpenCashAccount, StageStatementImport } from "@/app/banking.usecases";
import { DrizzleAccountRepository, DrizzleCategoryRuleRepository, DrizzleImportRepository, DrizzleSelfPayeeQuery, DrizzleTransactionRepository } from "@/infra/repositories";
import { parseDelimitedText, parseStatementRows, toBankingStatement } from "@/infra/statements";
import { check, checkTrue, done } from "./harness";

const DB_FILE = "./tmp/jio-import-identity.db";
const parsed = parseStatementRows(parseDelimitedText("Date,Narration,Debit,Credit,Balance\n01/12/2026,TEST PURCHASE,10.00,,90.00"));
function diagnostics(suffix: string | null): ImportDiagnostics {
  return {
    verdict: { trust: "RECONCILED", checked: Count(1), breaks: [], mapping: {}, closingBalance: null, controls: { status: "ABSENT", detail: null } },
    problems: [], override: null, warnings: [], fingerprint: null,
    statement: { accountSuffix: suffix, periodFrom: "2026-12-01", periodTo: "2026-12-31" },
  };
}

async function main() {
  for (const suffix of ["", "-shm", "-wal"]) rmSync(DB_FILE + suffix, { force: true });
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  try {
    for (const file of readdirSync("src/infra/db/migrations").filter((f) => f.endsWith(".sql")).sort()) {
      for (const statement of readFileSync(`src/infra/db/migrations/${file}`, "utf8").split("--> statement-breakpoint")) {
        if (statement.trim()) await client.execute(statement.trim());
      }
    }
    const accounts = new DrizzleAccountRepository(db);
    const journal = new DrizzleTransactionRepository(db);
    const imports = new DrizzleImportRepository(db);
    const stage = new StageStatementImport(accounts, journal, imports, new DrizzleCategoryRuleRepository(db), new DrizzleSelfPayeeQuery(db));
    const clock = new FixedClock(new Date("2026-12-12T00:00:00Z"));
    const open = new OpenCashAccount(accounts, new OpenAccount(accounts, journal, clock));
    const userId = UserId.from("identity-owner");
    const other = UserId.from("identity-other");
    for (const id of [userId, other]) {
      await db.insert(schema.users).values({ id: id.value, name: "Test", email: `${id.value}@example.com`, emailVerified: true });
      await new SeedChartOfAccounts(accounts).execute({ userId: id });
    }
    async function account(name: string, owner = userId, suffix?: string): Promise<AccountId> {
      const result = await open.execute({ userId: owner, name, subtype: "BANK", openingBalance: Money.zero(Currency.INR), accountNumberSuffix: suffix });
      if (!result.ok) throw result.error;
      return result.value.accountId;
    }
    let serial = 0;
    async function history(accountId: AccountId, suffix: string | null, status: ImportBatchStatus = "COMPLETED", owner = userId) {
      const id = `identity-history-${++serial}`;
      const batch: ImportBatchRecord = { id, kind: "BANK_STATEMENT", accountId, fileName: "test.pdf", fileHash: `hash-${id}`, rowsRead: Count(0), rowsImported: Count(0), rowsDuplicate: Count(0), rowsFailed: Count(0), status, diagnostics: diagnostics(suffix) };
      await imports.createBatch(owner, batch, []);
      return id;
    }
    async function upload(accountId: AccountId, suffix: string | null, fileHash = `upload-${++serial}`, allowReimport = false) {
      return stage.execute({ userId, accountId, fileName: "synthetic.pdf", fileHash, allowReimport, statement: toBankingStatement(parsed), diagnostics: diagnostics(suffix) });
    }
    const correct = await account("Correct bank");
    const wrong = await account("Other bank");
    await history(correct, "1234");
    const before = await client.execute("SELECT (SELECT count(*) FROM import_batches) AS batches, (SELECT count(*) FROM import_rows) AS rows, (SELECT count(*) FROM transactions) AS txns");
    const rejected = await upload(wrong, "1234");
    check("unique other-account identity refuses wrong destination", rejected.ok, false);
    checkTrue("refusal names correct destination", !rejected.ok && rejected.error.message.includes("Correct bank"));
    const after = await client.execute("SELECT (SELECT count(*) FROM import_batches) AS batches, (SELECT count(*) FROM import_rows) AS rows, (SELECT count(*) FROM transactions) AS txns");
    check("refusal writes no batches", after.rows[0].batches, before.rows[0].batches);
    check("refusal writes no staged rows", after.rows[0].rows, before.rows[0].rows);
    check("refusal writes no ledger rows", after.rows[0].txns, before.rows[0].txns);
    check("correct destination allowed", (await upload(correct, "1234")).ok, true);
    check("missing identity allowed", (await upload(wrong, null)).ok, true);
    check("unknown identity allowed", (await upload(wrong, "5678")).ok, true);
    const configured = await account("Configured bank", userId, "9012");
    check("configured suffix disagreement refused", (await upload(configured, "3456")).ok, false);
    const established = await account("Established bank");
    await history(established, "7777");
    check("established prior suffix disagreement refused", (await upload(established, "8888")).ok, false);
    const inactive = await account("Inactive history bank");
    await history(inactive, "2222", "UNDONE");
    await history(inactive, "3333", "FAILED");
    const deleted = await history(inactive, "4444");
    await imports.softDeleteBatch(userId, deleted, clock.now());
    const empty = await account("No known identity");
    check("undone history ignored", (await upload(empty, "2222")).ok, true);
    check("failed history ignored", (await upload(await account("Failed check target"), "3333")).ok, true);
    check("deleted history ignored", (await upload(await account("Deleted check target"), "4444")).ok, true);
    const foreign = await account("Foreign bank", other);
    await history(foreign, "6666", "COMPLETED", other);
    check("another user's history cannot refuse an import", (await upload(await account("Foreign check target"), "6666")).ok, true);
    const ambiguousA = await account("Ambiguous A");
    const ambiguousB = await account("Ambiguous B");
    await history(ambiguousA, "5555");
    await history(ambiguousB, "5555");
    check("ambiguous cross-account suffix does not guess destination", (await upload(await account("Ambiguity check target"), "5555")).ok, true);
    const contaminated = await account("Conflicting history");
    await history(contaminated, "4545");
    await history(contaminated, "4646");
    check("conflicting other-account history is not a proven identity", (await upload(await account("Conflicting check target"), "4545")).ok, true);
    await history(configured, "9898");
    check("configured identity wins over contradictory old history", (await upload(configured, "9012")).ok, true);
    check("same hash cannot bypass wrong-destination guard", (await upload(wrong, "1234", "hash-identity-history-1")).ok, false);
    check("allow-reimport cannot bypass identity guard", (await upload(wrong, "1234", "repeat", true)).ok, false);
    const old = await account("Old identity bank");
    await history(old, "1010");
    for (let i = 0; i < 205; i++) await history(wrong, null);
    check("identity lookup includes history beyond first 200 batches", (await upload(empty, "1010")).ok, false);
  } finally {
    client.close();
  }
  done();
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
