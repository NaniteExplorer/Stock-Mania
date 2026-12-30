import type { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import { formatMoney, formatPercent } from "@/ui/format";

export type FigureTone = "gain" | "loss" | "neutral";

/** One cell of the comparison: a figure with its rank score, or why it is missing. */
export type ComparisonFigure =
  | { readonly available: true; readonly display: string; readonly score: bigint | null; readonly tone: FigureTone }
  | { readonly available: false; readonly reason: string };

/** Builds cells from value objects so every row formats money and percentages one way. */
export class ComparisonFigureFactory {
  unavailable(reason: string): ComparisonFigure {
    return { available: false, reason };
  }

  text(display: string): ComparisonFigure {
    return { available: true, display, score: null, tone: "neutral" };
  }

  money(amount: Money, signed = false): ComparisonFigure {
    const tone: FigureTone = !signed || amount.isZero ? "neutral" : amount.isNegative ? "loss" : "gain";
    const body = formatMoney(amount.abs(), 0);
    const display = signed ? `${amount.isNegative ? "−" : amount.isZero ? "" : "+"}${body}` : formatMoney(amount, 0);
    return { available: true, display, score: amount.minor, tone };
  }

  percent(value: Percentage, signed = false): ComparisonFigure {
    const tone: FigureTone = !signed || value.isZero ? "neutral" : value.isNegative ? "loss" : "gain";
    const text = formatPercent(value, 1);
    const display = signed && !value.isNegative && !value.isZero ? `+${text}` : text.replace("-", "−");
    return { available: true, display, score: value.scaled, tone };
  }

  /** A unitless ratio (Sharpe), ranked at 1e-6 resolution. */
  ratio(value: number, decimals = 2): ComparisonFigure {
    return { available: true, display: value.toFixed(decimals).replace("-", "−"), score: BigInt(Math.round(value * 1e6)), tone: "neutral" };
  }
}
