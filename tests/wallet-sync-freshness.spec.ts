/**
 * Wallet-synced accounts count as covered up to their last sync, and quiet months
 * inside the sync span are not gaps (money-pages-v3-redesign §5).
 *
 * Bug reproduced: HDFC's last entry from its own sync was 5 Nov, but Wallet synced
 * it again on 14 Dec and found nothing new. The card said "55d behind" and offered
 * "Import next"; the coverage grid showed months with no entries as missing.
 */
import { CalendarDate } from "@/core/time";
import { Count, Ordinal } from "@/core/units";
import { AccountFreshnessPolicy } from "@/domain/account-reset";
import { CoverageMonthClassifier } from "@/domain/banking";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
}

const policy = new AccountFreshnessPolicy();
const today = CalendarDate.parse("2026-12-30");
// 14 Dec 2026, 22:36 IST.
const syncedAt = new Date("2026-12-14T17:06:11Z");

// 1. Empty re-sync: coverage runs to the sync date, not the last synced entry.
const hdfc = policy.describe(
  { lastImportedAt: syncedAt, coveredThrough: CalendarDate.parse("2026-11-05"), lastSyncedAt: syncedAt },
  today,
);
check("empty re-sync counts as coverage", hdfc.daysBehind === 16, `daysBehind=${hdfc.daysBehind}`);
check("synced account is not stale at 16 days", hdfc.stale === false);
check("label says when it synced", hdfc.label.startsWith("Synced 14 Dec 2026"), hdfc.label);
check("source is sync", hdfc.source === "sync");

// 2. A sync older than 45 days is stale.
const old = policy.describe(
  { lastImportedAt: new Date("2026-10-01T06:00:00Z"), coveredThrough: null, lastSyncedAt: new Date("2026-10-01T06:00:00Z") },
  today,
);
check("old sync is stale", old.stale === true && old.daysBehind === 90, `daysBehind=${old.daysBehind}`);

// 3. Statement-only accounts behave exactly as before.
const stmt = policy.describe(
  { lastImportedAt: new Date("2026-12-01T06:00:00Z"), coveredThrough: CalendarDate.parse("2026-11-05") },
  today,
);
check("statement account keeps statement wording", stmt.label.includes("statements up to 5 Nov 2026"), stmt.label);
check("statement account 55 days behind is stale", stmt.stale === true && stmt.daysBehind === 55);
check("never imported", policy.describe(undefined, today).daysBehind === null);

// 4. Coverage grid.
const grid = new CoverageMonthClassifier();
const span = policy.syncSpan({
  lastImportedAt: syncedAt,
  coveredThrough: null,
  lastSyncedAt: syncedAt,
  firstSyncedOn: CalendarDate.parse("2026-09-28"),
});
const cell = (rows: number, synced: number, staged: number) => ({
  accountId: "a",
  month: Ordinal(1),
  rows: Count(rows),
  synced: Count(synced),
  staged: Count(staged),
  skipped: Count(0),
});
check("span built from first entry and sync date", span !== null && span.lastSyncedOn.toISO() === "2026-12-14");
check("statement month is imported", grid.classify(cell(3, 3, 0), Ordinal(2026), Ordinal(10), span) === "imported");
check("wallet month is synced", grid.classify(cell(0, 5, 0), Ordinal(2026), Ordinal(10), span) === "synced");
check("quiet month inside span is not missing", grid.classify(undefined, Ordinal(2026), Ordinal(12), span) === "syncedQuiet");
check("month before Wallet history is missing", grid.classify(undefined, Ordinal(2026), Ordinal(8), span) === "missing");
check("staged rows still show as staged", grid.classify(cell(0, 0, 2), Ordinal(2026), Ordinal(11), span) === "staged");
check("unlinked account quiet month is missing", grid.classify(undefined, Ordinal(2026), Ordinal(12), null) === "missing");

console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
if (failures > 0) process.exit(1);
