import type { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import type { Result } from "@/core/kernel";
import type { Days, Months } from "@/core/units";
import type { Xirr } from "@/domain/portfolio";
import type { InvestmentReturnError, InvestmentReturnStatement } from "@/domain/investment-returns";
import { ComparisonFigureFactory, type ComparisonFigure } from "./comparison-figure";
import {
  HigherIsBetterWinnerRule,
  LowerIsBetterWinnerRule,
  NoWinnerRule,
  type ComparisonWinnerRule,
} from "./comparison-winner-rule";
import type { PriceRiskProfile } from "./price-history-risk-profiler";
import { OpenLotHoldingPeriodCalculator, type HoldingPeriod } from "./open-lot-holding-period-calculator";

/** What the workspace knows about one slot; every gap carries its reason. */
export interface ComparisonSlotFacts {
  readonly instrumentId: string;
  readonly statement: Result<InvestmentReturnStatement, InvestmentReturnError> | null;
  /** Why there is no statement (not in the returns model). */
  readonly statementGap: string;
  readonly activeXirr: Xirr | null;
  /** Lifetime XIRR, or the reason it is not published for this slot. */
  readonly lifetimeXirr: Xirr | string;
  /** Portfolio total return, the denominator of "share of total returns". */
  readonly portfolioTotalReturn: Money | null;
  readonly risk: PriceRiskProfile;
  readonly tax: {
    readonly longTermDays: Days | null;
    readonly slabTaxedAlways: boolean;
    readonly lockInMonths: Months | null;
  } | null;
  /** Open-lot holding period, or why it is missing. */
  readonly holdingPeriod: HoldingPeriod;
}

export interface ComparisonRow {
  readonly label: string;
  readonly caption: string;
  readonly cells: readonly ComparisonFigure[];
  /** Index of the winning slot, or null when the row has no winner. */
  readonly winner: number | null;
}

export interface ComparisonSection {
  readonly title: string;
  readonly rows: readonly ComparisonRow[];
}

interface RowDefinition {
  readonly label: string;
  readonly rule: ComparisonWinnerRule;
  figureOf(slot: ComparisonSlotFacts): ComparisonFigure;
}

/**
 * Turns slot facts into the comparison table. Each row is a definition with its
 * own winner rule (higher/lower/none); the builder only asks the rule to pick.
 * There is deliberately no worth row beyond "current value" of held units (P16):
 * sold units and dividends appear only in the return rows.
 */
export class InstrumentComparisonTableBuilder {
  private readonly sections: readonly { title: string; rows: readonly RowDefinition[] }[];

  constructor(
    private readonly figures: ComparisonFigureFactory = new ComparisonFigureFactory(),
    private readonly holdingPeriods: OpenLotHoldingPeriodCalculator = new OpenLotHoldingPeriodCalculator(),
  ) {
    const periods = this.holdingPeriods;
    const higher = new HigherIsBetterWinnerRule();
    const f = this.figures;
    const statementRow = (
      label: string,
      rule: ComparisonWinnerRule,
      read: (statement: InvestmentReturnStatement) => ComparisonFigure,
    ): RowDefinition => ({
      label,
      rule,
      figureOf: (slot) => {
        if (slot.statement === null) return f.unavailable(slot.statementGap);
        return slot.statement.ok ? read(slot.statement.value) : f.unavailable(slot.statement.error.message);
      },
    });
    const xirrFigure = (xirr: Xirr | string | null, gap: string): ComparisonFigure =>
      xirr === null ? f.unavailable(gap)
        : typeof xirr === "string" ? f.unavailable(xirr)
        : xirr.ok ? f.percent(xirr.rate.percent, true) : f.unavailable(xirr.because);

    this.sections = [
      {
        title: "Your money",
        rows: [
          statementRow("Invested · open", new NoWinnerRule("Cost of units held"), (s) => f.money(s.openCost)),
          statementRow("Current value", new NoWinnerRule("Units held only"), (s) => f.money(s.heldMarketValue)),
          statementRow("Unrealised", higher, (s) => f.money(s.unrealisedGain, true)),
          statementRow("Realised · net of all charges", higher, (s) => f.money(s.realisedGain, true)),
          statementRow("Income", higher, (s) => f.money(s.income, true)),
          statementRow("Total returns", new HigherIsBetterWinnerRule("Incl. realised + income"), (s) => f.money(s.totalReturn, true)),
          statementRow("Total return rate", new HigherIsBetterWinnerRule("On lifetime cost-in"), (s) =>
            s.totalReturnRate === null ? f.unavailable("Nothing was ever bought.") : f.percent(s.totalReturnRate, true)),
          {
            label: "XIRR · active (open lots only)",
            rule: new HigherIsBetterWinnerRule("Open lots only, money-weighted; excludes sold units and income"),
            figureOf: (slot) => xirrFigure(slot.activeXirr, slot.statementGap),
          },
          {
            label: "XIRR · lifetime (incl. income)",
            rule: new HigherIsBetterWinnerRule("Every buy, sell and linked income"),
            figureOf: (slot) => xirrFigure(slot.lifetimeXirr, slot.statementGap),
          },
          {
            label: "Share of total returns",
            rule: higher,
            figureOf: (slot) => {
              if (slot.statement === null) return f.unavailable(slot.statementGap);
              if (!slot.statement.ok) return f.unavailable(slot.statement.error.message);
              const whole = slot.portfolioTotalReturn;
              if (whole === null) return f.unavailable("The portfolio total return is unavailable.");
              if (!whole.isPositive) return f.unavailable("Portfolio total return is not positive, so a share is meaningless.");
              return f.percent(Percentage.ratio(slot.statement.value.totalReturn, whole));
            },
          },
        ],
      },
      {
        title: "Risk",
        rows: [
          { label: "Volatility · 1Y", rule: new LowerIsBetterWinnerRule(), figureOf: (slot) => slot.risk.volatilityOneYear },
          { label: "Max drawdown", rule: new HigherIsBetterWinnerRule("Since held"), figureOf: (slot) => slot.risk.maxDrawdown },
          { label: "Sharpe", rule: higher, figureOf: (slot) => slot.risk.sharpe },
          {
            label: "Correlation to your portfolio",
            rule: new NoWinnerRule("Lower = better diversifier"),
            figureOf: () => f.unavailable("Needs daily portfolio valuation history, which is not stored yet."),
          },
        ],
      },
      {
        title: "Cost & tax",
        rows: [
          {
            label: "Yearly cost",
            rule: new NoWinnerRule(),
            figureOf: () => f.unavailable("No expense-ratio or holding-charge source is connected."),
          },
          {
            label: "Long-term after",
            rule: new NoWinnerRule("Current tax regime"),
            figureOf: (slot) => {
              if (slot.tax === null) return f.unavailable("Tax profile unknown for this holding.");
              if (slot.tax.slabTaxedAlways || slot.tax.longTermDays === null) return f.text("Never · slab rate");
              return f.text(`${Math.round((slot.tax.longTermDays * 12) / 365)} months`);
            },
          },
          {
            label: "Lock-in",
            rule: new NoWinnerRule(),
            figureOf: (slot) =>
              slot.tax === null ? f.unavailable("Tax profile unknown for this holding.")
                : f.text(slot.tax.lockInMonths === null ? "None" : `${slot.tax.lockInMonths} months`),
          },
          {
            label: "Holding period",
            rule: new NoWinnerRule("Units held, weighted by quantity"),
            figureOf: (slot) =>
              slot.holdingPeriod.available
                ? f.text(`${periods.label(slot.holdingPeriod.weightedDays)} · since ${slot.holdingPeriod.firstBuy.toISO()}`)
                : f.unavailable(slot.holdingPeriod.reason),
          },
          {
            label: "Kosh rating",
            rule: new NoWinnerRule(),
            figureOf: () => f.unavailable("The holding score ships with Analytics."),
          },
        ],
      },
    ];
  }

  build(slots: readonly ComparisonSlotFacts[]): readonly ComparisonSection[] {
    return this.sections.map((section) => ({
      title: section.title,
      rows: section.rows.map((definition) => {
        const cells = slots.map((slot) => definition.figureOf(slot));
        const winner = definition.rule.pick(cells.map((cell) => (cell.available ? cell.score : null)));
        return { label: definition.label, caption: definition.rule.caption, cells, winner };
      }),
    }));
  }
}
