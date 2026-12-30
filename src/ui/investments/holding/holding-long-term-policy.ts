import type { Days } from "@/core/units";
import { CalendarDate } from "@/core/time";
import { isLongTermHolding } from "@/domain/tax";

/**
 * When a lot of this instrument turns long-term (§2(42A), months not days).
 *
 * Built from the regime's `longTermDays` for the instrument's tax category, so a
 * debt fund (no long-term treatment) answers "never" rather than a guessed year.
 */
export class HoldingLongTermPolicy {
  constructor(
    private readonly longTermDays: Days | null,
    readonly slabTaxedAlways: boolean,
  ) {}

  get hasLongTerm(): boolean {
    return !this.slabTaxedAlways && this.longTermDays !== null;
  }

  isLongTerm(acquiredOn: CalendarDate, on: CalendarDate): boolean {
    if (!this.hasLongTerm) return false;
    return isLongTermHolding(acquiredOn, on, null, this.longTermDays);
  }

  /** The first day a lot bought on `acquiredOn` is long-term, or null when it never is. */
  longTermFrom(acquiredOn: CalendarDate): CalendarDate | null {
    if (!this.hasLongTerm || this.longTermDays === null) return null;
    const months = Math.round((this.longTermDays * 12) / 365);
    return acquiredOn.plusMonths(months).plusDays(1);
  }
}
