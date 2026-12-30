/**
 * Clearing an account's imports, deleting an account, and how fresh its imports
 * are — the pure rules (requirement: account-reset-and-import-freshness).
 *
 * Everything here is a function of plain evidence the store gathered; nothing
 * reads a database or the clock.
 */

import { REPORTING_TIME_ZONE } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import { Days, type Count } from "@/core/units";
import type { Money } from "@/core/money";

/** What an account still carries, classified by what would block its deletion. */
export interface AccountFootprint {
  /** Live (not undone) import batches booked against the account. */
  readonly imports: Count;
  /** Live transactions those batches wrote that touch the account. */
  readonly importedEntries: Count;
  /** Live entries the user typed in (opening balance excluded). */
  readonly manualEntries: Count;
  /** Live investment trades settled through the account. */
  readonly trades: Count;
  /**
   * Live entries that also move money in another of the user's accounts —
   * including rows another account's import booked here.
   */
  readonly transfers: Count;
}

/**
 * The deposit-side rows an account carries (deposits slice 2b). Never blocks a
 * delete: they are the account's own setup and are tombstoned with it.
 */
export interface DepositFootprint {
  /** 1 when the account has live deposit terms, else 0. */
  readonly terms: Count;
  readonly contributions: Count;
  readonly holdings: Count;
  /** Account-scoped scheme rates (scheme key = the account id). */
  readonly rates: Count;
  readonly events: Count;
}

