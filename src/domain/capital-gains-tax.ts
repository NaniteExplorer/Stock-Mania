/**
 * investments-v3 T-gains: an estimate of Indian capital-gains tax on realised
 * disposals, and a planner that proposes lots to use the yearly long-term
 * exemption. An estimate for planning, never a filing figure: cess, surcharge,
 * grandfathering and slab income are out of scope and the screen says so.
 */

import { Money } from "@/core/money";
import { Percentage, Quantity } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import type { AssetGroup } from "@/domain/asset-groups";
import { Count, Days, type DaySpan } from "@/core/units";

/**
 * Dated rules. Source: Finance (No. 2) Act 2024, effective 23 Jul 2024.
 * VERIFY each Budget — a change needs a new dated constant, not an edit.
 */
export const CAPITAL_GAINS_TAX_RULES_FY2026 = Object.freeze({
  effectiveFrom: "2024-07-23",
  verifiedOn: "2026-12-30",
  verifyNote: "Verify against the current Finance Act before relying on it.",
  equityLongTermRate: Percentage.of("12.5"),
  equityShortTermRate: Percentage.of("20"),
  equityLongTermExemption: Money.fromRupees("125000"),
  /** Listed equity and equity-oriented funds. */
  equityLongTermAfterDays: Days(365),
  /** Gold (digital/ETF/physical) and foreign shares. */
  otherLongTermAfterDays: Days(730),
  otherLongTermRate: Percentage.of("12.5"),
});

export type CapitalGainsTaxRules = typeof CAPITAL_GAINS_TAX_RULES_FY2026;

/** How a disposal is taxed. */
export type TaxTreatment = "EQUITY" | "OTHER_CAPITAL" | "SLAB";
export type GainTerm = "LONG" | "SHORT";

export interface ClassifiedGain {
  readonly treatment: TaxTreatment;
  readonly term: GainTerm;
  readonly gain: Money;
}

/** Decides treatment and term for an asset. */
export class CapitalGainsTaxRegime {
  constructor(private readonly rules: CapitalGainsTaxRules = CAPITAL_GAINS_TAX_RULES_FY2026) {}

  treatmentOf(group: AssetGroup, isForeign: boolean): TaxTreatment {
    if (isForeign) return "OTHER_CAPITAL";
    if (group === "EQUITY" || group === "FUNDS") return "EQUITY";
    if (group === "DIGITAL_METALS" || group === "REAL_ESTATE") return "OTHER_CAPITAL";
    return "SLAB";
  }

  longTermAfterDays(treatment: TaxTreatment): Days | null {
    if (treatment === "EQUITY") return this.rules.equityLongTermAfterDays;
    if (treatment === "OTHER_CAPITAL") return this.rules.otherLongTermAfterDays;
    return null;
  }

  termOf(treatment: TaxTreatment, holdingDays: DaySpan): GainTerm {
    const after = this.longTermAfterDays(treatment);
    if (after === null) return "SHORT";
    // Long term means held for MORE than the period (s.2(42A)): strictly greater.
    return holdingDays > after ? "LONG" : "SHORT";
  }

  /** The date a lot bought on `acquiredOn` turns long term, or null for slab assets. */
  longTermOn(treatment: TaxTreatment, acquiredOn: CalendarDate): CalendarDate | null {
    const after = this.longTermAfterDays(treatment);
    return after === null ? null : acquiredOn.plusDays(after + 1);
  }

  classify(group: AssetGroup, isForeign: boolean, holdingDays: DaySpan, gain: Money): ClassifiedGain {
    const treatment = this.treatmentOf(group, isForeign);
    return { treatment, term: this.termOf(treatment, holdingDays), gain };
  }
}

export interface CapitalGainsTaxEstimate {
  readonly equityShortTerm: Money;
  readonly equityLongTerm: Money;
  readonly otherShortTerm: Money;
  readonly otherLongTerm: Money;
  readonly slab: Money;
  readonly longTermTotal: Money;
  readonly shortTermTotal: Money;
  /** Equity LTCG after set-off, before the exemption. */
  readonly equityLongTermTaxable: Money;
  readonly exemptionUsed: Money;
  readonly exemptionLeft: Money;
  readonly estimatedTax: Money;
  /** Other short-term gains are taxed at slab and not estimated. */
  readonly slabNotEstimated: Money;
  /** Gain kept after the estimated tax ÷ net gain; null when the net gain is not positive. */
  readonly taxEfficiency: Percentage | null;
}

