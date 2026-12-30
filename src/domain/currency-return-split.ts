/**
 * investments-v3 T-gains: the return on a foreign holding, split into what the
 * asset did in its own currency and what the rupee did against that currency.
 *
 *   1 + combined = (1 + asset) × (1 + currency)
 *
 * The split is computed in exact rationals over minor units, so the identity
 * holds exactly rather than to rounding. Every buy contributes at its own stored
 * trade-date FX stamp; a holding with any unstamped open lot is UNAVAILABLE.
 */

import { Currency, Money } from "@/core/money";
import { Percentage, Quantity } from "@/core/numeric";
import type { Count } from "@/core/units";

const QUANTITY_FACTOR = 100_000_000n;

/** An exact non-negative-denominator fraction of two bigints. */
export class ExactRatio {
  readonly numerator: bigint;
  readonly denominator: bigint;

  constructor(numerator: bigint, denominator: bigint) {
    if (denominator === 0n) throw new RangeError("A ratio needs a non-zero denominator.");
    const sign = denominator < 0n ? -1n : 1n;
    const n = numerator * sign;
    const d = denominator * sign;
    const g = ExactRatio.gcd(n < 0n ? -n : n, d);
    this.numerator = g === 0n ? n : n / g;
    this.denominator = g === 0n ? d : d / g;
  }

  static readonly ONE = new ExactRatio(1n, 1n);

  private static gcd(a: bigint, b: bigint): bigint {
    while (b !== 0n) [a, b] = [b, a % b];
    return a;
  }

  times(other: ExactRatio): ExactRatio {
    return new ExactRatio(this.numerator * other.numerator, this.denominator * other.denominator);
  }

  dividedBy(other: ExactRatio): ExactRatio {
    return new ExactRatio(this.numerator * other.denominator, this.denominator * other.numerator);
  }

