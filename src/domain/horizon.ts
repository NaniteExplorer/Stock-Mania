/**
 * Horizon — when the owner means to use a piece of money — and the two worth
 * figures built on it.
 *
 * Decided by the owner on 2026-12-13 (`_architecture/requirements/investments-redesign.md`,
 * superseding the 2026-11-03 "one net worth" decision):
 *
 *   Net worth   = Short + Mid − liabilities that fall due on that horizon
 *   Total worth = Net worth + Long − long liabilities
 *
 * Every money item — bank account, cash, FD, RD, fund, stock, gold, NPS, PPF, EPF —
 * carries a horizon the owner chooses. `defaultHorizon` only proposes one; the
 * owner's choice always wins and is never recomputed behind their back.
 *
 * A liability takes a horizon too: a credit card or a bike loan is SHORT/MID and
 * reduces Net worth; a home loan the owner marks LONG reduces only Total worth.
 * Unset liabilities count against Net worth — the cautious reading.
 */

import { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";

export type Horizon = "SHORT" | "MID" | "LONG";

export const HORIZONS: readonly Horizon[] = Object.freeze(["SHORT", "MID", "LONG"]);

export function isHorizon(value: unknown): value is Horizon {
  return value === "SHORT" || value === "MID" || value === "LONG";
}

/** The kinds of money item a default can be proposed for. */
export type HorizonSubject =
  | { readonly kind: "BANK" | "CASH" | "WALLET" }
  | { readonly kind: "FD" | "RD"; readonly maturesOn: CalendarDate | null; readonly asOf: CalendarDate }
  /** Any market holding (stock, fund, ETF, metal, bond): kind-level detail belongs to `instruments.ts`. */
  | { readonly kind: "MARKET" }
  | { readonly kind: "NPS" | "PPF" | "EPF" }
  | { readonly kind: "LIABILITY"; readonly longTerm: boolean };

/**
 * The horizon proposed for a new item. A proposal only: the owner can change it,
 * and a stored choice is never replaced by this.
 *
 * Deposits split on remaining tenure: under a year left is SHORT, otherwise MID.
 * A deposit with no maturity date is MID.
 */
export function defaultHorizon(subject: HorizonSubject): Horizon {
  switch (subject.kind) {
    case "BANK":
    case "CASH":
    case "WALLET":
      return "SHORT";
    case "FD":
    case "RD": {
      if (subject.maturesOn === null) return "MID";
      const oneYearOn = subject.asOf.plusYears(1);
      return subject.maturesOn.isBefore(oneYearOn) ? "SHORT" : "MID";
    }
    case "MARKET":
      return "MID";
    case "NPS":
    case "PPF":
    case "EPF":
      return "LONG";
    case "LIABILITY":
      return subject.longTerm ? "LONG" : "SHORT";
  }
}

/** One item in the worth rollup. `value` is a positive amount for both sides. */
export interface WorthItem {
  readonly side: "ASSET" | "LIABILITY";
  /** Null = not yet chosen. An unset asset is excluded and reported; an unset liability counts against Net. */
  readonly horizon: Horizon | null;
  readonly value: Money;
}

export interface WorthBreakdown {
  readonly short: Money;
  readonly mid: Money;
  readonly long: Money;
  /** Liabilities set against Net worth (SHORT, MID or unset). */
  readonly nearLiabilities: Money;
  /** Liabilities the owner marked LONG — set against Total worth only. */
  readonly longLiabilities: Money;
  readonly net: Money;
  readonly total: Money;
  /** Assets with no horizon chosen — left out rather than guessed. */
  readonly unclassified: Money;
  readonly unclassifiedCount: number;
}

export function worth(items: readonly WorthItem[], currency?: Money["currency"]): WorthBreakdown {
  const zero = Money.zero(currency ?? items[0]?.value.currency);
  let short = zero, mid = zero, long = zero;
  let nearLiabilities = zero, longLiabilities = zero, unclassified = zero;
  let unclassifiedCount = 0;

  for (const item of items) {
    if (item.value.isNegative) {
      throw new RangeError("WorthItem.value must not be negative; use side: LIABILITY for debt.");
    }
    if (item.side === "LIABILITY") {
      if (item.horizon === "LONG") longLiabilities = longLiabilities.plus(item.value);
      else nearLiabilities = nearLiabilities.plus(item.value);
      continue;
    }
    switch (item.horizon) {
      case "SHORT": short = short.plus(item.value); break;
      case "MID": mid = mid.plus(item.value); break;
      case "LONG": long = long.plus(item.value); break;
      case null:
        unclassified = unclassified.plus(item.value);
        unclassifiedCount += 1;
        break;
    }
  }

  const net = short.plus(mid).minus(nearLiabilities);
  const total = net.plus(long).minus(longLiabilities);
  return Object.freeze({
    short, mid, long, nearLiabilities, longLiabilities, net, total, unclassified, unclassifiedCount,
  });
}

/**
 * Book ↔ Total reconciliation (worth-basis-consistency.md, owner 2026-12-24).
 *
 * Two named figures exist and only these two are ever compared:
 *
 *   **Total worth** — horizon-classified, holdings at market (`worth().total`).
 *   **Book net worth** — ledger assets − liabilities, holdings at cost.
 *
 * Net worth leaves LONG out by definition, so it is never set against book.
 * The parts sum exactly: `total = book + valuation − unclassified + residual`.
 * `residual` is whatever the named parts do not explain (rows the worth view
 * skips); it is stated, never hidden in another part.
 */
export interface WorthReconciliation {
  readonly total: Money;
  readonly book: Money;
  /** Holdings at market − the same holdings at book (unrealised gain or loss). */
  readonly valuation: Money;
  /** Assets with no horizon chosen: in book, left out of Total. */
  readonly unclassified: Money;
  readonly unclassifiedCount: number;
  /** Holdings with no price, counted at cost (inside Total; no valuation gap). Informational. */
  readonly atCost: Money;
  readonly atCostCount: number;
  /** Physical assets carried at book value (no market valuation is applied). Informational. */
  readonly atBook: Money;
  readonly atBookCount: number;
  /** total − (book + valuation − unclassified). Zero when every difference is named. */
  readonly residual: Money;
}

export interface ReconcileInput {
  readonly book: Money;
  readonly holdingsAtBook: Money;
  readonly holdingsAtMarket: Money;
  readonly atCost?: Money;
  readonly atCostCount?: number;
  readonly atBook?: Money;
  readonly atBookCount?: number;
}

export function reconcile(breakdown: WorthBreakdown, input: ReconcileInput): WorthReconciliation {
  const valuation = input.holdingsAtMarket.minus(input.holdingsAtBook);
  const residual = breakdown.total.minus(input.book.plus(valuation).minus(breakdown.unclassified));
  const zero = Money.zero(breakdown.total.currency);
  return Object.freeze({
    total: breakdown.total,
    book: input.book,
    valuation,
    unclassified: breakdown.unclassified,
    unclassifiedCount: breakdown.unclassifiedCount,
    atCost: input.atCost ?? zero,
    atCostCount: input.atCostCount ?? 0,
    atBook: input.atBook ?? zero,
    atBookCount: input.atBookCount ?? 0,
    residual,
  });
}

/* ═══ Reallocation impact ════════════════════════════════════════════════════ */

/** What the owner picks in the reallocation dialog: a horizon, or back to the proposed default. */
export type HorizonChoice = Horizon | "DEFAULT";

export interface NetWorthLine {
  readonly value: Money;
  readonly side: "ASSET" | "LIABILITY";
  /** Null = unclassified asset (excluded) or unset liability (counts against Net). */
  readonly from: Horizon | null;
  readonly to: Horizon | null;
}

export interface ReallocationImpact {
  readonly net: { readonly before: Money; readonly after: Money };
  readonly total: { readonly before: Money; readonly after: Money };
}

/**
 * Net and Total before and after reallocating one line. Pure Money arithmetic: the
 * line's old share is taken out and its new share put in, so Short ↔ Mid leaves
 * both figures unchanged and a loan moved to LONG changes Net, not Total.
 * Stateless; inject one instance where a preview is needed.
 */
export class HorizonReallocationCalculator {
  preview(breakdown: WorthBreakdown, line: NetWorthLine): ReallocationImpact {
    if (line.value.isNegative) throw new RangeError("NetWorthLine.value must not be negative; use side: LIABILITY for debt.");
    const out = this.share(line.side, line.from, line.value);
    const into = this.share(line.side, line.to, line.value);
    return Object.freeze({
      net: { before: breakdown.net, after: breakdown.net.minus(out.net).plus(into.net) },
      total: { before: breakdown.total, after: breakdown.total.minus(out.total).plus(into.total) },
    });
  }

  /** One item's signed share of Net and Total — the same rule `worth()` applies. */
  private share(side: NetWorthLine["side"], horizon: Horizon | null, value: Money): { net: Money; total: Money } {
    const zero = Money.zero(value.currency);
    if (side === "LIABILITY") {
      const owed = value.negated();
      return horizon === "LONG" ? { net: zero, total: owed } : { net: owed, total: owed };
    }
    switch (horizon) {
      case "SHORT": case "MID": return { net: value, total: value };
      case "LONG": return { net: zero, total: value };
      case null: return { net: zero, total: zero };
    }
  }
}
