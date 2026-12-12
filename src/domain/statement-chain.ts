/**
 * The statement chain: how imported bank statements are trusted.
 *
 * A statement is trusted on the bank's own printed figures, never on the ledger
 * total. Three numbers decide everything:
 *
 *   residual = printed closing − printed opening − Σ rows
 *
 *   - A row whose printed balance-after disagrees with the running balance is a
 *     **row break**: the reader misread or dropped a row. Nothing is plugged; the
 *     statement waits for a fixed reader and a re-import.
 *   - An opening that differs from the previous statement's printed closing, on
 *     contiguous periods, is a **chain break**; a period nobody imported is a
 *     **gap**. Neither is plugged: a missing statement is not an error to hide.
 *   - A residual with clean rows is **unexplained**. It becomes a derived
 *     reconciliation amount, dated on the statement's last day. It is never typed
 *     in: it is recomputed from the statement on every import, so a corrected
 *     re-import takes it to zero and it vanishes, and the next statement still
 *     links because the chain is built on printed balances, not on the plug.
 *
 * Pure: no I/O, no clock. See `_architecture/requirements/statement-import-enterprise.md`.
 */

import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Count, Ordinal } from "@/core/units";

/** One row as the bank printed it. Credits are positive, debits negative. */
export interface StatementRow {
  readonly date: CalendarDate;
  readonly signedAmount: Money;
  /** The balance printed after this row, when the statement prints one. */
  readonly balanceAfter: Money | null;
  /** UTR, cheque number, FITID or the bank's own transaction id, when printed. */
  readonly bankReference: string | null;
}

/** One statement of one account, as read from one file. */
export interface StatementSummary {
  readonly id: string;
  /** Higher replaces lower for the same period; older versions stay for audit. */
  readonly version: Ordinal;
  readonly periodStart: CalendarDate;
  readonly periodEnd: CalendarDate;
  readonly openingPrinted: Money;
  readonly closingPrinted: Money;
  readonly rows: readonly StatementRow[];
}

export interface RowBreak {
  /** 0-based position of the first row whose printed balance disagrees. */
  readonly index: Ordinal;
  readonly expected: Money;
  readonly printed: Money;
}

export interface StatementCheck {
  readonly rowsTotal: Money;
  /** closing − opening − Σ rows. Zero for a statement that adds up. */
  readonly residual: Money;
  readonly rowBreaks: readonly RowBreak[];
  /** The derived "Unexplained difference" entry; zero when nothing to explain or when rows break. */
  readonly reconciliation: Money;
  readonly reconciliationDate: CalendarDate;
  /** Adds up exactly and every printed running balance agrees. */
  readonly clean: boolean;
}

/** Check one statement on its own. */
export function checkStatement(statement: StatementSummary): StatementCheck {
  const currency = statement.openingPrinted.currency;
  if (statement.periodEnd.isBefore(statement.periodStart)) {
    throw new RangeError(`Statement ${statement.id} ends before it starts.`);
  }
  const rowBreaks: RowBreak[] = [];
  let running = statement.openingPrinted;
  statement.rows.forEach((row, index) => {
    running = running.plus(row.signedAmount);
    if (row.balanceAfter && row.balanceAfter.minor !== running.minor) {
      rowBreaks.push({ index: Ordinal(index), expected: running, printed: row.balanceAfter });
      // Resync on the printed balance so one bad row is reported once, not cascaded.
      running = row.balanceAfter;
    }
  });
  const rowsTotal = Money.total(statement.rows.map((row) => row.signedAmount), currency);
  const residual = statement.closingPrinted.minus(statement.openingPrinted).minus(rowsTotal);
  const reconciliation = rowBreaks.length === 0 ? residual : Money.zero(currency);
  return {
    rowsTotal,
    residual,
    rowBreaks,
    reconciliation,
    reconciliationDate: statement.periodEnd,
    clean: rowBreaks.length === 0 && residual.minor === 0n,
  };
}

/** How one statement sits against the one before it. */
export interface ChainLink {
  readonly statement: StatementSummary;
  readonly check: StatementCheck;
  /** Days between the previous end and this start with no statement; 0 when contiguous. */
  readonly gapDays: Count;
  readonly overlapsPrevious: boolean;
  /** This opening − previous printed closing, on contiguous periods; zero otherwise. */
  readonly openingDifference: Money;
  /** Contiguous and the opening equals the previous printed closing (the first statement links). */
  readonly linked: boolean;
}

export interface ChainReport {
  readonly links: readonly ChainLink[];
  /** Last day of the unbroken clean run from the first statement; null when the first is not clean. */
  readonly verifiedThrough: CalendarDate | null;
  /** Σ derived reconciliation amounts across the chain. */
  readonly unexplainedTotal: Money;
  readonly gaps: Count;
  readonly breaks: Count;
  /** Statements that may be added without review: clean and linked. */
  readonly autoPostable: readonly string[];
}

/** Keep the highest version of each period; superseded versions are audit history, not chain members. */
export function latestVersions(statements: readonly StatementSummary[]): StatementSummary[] {
  const byPeriod = new Map<string, StatementSummary>();
  for (const statement of statements) {
    const key = `${statement.periodStart.toISO()}..${statement.periodEnd.toISO()}`;
    const held = byPeriod.get(key);
    if (!held || held.version < statement.version) byPeriod.set(key, statement);
  }
  return [...byPeriod.values()].sort(
    (a, b) => a.periodStart.compareTo(b.periodStart) || a.periodEnd.compareTo(b.periodEnd),
  );
}