  minus(other: ExactRatio): ExactRatio {
    return new ExactRatio(
      this.numerator * other.denominator - other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  plus(other: ExactRatio): ExactRatio {
    return new ExactRatio(
      this.numerator * other.denominator + other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  equals(other: ExactRatio): boolean {
    return this.numerator === other.numerator && this.denominator === other.denominator;
  }

  /** As a percentage (HALF_UP at 6 dp): 0.23 → 23%. */
  toPercentage(): Percentage {
    const scaled = this.numerator * 100n * 1_000_000n;
    const q = scaled / this.denominator;
    const r = scaled % this.denominator;
    const roundUp = (r < 0n ? -r : r) * 2n >= this.denominator;
    return Percentage.fromScaled(roundUp ? q + (scaled < 0n ? -1n : 1n) : q);
  }

  /** As a decimal number with `places` digits, e.g. a ₹/$ rate 82.04. */
  toFixed(places: Count): string {
    const factor = 10n ** BigInt(places);
    const scaled = this.numerator * factor;
    let q = scaled / this.denominator;
    const r = scaled % this.denominator;
    if ((r < 0n ? -r : r) * 2n >= this.denominator) q += scaled < 0n ? -1n : 1n;
    const negative = q < 0n;
    const digits = (negative ? -q : q).toString().padStart(places + 1, "0");
    const whole = digits.slice(0, digits.length - places);
    const fraction = places > 0 ? `.${digits.slice(digits.length - places)}` : "";
    return `${negative ? "-" : ""}${whole}${fraction}`;
  }

}

/** One open lot of a foreign holding, in its native currency, with its stored FX stamp. */
export interface ForeignOpenLot {
  readonly lotId: string;
  /** Remaining cost incl. remaining capitalised charges, native currency. */
  readonly openCost: Money;
  /** Trade-date rate into INR stored on the lot; null when not stamped. */
  readonly fxStamp: Quantity | null;
}

export interface ForeignHoldingInput {
  readonly instrumentId: string;
  readonly lots: readonly ForeignOpenLot[];
  /** Price × units, native; null when unpriced. */
  readonly valueNative: Money | null;
  /** Value in INR at today's rate; null when no rate. */
  readonly valueReporting: Money | null;
}

export type CurrencySplitUnavailableReason = "FX_STAMP_MISSING" | "UNPRICED" | "NO_CURRENT_RATE" | "NO_OPEN_COST";

export type CurrencyReturnSplitResult =
  | { readonly ok: true; readonly split: CurrencyReturnSplit }
  | { readonly ok: false; readonly reason: CurrencySplitUnavailableReason; readonly because: string };

/** The split of one holding (or a total). Constructed only by the calculator. */
export class CurrencyReturnSplit {
  constructor(
    readonly costNative: Money,
    readonly costReporting: Money,
    readonly valueNative: Money,
    readonly valueReporting: Money,
  ) {
    if (!costNative.isPositive || !costReporting.isPositive) throw new RangeError("A split needs a positive cost.");
    if (!valueNative.isPositive && !valueNative.isZero) throw new RangeError("A split needs a non-negative value.");
    if (valueNative.isZero !== valueReporting.isZero) throw new RangeError("Native and reporting value must agree on zero.");
  }

  /** 1 + asset growth in native currency. */
  get assetFactor(): ExactRatio {
    return new ExactRatio(this.valueNative.minor, this.costNative.minor);
  }

  /** Weighted buy rate (₹ per unit of native), from each lot's stamp. */
  get buyRate(): ExactRatio {
    return new ExactRatio(this.costReporting.minor, this.costNative.minor);
  }

  /** Today's rate implied by the reporting value; falls back to buy rate on a zero value. */
  get rateNow(): ExactRatio {
    return this.valueNative.isZero ? this.buyRate : new ExactRatio(this.valueReporting.minor, this.valueNative.minor);
  }

  /** 1 + currency move. */
  get currencyFactor(): ExactRatio {
    return this.rateNow.dividedBy(this.buyRate);
  }

  /** 1 + combined INR return. */
  get combinedFactor(): ExactRatio {
    return new ExactRatio(this.valueReporting.minor, this.costReporting.minor);
  }

  get assetReturn(): ExactRatio {
    return this.assetFactor.minus(ExactRatio.ONE);
  }

  get currencyReturn(): ExactRatio {
    return this.currencyFactor.minus(ExactRatio.ONE);
  }

  get combinedReturn(): ExactRatio {
    return this.combinedFactor.minus(ExactRatio.ONE);
  }

  get gainReporting(): Money {
    return this.valueReporting.minus(this.costReporting);
  }

  get gainNative(): Money {
    return this.valueNative.minus(this.costNative);
  }

  /** Asset gain valued at today's rate: (valueNative − costNative) × rateNow, HALF_UP to paise. */
  get assetGainReporting(): Money {
    const rate = this.rateNow;
    const raw = this.gainNative.minor * rate.numerator;
    const q = raw / rate.denominator;
    const r = raw % rate.denominator;
    const adj = (r < 0n ? -r : r) * 2n >= rate.denominator ? (raw < 0n ? -1n : 1n) : 0n;
    return Money.fromMinor(q + adj, Currency.reporting);
  }

  /** The rest of the INR gain is the rupee's move on the cost. */
  get currencyGainReporting(): Money {
    return this.gainReporting.minus(this.assetGainReporting);
  }

  /** INR value if the rupee moved by `shock` (e.g. −5%). */
  stressedChange(shock: ExactRatio): Money {
    const raw = this.valueReporting.minor * shock.numerator;
    const q = raw / shock.denominator;
    const r = raw % shock.denominator;
    // HALF_UP (away from zero on a tie).
    const adj = (r < 0n ? -r : r) * 2n >= shock.denominator ? (raw < 0n ? -1n : 1n) : 0n;
    return Money.fromMinor(q + adj, Currency.reporting);
  }
}

/** Builds splits; the only place an FX stamp turns into an INR cost. */
export class CurrencyReturnSplitCalculator {
  forHolding(input: ForeignHoldingInput): CurrencyReturnSplitResult {
    const unstamped = input.lots.filter((lot) => lot.fxStamp === null || !lot.fxStamp.isPositive);
    if (unstamped.length > 0) {
      return {
        ok: false,
        reason: "FX_STAMP_MISSING",
        because: `${unstamped.length} open lot${unstamped.length === 1 ? " has" : "s have"} no stored ₹ rate at purchase.`,
      };
    }
    if (input.valueNative === null) return { ok: false, reason: "UNPRICED", because: "No current price in the holding's currency." };
    if (input.valueReporting === null) return { ok: false, reason: "NO_CURRENT_RATE", because: "No current rate into rupees." };
    const positive = input.lots.filter((lot) => lot.openCost.isPositive);
    if (positive.length === 0) return { ok: false, reason: "NO_OPEN_COST", because: "Nothing is still held." };
    const native = positive[0]!.openCost.currency;
    const costNative = Money.total(positive.map((lot) => lot.openCost), native);
    const costReporting = Money.total(
      positive.map((lot) => this.toReporting(lot.openCost, lot.fxStamp!)),
      Currency.reporting,
    );
    return { ok: true, split: new CurrencyReturnSplit(costNative, costReporting, input.valueNative, input.valueReporting) };
  }

  /** Sum of splits in the same native currency. */
  total(splits: readonly CurrencyReturnSplit[]): CurrencyReturnSplit | null {
    if (splits.length === 0) return null;
    const native = splits[0]!.costNative.currency;
    if (splits.some((s) => s.costNative.currency.code !== native.code)) return null;
    return new CurrencyReturnSplit(
      Money.total(splits.map((s) => s.costNative), native),
      Money.total(splits.map((s) => s.costReporting), Currency.reporting),
      Money.total(splits.map((s) => s.valueNative), native),
      Money.total(splits.map((s) => s.valueReporting), Currency.reporting),
    );
  }

  /** Native minor × rate (8 dp) → INR minor, HALF_UP. Both currencies have 2 minor digits here. */
  private toReporting(amount: Money, rate: Quantity): Money {
    const shift = Currency.reporting.minorUnitsPerMajor;
    const raw = amount.minor * rate.scaled * shift;
    const den = QUANTITY_FACTOR * amount.currency.minorUnitsPerMajor;
    const q = raw / den;
    const adj = (raw % den) * 2n >= den ? 1n : 0n;
    return Money.fromMinor(q + adj, Currency.reporting);
  }
}
