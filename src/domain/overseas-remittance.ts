/**
 * investments-v3 T-gains: Liberalised Remittance Scheme usage and the TCS it
 * attracts, from the foreign buys the owner recorded. Each buy's INR amount
 * comes from its own stored FX stamp; an unstamped buy is counted in USD but
 * makes the INR (and TCS) figure UNAVAILABLE rather than guessed.
 */

import { Currency, Money } from "@/core/money";
import { Percentage, Quantity } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import { Count } from "@/core/units";

/**
 * Dated rules. LRS cap: RBI Master Direction (USD 2,50,000 a FY). TCS on
 * investment remittances: 20% above ₹10 L a FY (Finance Act 2025, from 1 Apr 2025).
 * VERIFY each Budget.
 */
export const LRS_TCS_RULES_FY2026 = Object.freeze({
  effectiveFrom: "2025-04-01",
  verifiedOn: "2026-12-30",
  verifyNote: "Verify against the current RBI LRS direction and Finance Act.",
  lrsCapUsd: Money.fromRupees("250000", Currency.USD),
  tcsThreshold: Money.fromRupees("1000000"),
  tcsRate: Percentage.of("20"),
});

export type LrsTcsRules = typeof LRS_TCS_RULES_FY2026;

export interface ForeignBuy {
  readonly acquiredOn: CalendarDate;
  /** Purchase cost incl. charges, in the buy's currency. */
  readonly cost: Money;
  readonly fxStamp: Quantity | null;
}

export interface RemittanceUsage {
  readonly financialYear: FinancialYear;
  readonly usedUsd: Money;
  readonly capUsd: Money;
  /** null when any buy in the year is unstamped or not in USD. */
  readonly usedInr: Money | null;
  readonly tcsThreshold: Money;
  readonly estimatedTcs: Money | null;
  readonly unstampedBuys: Count;
}

export class OverseasRemittanceTracker {
  constructor(private readonly rules: LrsTcsRules = LRS_TCS_RULES_FY2026) {}

  usage(buys: readonly ForeignBuy[], today: CalendarDate): RemittanceUsage {
    const fy = FinancialYear.containing(today);
    const inYear = buys.filter((b) => fy.contains(b.acquiredOn) && b.cost.currency.code === Currency.USD.code);
    const usedUsd = Money.total(inYear.map((b) => b.cost), Currency.USD);
    const unstamped = inYear.filter((b) => b.fxStamp === null || !b.fxStamp.isPositive).length;
    const usedInr = unstamped > 0
      ? null
      : Money.total(inYear.map((b) => b.fxStamp!.valueAt(Money.fromMinor(b.cost.minor, Currency.reporting))), Currency.reporting);
    const above = usedInr && usedInr.isGreaterThan(this.rules.tcsThreshold) ? usedInr.minus(this.rules.tcsThreshold) : Money.zero();
    return {
      financialYear: fy,
      usedUsd,
      capUsd: this.rules.lrsCapUsd,
      usedInr,
      tcsThreshold: this.rules.tcsThreshold,
      estimatedTcs: usedInr ? this.rules.tcsRate.applyTo(above) : null,
      unstampedBuys: Count(unstamped),
    };
  }
}
