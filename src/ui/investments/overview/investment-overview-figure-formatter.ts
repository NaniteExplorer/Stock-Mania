/**
 * Turns money, percentages and XIRRs into display figures for the Overview.
 * An unavailable figure is a value with a reason (D4), never a formatted zero.
 */
import type { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import { compact, percentage, rupee, signed } from "@/core/format";
import type { Xirr } from "@/domain/portfolio";

export type OverviewTone = "gain" | "loss" | "neutral" | "accent";

export interface OverviewFigure {
  readonly text: string;
  readonly tone: OverviewTone;
  /** The reason a figure is blank; null when it has a value. */
  readonly unavailable: string | null;
  /** Full en-IN value for a compact figure (title + screen readers); null when the text is already exact. */
  readonly exact: string | null;
}

export const UNAVAILABLE_TEXT = "Unavailable";

export class InvestmentOverviewFigureFormatter {
  unavailable(reason: string): OverviewFigure {
    return Object.freeze({ text: UNAVAILABLE_TEXT, tone: "neutral", unavailable: reason, exact: null });
  }

  /** Whole rupees (display truncates paise): strip, domain cards. The hero splits paise itself. */
  amount(value: Money): OverviewFigure {
    return this.figure(rupee(value, 0), "neutral");
  }

  /** Compact (K / L / Cr) unsigned: table "Current". */
  compactAmount(value: Money): OverviewFigure {
    return this.figure(compact(value), "neutral", rupee(value));
  }

  /** Signed and toned: gains, returns. Zero is neutral and unsigned. */
  gain(value: Money, options: { compact?: boolean; accent?: boolean } = {}): OverviewFigure {
    const tone: OverviewTone = value.isZero ? "neutral" : value.isNegative ? "loss" : options.accent ? "accent" : "gain";
    return this.figure(
      signed(value, { compact: options.compact ?? false, fractionDigits: options.compact ? undefined : 0 }),
      tone,
      options.compact ? signed(value) : null,
    );
  }

  rate(value: Percentage | null, whenNull: string): OverviewFigure {
    if (value === null) return this.unavailable(whenNull);
    const tone: OverviewTone = value.isZero ? "neutral" : value.isNegative ? "loss" : "gain";
    return this.figure(percentage(value, 1), tone);
  }

  /** Weight of a whole; never toned. */
  weight(value: Percentage): OverviewFigure {
    return this.figure(percentage(value, 1), "neutral");
  }

  xirr(value: Xirr): OverviewFigure {
    if (!value.ok) return this.unavailable(value.because);
    const tone: OverviewTone = value.rate.percent.isZero ? "neutral" : value.rate.percent.isNegative ? "loss" : "gain";
    return this.figure(percentage(value.rate.percent, 1), tone);
  }

  private figure(text: string, tone: OverviewTone, exact: string | null = null): OverviewFigure {
    return Object.freeze({ text, tone, unavailable: null, exact: exact === text ? null : exact });
  }
}