const positive = (m: Money): Money => (m.isPositive ? m : Money.zero(m.currency));

/** Applies set-off and rates to a year's classified gains. */
export class CapitalGainsTaxEstimator {
  constructor(private readonly rules: CapitalGainsTaxRules = CAPITAL_GAINS_TAX_RULES_FY2026) {}

  estimate(gains: readonly ClassifiedGain[]): CapitalGainsTaxEstimate {
    const sum = (t: TaxTreatment, term: GainTerm) =>
      Money.total(gains.filter((g) => g.treatment === t && g.term === term).map((g) => g.gain));
    const equityShortTerm = sum("EQUITY", "SHORT");
    const equityLongTerm = sum("EQUITY", "LONG");
    const otherShortTerm = sum("OTHER_CAPITAL", "SHORT");
    const otherLongTerm = sum("OTHER_CAPITAL", "LONG");
    const slab = Money.total(gains.filter((g) => g.treatment === "SLAB").map((g) => g.gain));

    // Short-term losses offset short-term gains first, then long-term; long-term losses only long-term.
    let st = equityShortTerm.plus(otherShortTerm);
    let eqLt = equityLongTerm;
    let otLt = otherLongTerm;
    if (eqLt.isNegative) { otLt = otLt.plus(eqLt); eqLt = Money.zero(); }
    if (otLt.isNegative) { eqLt = eqLt.plus(otLt); otLt = Money.zero(); }
    eqLt = positive(eqLt);
    if (st.isNegative) {
      const absorbEq = st.negated().isGreaterThan(eqLt) ? eqLt : st.negated();
      eqLt = eqLt.minus(absorbEq);
      st = st.plus(absorbEq);
      const absorbOt = st.negated().isGreaterThan(otLt) ? otLt : st.negated();
      otLt = otLt.minus(absorbOt);
      st = st.plus(absorbOt);
    }
    // The ST pool's equity share is taxed at 20%; other ST is slab (not estimated).
    const equityStTaxable = st.isPositive ? (equityShortTerm.isGreaterThan(st) ? st : positive(equityShortTerm)) : Money.zero();
    const otherStTaxable = positive(st.minus(equityStTaxable));

    const exemption = this.rules.equityLongTermExemption;
    const exemptionUsed = eqLt.isGreaterThan(exemption) ? exemption : eqLt;
    const exemptionLeft = exemption.minus(exemptionUsed);
    const tax = this.rules.equityShortTermRate.applyTo(equityStTaxable)
      .plus(this.rules.equityLongTermRate.applyTo(eqLt.minus(exemptionUsed)))
      .plus(this.rules.otherLongTermRate.applyTo(otLt));
    const net = equityShortTerm.plus(equityLongTerm).plus(otherShortTerm).plus(otherLongTerm).plus(slab);
    return {
      equityShortTerm, equityLongTerm, otherShortTerm, otherLongTerm, slab,
      longTermTotal: equityLongTerm.plus(otherLongTerm),
      shortTermTotal: equityShortTerm.plus(otherShortTerm),
      equityLongTermTaxable: eqLt,
      exemptionUsed,
      exemptionLeft,
      estimatedTax: tax,
      slabNotEstimated: otherStTaxable.plus(positive(slab)),
      taxEfficiency: net.isPositive ? Percentage.ratio(net.minus(tax), net) : null,
    };
  }
}

/** An open lot the planner may suggest acting on. */
export interface PlannableLot {
  readonly instrumentId: string;
  readonly label: string;
  readonly platform: string | null;
  readonly treatment: TaxTreatment;
  readonly acquiredOn: CalendarDate;
  readonly quantity: Quantity;
  /** Remaining cost incl. charges, INR. */
  readonly openCost: Money;
  /** Units × today's price, INR. */
  readonly marketValue: Money;
}

export type HarvestSuggestionKind = "HARVEST_LONG_TERM_GAIN" | "BOOK_LOSS" | "WAIT_FOR_LONG_TERM";

export interface HarvestSuggestion {
  readonly kind: HarvestSuggestionKind;
  readonly instrumentId: string;
  readonly label: string;
  readonly platform: string | null;
  readonly acquiredOn: CalendarDate;
  readonly quantity: Quantity;
  readonly gain: Money;
  /** Tax this saves at the dated rates (estimate). */
  readonly taxSaved: Money;
  readonly longTermOn: CalendarDate | null;
}

