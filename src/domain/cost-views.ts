/**
 * Average buy price two ways, and P/L two ways (avg-buy-price-incl-excl-tax.md, T1/T3).
 *
 *   CostGross = Σ C_i              price only (units × traded price)
 *   CostNet   = Σ (C_i + B_i)      all-in (price + capitalised buy charges) — today's "invested"
 *   AvgPrice  = CostGross / Q      HALF_EVEN to the minor unit, display only
 *   AvgAllIn  = CostNet / Q        HALF_EVEN to the minor unit, display only
 *
 *   Unrealised Gross = MV − CostGross;  Unrealised Net = MV − CostNet (D2: sell charges not estimated)
 *   Realised Gross   = P − costTaken
 *   Realised Net     = P − S − costTaken − chargesTaken  (STT included: money actually spent)
 *   Taxable gain     = the stored disposal gain (STT excluded on both sides)
 *
 * P/L is always computed from the totals, never from a rounded average × Q. A tax
 * credit (TCS/TDS) never enters any figure here. Charges that were not recorded
 * (UNKNOWN) are counted, never back-solved (D3).
 *
 * Pure: no repository, no clock.
 */

import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import type { Disposal, Lot } from "@/domain/lots";
import type { ChargesStatus } from "@/domain/trade-charges";

/** One open lot, as far as cost views care. Amounts are what *remains* in the lot. */
export interface OpenLotView {
  readonly quantity: Quantity;
  /** Remaining price cost, lot currency. */
  readonly cost: Money;
  /** Remaining capitalised buy charges, lot currency. */
  readonly charges: Money;
  /** The buy trade's charge status; null when unknown to the caller (treated as ENTERED). */
  readonly chargesStatus: ChargesStatus | null;
  /** INR per unit of the lot currency on the trade date (0050 `lots.fx_rate`). Foreign lots only. */
  readonly fxRate?: Quantity | null;
}

export interface CostViews {
  readonly currency: Currency;
  readonly quantity: Quantity;
  /** Σ C_i. */
  readonly costGross: Money;
  /** Σ (C_i + B_i). */
  readonly costNet: Money;
  /** Σ B_i — always exactly `costNet − costGross`. */
  readonly charges: Money;
  /** costGross / Q, HALF_EVEN; null when nothing is held. */
  readonly avgPrice: Money | null;
  readonly avgAllIn: Money | null;
  /** Open lots whose buy trade recorded no charges (legacy UNKNOWN). */
  readonly unknownChargeLots: number;
  /** Open lots whose buy trade stored one fused total (FUSED). */
  readonly fusedChargeLots: number;
  /** Foreign holdings: the same averages in the instrument's own currency. */
  readonly native?: { readonly currency: Currency; readonly avgPrice: Money | null; readonly avgAllIn: Money | null };
}

function average(amount: Money, quantity: Quantity): Money | null {
  return quantity.isPositive ? quantity.perUnit(amount, "HALF_EVEN") : null;
}

function countStatus(lots: readonly OpenLotView[], status: ChargesStatus): number {
  return lots.filter((lot) => lot.quantity.isPositive && lot.chargesStatus === status).length;
}

/** INR value of a lot-currency amount at the lot's stamped rate (HALF_EVEN). */
function atRate(amount: Money, rate: Quantity, reporting: Currency): Money {
  return rate.valueAt(Money.fromMinor(amount.minor, reporting), "HALF_EVEN");
}

/**
 * Cost views over open lots.
 *
 * With `reportingCurrency` different from the lots' currency, the headline figures
 * are converted per lot at that lot's own stamped rate, charges at the same rate,
 * and the native averages ride beside them. If any lot lacks a stamped rate the
 * conversion is refused (headline stays native, `native` absent) rather than guessed.
 */
