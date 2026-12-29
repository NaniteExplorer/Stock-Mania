import { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { percentage, rupee, signed, type Figure } from "@/core/format";

export type MovementDirection = "gain" | "loss" | "flat";

export interface HistoryMonthlyFlow {
  readonly month: string;
  readonly income: Money;
  readonly expense: Money;
}

export interface SignedMovement {
  readonly direction: MovementDirection;
  /** "▲ +₹1,21,400" — sign and arrow, never colour alone. */
  readonly text: string;
}

export interface HistoryMonthRow {
  readonly monthKey: string;
  readonly income: Figure | null;
  readonly expense: Figure | null;
  /** Income minus expenses; null with no flows that month. */
  readonly saved: SignedMovement | null;
  readonly savingsRate: Figure | null;
  /** 0–100, clamped, for the savings bar width. */
  readonly savingsBarPercent: number;
}

/** Money in and out for the period. History shows no worth figure (H9). */
export interface HistoryStatement {
  /** False when no month in the window has income or expenses. */
  readonly hasFlows: boolean;
  readonly totals: {
    readonly income: Figure;
    readonly expense: Figure;
    readonly saved: SignedMovement;
    readonly savingsRate: Figure | null;
  };
  /** Newest first. */
  readonly rows: readonly HistoryMonthRow[];
  /** Oldest first, minor units, for the income-vs-expenses chart. */
  readonly chart: readonly { readonly monthKey: string; readonly incomeMinor: number; readonly expenseMinor: number }[];
}

export interface HistoryTaxSummary {
  readonly gain: SignedMovement;
  readonly taxable: Figure;
  readonly tax: Figure;
}

/** One month in raw domain values: the shared source of the screen and the CSV. */
export interface HistoryLedgerMonth {
  readonly monthKey: string;
  /** Null when no income or expense was recorded that month. */
  readonly income: Money | null;
  readonly expense: Money | null;
  /** Income minus expense; null with no flows. */
  readonly saved: Money | null;
  readonly savingsRate: Percentage | null;
}

export interface HistoryStatementLedger {
  /** Oldest first, one entry per calendar month of the window. */
  readonly months: readonly HistoryLedgerMonth[];
  readonly totals: {
    readonly income: Money;
    readonly expense: Money;
    readonly saved: Money;
    readonly savingsRate: Percentage | null;
  };
}

const ARROW: Record<MovementDirection, string> = { gain: "▲", loss: "▼", flat: "■" };

/**
 * Turns monthly income/expense flows into the History view model.
 * All money arithmetic for the screen lives here (RULES §11.1: pages never compute money).
 */
export class HistoryStatementBuilder {
  /** Raw values, oldest first, with period totals. No formatting. */
  ledger(monthKeys: readonly string[], flows: readonly HistoryMonthlyFlow[]): HistoryStatementLedger {
    const flowByMonth = new Map(flows.map((flow) => [flow.month, flow]));
    const income = Money.total(flows.map((flow) => flow.income));
    const expense = Money.total(flows.map((flow) => flow.expense));
    const months = monthKeys.map((monthKey): HistoryLedgerMonth => {
      const flow = flowByMonth.get(monthKey);
      return {
        monthKey,
        income: flow ? flow.income : null,
        expense: flow ? flow.expense : null,
        saved: flow ? flow.income.minus(flow.expense) : null,
        savingsRate: flow ? this.savingsRate(flow.income, flow.expense) : null,
      };
    });
    return {
      months,
      totals: { income, expense, saved: income.minus(expense), savingsRate: this.savingsRate(income, expense) },
    };
  }

  build(ledger: HistoryStatementLedger): HistoryStatement {
    const rows = ledger.months.map((month): HistoryMonthRow => ({
      monthKey: month.monthKey,
      income: month.income ? rupee(month.income, 0) : null,
      expense: month.expense ? rupee(month.expense, 0) : null,
      saved: month.saved ? this.movement(month.saved) : null,
      savingsRate: month.savingsRate ? percentage(month.savingsRate, 1) : null,
      savingsBarPercent: month.savingsRate ? this.barPercent(month.savingsRate) : 0,
    }));
    const totals = ledger.totals;
    return {
      hasFlows: ledger.months.some((month) => month.income !== null || month.expense !== null),
      totals: {
        income: rupee(totals.income, 0),
        expense: rupee(totals.expense, 0),
        saved: this.movement(totals.saved),
        savingsRate: totals.savingsRate ? percentage(totals.savingsRate, 1) : null,
      },
      rows: [...rows].reverse(),
      chart: ledger.months.map((month) => ({
        monthKey: month.monthKey,
        incomeMinor: (month.income ?? Money.zero()).toMinorNumber(),
        expenseMinor: (month.expense ?? Money.zero()).toMinorNumber(),
      })),
    };
  }

  taxSummary(gains: readonly Money[], taxableAmounts: readonly Money[], tax: Money): HistoryTaxSummary {
    return {
      gain: this.movement(Money.total(gains)),
      taxable: rupee(Money.total(taxableAmounts), 0),
      tax: rupee(tax, 0),
    };
  }

  private savingsRate(income: Money, expense: Money): Percentage | null {
    return income.isPositive ? Percentage.ratio(income.minus(expense), income) : null;
  }

  private barPercent(rate: Percentage): number {
    const whole = Number(rate.scaled / 1_000_000n);
    return Math.max(0, Math.min(100, whole));
  }

  private movement(amount: Money): SignedMovement {
    const direction: MovementDirection = amount.isPositive ? "gain" : amount.isNegative ? "loss" : "flat";
    return { direction, text: `${ARROW[direction]} ${signed(amount, { fractionDigits: 0 })}` };
  }
}
