/**
 * Account health check — find the one bad month.
 *
 * Every imported bank row carries the balance the bank itself printed after it.
 * Comparing the ledger's end-of-day balance with the bank's last printed balance
 * of that day gives a checkpoint; the first checkpoint where the *difference
 * changes* is where something went wrong. Attributing the change (not the
 * absolute difference) to a month keeps the damage local: a month doubled once
 * leaves every later month carrying the same offset, and those later months are
 * reported as matching because nothing new went wrong in them.
 *
 * Read-only and pure. Nothing here removes or proposes to remove anything on its
 * own; it lists suspects and the imports that covered the broken month so the
 * user can decide. Exact Money throughout — no floats.
 */
import { CalendarDate } from "@/core/time";
import { Money, type Currency } from "@/core/money";
import { Count, type Ordinal } from "@/core/units";
import type { UserId } from "@/core/kernel";
import type { AccountId } from "@/domain/accounts";

/** One imported statement row, with whatever the bank printed after it. */
export interface PrintedRow {
  readonly batchId: string;
  readonly rowIndex: Ordinal;
  readonly date: CalendarDate;
  /** Unsigned. */
  readonly amount: Money;
  readonly direction: "DEBIT" | "CREDIT";
  readonly balanceAfter: Money | null;
  readonly description: string;
  /** The stored statement row's id, so a missing row can be added from it (12e). */
  readonly rowId?: string;
}

/** One ledger transaction's effect on the account: positive is money in. */
export interface LedgerMovement {
  readonly transactionId: string;
  readonly date: CalendarDate;
  readonly signedAmount: Money;
  readonly importBatchId: string | null;
  readonly description: string;
  /** Set for a balance adjustment (see {@link balanceAdjustmentFingerprint}). */
  readonly fingerprint?: string | null;
}

export type MonthHealthStatus = "MATCHES" | "OFF" | "NO_CHECKPOINT";

export interface MonthHealth {
  /** `YYYY-MM`. */
  readonly month: string;
  readonly status: MonthHealthStatus;
  /** For `OFF`: how much the ledger moved away from the bank in this month (ledger − bank). */
  readonly difference: Money | null;
  /** For `OFF`: the first day the gap opened. */
  readonly firstOffOn: CalendarDate | null;
  /** Ledger − bank at the month's last checkpoint; null without one. */
  readonly carriedDifference: Money | null;
  /** The imports that supplied rows dated in this month. */
  readonly batchIds: readonly string[];
}

/** DOUBLED: more ledger rows than the bank printed. EXTRA: the bank printed none. MISSING: fewer. */
export type SuspectReason = "DOUBLED" | "EXTRA" | "MISSING";

export interface SuspectRow {
  readonly reason: SuspectReason;
  readonly date: CalendarDate;
  /** Unsigned. */
  readonly amount: Money;
  readonly direction: "DEBIT" | "CREDIT";
  readonly description: string;
  readonly ledgerCount: Count;
  readonly bankCount: Count;
  readonly transactionIds: readonly string[];
  /** The imports the ledger rows came from; two or more means two imports supplied the same row. */
  readonly fromBatchIds: readonly string[];
  /** For MISSING: the stored statement rows (one batch's) the bank printed, oldest first. */
  readonly statementRowIds: readonly string[];
}

export interface AccountHealth {
  readonly months: readonly MonthHealth[];
  /** The earliest month whose checkpoints moved away from the bank, or null. */
  readonly firstOffMonth: MonthHealth | null;
  /** The last month with a checkpoint that matched, before the first off month (or overall). */
  readonly matchesThrough: string | null;
  /** Suspect rows in {@link firstOffMonth}; empty when everything matches. */
  readonly suspects: readonly SuspectRow[];
  readonly checkpointCount: Count;
  /**
   * Set when the very first printed balance is off by exactly the opening
   * balance the bank implies — the starting balance was never recorded. That
   * amount is then not counted against any month's rows.
   */
  readonly openingMissing: { readonly month: string; readonly amount: Money } | null;
  /** Live balance adjustments on the account (12e), oldest month first. */
  readonly adjustments: readonly BalanceAdjustmentEntry[];
}

/** One live balance adjustment, read back from the ledger. */
export interface BalanceAdjustmentEntry {
  readonly transactionId: string;
  /** `YYYY-MM`. */
  readonly month: string;
  readonly batchId: string;
  /** Signed: positive raised the account. */
  readonly amount: Money;
}

