/**
 * Freshness and value sums over valued positions, shared by both platform readers.
 * Reporting-currency only; a missing figure makes a sum unavailable, never partial.
 */
import { Currency, Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import type { ValuedPosition } from "@/app/investing.usecases";
import type { Sourced } from "./platform-ports";

export type PlatformFreshnessStatus = "CURRENT" | "STALE" | "UNPRICED";

export class PlatformPositionMetrics {
  /** Sum of reporting market values (open units only, P16). */
  heldValue(positions: readonly ValuedPosition[]): Sourced<Money> {
    const unpriced = positions.filter((position) => position.reportingMarketValue === null);
    if (unpriced.length > 0) {
      return { ok: false, reason: `${unpriced.length} holding${unpriced.length === 1 ? " has" : "s have"} no price or rate (${unpriced.map((p) => p.instrument.symbol).join(", ")}), so the total is blank rather than light` };
    }
    return { ok: true, value: Money.total(positions.map((p) => p.reportingMarketValue as Money), Currency.reporting), rule: "held-units-at-market" };
  }

  /** Fresh-priced value ÷ value, 0–1. An unpriced holding weighs its cost and counts as not fresh. */
  freshShare(positions: readonly ValuedPosition[]): Sourced<number> {
    if (positions.length === 0) return { ok: false, reason: "Nothing held here" };
    let fresh = 0n;
    let total = 0n;
    for (const position of positions) {
      const weight = position.reportingMarketValue ?? position.reportingCostBasis;
      if (weight === null) return { ok: false, reason: `${position.instrument.symbol} has neither a price nor a converted cost` };
      total += weight.minor;
      if (position.reportingMarketValue !== null && !position.isStale) fresh += weight.minor;
    }
    if (total <= 0n) return { ok: false, reason: "Nothing of value held here" };
    return { ok: true, value: Number((fresh * 10_000n) / total) / 10_000, rule: "value-weighted-price-freshness" };
  }

  status(positions: readonly ValuedPosition[]): PlatformFreshnessStatus {
    if (positions.some((p) => p.reportingMarketValue === null)) return "UNPRICED";
    if (positions.some((p) => p.isStale)) return "STALE";
    return "CURRENT";
  }

  latestPricedOn(positions: readonly ValuedPosition[]): CalendarDate | null {
    return positions.reduce<CalendarDate | null>((latest, p) => (p.pricedOn && (!latest || p.pricedOn.isAfter(latest)) ? p.pricedOn : latest), null);
  }

  /** part ÷ whole as a percent number; null when the whole is not positive. */
  percent(part: Money, whole: Money): number | null {
    if (!whole.isPositive) return null;
    return Number((part.minor * 10_000n) / whole.minor) / 100;
  }
}
