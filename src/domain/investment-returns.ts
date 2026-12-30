/**
 * Investment returns, kept apart from worth (investments-v3-returns-and-analytics.md, Phase 1).
 *
 * Two questions are answered here and they must never be confused:
 *
 *   - **What is it worth?** The market value of the units still held. Nothing else.
 *     Sale proceeds and dividends are already cash in a bank account; counting them
 *     again would double-count (D1).
 *   - **What did it earn?** Unrealised gain on held units + realised gain on every unit
 *     ever sold (net of charges) + income linked to the instrument.
 *
 * Pure: no clock, no I/O. Every figure names the rule that produced it (RULES 8.11).
 */
import { DomainError, Err, Ok, type Result } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import type { CalendarDate } from "@/core/time";
import { groupLabel, type AssetGroup } from "./asset-groups";
import { xirr, type Cashflow, type Xirr } from "./portfolio";

/* ═══ Rules and errors ════════════════════════════════════════════════ */

export type InvestmentReturnRule =
  | "held-units-at-market"
  | "fifo-cost-of-open-lots"
  | "market-value-less-open-cost"
  | "fifo-disposals-net-of-charges"
  | "instrument-linked-receipts"
  | "unrealised-plus-realised-plus-income"
  | "cost-of-every-lot-acquired"
  | "total-return-over-lifetime-cost-in"
  | "unrealised-over-open-cost";

export type InvestmentReturnFigure =
  | "heldMarketValue"
  | "openCost"
  | "unrealisedGain"
  | "realisedGain"
  | "income"
  | "totalReturn"
  | "lifetimeCostIn"
  | "totalReturnRate"
  | "absoluteReturn"
  | "worthContribution";

export interface DerivedFigureRule {
  readonly figure: InvestmentReturnFigure;
  readonly rule: InvestmentReturnRule;
  readonly description: string;
}

const RULES: readonly DerivedFigureRule[] = Object.freeze(([
  { figure: "heldMarketValue", rule: "held-units-at-market", description: "Units still held × latest price, in the reporting currency." },
  { figure: "openCost", rule: "fifo-cost-of-open-lots", description: "FIFO cost of the units still held, capitalised buy charges included." },
  { figure: "unrealisedGain", rule: "market-value-less-open-cost", description: "Held market value − open cost." },
  { figure: "realisedGain", rule: "fifo-disposals-net-of-charges", description: "Every FIFO disposal since inception: proceeds − cost − every buy and sell charge." },
  { figure: "income", rule: "instrument-linked-receipts", description: "Dividends and interest whose receipt is linked to the instrument, gross of TDS." },
  { figure: "totalReturn", rule: "unrealised-plus-realised-plus-income", description: "Unrealised gain + realised gain + income." },
  { figure: "lifetimeCostIn", rule: "cost-of-every-lot-acquired", description: "Cost plus buy charges of every lot ever acquired, open or closed." },
  { figure: "totalReturnRate", rule: "total-return-over-lifetime-cost-in", description: "Total returns ÷ lifetime cost-in." },
  { figure: "absoluteReturn", rule: "unrealised-over-open-cost", description: "F27: unrealised gain ÷ open cost." },
  { figure: "worthContribution", rule: "held-units-at-market", description: "The only figure worth reads: held market value. Proceeds and income are never added (D1)." },
] satisfies DerivedFigureRule[]).map((rule) => Object.freeze(rule)));

export type InvestmentReturnErrorCode =
  | "CURRENCY_MISMATCH"
  | "COST_BELOW_OPEN"
  | "INCOMPLETE_VALUATION"
  | "UNCONVERTED_CURRENCY";

export class InvestmentReturnError extends DomainError {
  declare readonly code: InvestmentReturnErrorCode;

  constructor(code: InvestmentReturnErrorCode, message: string) {
    super(code, message);
  }
}

/* ═══ Statement ═══════════════════════════════════════════════════════ */

export interface InvestmentReturnParts {
  readonly heldMarketValue: Money;
  readonly openCost: Money;
  readonly realisedGain: Money;
  readonly income: Money;
  readonly lifetimeCostIn: Money;
}

/** Immutable; invalid combinations cannot be built (RULES 8.5). */
export class InvestmentReturnStatement {
  readonly unrealisedGain: Money;

  private constructor(
    readonly heldMarketValue: Money,
    readonly openCost: Money,
    readonly realisedGain: Money,
    readonly income: Money,
    readonly lifetimeCostIn: Money,
  ) {
    this.unrealisedGain = heldMarketValue.minus(openCost);
    Object.freeze(this);
  }

