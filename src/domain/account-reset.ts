/**
 * Clearing an account's imports, deleting an account, and how fresh its imports
 * are — the pure rules (requirement: account-reset-and-import-freshness).
 *
 * Everything here is a function of plain evidence the store gathered; nothing
 * reads a database or the clock.
 */

import { REPORTING_TIME_ZONE } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import type { Count } from "@/core/units";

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

/** The import side of an account, for the freshness line. */
export interface ImportFreshness {
  readonly lastImportedAt: Date | null;
  /** The latest date any live imported entry carries. */
  readonly coveredThrough: CalendarDate | null;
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
  if (!freshness?.lastImportedAt) return { label: "Never imported", stale: false };
  const imported = `Imported ${formatImportedAt(freshness.lastImportedAt)}`;
  if (!freshness.coveredThrough) return { label: imported, stale: false };
  return {
    label: `${imported} · statements up to ${formatCoverageDate(freshness.coveredThrough)}`,
    stale: freshness.coveredThrough.daysUntil(today) > STALE_AFTER_DAYS,
  };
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
export function deletionRefusal(name: string, footprint: AccountFootprint): string | null {
  const reasons: string[] = [];
  if (footprint.manualEntries > 0) reasons.push(plural(footprint.manualEntries, "entry you added by hand", "entries you added by hand"));
  if (footprint.trades > 0) reasons.push(plural(footprint.trades, "trade"));
  if (footprint.transfers > 0) reasons.push(`${plural(footprint.transfers, "transfer")} linked to another account`);
  if (reasons.length === 0) return null;
  return `${name} can't be deleted: it has ${reasons.join(", ")}. Remove those first, or close the account instead.`;
}
