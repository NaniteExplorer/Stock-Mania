import { Err, Ok, type AppError, type Result, type UserId } from "@/core/kernel";
import { Currency } from "@/core/money";
import { CalendarDate, DateRange } from "@/core/time";
import type { Bar } from "@/domain/analysis";
import { groupLabel, type AssetGroup } from "@/domain/asset-groups";
import { InstrumentId, type MarketInstrument } from "@/domain/instruments";
import { splitByReportingCurrency } from "../currency-split";
import type { CompareSlotSelection } from "./compare-slot-selection";
import type { GrowthOfHundredChart, GrowthOfHundredRebaser } from "./growth-of-hundred-rebaser";
import type { ComparisonSection, ComparisonSlotFacts, InstrumentComparisonTableBuilder } from "./instrument-comparison-table-builder";
import type {
  ComparisonInstrumentSource,
  ComparisonLotSource,
  ComparisonPriceHistorySource,
  ComparisonReturnsSource,
  ComparisonTaxRegimeSource,
} from "./investment-comparison-ports";
import type { PriceHistoryRiskProfiler } from "./price-history-risk-profiler";
import type { OpenLotHoldingPeriodCalculator } from "./open-lot-holding-period-calculator";

/** Something the owner has held and can put in a slot. */
export interface ComparableHolding {
  readonly instrumentId: string;
  readonly symbol: string;
  readonly name: string;
  /** "Mutual funds · Kuvera" — group and platform. */
  readonly descriptor: string;
  readonly currencyCode: string;
  readonly isHeld: boolean;
  /** For the logo lookup: funds resolve by AMC, not by ticker. */
  readonly isFund: boolean;
}

export interface InvestmentComparisonView {
  readonly asOf: string;
  readonly candidates: readonly ComparableHolding[];
  readonly slots: readonly ComparableHolding[];
  readonly chart: GrowthOfHundredChart;
  /** Slots left off the chart because they are priced in another currency (F39). */
  readonly otherCurrency: readonly ComparableHolding[];
  readonly reportingCode: string;
  readonly sections: readonly ComparisonSection[];
}

/** Earliest date bars are asked for when the range is "since held". */
const EARLIEST_BAR = CalendarDate.parse("1997-07-01");

/**
 * Orchestrates one compare page from a single `asOf` snapshot (D6): phase 1
 * statements for the money rows, stored bars for chart and risk, the tax regime
 * for thresholds. Read only — nothing here writes, and worth is never touched.
 */
export class InvestmentComparisonWorkspace {
  constructor(
    private readonly returns: ComparisonReturnsSource,
    private readonly instruments: ComparisonInstrumentSource,
    private readonly priceHistory: ComparisonPriceHistorySource,
    private readonly taxRegimes: ComparisonTaxRegimeSource,
    private readonly rebaser: GrowthOfHundredRebaser,
    private readonly riskProfiler: PriceHistoryRiskProfiler,
    private readonly tableBuilder: InstrumentComparisonTableBuilder,
    private readonly lots: ComparisonLotSource,
    private readonly holdingPeriods: OpenLotHoldingPeriodCalculator,
  ) {}

