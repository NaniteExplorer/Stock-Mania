import type { CalendarDate } from "@/core/time";
import type { ComparisonOpenLot } from "./investment-comparison-ports";

/** How long the units still held have been held. */
export type HoldingPeriod =
  | { readonly available: true; readonly firstBuy: CalendarDate; readonly weightedDays: bigint }
  | { readonly available: false; readonly reason: string };

/**
 * Pure: open lots → first-buy date of the units still held and the
 * quantity-weighted holding days (Σ remaining × days ÷ Σ remaining, floored).
 * Integer arithmetic on the scaled quantity, so no float weighting.
 */
export class OpenLotHoldingPeriodCalculator {
  of(lots: readonly ComparisonOpenLot[], asOf: CalendarDate): HoldingPeriod {
    const held = lots.filter((lot) => lot.remaining.scaled > 0n && lot.acquiredOn.daysUntil(asOf) >= 0);
    if (held.length === 0) return { available: false, reason: "No units held today." };
    let firstBuy = held[0].acquiredOn;
    let quantity = 0n;
    let weighted = 0n;
    for (const lot of held) {
      if (lot.acquiredOn.daysUntil(firstBuy) > 0) firstBuy = lot.acquiredOn;
      quantity += lot.remaining.scaled;
      weighted += lot.remaining.scaled * BigInt(lot.acquiredOn.daysUntil(asOf));
    }
    return { available: true, firstBuy, weightedDays: weighted / quantity };
  }

  /** "2y 9m" from whole days (months = days × 12 ÷ 365, floored). */
  label(days: bigint): string {
    const months = (days * 12n) / 365n;
    if (months === 0n) return `${days}d`;
    const years = months / 12n;
    const rest = months % 12n;
    return years === 0n ? `${rest}m` : `${years}y ${rest}m`;
  }
}
