import type { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { percentage, rupee, signed, type Figure } from "@/core/format";
import type {
  HistoryLedgerMonth,
  HistoryStatementLedger,
  MovementDirection,
  SignedMovement,
} from "./history-statement-builder";

/** A current-period figure's counterpart in the previous period. */
export interface HistoryComparedFigure {
  /** The previous period's value; null when it has none (e.g. no income). */
  readonly previous: Figure | null;
  /** Current minus previous, with arrow and sign; null when either side is missing. */
  readonly delta: SignedMovement | null;
}

export interface HistoryComparedMonth {
  readonly previousMonthKey: string;
  /** Saved in the same month one period earlier; null when it had no flows. */
  readonly previousSaved: Figure | null;
  /** This month's saved minus then; null when either side has no flows. */
  readonly delta: SignedMovement | null;
}

export interface HistoryComparisonView {
  readonly totals: {
    readonly income: HistoryComparedFigure;
    /** Tone inverted: spending more is the unfavourable direction. */
    readonly expense: HistoryComparedFigure;
    readonly saved: HistoryComparedFigure;
    /** Delta in percentage points ("▲ +2.4 pp"). */
    readonly savingsRate: HistoryComparedFigure;
  };
  /** Keyed by the current period's month key. */
  readonly months: ReadonlyMap<string, HistoryComparedMonth>;
}

const ARROW: Record<"up" | "down" | "flat", string> = { up: "▲", down: "▼", flat: "■" };
const MINUS = "\u2212";
const MONTH_KEY = /^(\d{4})-(\d{2})$/;

/**
 * Current period against the same-length window just before it. Pure: every
 * figure comes from `Money`/`Percentage` arithmetic in bigint, never floats.
 */
export class HistoryPeriodComparison {
  /**
   * @param shiftMonths the period length; month `m` of the current window pairs
   * with month `m - shiftMonths` of the previous one.
   */
  compare(current: HistoryStatementLedger, previous: HistoryStatementLedger, shiftMonths: number): HistoryComparisonView {
    const previousByMonth = new Map(previous.months.map((month) => [month.monthKey, month]));
    const months = new Map<string, HistoryComparedMonth>();
    for (const month of current.months) {
      const counterpart = previousByMonth.get(this.shift(month.monthKey, -shiftMonths)) ?? null;
      if (!counterpart) continue;
      months.set(month.monthKey, {
        previousMonthKey: counterpart.monthKey,
        previousSaved: counterpart.saved ? rupee(counterpart.saved, 0) : null,
        delta: month.saved && counterpart.saved ? this.moneyDelta(month.saved, counterpart.saved, false) : null,
      });
    }

    return {
      totals: {
        income: this.comparedMoney(current.totals.income, previous, previous.totals.income, false),
        expense: this.comparedMoney(current.totals.expense, previous, previous.totals.expense, true),
        saved: this.comparedMoney(current.totals.saved, previous, previous.totals.saved, false),
        savingsRate: {
          previous: previous.totals.savingsRate ? percentage(previous.totals.savingsRate, 1) : null,
          delta:
            current.totals.savingsRate && previous.totals.savingsRate
              ? this.pointsDelta(current.totals.savingsRate, previous.totals.savingsRate)
              : null,
        },
      },
      months,
    };
  }

  private comparedMoney(
    now: Money,
    previous: HistoryStatementLedger,
    then: Money,
    spendingIsWorse: boolean,
  ): HistoryComparedFigure {
    const hasFlows = previous.months.some((month: HistoryLedgerMonth) => month.income !== null || month.expense !== null);
    if (!hasFlows) return { previous: null, delta: null };
    return { previous: rupee(then, 0), delta: this.moneyDelta(now, then, spendingIsWorse) };
  }

  private moneyDelta(now: Money, then: Money, spendingIsWorse: boolean): SignedMovement {
    return this.movement(now.minus(then), spendingIsWorse);
  }

  private movement(amount: Money, spendingIsWorse: boolean): SignedMovement {
    const way = amount.isPositive ? "up" : amount.isNegative ? "down" : "flat";
    return { direction: this.tone(way, spendingIsWorse), text: `${ARROW[way]} ${signed(amount, { fractionDigits: 0 })}` };
  }

  /** Percentage-point difference, rounded to one decimal for display. */
  private pointsDelta(now: Percentage, then: Percentage): SignedMovement {
    const difference = Percentage.fromScaled(now.scaled - then.scaled);
    const magnitude = String(percentage(Percentage.fromScaled(difference.scaled < 0n ? -difference.scaled : difference.scaled), 1)).replace("%", "");
    const shownZero = /^0(\.0)?$/.test(magnitude);
    const way = shownZero ? "flat" : difference.scaled > 0n ? "up" : "down";
    const sign = way === "up" ? "+" : way === "down" ? MINUS : "";
    return { direction: this.tone(way, false), text: `${ARROW[way]} ${sign}${magnitude} pp` };
  }

  private tone(way: "up" | "down" | "flat", inverted: boolean): MovementDirection {
    if (way === "flat") return "flat";
    return (way === "up") !== inverted ? "gain" : "loss";
  }

  private shift(monthKey: string, months: number): string {
    const match = MONTH_KEY.exec(monthKey);
    if (!match) return monthKey;
    const index = Number(match[1]) * 12 + (Number(match[2]) - 1) + months;
    const year = Math.floor(index / 12);
    return `${year}-${String((index % 12) + 1).padStart(2, "0")}`;
  }
}
