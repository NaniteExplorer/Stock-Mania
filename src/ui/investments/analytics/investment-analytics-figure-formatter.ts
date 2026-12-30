/**
 * Display text for `/investments/analysis`. Money goes through the shared exact formatters
 * (`@/core/format`); ratios computed as floats are rounded here and nowhere else.
 */
import { compact, signed } from "@/core/format";
import type { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";

const MINUS = "−";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export class InvestmentAnalyticsFigureFormatter {
  /** Fraction → "15.4%". */
  rate(fraction: number, decimals = 1): string {
    return this.percent(fraction * 100, decimals);
  }

  percent(value: number, decimals = 1): string {
    const text = Math.abs(value).toFixed(decimals);
    return `${value < 0 && Number(text) !== 0 ? MINUS : ""}${text}%`;
  }

  signedPoints(value: number, decimals = 1): string {
    const text = Math.abs(value).toFixed(decimals);
    if (Number(text) === 0) return text;
    return `${value < 0 ? MINUS : "+"}${text}`;
  }

  signedMoney(value: Money): string {
    return signed(value, { compact: true });
  }

  money(value: Money): string {
    return compact(value);
  }

  correlation(value: number): string {
    return value === 1 ? "1" : value.toFixed(2).replace("-", MINUS);
  }

  date(on: CalendarDate): string {
    const [y, m, d] = on.toISO().split("-");
    return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
  }

  monogram(label: string): string {
    return label.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "··";
  }
}
