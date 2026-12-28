/**
 * Earned income — what the owner actually earned, separated from money that only
 * passed through their accounts.
 *
 * Spec: _architecture/requirements/earned-income-and-wallet-reclassification.md.
 *
 * The income statement sums *every* INCOME account. That is the right ledger total
 * and the wrong headline: a Wallet sync books own-money moves, friends' split
 * repayments and family pass-through money to `Income:Uncategorized`, and the sum
 * then reads ₹18L of "income" for a year in which ₹11L was earned.
 *
 * So earned income is an **allow-list** (D1): an income account counts only when its
 * code is, or descends from, one of the earning roots. A new income account is
 * therefore "other income" until someone decides otherwise — never silently earned.
 * Refunds are contra-expense (D2): they reduce what was spent rather than add to
 * what was earned. The two uncategorised accounts are reported on their own lines,
 * because "we do not know what this is" is a to-do, not income or spending.
 *
 * Pure: no I/O, Money only.
 */
import { Currency, Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import type { AccountTypeName } from "./accounts";

/** How one income/expense account's flow is treated. */
export type EarningsTreatment =
  | "EARNED_INCOME"
  | "OTHER_INCOME"
  | "CONTRA_EXPENSE"
  | "UNCLASSIFIED_INFLOW"
  | "CORE_EXPENSE"
  | "UNCLASSIFIED_OUTFLOW"
  | "NOT_A_FLOW";

/** One account's flow over a period, as the read model reports it (positive = normal side). */
export interface CategoryFlow {
  readonly code: string;
  readonly name?: string;
  readonly type: AccountTypeName;
  readonly amount: Money;
}

export interface EarnedIncomeSummary {
  /** Allow-listed income: salary, bonus, business, investing. */
  readonly earnedIncome: Money;
  /** Classified income outside the allow-list (rent, gifts received, …). */
  readonly otherIncome: Money;
  /** Refunds and cashback, netted against expenses. */
  readonly refunds: Money;
  /** Every categorised expense before refunds (excludes `Expenses:Uncategorized`). */
  readonly grossExpenses: Money;
  /** `grossExpenses − refunds`: what was really spent. */
  readonly coreExpenses: Money;
  /** `Income:Uncategorized` — money in of unknown purpose. */
  readonly unclassifiedInflows: Money;
  /** `Expenses:Uncategorized` — money out of unknown purpose. */
  readonly unclassifiedOutflows: Money;
  /** `earnedIncome − coreExpenses`. */
  readonly netSavings: Money;
  /** `netSavings / earnedIncome`; null when nothing was earned. */
  readonly savingsRate: Percentage | null;
  /** The earned lines, largest first, for a breakdown. */
  readonly earnedByAccount: readonly { readonly code: string; readonly name: string; readonly amount: Money }[];
}

export interface EarnedIncomePolicyRules {
  readonly earnedRoots: readonly string[];
  readonly contraExpenseRoots: readonly string[];
  readonly unclassifiedIncomeCode: string;
  readonly unclassifiedExpenseCode: string;
}

export const DEFAULT_EARNED_INCOME_RULES: EarnedIncomePolicyRules = {
  earnedRoots: ["Income:Salary", "Income:Bonus", "Income:Business", "Income:Investing"],
  contraExpenseRoots: ["Income:Refunds"],
  unclassifiedIncomeCode: "Income:Uncategorized",
  unclassifiedExpenseCode: "Expenses:Uncategorized",
};

const within = (code: string, root: string): boolean => code === root || code.startsWith(`${root}:`);

export class EarnedIncomePolicy {
  constructor(private readonly rules: EarnedIncomePolicyRules = DEFAULT_EARNED_INCOME_RULES) {}

  /** The treatment of one account, by code and type. */
  treatmentOf(code: string, type: AccountTypeName): EarningsTreatment {
    if (type === "INCOME") {
      if (within(code, this.rules.unclassifiedIncomeCode)) return "UNCLASSIFIED_INFLOW";
      if (this.rules.contraExpenseRoots.some((root) => within(code, root))) return "CONTRA_EXPENSE";
      if (this.rules.earnedRoots.some((root) => within(code, root))) return "EARNED_INCOME";
      return "OTHER_INCOME";
    }
    if (type === "EXPENSE") {
      return within(code, this.rules.unclassifiedExpenseCode) ? "UNCLASSIFIED_OUTFLOW" : "CORE_EXPENSE";
    }
    return "NOT_A_FLOW";
  }

  /**
   * Summarises per-account flows (unrolled — one row per posting account, as
   * `BalanceQuery.flowsByAccount(..., { rollUp: false })` returns them).
   */
  summarise(flows: readonly CategoryFlow[], currency: Currency = Currency.reporting): EarnedIncomeSummary {
    const zero = Money.zero(currency);
    const sums: Record<EarningsTreatment, Money> = {
      EARNED_INCOME: zero,
      OTHER_INCOME: zero,
      CONTRA_EXPENSE: zero,
      UNCLASSIFIED_INFLOW: zero,
      CORE_EXPENSE: zero,
      UNCLASSIFIED_OUTFLOW: zero,
      NOT_A_FLOW: zero,
    };
    const earned: { code: string; name: string; amount: Money }[] = [];
    for (const flow of flows) {
      const treatment = this.treatmentOf(flow.code, flow.type);
      sums[treatment] = sums[treatment].plus(flow.amount);
      if (treatment === "EARNED_INCOME" && !flow.amount.isZero) {
        earned.push({ code: flow.code, name: flow.name ?? flow.code, amount: flow.amount });
      }
    }
    const coreExpenses = sums.CORE_EXPENSE.minus(sums.CONTRA_EXPENSE);
    const netSavings = sums.EARNED_INCOME.minus(coreExpenses);
    return {
      earnedIncome: sums.EARNED_INCOME,
      otherIncome: sums.OTHER_INCOME,
      refunds: sums.CONTRA_EXPENSE,
      grossExpenses: sums.CORE_EXPENSE,
      coreExpenses,
      unclassifiedInflows: sums.UNCLASSIFIED_INFLOW,
      unclassifiedOutflows: sums.UNCLASSIFIED_OUTFLOW,
      netSavings,
      savingsRate: sums.EARNED_INCOME.isPositive ? Percentage.ratio(netSavings, sums.EARNED_INCOME) : null,
      earnedByAccount: earned.sort((a, b) => b.amount.compareTo(a.amount)),
    };
  }
}