  static of(parts: InvestmentReturnParts): Result<InvestmentReturnStatement, InvestmentReturnError> {
    const currency = parts.heldMarketValue.currency.code;
    const all = [parts.heldMarketValue, parts.openCost, parts.realisedGain, parts.income, parts.lifetimeCostIn];
    if (all.some((amount) => amount.currency.code !== currency)) {
      return Err(new InvestmentReturnError("CURRENCY_MISMATCH", "Every figure of a return statement must be in one currency."));
    }
    if (parts.lifetimeCostIn.isLessThan(parts.openCost)) {
      return Err(new InvestmentReturnError(
        "COST_BELOW_OPEN",
        `Lifetime cost-in (${parts.lifetimeCostIn.toDecimalString()}) cannot be below the cost of the units still held (${parts.openCost.toDecimalString()}).`,
      ));
    }
    return Ok(new InvestmentReturnStatement(parts.heldMarketValue, parts.openCost, parts.realisedGain, parts.income, parts.lifetimeCostIn));
  }

  /** The identity element for {@link plus}. */
  static zero(currency: Currency = Currency.reporting): InvestmentReturnStatement {
    const zero = Money.zero(currency);
    return new InvestmentReturnStatement(zero, zero, zero, zero, zero);
  }

  get currency(): Currency {
    return this.heldMarketValue.currency;
  }

  /** Unrealised + realised + income — by construction, so the identity cannot drift. */
  get totalReturn(): Money {
    return this.unrealisedGain.plus(this.realisedGain).plus(this.income);
  }

  /** Total returns ÷ lifetime cost-in; null when nothing was ever bought. */
  get totalReturnRate(): Percentage | null {
    return this.lifetimeCostIn.isPositive ? Percentage.ratio(this.totalReturn, this.lifetimeCostIn) : null;
  }

  /** F27, unchanged: unrealised ÷ open cost; null when nothing is held. */
  get absoluteReturn(): Percentage | null {
    return this.openCost.isPositive ? Percentage.ratio(this.unrealisedGain, this.openCost) : null;
  }

  /** D1: the only figure worth may read. */
  get worthContribution(): Money {
    return this.heldMarketValue;
  }

  /** Exact aggregation in minor units. Both sides were validated, so the sum is valid too. */
  plus(other: InvestmentReturnStatement): InvestmentReturnStatement {
    if (other.currency.code !== this.currency.code) {
      throw new TypeError("Return statements in different currencies cannot be added (programmer error).");
    }
    return new InvestmentReturnStatement(
      this.heldMarketValue.plus(other.heldMarketValue),
      this.openCost.plus(other.openCost),
      this.realisedGain.plus(other.realisedGain),
      this.income.plus(other.income),
      this.lifetimeCostIn.plus(other.lifetimeCostIn),
    );
  }

  rules(): readonly DerivedFigureRule[] {
    return RULES;
  }
}

/* ═══ XIRR ════════════════════════════════════════════════════════════ */

/** Port for the money-weighted rate, so summarisers do not bind to one solver. */
export interface XirrCalculator {
  rate(flows: readonly Cashflow[]): Xirr;
}

/** The bracketed solver in `portfolio.ts`. */
export class BracketedXirrCalculator implements XirrCalculator {
  rate(flows: readonly Cashflow[]): Xirr {
    return xirr(flows);
  }
}

/** One open lot's remaining cost in the reporting currency, dated at acquisition. */
export interface OpenLotCost {
  readonly acquiredOn: CalendarDate;
  readonly openCost: Money;
}

/** Active XIRR: each open lot is an outflow at its acquisition date; the closing value is the inflow. */
export class ActiveXirrFlowBuilder {
  build(openLots: readonly OpenLotCost[], closingValue: Money, asOf: CalendarDate): readonly Cashflow[] {
    const flows: Cashflow[] = openLots
      .filter((lot) => lot.openCost.isPositive)
      .map((lot) => ({ on: lot.acquiredOn, amount: lot.openCost.negated(), note: "Open lot at cost" }));
    if (closingValue.isPositive) flows.push({ on: asOf, amount: closingValue, note: "Closing market value" });
    return Object.freeze(flows);
  }
}

/* ═══ Attribution ═════════════════════════════════════════════════════ */

/** One instrument's returns with the dimensions it can be grouped by. */
export interface AttributablePosition {
  readonly instrumentId: string;
  readonly label: string;
  readonly platformId: string | null;
  readonly assetGroup: AssetGroup;
  /** Err when the instrument cannot be valued or converted; then every group it is in is unavailable too. */
  readonly statement: Result<InvestmentReturnStatement, InvestmentReturnError>;
}

export interface ReturnAttributionKey<K> {
  keyOf(position: AttributablePosition): K;
  labelOf(key: K): string;
}

export class PlatformAttributionKey implements ReturnAttributionKey<string | null> {
  constructor(private readonly names: ReadonlyMap<string, string>) {}

  keyOf(position: AttributablePosition): string | null {
    return position.platformId;
  }

  labelOf(key: string | null): string {
    if (key === null) return "No platform";
    return this.names.get(key) ?? "Unknown platform";
  }
}