  async compare(userId: UserId, asOf: CalendarDate, selection: CompareSlotSelection): Promise<Result<InvestmentComparisonView, AppError>> {
    const [returns, listed] = await Promise.all([
      this.returns.execute({ userId, asOf }),
      this.instruments.list(userId, { includeClosed: true }),
    ]);
    if (!returns.ok) return Err(returns.error);
    const view = returns.value;

    const byId = new Map<string, MarketInstrument>(listed.map((one) => [one.id.value, one]));
    const platformNames = new Map<string | null, string>(view.byPlatform.map((row) => [row.key, row.label]));
    const describe = (instrumentId: string, label: string, group: AssetGroup, platformId: string | null, isHeld: boolean): ComparableHolding | null => {
      const instrument = byId.get(instrumentId);
      if (!instrument) return null;
      const platform = platformNames.get(platformId);
      return {
        instrumentId,
        symbol: instrument.symbol,
        name: instrument.name || label,
        descriptor: [groupLabel(group), platform, isHeld ? null : "Sold"].filter(Boolean).join(" · "),
        currencyCode: instrument.currency.code,
        isHeld,
        isFund: group === "FUNDS",
      };
    };

    const candidates: ComparableHolding[] = [];
    for (const position of view.byInstrument) {
      const one = describe(position.instrumentId, position.label, position.assetGroup, position.platformId, position.isHeld);
      if (one) candidates.push(one);
    }
    for (const past of view.pastHoldings) {
      if (candidates.some((one) => one.instrumentId === past.instrumentId)) continue;
      const one = describe(past.instrumentId, past.label, past.assetGroup, past.platformId, false);
      if (one) candidates.push(one);
    }

    const chosenIds = selection.restrictTo(new Set(candidates.map((one) => one.instrumentId)));
    const slots = chosenIds.map((id) => candidates.find((one) => one.instrumentId === id)!);

    const reportingCode = Currency.reporting.code;
    const { drawn, excluded } = splitByReportingCurrency(
      slots.map((one) => ({ ...one, currency: { code: one.currencyCode } })),
      reportingCode,
    );

    const windowStart = selection.range.startFrom(asOf);
    const window = DateRange.of(windowStart ?? EARLIEST_BAR, asOf);
    const barsById = new Map<string, readonly Bar[]>();
    await Promise.all(
      drawn.map(async (one) => barsById.set(one.instrumentId, await this.priceHistory.findRange(one.instrumentId, "DAY", window))),
    );

    const chart = this.rebaser.rebase(
      drawn.map((one) => ({ id: one.instrumentId, label: one.symbol, bars: barsById.get(one.instrumentId) ?? [] })),
      windowStart,
    );
    const drawdownFrom = chart.baseDate ? CalendarDate.parse(chart.baseDate) : null;

    const lotsById = new Map<string, Awaited<ReturnType<ComparisonLotSource["openLots"]>>>();
    await Promise.all(
      slots.map(async (one) => lotsById.set(one.instrumentId, await this.lots.openLots(userId, InstrumentId.from(one.instrumentId), asOf))),
    );

    const portfolioTotalReturn = view.statement.ok ? view.statement.value.totalReturn : null;
    const regime = this.taxRegimes.forDate(asOf);

    const facts: ComparisonSlotFacts[] = slots.map((slot) => {
      const position = view.byInstrument.find((one) => one.instrumentId === slot.instrumentId) ?? null;
      const past = view.pastHoldings.find((one) => one.instrumentId === slot.instrumentId) ?? null;
      const instrument = byId.get(slot.instrumentId)!;
      const profile = instrument.taxProfile();
      const bars = barsById.get(slot.instrumentId);
      return {
        instrumentId: slot.instrumentId,
        statement: position ? position.statement : past ? Ok(past.statement) : null,
        statementGap: "Not in the returns model for this date.",
        activeXirr: position ? position.activeXirr : null,
        lifetimeXirr: past ? past.lifetimeXirr : "Per-holding lifetime XIRR is published only for fully sold holdings.",
        portfolioTotalReturn,
        risk: bars === undefined
          ? this.riskProfiler.profileUnavailable(`Priced in ${slot.currencyCode}; risk in ${reportingCode} needs daily exchange rates.`)
          : this.riskProfiler.profile(bars, drawdownFrom),
        tax: {
          longTermDays: regime.longTermDaysFor(profile.category),
          slabTaxedAlways: profile.slabTaxedAlways,
          lockInMonths: profile.lockInMonths,
        },
        holdingPeriod: this.holdingPeriods.of(lotsById.get(slot.instrumentId) ?? [], asOf),
      };
    });

    return Ok({
      asOf: asOf.toISO(),
      candidates,
      slots,
      chart,
      otherCurrency: slots.filter((slot) => excluded.some((one) => one.instrumentId === slot.instrumentId)),
      reportingCode,
      sections: this.tableBuilder.build(facts),
    });
  }
}
