import type { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import type { CalendarDate } from "@/core/time";
import type { ExactRatio } from "@/domain/currency-return-split";
import type { Xirr } from "@/domain/portfolio";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Display strings for the gains screens. Exact decimal in, grouped text out — no float math on money. */
export class GainsFigureFormatter {
  money(value: Money, decimals = 0): string {
    const negative = value.isNegative;
    const [whole, fraction = ""] = value.abs().toDecimalString().split(".");
    const grouped = value.currency.code === "INR" ? this.groupIndian(whole!) : this.groupWestern(whole!);
    const frac = decimals > 0 ? `.${fraction.padEnd(decimals, "0").slice(0, decimals)}` : "";
    return `${negative ? "−" : ""}${value.currency.symbol}${grouped}${frac}`;
  }

  signed(value: Money, decimals = 0): string {
    return value.isPositive ? `+${this.money(value, decimals)}` : this.money(value, decimals);
  }

  /** ₹52.2 K / ₹5.25 L for tight spaces. */
  compact(value: Money): string {
    const n = value.toApproximateNumber();
    const sign = n < 0 ? "−" : "";
    const a = Math.abs(n);
    if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(2)} Cr`;
    if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(2)} L`;
    if (a >= 1e3) return `${sign}₹${(a / 1e3).toFixed(1)} K`;
    return `${sign}₹${a.toFixed(0)}`;
  }

  ratio(value: ExactRatio, decimals = 2): string {
    const p = value.toPercentage();
    return this.percent(p, decimals, true);
  }

  percent(value: Percentage, decimals = 2, withSign = false): string {
    const text = value.toFixed(decimals);
    const negative = text.startsWith("-");
    const body = negative ? text.slice(1) : text;
    return `${negative ? "−" : withSign && !value.isZero ? "+" : ""}${body}%`;
  }

  xirr(value: Xirr | null): string {
    if (!value || !value.ok) return "—";
    return this.percent(value.rate.percent, 1);
  }

  day(date: CalendarDate): string {
    return `${String(date.day).padStart(2, "0")} ${MONTHS[date.month - 1]}`;
  }

  fullDay(date: CalendarDate): string {
    return `${date.day} ${MONTHS[date.month - 1]} ${date.year}`;
  }

  month(monthKey: string): string {
    const [y, m] = monthKey.split("-");
    return `${MONTHS_LONG[Number(m) - 1]} ${y}`;
  }

  /** "2026-27" → "FY 26–27". */
  fy(label: string): string {
    const m = /^(\d{4})-(\d{2})$/.exec(label);
    return m ? `FY ${m[1]!.slice(2)}–${m[2]}` : label;
  }

  tone(value: Money): "up" | "down" | "muted" {
    return value.isPositive ? "up" : value.isNegative ? "down" : "muted";
  }

  private groupIndian(whole: string): string {
    if (whole.length <= 3) return whole;
    const last = whole.slice(-3);
    const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    return `${rest},${last}`;
  }

  private groupWestern(whole: string): string {
    return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
}