/** Build the chain of one account's statements, linked on printed balances. */
export function buildChain(statements: readonly StatementSummary[]): ChainReport {
  const ordered = latestVersions(statements);
  const links: ChainLink[] = [];
  let previous: StatementSummary | null = null;
  for (const statement of ordered) {
    const check = checkStatement(statement);
    const currency = statement.openingPrinted.currency;
    const expectedStart = previous ? previous.periodEnd.plusDays(1) : statement.periodStart;
    const gap = Math.max(0, expectedStart.daysUntil(statement.periodStart));
    const overlapsPrevious = previous !== null && statement.periodStart.isOnOrBefore(previous.periodEnd);
    const contiguous = previous !== null && gap === 0 && !overlapsPrevious;
    const openingDifference = contiguous && previous
      ? statement.openingPrinted.minus(previous.closingPrinted)
      : Money.zero(currency);
    links.push({
      statement,
      check,
      gapDays: Count(gap),
      overlapsPrevious,
      openingDifference,
      linked: previous === null || (contiguous && openingDifference.minor === 0n),
    });
    previous = statement;
  }

  let verifiedThrough: CalendarDate | null = null;
  for (const link of links) {
    if (!link.linked || !link.check.clean) break;
    verifiedThrough = link.statement.periodEnd;
  }
  const currency = ordered[0]?.openingPrinted.currency;
  return {
    links,
    verifiedThrough,
    unexplainedTotal: Money.total(links.map((link) => link.check.reconciliation), currency),
    gaps: Count(links.filter((link) => link.gapDays > 0).length),
    breaks: Count(links.filter((link) => link.openingDifference.minor !== 0n).length),
    autoPostable: links
      .filter((link) => link.linked && link.check.rowBreaks.length === 0 && link.check.residual.minor === 0n)
      .map((link) => link.statement.id),
  };
}

/**
 * The duplicate key of a row, stable across PDF and CSV of the same statement and
 * across overlapping statements. The bank's reference wins; otherwise date, amount
 * and printed balance-after. Description text is deliberately excluded: banks
 * print it differently in PDF and CSV. `occurrence` separates genuinely identical
 * rows when no balance is printed.
 */
export function dedupeKey(accountId: string, row: StatementRow, occurrence: Ordinal): string {
  const amount = `${row.signedAmount.minor}${row.signedAmount.currency.code}`;
  const reference = usableReference(row.bankReference);
  if (reference) return ["ref", accountId, reference, amount].join("|");
  const balance = row.balanceAfter ? row.balanceAfter.minor.toString() : `#${occurrence}`;
  return ["row", accountId, row.date.toISO(), amount, balance].join("|");
}

/**
 * A reference worth trusting as identity. Banks print placeholders ("-", "0",
 * "NA") in the reference column; treating those as ids would merge distinct rows.
 */
export function usableReference(raw: string | null): string | null {
  const reference = raw?.trim().toUpperCase().replace(/\s+/g, "") ?? "";
  if (reference.length < 4 || !/\d/.test(reference) || /^0+$/.test(reference)) return null;
  return reference;
}

/** Keys for a run of rows, numbering identical balance-less rows within the run. */
export function dedupeKeys(accountId: string, rows: readonly StatementRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = `${row.date.toISO()}|${row.signedAmount.minor}`;
    const occurrence = row.balanceAfter ? 0 : seen.get(base) ?? 0;
    if (!row.balanceAfter) seen.set(base, occurrence + 1);
    return dedupeKey(accountId, row, Ordinal(occurrence));
  });
}

/** Rows of `incoming` not already held, by dedupe key. Overlapping statements add nothing twice. */
export function newRows(
  accountId: string,
  incoming: readonly StatementRow[],
  heldKeys: ReadonlySet<string>,
): StatementRow[] {
  const keys = dedupeKeys(accountId, incoming);
  return incoming.filter((_, index) => !heldKeys.has(keys[index]!));
}

/**
 * `statement` without the leading rows `earlier` already holds (banks often
 * repeat the last days of the previous file). Only rows whose dedupe key is in
 * `earlier` are dropped, and only as a leading run, so a boundary-day row the
 * earlier file never had is kept. The opening becomes the printed balance after
 * the last dropped row, so the trimmed statement links on printed figures.
 */
export function trimOverlap(statement: StatementSummary, earlier: StatementSummary): StatementSummary {
  if (statement.periodStart.isAfter(earlier.periodEnd)) return statement;
  const scope = "overlap";
  const held = new Set(dedupeKeys(scope, earlier.rows));
  const keys = dedupeKeys(scope, statement.rows);
  let cut = 0;
  while (cut < keys.length && held.has(keys[cut]!)) cut++;
  const last = cut > 0 ? statement.rows[cut - 1] : undefined;
  if (last && !last.balanceAfter) {
    throw new RangeError(`Statement ${statement.id}: the overlapping rows print no balance to open from.`);
  }
  return {
    ...statement,
    periodStart: earlier.periodEnd.plusDays(1),
    openingPrinted: last?.balanceAfter ?? statement.openingPrinted,
    rows: statement.rows.slice(cut),
  };
}