/** "Deposit terms · 2 contributions · 5 lifecycle events", or null when empty. */
export function describeDepositFootprint(footprint: DepositFootprint): string | null {
  const parts: string[] = [];
  if (footprint.terms > 0) parts.push("Deposit terms");
  if (footprint.contributions > 0) parts.push(plural(footprint.contributions, "contribution"));
  if (footprint.holdings > 0) parts.push(plural(footprint.holdings, "NPS holding"));
  if (footprint.rates > 0) parts.push(plural(footprint.rates, "own rate"));
  if (footprint.events > 0) parts.push(plural(footprint.events, "lifecycle event"));
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * One mirror entry a deposit delete will post (slice 2b repair, D2b-1): a live
 * transfer touching the deposit that is neither a reversal nor already reversed.
 * Pairs already reversed net to zero and never appear here.
 */
export interface TransferReversal {
  readonly transactionId: string;
  readonly txnDate: CalendarDate;
  /** Always positive: the size of the deposit-side movement being undone. */
  readonly amount: Money;
  /** IN: money came into the deposit, so the reversal returns it. OUT: the reverse. */
  readonly direction: "IN" | "OUT";
  /** Name of the other account the money moves back to (or from). */
  readonly counterparty: string;
}

/** "₹10,000.00 returns to HDFC Savings" / "₹10,000.00 is taken back from HDFC Savings". */
export function describeReversal(reversal: TransferReversal): string {
  const amount = `₹${reversal.amount.abs().toDecimalString().replace(/^(\d+)/, (whole) => Number(whole).toLocaleString("en-IN"))}`;
  return reversal.direction === "IN"
    ? `${amount} returns to ${reversal.counterparty}`
    : `${amount} is taken back from ${reversal.counterparty}`;
}

/** The import side of an account, for the freshness line. */
export interface ImportFreshness {
  readonly lastImportedAt: Date | null;
  /** The latest date any live imported entry carries. */
  readonly coveredThrough: CalendarDate | null;
  /**
   * The last Wallet sync for a linked account, even one that brought nothing new.
   * Wallet then vouched for the account up to that moment, so it counts as coverage
   * (money-pages-v3-redesign §5: sync freshness). Absent or null: not synced.
   */
  readonly lastSyncedAt?: Date | null;
}

export interface FreshnessView {
  /** "Imported 12 Dec 2026, 11:30 am · statements up to 29 Aug 2026", or "Never imported". */
  readonly label: string;
  /** Coverage ended more than 45 days before today: offer "Import next". */
  readonly stale: boolean;
}

const STALE_AFTER_DAYS = 45;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

const istParts = new Intl.DateTimeFormat("en-US", {
  timeZone: REPORTING_TIME_ZONE,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "29 Aug 2026". */
export function formatCoverageDate(date: CalendarDate): string {
  return `${date.day} ${MONTHS[date.month - 1]} ${date.year}`;
}

/** An instant as Indian wall-clock time: "12 Dec 2026, 11:30 am". */
export function formatImportedAt(at: Date): string {
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(istParts.formatToParts(at).find((p) => p.type === type)?.value ?? "0");
  const hour = part("hour") % 24;
  const minute = part("minute");
  const clock = `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`;
  return `${part("day")} ${MONTHS[part("month") - 1]} ${part("year")}, ${clock}`;
}

export function describeFreshness(freshness: ImportFreshness | undefined, today: CalendarDate): FreshnessView {
  return new AccountFreshnessPolicy().describe(freshness, today);
}

/** The freshness line plus how many days the account's coverage is behind today. */
export interface AccountFreshnessView extends FreshnessView {
  /** Days from the end of coverage to today; null when nothing has ever covered it. */
  readonly daysBehind: Days | null;
  readonly source: "sync" | "statement" | "none";
}

/**
 * Decides how current an account is. A linked Wallet account is covered up to its
 * last sync (an empty re-sync still confirms nothing new happened); otherwise
 * coverage ends at the latest imported entry.
 */
export class AccountFreshnessPolicy {
  describe(freshness: ImportFreshness | undefined, today: CalendarDate): AccountFreshnessView {
    const synced = freshness?.lastSyncedAt ?? null;
    if (synced) {
      const syncedOn = istDate(synced);
      const statementEnd = freshness?.coveredThrough ?? null;
      const end = statementEnd && statementEnd.daysUntil(syncedOn) < 0 ? statementEnd : syncedOn;
      const daysBehind = Days(Math.max(0, end.daysUntil(today)));
      return {
        label: `Synced ${formatImportedAt(synced)}`,
        stale: daysBehind > STALE_AFTER_DAYS,
        daysBehind,
        source: "sync",
      };
    }
    const legacy = this.statement(freshness, today);
    const covered = freshness?.coveredThrough ?? null;
    return {
      ...legacy,
      daysBehind: covered ? Days(Math.max(0, covered.daysUntil(today))) : null,
      source: covered ? "statement" : "none",
    };
  }

  /** The Wallet span of a linked account, for the coverage grid; null when never synced. */
  syncSpan(freshness: (ImportFreshness & { readonly firstSyncedOn?: CalendarDate | null }) | undefined): { firstEntryOn: CalendarDate; lastSyncedOn: CalendarDate } | null {
    const synced = freshness?.lastSyncedAt ?? null;
    const first = freshness?.firstSyncedOn ?? null;
    return synced && first ? { firstEntryOn: first, lastSyncedOn: istDate(synced) } : null;
  }

  private statement(freshness: ImportFreshness | undefined, today: CalendarDate): FreshnessView {
  if (!freshness?.lastImportedAt) return { label: "Never imported", stale: false };
  const imported = `Imported ${formatImportedAt(freshness.lastImportedAt)}`;
  if (!freshness.coveredThrough) return { label: imported, stale: false };
  return {
    label: `${imported} · statements up to ${formatCoverageDate(freshness.coveredThrough)}`,
    stale: freshness.coveredThrough.daysUntil(today) > STALE_AFTER_DAYS,
  };
  }
}

/** The Indian calendar date of an instant. */
function istDate(at: Date): CalendarDate {
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(istParts.formatToParts(at).find((p) => p.type === type)?.value ?? "0");
  return CalendarDate.of(part("year"), part("month"), part("day"));
}

/** The typed confirmation: the account's name, ignoring surrounding spaces only. */
export function confirmsName(typed: string, name: string): boolean {
  return typed.trim().length > 0 && typed.trim() === name.trim();
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

/** "3 imports · 2,682 entries". */
export function describeImportCounts(footprint: Pick<AccountFootprint, "imports" | "importedEntries">): string {
  return `${plural(footprint.imports, "import")} · ${plural(footprint.importedEntries, "entry", "entries")}`;
}

/**
 * Why the account cannot be deleted, in plain words, or null when it can.
 * Imports never block: the delete clears them in the same confirmed step.
 */
export function deletionRefusal(
  name: string,
  footprint: AccountFootprint,
  options?: { readonly transfersReversible?: boolean },
): string | null {
  const reasons: string[] = [];
  if (footprint.manualEntries > 0) reasons.push(plural(footprint.manualEntries, "entry you added by hand", "entries you added by hand"));
  if (footprint.trades > 0) reasons.push(plural(footprint.trades, "trade"));
  // A deposit's transfers are reversed by the delete itself (D2b-1), so they never block it.
  if (footprint.transfers > 0 && !options?.transfersReversible) reasons.push(`${plural(footprint.transfers, "transfer")} linked to another account`);
  if (reasons.length === 0) return null;
  if (options?.transfersReversible) {
    return `${name} can't be deleted: it has ${reasons.join(", ")}. Remove those first; transfers to and from other accounts are reversed for you when it is deleted.`;
  }
  return `${name} can't be deleted: it has ${reasons.join(", ")}. Remove those first, or close the account instead.`;
}