interface Checkpoint {
  readonly date: CalendarDate;
  readonly printed: Money;
}

const monthOf = (date: CalendarDate): string => date.toMonthKey();
const same = (a: Money, b: Money): boolean => a.compareTo(b) === 0;

/**
 * The bank's end-of-day balance for every date that has one. Within a batch the
 * last row of a day is the highest row index — or the lowest when the statement
 * runs newest-first. When two imports print a balance for the same day, the
 * first one found wins (they print the same number for the same day).
 */
export function endOfDayCheckpoints(rows: readonly PrintedRow[]): Checkpoint[] {
  const byDate = new Map<string, Checkpoint>();
  for (const walk of batchesInDateOrder(rows)) {
    const lastOfDay = new Map<string, Checkpoint>();
    for (const row of walk) {
      if (row.balanceAfter === null) continue;
      lastOfDay.set(row.date.toISO(), { date: row.date, printed: row.balanceAfter });
    }
    for (const [iso, checkpoint] of lastOfDay) {
      if (!byDate.has(iso)) byDate.set(iso, checkpoint);
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.compareTo(b.date));
}

const signedOf = (row: PrintedRow): Money => (row.direction === "DEBIT" ? row.amount.negated() : row.amount);

/**
 * Each batch's rows, oldest first. Dates decide when they differ; when every row
 * shares a date, the printed balances decide (previous balance ± this row's
 * amount = this row's balance), the way the generic CSV reader infers order.
 */
function batchesInDateOrder(rows: readonly PrintedRow[]): PrintedRow[][] {
  const byBatch = new Map<string, PrintedRow[]>();
  for (const row of rows) {
    const list = byBatch.get(row.batchId) ?? [];
    list.push(row);
    byBatch.set(row.batchId, list);
  }
  return [...byBatch.keys()].sort().map((batchId) => {
    const ordered = [...(byBatch.get(batchId) ?? [])].sort((a, b) => a.rowIndex - b.rowIndex);
    return newestFirst(ordered) ? ordered.reverse() : ordered;
  });
}

function newestFirst(ordered: readonly PrintedRow[]): boolean {
  if (ordered.length < 2) return false;
  const first = ordered[0].date;
  const last = ordered[ordered.length - 1].date;
  if (first.compareTo(last) !== 0) return first.isAfter(last);
  let ascending = 0;
  let descending = 0;
  for (let i = 1; i < ordered.length; i += 1) {
    const prev = ordered[i - 1];
    const next = ordered[i];
    if (prev.balanceAfter === null || next.balanceAfter === null) continue;
    if (same(prev.balanceAfter.plus(signedOf(next)), next.balanceAfter)) ascending += 1;
    if (same(next.balanceAfter.plus(signedOf(prev)), prev.balanceAfter)) descending += 1;
  }
  return descending > ascending;
}

/** The balance before the account's oldest printed row, or null without one. */
function impliedOpening(rows: readonly PrintedRow[]): { date: CalendarDate; amount: Money } | null {
  let best: { date: CalendarDate; amount: Money } | null = null;
  for (const walk of batchesInDateOrder(rows)) {
    const first = walk.find((row) => row.balanceAfter !== null);
    if (!first?.balanceAfter) continue;
    if (best && !first.date.isBefore(best.date)) continue;
    best = { date: first.date, amount: first.balanceAfter.minus(signedOf(first)) };
  }
  return best;
}

/** Compares the ledger with the bank's printed balances, month by month. */
export function checkAccountHealth(input: {
  readonly currency: Currency;
  readonly printed: readonly PrintedRow[];
  readonly ledger: readonly LedgerMovement[];
}): AccountHealth {
  const zero = Money.zero(input.currency);
  const checkpoints = endOfDayCheckpoints(input.printed);
  // An adjustment is dated the month's last day but settles that month: it counts
  // at the month's last checkpoint, even when the bank's last row came earlier.
  const lastCheckpointOf = new Map<string, CalendarDate>();
  for (const checkpoint of checkpoints) lastCheckpointOf.set(monthOf(checkpoint.date), checkpoint.date);
  const movements = input.ledger
    .map((movement) => {
      const tag = readBalanceAdjustmentFingerprint(movement.fingerprint);
      const settles = tag ? lastCheckpointOf.get(tag.month) : undefined;
      return settles && settles.isBefore(movement.date) ? { ...movement, date: settles } : movement;
    })
    .sort((a, b) => a.date.compareTo(b.date));

  // Ledger end-of-day balance at each checkpoint, by a single forward walk.
  // A month is off when the difference it hands to the next month differs from
  // the one it received; a gap that opens and closes inside the month is not.
  const opening = impliedOpening(input.printed);
  let openingMissing: { month: string; amount: Money } | null = null;
  let running = zero;
  let cursor = 0;
  let previousDifference = zero;
  const steps = new Map<string, { difference: Money; openedOn: CalendarDate | null; carried: Money }>();
  checkpoints.forEach((checkpoint, index) => {
    while (cursor < movements.length && !movements[cursor].date.isAfter(checkpoint.date)) {
      running = running.plus(movements[cursor].signedAmount);
      cursor += 1;
    }
    const difference = running.minus(checkpoint.printed);
    let step = difference.minus(previousDifference);
    previousDifference = difference;

    // The opening balance itself is missing: say so once, and do not blame rows for it.
    if (index === 0 && opening && !same(opening.amount, zero) && same(step, opening.amount.negated())) {
      openingMissing = { month: monthOf(checkpoint.date), amount: opening.amount };
      step = zero;
    }

    const month = monthOf(checkpoint.date);
    const entry = steps.get(month) ?? { difference: zero, openedOn: null, carried: zero };
    const net = entry.difference.plus(step);
    steps.set(month, {
      difference: net,
      openedOn: same(net, zero) ? null : (entry.openedOn ?? checkpoint.date),
      carried: difference,
    });
  });

  const batchesByMonth = new Map<string, Set<string>>();
  for (const row of input.printed) {
    const set = batchesByMonth.get(monthOf(row.date)) ?? new Set<string>();
    set.add(row.batchId);
    batchesByMonth.set(monthOf(row.date), set);
  }

  const allMonths = new Set<string>([...batchesByMonth.keys(), ...movements.map((m) => monthOf(m.date))]);
  const months: MonthHealth[] = [...allMonths].sort().map((month) => {
    const step = steps.get(month);
    const batchIds = [...(batchesByMonth.get(month) ?? [])].sort();
    if (!step) {
      return { month, status: "NO_CHECKPOINT", difference: null, firstOffOn: null, carriedDifference: null, batchIds };
    }
    const off = !same(step.difference, zero);
    return {
      month,
      status: off ? "OFF" : "MATCHES",
      difference: off ? step.difference : null,
      firstOffOn: off ? step.openedOn : null,
      carriedDifference: step.carried,
      batchIds,
    };
  });

  const firstOffMonth = months.find((month) => month.status === "OFF") ?? null;
  const before = firstOffMonth ? months.filter((month) => month.month < firstOffMonth.month) : months;
  const matchesThrough = [...before].reverse().find((month) => month.status === "MATCHES")?.month ?? null;

  return {
    months,
    firstOffMonth,
    matchesThrough,
    suspects: firstOffMonth ? findSuspects(firstOffMonth.month, input.printed, movements) : [],
    checkpointCount: Count(checkpoints.length),
    openingMissing,
    adjustments: adjustmentsOf(input.ledger),
  };
}

/**
 * Rows in one month that explain a gap: ledger rows that occur more often than
 * the bank printed them (by date + amount + direction), and bank rows the ledger
 * lacks. When two imports overlap a month the bank count is the larger of the
 * two imports' counts, not their sum — the same statement read twice is still
 * one set of bank rows.
 */
export function findSuspects(
  month: string,
  printed: readonly PrintedRow[],
  ledger: readonly LedgerMovement[],
): SuspectRow[] {
  const keyOf = (date: CalendarDate, amount: Money, direction: string) =>
    `${date.toISO()}|${amount.minor.toString()}|${direction}`;

  const bankPerBatch = new Map<string, Map<string, number>>();
  const bankSample = new Map<string, PrintedRow>();
  for (const row of printed) {
    if (monthOf(row.date) !== month) continue;
    const key = keyOf(row.date, row.amount.abs(), row.direction);
    const perBatch = bankPerBatch.get(key) ?? new Map<string, number>();
    perBatch.set(row.batchId, (perBatch.get(row.batchId) ?? 0) + 1);
    bankPerBatch.set(key, perBatch);
    if (!bankSample.has(key)) bankSample.set(key, row);
  }

  const ledgerByKey = new Map<string, LedgerMovement[]>();
  for (const movement of ledger) {
    if (monthOf(movement.date) !== month) continue;
    if (readBalanceAdjustmentFingerprint(movement.fingerprint)) continue;
    const direction = movement.signedAmount.minor < 0n ? "DEBIT" : "CREDIT";
    const key = keyOf(movement.date, movement.signedAmount.abs(), direction);
    const list = ledgerByKey.get(key) ?? [];
    list.push(movement);
    ledgerByKey.set(key, list);
  }

  const suspects: SuspectRow[] = [];
  for (const key of new Set([...bankPerBatch.keys(), ...ledgerByKey.keys()])) {
    const perBatch = bankPerBatch.get(key);
    const bankCount = Math.max(0, ...(perBatch?.values() ?? []));
    const fullest = [...(perBatch?.entries() ?? [])].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
    const rows = ledgerByKey.get(key) ?? [];
    if (rows.length === bankCount) continue;
    const sample = rows[0];
    const bank = bankSample.get(key);
    const reason: SuspectReason = rows.length < bankCount ? "MISSING" : bankCount === 0 ? "EXTRA" : "DOUBLED";
    suspects.push({
      reason,
      date: sample?.date ?? bank!.date,
      amount: sample ? sample.signedAmount.abs() : bank!.amount.abs(),
      direction: sample ? (sample.signedAmount.minor < 0n ? "DEBIT" : "CREDIT") : bank!.direction,
      description: sample?.description ?? bank?.description ?? "",
      ledgerCount: Count(rows.length),
      bankCount: Count(bankCount),
      transactionIds: rows.map((row) => row.transactionId),
      fromBatchIds: [...new Set(rows.flatMap((row) => (row.importBatchId ? [row.importBatchId] : [])))].sort(),
      statementRowIds:
        reason === "MISSING" && fullest !== undefined
          ? printed
              .filter((row) => row.batchId === fullest && keyOf(row.date, row.amount.abs(), row.direction) === key)
              .sort((a, b) => a.rowIndex - b.rowIndex)
              .flatMap((row) => (row.rowId ? [row.rowId] : []))
          : [],
    });
  }
  return suspects.sort((a, b) => a.date.compareTo(b.date) || a.amount.compareTo(b.amount));
}

/** Read-only: every live ledger movement on one account, oldest first. */
export interface AccountMovementSource {
  movementsOf(userId: UserId, accountId: AccountId): Promise<readonly LedgerMovement[]>;
}

/* ═══ Mismatch resolution (amendment 2026-12-12e) ═══════════════════════ */

const ADJUSTMENT_PREFIX = "balance-adjustment:";

/**
 * The reserved fingerprint of a month's balance adjustment. The live-fingerprint
 * unique index then allows at most one per month per import.
 */
export function balanceAdjustmentFingerprint(batchId: string, month: string): string {
  return `${ADJUSTMENT_PREFIX}${batchId}:${month}`;
}

/** The batch and month a reserved fingerprint names, or null for any other fingerprint. */
export function readBalanceAdjustmentFingerprint(
  fingerprint: string | null | undefined,
): { readonly batchId: string; readonly month: string } | null {
  if (!fingerprint || !fingerprint.startsWith(ADJUSTMENT_PREFIX)) return null;
  const rest = fingerprint.slice(ADJUSTMENT_PREFIX.length);
  const cut = rest.lastIndexOf(":");
  if (cut <= 0) return null;
  const month = rest.slice(cut + 1);
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  return { batchId: rest.slice(0, cut), month };
}

/** The ledger without balance adjustments — what the adjustments are measured against. */
export function withoutAdjustments(ledger: readonly LedgerMovement[]): LedgerMovement[] {
  return ledger.filter((movement) => !readBalanceAdjustmentFingerprint(movement.fingerprint));
}

export function adjustmentsOf(ledger: readonly LedgerMovement[]): BalanceAdjustmentEntry[] {
  return ledger
    .flatMap((movement) => {
      const tag = readBalanceAdjustmentFingerprint(movement.fingerprint);
      return tag
        ? [{ transactionId: movement.transactionId, month: tag.month, batchId: tag.batchId, amount: movement.signedAmount }]
        : [];
    })
    .sort((a, b) => a.month.localeCompare(b.month) || a.transactionId.localeCompare(b.transactionId));
}

/** What an OFF month's difference is made of. */
export interface MismatchExplanation {
  readonly month: string;
  /** Ledger − bank for the month. */
  readonly difference: Money;
  /** Rows here more often than the bank printed them: "Remove extra copy". */
  readonly removable: readonly SuspectRow[];
  /** Bank rows the app lacks, with the stored statement rows to add them from. */
  readonly addable: readonly SuspectRow[];
  /** Rows the bank never printed. Not removed for the user: they may be real. */
  readonly unexplained: readonly SuspectRow[];
  /** What is left of {@link difference} once every removable and addable row is fixed. */
  readonly residual: Money;
}

const signedSuspect = (suspect: SuspectRow): Money =>
  suspect.direction === "DEBIT" ? suspect.amount.negated() : suspect.amount;

/**
 * Splits a month's difference into what the app can explain itself — extra
 * copies (removing k copies of s lowers the ledger by k·s) and missing bank rows
 * (adding k copies raises it by k·s) — and the residual nothing explains.
 */
export function explainMismatch(month: MonthHealth, suspects: readonly SuspectRow[]): MismatchExplanation | null {
  if (month.status !== "OFF" || !month.difference) return null;
  const removable = suspects.filter((s) => s.reason === "DOUBLED");
  const addable = suspects.filter((s) => s.reason === "MISSING" && s.statementRowIds.length > 0);
  const unexplained = suspects.filter((s) => s.reason === "EXTRA");
  let explained = Money.zero(month.difference.currency);
  for (const suspect of removable) {
    explained = explained.plus(signedSuspect(suspect).times(BigInt(suspect.ledgerCount - suspect.bankCount)));
  }
  for (const suspect of addable) {
    const fixable = Math.min(suspect.bankCount - suspect.ledgerCount, suspect.statementRowIds.length);
    explained = explained.minus(signedSuspect(suspect).times(BigInt(fixable)));
  }
  return {
    month: month.month,
    difference: month.difference,
    removable,
    addable,
    unexplained,
    residual: month.difference.minus(explained),
  };
}

/**
 * The adjustment a month needs: bank change − app change over the month, read
 * from health computed **without** adjustments. Zero for a month that matches or
 * has no printed balance — an adjustment then has nothing to stand for.
 */
export function adjustmentFor(rawMonth: MonthHealth | undefined, currency: Currency): Money {
  if (!rawMonth || rawMonth.status !== "OFF" || !rawMonth.difference) return Money.zero(currency);
  return rawMonth.difference.negated();
}

/** One stored adjustment and the amount it should now be. `to` zero means remove it. */
export interface AdjustmentChange {
  readonly transactionId: string;
  readonly month: string;
  readonly batchId: string;
  readonly from: Money;
  readonly to: Money;
}

/**
 * Self-healing: every stored adjustment recomputed against `raw` — health of the
 * current ledger *without* adjustments ({@link withoutAdjustments}).
 * Only changed ones are returned, so running it twice changes nothing the second
 * time. Two adjustments on one month (two imports) collapse into the first.
 */
export function planAdjustments(
  raw: AccountHealth,
  stored: readonly BalanceAdjustmentEntry[],
  currency: Currency,
): AdjustmentChange[] {
  const byMonth = new Map(raw.months.map((month) => [month.month, month]));
  const changes: AdjustmentChange[] = [];
  const seen = new Set<string>();
  for (const entry of stored) {
    const target = seen.has(entry.month) ? Money.zero(currency) : adjustmentFor(byMonth.get(entry.month), currency);
    seen.add(entry.month);
    if (target.compareTo(entry.amount) === 0) continue;
    changes.push({ transactionId: entry.transactionId, month: entry.month, batchId: entry.batchId, from: entry.amount, to: target });
  }
  return changes;
}

/** The last calendar day of a `YYYY-MM` month. */
export function lastDayOfMonth(month: string): CalendarDate {
  return CalendarDate.parse(`${month}-01`).plusMonths(1).plusDays(-1);
}
