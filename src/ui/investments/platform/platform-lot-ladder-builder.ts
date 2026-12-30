/**
 * One holding's open FIFO lots, oldest first, with each lot's tax status and P&L.
 *
 * A lot is long-term once held for more than the regime's threshold (read as months,
 * the same rule as `isLongTermHolding` in tax.ts). Lot value is the lot's share of the
 * position's market value, so lot values sum to the position without re-pricing.
 */
import type { Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import type { CalendarDate } from "@/core/time";
import type { Lot } from "@/domain/lots";

export type LotTaxTerm = "LONG_TERM" | "SHORT_TERM" | "NO_LONG_TERM";

export interface PlatformLotRow {
  readonly lotId: string;
  readonly acquiredOn: CalendarDate;
  readonly remaining: Quantity;
  readonly costPerUnit: Money;
  readonly heldMonths: number;
  readonly term: LotTaxTerm;
  /** The first long-term day, or null when the holding never turns long-term. */
  readonly longTermOn: CalendarDate | null;
  /** Lot value − remaining cost − remaining charges; null when the position is unpriced. */
  readonly unrealised: Money | null;
}

export interface PlatformLotLadder {
  readonly rows: readonly PlatformLotRow[];
  readonly longTermQuantity: Quantity;
  readonly shortTermQuantity: Quantity;
  /** True when no long-term treatment exists for this holding (e.g. post-2023 debt funds). */
  readonly slabOnly: boolean;
}

export interface PlatformLotLadderInput {
  readonly lots: readonly Lot[];
  readonly positionQuantity: Quantity;
  /** Native market value of the whole position; null when unpriced. */
  readonly positionMarketValue: Money | null;
  readonly longTermDays: number | null;
  readonly asOf: CalendarDate;
}

export class PlatformLotLadderBuilder {
  build(input: PlatformLotLadderInput): PlatformLotLadder {
    const open = [...input.lots]
      .filter((lot) => lot.remaining.isPositive)
      .sort((a, b) => a.acquiredOn.compareTo(b.acquiredOn) || a.id.value.localeCompare(b.id.value));
    const months = input.longTermDays === null ? null : Math.round((input.longTermDays * 12) / 365);
    const rows = open.map((lot): PlatformLotRow => {
      const longTermOn = months === null ? null : lot.acquiredOn.plusMonths(months).plusDays(1);
      const term: LotTaxTerm = longTermOn === null ? "NO_LONG_TERM" : input.asOf.isOnOrAfter(longTermOn) ? "LONG_TERM" : "SHORT_TERM";
      const value = input.positionMarketValue && input.positionQuantity.isPositive
        ? lot.remaining.shareOf(input.positionMarketValue, input.positionQuantity, "HALF_EVEN")
        : null;
      return Object.freeze({
        lotId: lot.id.value,
        acquiredOn: lot.acquiredOn,
        remaining: lot.remaining,
        costPerUnit: lot.costPerUnit,
        heldMonths: Math.max(0, lot.acquiredOn.monthsUntil(input.asOf)),
        term,
        longTermOn,
        unrealised: value ? value.minus(lot.remainingCost).minus(lot.remainingCharges) : null,
      });
    });
    const sum = (term: LotTaxTerm) => Quantity.sum(rows.filter((row) => row.term === term).map((row) => row.remaining));
    return Object.freeze({
      rows: Object.freeze(rows),
      longTermQuantity: sum("LONG_TERM"),
      shortTermQuantity: Quantity.sum(rows.filter((row) => row.term !== "LONG_TERM").map((row) => row.remaining)),
      slabOnly: input.longTermDays === null,
    });
  }
}