export class AssetGroupAttributionKey implements ReturnAttributionKey<AssetGroup> {
  keyOf(position: AttributablePosition): AssetGroup {
    return position.assetGroup;
  }

  labelOf(key: AssetGroup): string {
    return groupLabel(key);
  }
}

export interface AttributionRow<K> {
  readonly key: K;
  readonly label: string;
  readonly instrumentIds: readonly string[];
  /** Err (INCOMPLETE_VALUATION) when any member is unavailable — never a partial sum. */
  readonly statement: Result<InvestmentReturnStatement, InvestmentReturnError>;
}

export class ReturnAttributionAggregator {
  /** Rows sum exactly to {@link total} because both fold the same statements with bigint addition (AC4). */
  aggregate<K>(positions: readonly AttributablePosition[], key: ReturnAttributionKey<K>): readonly AttributionRow<K>[] {
    const groups = new Map<K, AttributablePosition[]>();
    for (const position of positions) {
      const k = key.keyOf(position);
      const members = groups.get(k) ?? [];
      members.push(position);
      groups.set(k, members);
    }
    return Object.freeze([...groups.entries()].map(([k, members]) => Object.freeze({
      key: k,
      label: key.labelOf(k),
      instrumentIds: Object.freeze(members.map((member) => member.instrumentId)),
      statement: this.total(members),
    })));
  }

  total(positions: readonly AttributablePosition[]): Result<InvestmentReturnStatement, InvestmentReturnError> {
    const missing = positions.filter((position) => !position.statement.ok);
    if (missing.length > 0) {
      const reasons = new Set(missing.map((position) => (position.statement.ok ? "" : position.statement.error.code)));
      const code: InvestmentReturnErrorCode = reasons.size === 1 && reasons.has("UNCONVERTED_CURRENCY")
        ? "UNCONVERTED_CURRENCY"
        : "INCOMPLETE_VALUATION";
      return Err(new InvestmentReturnError(code, `Returns are unavailable for: ${missing.map((position) => position.label).join(", ")}.`));
    }
    return Ok(positions.reduce(
      (sum, position) => (position.statement.ok ? sum.plus(position.statement.value) : sum),
      InvestmentReturnStatement.zero(),
    ));
  }
}

/* ═══ Past holdings ═══════════════════════════════════════════════════ */

/** A fully sold instrument, as read from its lots, disposals, income and cash flows. */
export interface ClosedInstrumentHistory {
  readonly instrumentId: string;
  readonly label: string;
  readonly platformId: string | null;
  readonly assetGroup: AssetGroup;
  readonly realisedGain: Money;
  readonly income: Money;
  readonly lifetimeCostIn: Money;
  readonly firstBuyOn: CalendarDate | null;
  readonly lastSellOn: CalendarDate | null;
  /** Every external flow of the instrument: buys, sales, linked income. */
  readonly flows: readonly Cashflow[];
}

export interface PastHolding {
  readonly instrumentId: string;
  readonly label: string;
  readonly platformId: string | null;
  readonly assetGroup: AssetGroup;
  readonly realisedGain: Money;
  readonly income: Money;
  readonly totalReturn: Money;
  readonly lifetimeCostIn: Money;
  readonly firstBuyOn: CalendarDate | null;
  readonly lastSellOn: CalendarDate | null;
  readonly lifetimeXirr: Xirr;
  /** Always zero: a fully sold holding is profit history, not worth (D1, AC5). */
  readonly worthContribution: Money;
  readonly statement: InvestmentReturnStatement;
}

export class PastHoldingSummariser {
  summarise(closed: readonly ClosedInstrumentHistory[], calculator: XirrCalculator): readonly PastHolding[] {
    const out: PastHolding[] = [];
    for (const history of closed) {
      const zero = Money.zero(history.realisedGain.currency);
      const statement = InvestmentReturnStatement.of({
        heldMarketValue: zero,
        openCost: zero,
        realisedGain: history.realisedGain,
        income: history.income,
        lifetimeCostIn: history.lifetimeCostIn,
      });
      // A closed history in one currency with no open cost is always constructible.
      if (!statement.ok) throw new TypeError(`Past holding ${history.label}: ${statement.error.message}`);
      out.push(Object.freeze({
        instrumentId: history.instrumentId,
        label: history.label,
        platformId: history.platformId,
        assetGroup: history.assetGroup,
        realisedGain: history.realisedGain,
        income: history.income,
        totalReturn: statement.value.totalReturn,
        lifetimeCostIn: history.lifetimeCostIn,
        firstBuyOn: history.firstBuyOn,
        lastSellOn: history.lastSellOn,
        lifetimeXirr: calculator.rate(history.flows),
        worthContribution: statement.value.worthContribution,
        statement: statement.value,
      }));
    }
    return Object.freeze(out);
  }
}
