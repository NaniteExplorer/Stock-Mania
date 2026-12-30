import type { CalendarDate } from "@/core/time";
import type { Bar } from "@/domain/analysis";
import {
  TRADING_DAYS,
  dailyReturns,
  maxDrawdown,
  sharpe,
  volatility,
  type RiskFreeSeries,
  type ValuationPoint,
} from "@/domain/portfolio";
import { ComparisonFigureFactory, type ComparisonFigure } from "./comparison-figure";

export interface PriceRiskProfile {
  readonly volatilityOneYear: ComparisonFigure;
  readonly maxDrawdown: ComparisonFigure;
  readonly sharpe: ComparisonFigure;
}

/**
 * Risk rows from stored daily closes only, through the existing
 * `src/domain/portfolio.ts` functions — nothing here re-derives a formula.
 *
 * The risk-free rate is injected and may be absent (D-C3): none is configured
 * in the repository and a hard-coded one silently dates, so Sharpe is then
 * UNAVAILABLE with that reason rather than computed against a guess.
 */
export class PriceHistoryRiskProfiler {
  /** Fewer daily returns than this and a volatility figure is noise. */
  static readonly MIN_RETURNS = 20;

  constructor(
    private readonly riskFree: RiskFreeSeries | null,
    private readonly figures: ComparisonFigureFactory = new ComparisonFigureFactory(),
  ) {}

  /** Every risk row unavailable for one stated reason. */
  profileUnavailable(reason: string): PriceRiskProfile {
    return {
      volatilityOneYear: this.figures.unavailable(reason),
      maxDrawdown: this.figures.unavailable(reason),
      sharpe: this.figures.unavailable(reason),
    };
  }

  profile(bars: readonly Bar[], drawdownFrom: CalendarDate | null): PriceRiskProfile {
    const points: ValuationPoint[] = bars
      .filter((bar) => !bar.supersededBy)
      .map((bar) => ({ on: bar.asOf, value: bar.close.toMoney() }));
    if (points.length < 2) return this.profileUnavailable("No stored daily price history for this holding.");

    const lastYear = points.slice(-(TRADING_DAYS + 1));
    const yearReturns = dailyReturns(lastYear);
    const enough = yearReturns.length >= PriceHistoryRiskProfiler.MIN_RETURNS;
    const thin = `Only ${yearReturns.length} daily returns stored; at least ${PriceHistoryRiskProfiler.MIN_RETURNS} are needed.`;

    const sinceHeld = drawdownFrom === null ? points : points.filter((point) => point.on.isOnOrAfter(drawdownFrom));
    const drawdown = sinceHeld.length >= 2 ? maxDrawdown(sinceHeld) : null;

    let sharpeFigure: ComparisonFigure;
    if (!enough) sharpeFigure = this.figures.unavailable(thin);
    else if (this.riskFree === null) sharpeFigure = this.figures.unavailable("No risk-free rate is configured, so Sharpe is not computed.");
    else {
      const value = sharpe(yearReturns, this.riskFree);
      sharpeFigure = value === null ? this.figures.unavailable("Prices did not move, so Sharpe is undefined.") : this.figures.ratio(value);
    }

    return {
      volatilityOneYear: enough ? this.figures.percent(volatility(yearReturns)) : this.figures.unavailable(thin),
      maxDrawdown: drawdown === null
        ? this.figures.unavailable("Fewer than two closes in the window.")
        : this.figures.percent(drawdown.maxDrawdown),
      sharpe: sharpeFigure,
    };
  }
}