export interface HarvestPlan {
  readonly daysToYearEnd: Days;
  readonly yearEnd: CalendarDate;
  readonly exemption: Money;
  readonly exemptionUsed: Money;
  readonly planned: Money;
  readonly suggestions: readonly HarvestSuggestion[];
  readonly saveUpTo: Money;
}

/**
 * Proposes, in order: long-term equity gains to book (and rebuy) inside the
 * remaining exemption; losses to book against short-term gains; lots close to
 * turning long-term worth waiting for. No wash-sale rule exists in India.
 */
export class LtcgExemptionHarvestPlanner {
  constructor(
    private readonly regime: CapitalGainsTaxRegime,
    private readonly rules: CapitalGainsTaxRules = CAPITAL_GAINS_TAX_RULES_FY2026,
    private readonly waitWindowDays: Days = Days(60),
    private readonly limit: Count = Count(4),
  ) {}

  plan(lots: readonly PlannableLot[], estimate: CapitalGainsTaxEstimate, today: CalendarDate): HarvestPlan {
    const yearEnd = FinancialYear.containing(today).end;
    const suggestions: HarvestSuggestion[] = [];
    let headroom = estimate.exemptionLeft;
    const ltRate = this.rules.equityLongTermRate;
    const stRate = this.rules.equityShortTermRate;
    const withGain = lots.map((lot) => ({ lot, gain: lot.marketValue.minus(lot.openCost) }));
    const isLong = (lot: PlannableLot) => {
      const on = this.regime.longTermOn(lot.treatment, lot.acquiredOn);
      return on !== null && today.isOnOrAfter(on);
    };

    for (const { lot, gain } of withGain
      .filter(({ lot, gain }) => lot.treatment === "EQUITY" && gain.isPositive && isLong(lot))
      .sort((a, b) => b.gain.compareTo(a.gain))) {
      if (!headroom.isPositive) break;
      const used = gain.isGreaterThan(headroom) ? headroom : gain;
      headroom = headroom.minus(used);
      // Only the units needed to fill the headroom: units × used ÷ gain, rounded down.
      const units = !used.isLessThan(gain) ? lot.quantity : lot.quantity.timesRatio(used.minor, gain.minor, "DOWN");
      suggestions.push(this.suggest("HARVEST_LONG_TERM_GAIN", { ...lot, quantity: units }, used, ltRate.applyTo(used), null));
    }

    let stGain = positive(estimate.equityShortTerm);
    for (const { lot, gain } of withGain
      .filter(({ lot, gain }) => lot.treatment === "EQUITY" && gain.isNegative && !isLong(lot))
      .sort((a, b) => a.gain.compareTo(b.gain))) {
      if (!stGain.isPositive) break;
      const offset = gain.negated().isGreaterThan(stGain) ? stGain : gain.negated();
      stGain = stGain.minus(offset);
      suggestions.push(this.suggest("BOOK_LOSS", lot, gain, stRate.applyTo(offset), null));
    }

    for (const { lot, gain } of withGain.filter(({ lot, gain }) => lot.treatment === "EQUITY" && gain.isPositive && !isLong(lot))) {
      const on = this.regime.longTermOn(lot.treatment, lot.acquiredOn);
      if (on === null || today.daysUntil(on) > this.waitWindowDays) continue;
      suggestions.push(this.suggest("WAIT_FOR_LONG_TERM", lot, gain, stRate.applyTo(gain).minus(ltRate.applyTo(gain)), on));
    }

    const kept = suggestions.slice(0, this.limit);
    return {
      daysToYearEnd: Days(Math.max(0, today.daysUntil(yearEnd))),
      yearEnd,
      exemption: this.rules.equityLongTermExemption,
      exemptionUsed: estimate.exemptionUsed,
      planned: Money.total(kept.filter((s) => s.kind === "HARVEST_LONG_TERM_GAIN").map((s) => s.gain)),
      suggestions: kept,
      saveUpTo: Money.total(kept.map((s) => s.taxSaved)),
    };
  }

  private suggest(kind: HarvestSuggestionKind, lot: PlannableLot, gain: Money, taxSaved: Money, longTermOn: CalendarDate | null): HarvestSuggestion {
    return {
      kind, instrumentId: lot.instrumentId, label: lot.label, platform: lot.platform,
      acquiredOn: lot.acquiredOn, quantity: lot.quantity, gain, taxSaved: positive(taxSaved), longTermOn,
    };
  }
}