export function costViews(
  lots: readonly OpenLotView[],
  currency: Currency,
  opts: { readonly reportingCurrency?: Currency } = {},
): CostViews {
  const open = lots.filter((lot) => lot.quantity.isPositive);
  const quantity = Quantity.sum(open.map((lot) => lot.quantity));
  const nativeGross = Money.total(open.map((lot) => lot.cost), currency);
  const nativeCharges = Money.total(open.map((lot) => lot.charges), currency);
  const nativeNet = nativeGross.plus(nativeCharges);
  const unknownChargeLots = countStatus(open, "UNKNOWN");
  const fusedChargeLots = countStatus(open, "FUSED");

  const reporting = opts.reportingCurrency;
  const convertible =
    reporting !== undefined &&
    reporting.code !== currency.code &&
    open.every((lot) => lot.fxRate !== undefined && lot.fxRate !== null && lot.fxRate.isPositive);

  if (reporting && convertible) {
    const costGross = Money.total(open.map((lot) => atRate(lot.cost, lot.fxRate!, reporting)), reporting);
    const charges = Money.total(open.map((lot) => atRate(lot.charges, lot.fxRate!, reporting)), reporting);
    const costNet = costGross.plus(charges);
    return {
      currency: reporting,
      quantity,
      costGross,
      costNet,
      charges,
      avgPrice: average(costGross, quantity),
      avgAllIn: average(costNet, quantity),
      unknownChargeLots,
      fusedChargeLots,
      native: { currency, avgPrice: average(nativeGross, quantity), avgAllIn: average(nativeNet, quantity) },
    };
  }

  return {
    currency,
    quantity,
    costGross: nativeGross,
    costNet: nativeNet,
    charges: nativeCharges,
    avgPrice: average(nativeGross, quantity),
    avgAllIn: average(nativeNet, quantity),
    unknownChargeLots,
    fusedChargeLots,
  };
}

/**
 * Open-lot views from domain lots. `statusOf` maps a lot to its buy trade's status;
 * `fxRateOf` supplies a foreign lot's stamped rate.
 */
export function openLotViews(
  lots: readonly Lot[],
  statusOf: (lot: Lot) => ChargesStatus | null,
  fxRateOf: (lot: Lot) => Quantity | null = () => null,
): OpenLotView[] {
  return lots
    .filter((lot) => !lot.isExhausted)
    .map((lot) => ({
      quantity: lot.remaining,
      cost: lot.remainingCost,
      charges: lot.remainingCharges,
      chargesStatus: statusOf(lot),
      fxRate: fxRateOf(lot),
    }));
}

/* ═══ Unrealised ══════════════════════════════════════════════════════ */

export interface UnrealisedViews {
  /** MV − CostNet. */
  readonly net: Money | null;
  /** MV − CostGross. */
  readonly gross: Money | null;
}

export function unrealisedViews(views: Pick<CostViews, "costGross" | "costNet">, marketValue: Money | null): UnrealisedViews {
  if (!marketValue || marketValue.currency.code !== views.costNet.currency.code) return { net: null, gross: null };
  return { net: marketValue.minus(views.costNet), gross: marketValue.minus(views.costGross) };
}

/* ═══ Realised ════════════════════════════════════════════════════════ */

export interface RealisedViews {
  /** P − costTaken. */
  readonly gross: Money;
  /** P − S − costTaken − chargesTaken, STT included. */
  readonly net: Money;
  /** Every charge on the match, both sides, STT included. */
  readonly charges: Money;
  /** The stored taxable gain (STT excluded both sides). */
  readonly taxable: Money;
  /** STT on the match, both sides (0 on pre-0051 matches). */
  readonly sttPaid: Money;
  /** The match's charges cannot be split (FUSED/UNKNOWN trade, or written before 0051). */
  readonly breakdownUnknown: boolean;
}

export function realisedViews(d: Disposal, breakdownUnknown = false): RealisedViews {
  const zero = Money.zero(d.proceeds.currency);
  const ndBuy = d.nonDeductibleBuyCharges ?? zero;
  const ndSell = d.nonDeductibleSellCharges ?? zero;
  const charges = d.buyCharges.plus(d.sellCharges).plus(ndSell);
  return {
    gross: d.proceeds.minus(d.costBasis),
    net: d.proceeds.minus(d.costBasis).minus(charges),
    charges,
    taxable: d.gain,
    sttPaid: ndBuy.plus(ndSell),
    breakdownUnknown,
  };
}

/** Sums realised views in one currency. */
export function totalRealised(views: readonly RealisedViews[], currency: Currency): RealisedViews {
  const sum = (pick: (v: RealisedViews) => Money) => Money.total(views.map(pick), currency);
  return {
    gross: sum((v) => v.gross),
    net: sum((v) => v.net),
    charges: sum((v) => v.charges),
    taxable: sum((v) => v.taxable),
    sttPaid: sum((v) => v.sttPaid),
    breakdownUnknown: views.some((v) => v.breakdownUnknown),
  };
}
