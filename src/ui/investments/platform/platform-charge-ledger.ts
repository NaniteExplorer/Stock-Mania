/**
 * What a platform cost you in charges, from the lots and disposals on record.
 *
 * Lifetime charges = buy charges of every lot ever acquired + sell charges (deductible
 * and STT) of every disposal. The FY figures count only lots acquired and disposals
 * made inside the financial year. Native INR only: a foreign lot would need its
 * trade-date FX rate, so any non-INR item makes the figures unavailable, not partial.
 */
import { Currency, Money } from "@/core/money";
import type { FinancialYear } from "@/core/time";
import type { Disposal, Lot } from "@/domain/lots";
import type { Sourced } from "./platform-ports";

export interface PlatformChargeSummary {
  readonly lifetimeCharges: Sourced<Money>;
  readonly lifetimeCostIn: Sourced<Money>;
  readonly chargesInYear: Sourced<Money>;
  /** Buy cost + sale proceeds inside the year, the base for "charges as % of traded value". */
  readonly tradedInYear: Sourced<Money>;
}

const FOREIGN = "Charges on non-INR trades need trade-date FX rates, which this view does not apply";

export class PlatformChargeLedger {
  summarise(lots: readonly Lot[], disposals: readonly Disposal[], year: FinancialYear): PlatformChargeSummary {
    const reporting = Currency.reporting.code;
    const foreign = lots.some((lot) => lot.currency.code !== reporting)
      || disposals.some((disposal) => disposal.proceeds.currency.code !== reporting);
    if (foreign) {
      const gap = { ok: false, reason: FOREIGN } as const;
      return { lifetimeCharges: gap, lifetimeCostIn: gap, chargesInYear: gap, tradedInYear: gap };
    }
    const zero = Money.zero(Currency.reporting);
    const sellCharges = (disposal: Disposal) => disposal.sellCharges.plus(disposal.nonDeductibleSellCharges ?? zero);
    const inYear = disposals.filter((disposal) => year.contains(disposal.disposedOn));
    const boughtInYear = lots.filter((lot) => year.contains(lot.acquiredOn));

    const lifetimeCharges = Money.total([...lots.map((lot) => lot.props.buyCharges), ...disposals.map(sellCharges)], Currency.reporting);
    const lifetimeCostIn = Money.total(lots.map((lot) => lot.totalInvested), Currency.reporting);
    const chargesInYear = Money.total([...boughtInYear.map((lot) => lot.props.buyCharges), ...inYear.map(sellCharges)], Currency.reporting);
    const tradedInYear = Money.total([...boughtInYear.map((lot) => lot.props.cost), ...inYear.map((disposal) => disposal.proceeds)], Currency.reporting);
    return {
      lifetimeCharges: { ok: true, value: lifetimeCharges, rule: "buy-charges-plus-sell-charges-since-inception" },
      lifetimeCostIn: { ok: true, value: lifetimeCostIn, rule: "cost-of-every-lot-acquired" },
      chargesInYear: { ok: true, value: chargesInYear, rule: `buy-and-sell-charges-in-${year.label}` },
      tradedInYear: { ok: true, value: tradedInYear, rule: `buy-cost-plus-proceeds-in-${year.label}` },
    };
  }

  /** Charges ÷ base as a percent number, for grading; unavailable when the base is nil. */
  percentOf(charges: Sourced<Money>, base: Sourced<Money>): Sourced<number> {
    if (!charges.ok) return charges;
    if (!base.ok) return base;
    if (!base.value.isPositive) return { ok: false, reason: "Nothing bought yet, so there is no cost base" };
    return { ok: true, value: Number((charges.value.minor * 1_000_000n) / base.value.minor) / 10_000, rule: "charges-over-base" };
  }
}
