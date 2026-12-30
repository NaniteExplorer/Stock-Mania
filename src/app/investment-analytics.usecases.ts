/**
 * ViewInvestmentAnalytics — `/investments/analysis` (investments-v3 phase 6,
 * `_architecture/requirements/investments-v3/analytics.md`).
 *
 * One `asOf`. Reads the phase 1 returns view, stored daily bars, the stored target
 * allocation, the stored CPI series and open lots, and returns one read-only view.
 * Nothing is written (D6). Every figure without a source is `Unavailable` with a code (D4).
 */
import { Ok, type AppError, type Result, type UseCase, type UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import { groupLabel, type AssetGroup } from "@/domain/asset-groups";
import type { CpiPoint } from "@/domain/cpi-series";
import type { InstrumentRepository, MarketInstrument } from "@/domain/instruments";
import {
  AllocationDriftBuilder,
  HoldingCorrelationMatrix,
  HoldingVolatilityEstimator,
  LongTermLotTimeline,
  RealReturnDeflator,
  ReturnMoverRanker,
  ReturnWaterfallBuilder,
  type AllocationDrift,
  type ClosingSeries,
  type CorrelationMatrix,
  type LongTermPeriodResolver,
  type Measured,
  type RealReturn,
  type ReturnMovers,
  type ReturnWaterfall,
  type TurningLongTermLot,
  type Unavailable,
} from "@/domain/investment-analytics";
import { InvestmentScoreCalculator, type InvestmentScore } from "@/domain/investment-score";
import type { TargetAllocation, Xirr } from "@/domain/portfolio";
import { RegimeRegistry, type TaxRegime } from "@/domain/tax";
import type { InvestmentAnalysisInput, InvestmentAnalysisOutput } from "./investment-analysis.usecases";
import type { InvestmentReturnsView, LifetimeLotCostReader } from "./investment-returns.usecases";

/* ═══ Ports (structural, so the existing use cases plug in unchanged) ═══ */

export interface InvestmentReturnsSource {
  execute(input: { userId: UserId; asOf: CalendarDate }): Promise<Result<InvestmentReturnsView, AppError>>;
}
export interface DailyBarAnalysisSource {
  execute(input: InvestmentAnalysisInput): Promise<InvestmentAnalysisOutput>;
}
export interface TargetAllocationSource {
  execute(input: { readonly userId: UserId }): Promise<Result<TargetAllocation | null, AppError>>;
}
export interface CpiSeriesSource {
  execute(input: { readonly userId: UserId }): Promise<Result<readonly CpiPoint[], AppError>>;
}

/* ═══ Output ══════════════════════════════════════════════════════════ */

const unavailableBecause = (code: string, reason: string): Unavailable => Object.freeze({ ok: false, code, reason });

export const TWR_UNAVAILABLE = unavailableBecause(
  "TWR_BOUNDARY_VALUATIONS_UNAVAILABLE",
  "Daily portfolio valuations are not stored, so time-weighted returns, monthly returns, rolling returns, drawdown and portfolio volatility cannot be measured.",
);
export const BENCHMARK_UNAVAILABLE = unavailableBecause(
  "BENCHMARK_MIRROR_UNAVAILABLE",
  "No benchmark index series is stored, so a same-cash-flow comparison cannot be made.",
);
export const LOOK_THROUGH_UNAVAILABLE = unavailableBecause(
  "FUND_HOLDINGS_SOURCE_UNAVAILABLE",
  "Blocked: there is no fund-holdings data source, so funds cannot be looked through to the companies they hold.",
);
export const SECTOR_UNAVAILABLE = unavailableBecause(
  "SECTOR_DATA_UNAVAILABLE",
  "Instruments carry no sector or issuer classification, so exposure is shown by asset class of direct holdings only.",
);
export const SCORE_HISTORY_UNAVAILABLE = unavailableBecause(
  "SCORE_HISTORY_NOT_STORED",
  "Scores are not stored over time yet, so there is no history or change to show.",
);

export interface ExposureSlice {
  readonly id: AssetGroup;
  readonly label: string;
  readonly value: Money;
  readonly weightPct: number;
  readonly holdings: readonly { readonly label: string; readonly weightPct: number }[];
}

export interface RiskReturnPoint {
  readonly instrumentId: string;
  readonly label: string;
  readonly assetGroup: AssetGroup;
  readonly volatilityPct: number;
  /** Active XIRR (open lots only), percent. */
  readonly activeXirrPct: number;
}

export interface InvestmentAnalyticsView {
  readonly asOf: CalendarDate;
  readonly heldCount: number;
  readonly kpis: {
    /** All external flows + linked income. */
    readonly lifetimeXirr: Measured<number>;
    /** Open lots only. */
    readonly activeXirr: Measured<number>;
    readonly realXirr: Measured<RealReturn>;
    readonly totalReturn: Measured<Money>;
    readonly totalReturnRate: Measured<number>;
    /** Realised gain net of every charge (not the taxable figure). */
    readonly realisedNet: Measured<Money>;
    /** FIFO cost of the units still held (F27 "invested"). */
    readonly openCost: Measured<Money>;
    /** F27: unrealised gain ÷ cost of units held, fraction. */
    readonly absoluteReturn: Measured<number>;
    /** The parts of total returns; market value counts held units only (D1). */
    readonly breakdown: Measured<{ readonly marketValue: Money; readonly unrealised: Money; readonly realisedNet: Money; readonly income: Money }>;
    readonly twr: Unavailable;
    readonly vsBenchmark: Unavailable;
    readonly volatility: Unavailable;
    readonly sharpe: Unavailable;
  };
  /** Dividends the ledger cannot link: listed as a notice, never added to totals. */
  readonly unlinkedIncome: { readonly count: number; readonly amounts: readonly Money[] };
  readonly waterfall: Measured<ReturnWaterfall>;
  readonly movers: ReturnMovers;
  readonly monthlyReturns: Unavailable;
  readonly rollingReturn: Unavailable;
  readonly drawdown: Unavailable;
  readonly longTerm: Measured<{ readonly lots: readonly TurningLongTermLot[]; readonly horizonDays: number }>;
  readonly exposure: readonly ExposureSlice[];
  readonly lookThrough: Unavailable;
  readonly sector: Unavailable;
  readonly drift: Measured<AllocationDrift>;
  readonly riskReturn: { readonly points: readonly RiskReturnPoint[]; readonly skipped: readonly string[] };
  readonly correlation: Measured<CorrelationMatrix>;
  readonly score: InvestmentScore;
  readonly scoreHistory: Unavailable;
}

/* ═══ Collaborators ═══════════════════════════════════════════════════ */

/** Long-term months from the regime in force on `asOf` and each instrument's tax category. */
export class RegimeLongTermPeriodResolver implements LongTermPeriodResolver {
  constructor(private readonly instruments: ReadonlyMap<string, MarketInstrument>, private readonly regime: TaxRegime) {}

  monthsFor(instrumentId: string): number | null {
    const instrument = this.instruments.get(instrumentId);
    if (!instrument) return null;
    const profile = instrument.taxProfile();
    const days = this.regime.longTermDaysFor(profile.category);
    return days === null ? null : Math.round((days * 12) / 365);
  }
}

export interface InvestmentAnalyticsCalculators {
  readonly waterfall: ReturnWaterfallBuilder;
  readonly movers: ReturnMoverRanker;
  readonly drift: AllocationDriftBuilder;
  readonly volatility: HoldingVolatilityEstimator;
  readonly correlation: HoldingCorrelationMatrix;
  readonly deflator: RealReturnDeflator;
  readonly score: InvestmentScoreCalculator;
  readonly regimes: RegimeRegistry;
}

export class StandardAnalyticsCalculators {
  static create(): InvestmentAnalyticsCalculators {
    return Object.freeze({
      waterfall: new ReturnWaterfallBuilder(),
      movers: new ReturnMoverRanker(5),
      drift: new AllocationDriftBuilder(),
      volatility: new HoldingVolatilityEstimator(),
      correlation: new HoldingCorrelationMatrix(),
      deflator: new RealReturnDeflator(),
      score: InvestmentScoreCalculator.standard(),
      regimes: new RegimeRegistry(),
    });
  }
}

const CORRELATION_LIMIT = 5;
const LONG_TERM_HORIZON_DAYS = 120;
const RISK_WINDOW_DAYS = 1095;
const ASSET_GROUP_IDS: ReadonlySet<string> = new Set(["EQUITY", "FUNDS", "FIXED_INCOME", "DIGITAL_METALS", "REAL_ESTATE", "CRYPTO", "DERIVATIVES"]);

/* ═══ Use case ════════════════════════════════════════════════════════ */

export class ViewInvestmentAnalytics implements UseCase<{ userId: UserId; asOf: CalendarDate }, InvestmentAnalyticsView> {
  constructor(
    private readonly returns: InvestmentReturnsSource,
    private readonly bars: DailyBarAnalysisSource,
    private readonly targets: TargetAllocationSource,
    private readonly cpi: CpiSeriesSource,
    private readonly lotCosts: LifetimeLotCostReader,
    private readonly instruments: InstrumentRepository,
    private readonly calc: InvestmentAnalyticsCalculators = StandardAnalyticsCalculators.create(),
  ) {}

  async execute(input: { userId: UserId; asOf: CalendarDate }): Promise<Result<InvestmentAnalyticsView, AppError>> {
    const { userId, asOf } = input;
    const [returns, bars, target, cpi, lots, listed] = await Promise.all([
      this.returns.execute(input),
      this.bars.execute({ userId, from: asOf.plusDays(-(RISK_WINDOW_DAYS - 1)), through: asOf }),
      this.targets.execute({ userId }),
      this.cpi.execute({ userId }),
      this.lotCosts.costInByInstrument(userId, asOf),
      this.instruments.list(userId, { includeClosed: true }),
    ]);
    if (!returns.ok) return returns;
    const view = returns.value;
    const known = new Map(listed.map((instrument) => [instrument.id.value, instrument]));

    /* Held worth: open units only (D1). */
    const heldPositions = view.byInstrument.filter((p) => p.isHeld);
    const valued = heldPositions.flatMap((p) => (p.statement.ok ? [{ p, value: p.statement.value.heldMarketValue }] : []));
    const worth = Money.total(valued.map((v) => v.value), Currency.reporting).toApproximateNumber();
    const weightOf = (value: Money) => (worth > 0 ? value.toApproximateNumber() / worth : 0);

    /* Exposure by asset group (direct holdings only). */
    const groups = new Map<AssetGroup, { value: Money; holdings: { label: string; weightPct: number }[] }>();
    for (const v of valued) {
      const entry = groups.get(v.p.assetGroup) ?? { value: Money.zero(Currency.reporting), holdings: [] };
      entry.value = entry.value.plus(v.value);
      entry.holdings.push({ label: v.p.label, weightPct: weightOf(v.value) * 100 });
      groups.set(v.p.assetGroup, entry);
    }
    const exposure: ExposureSlice[] = [...groups.entries()]
      .filter(([, entry]) => entry.value.isPositive)
      .map(([id, entry]) => Object.freeze({
        id,
        label: groupLabel(id),
        value: entry.value,
        weightPct: weightOf(entry.value) * 100,
        holdings: Object.freeze(entry.holdings.sort((a, b) => b.weightPct - a.weightPct)),
      }))
      .sort((a, b) => b.weightPct - a.weightPct);

    /* Allocation drift against the stored target. */
    const drift: Measured<AllocationDrift> = !target.ok
      ? unavailableBecause("TARGET_ALLOCATION_UNREADABLE", target.error.message)
      : this.calc.drift.build(
          valued.map((v) => ({ instrumentId: v.p.instrumentId, assetGroup: v.p.assetGroup, value: v.value })),
          target.value?.shares ?? [],
          (id) => known.get(id)?.symbol ?? (ASSET_GROUP_IDS.has(id) ? groupLabel(id as AssetGroup) : id),
        );

    /* Lots turning long-term. */
    let longTerm: InvestmentAnalyticsView["longTerm"];
    try {
      const timeline = new LongTermLotTimeline(new RegimeLongTermPeriodResolver(known, this.calc.regimes.forDate(asOf)), LONG_TERM_HORIZON_DAYS);
      const heldIds = new Set(heldPositions.map((p) => p.instrumentId));
      const open = [...lots.entries()].flatMap(([instrumentId, list]) => (heldIds.has(instrumentId)
        ? list.map((lot) => ({ lotId: lot.lotId, instrumentId, label: known.get(instrumentId)?.symbol ?? instrumentId, acquiredOn: lot.acquiredOn, openCost: lot.openCost }))
        : []));
      longTerm = { ok: true, value: Object.freeze({ lots: timeline.build(open, asOf), horizonDays: timeline.horizon }) };
    } catch (error) {
      longTerm = unavailableBecause("NO_TAX_REGIME", (error as Error).message);
    }

    /* Per-holding risk from stored closes. */
    const seriesById = new Map<string, ClosingSeries>(bars.rows.map((row) => [row.instrumentId, {
      instrumentId: row.instrumentId,
      label: row.symbol,
      closes: row.series.map((bar) => ({ on: bar.on, close: Number(bar.close) })),
    }]));
    const points: RiskReturnPoint[] = [];
    const skipped: string[] = [];
    for (const p of heldPositions) {
      const series = seriesById.get(p.instrumentId);
      const vol = series ? this.calc.volatility.estimate(series) : null;
      const rate = xirrFraction(p.activeXirr);
      if (!vol || !vol.ok || !rate.ok) {
        skipped.push(p.label);
        continue;
      }
      points.push(Object.freeze({ instrumentId: p.instrumentId, label: p.label, assetGroup: p.assetGroup, volatilityPct: vol.value, activeXirrPct: rate.value * 100 }));
    }
    const topSeries = [...valued]
      .sort((a, b) => (a.value.minor === b.value.minor ? 0 : a.value.minor < b.value.minor ? 1 : -1))
      .flatMap((v) => {
        const series = seriesById.get(v.p.instrumentId);
        return series && series.closes.length > 0 ? [series] : [];
      })
      .slice(0, CORRELATION_LIMIT);
    const correlation: Measured<CorrelationMatrix> = topSeries.length < 2
      ? unavailableBecause("INSUFFICIENT_BARS", "Fewer than two held instruments have stored daily bars.")
      : { ok: true, value: this.calc.correlation.build(topSeries) };

    /* KPIs. */
    const lifetimeXirr = xirrFraction(view.lifetimeXirr);
    const firstFlow = view.lifetimeXirr.ok
      ? view.lifetimeXirr.flows.reduce<CalendarDate | null>((first, f) => (!first || f.on.isBefore(first) ? f.on : first), null)
      : null;
    const realXirr: Measured<RealReturn> = !lifetimeXirr.ok
      ? lifetimeXirr
      : !cpi.ok
        ? unavailableBecause("CPI_SERIES_UNAVAILABLE", cpi.error.message)
        : firstFlow === null
          ? unavailableBecause("CPI_SERIES_UNAVAILABLE", "No dated cash flows.")
          : this.calc.deflator.deflate(lifetimeXirr.value, cpi.value, firstFlow, asOf);

    const statement = view.statement;
    const blocked: Unavailable = statement.ok ? unavailableBecause("", "") : unavailableBecause(statement.error.code, statement.error.message);
    const rate = statement.ok ? statement.value.totalReturnRate : null;

    const score = this.calc.score.score({
      holdingWeights: valued.map((v) => weightOf(v.value)),
      valuedShare: heldPositions.length > 0 ? valued.length / heldPositions.length : 0,
      assetGroupCount: exposure.length,
      maxAbsDriftPts: drift.ok ? drift.value.maxAbsDriftPts : null,
      sharpe: null,
      drawdownVsMarket: null,
      weightedTerPct: null,
      longTermRealisedShare: null,
      scheduledContributionOnTime: null,
    });

    return Ok(Object.freeze({
      asOf,
      heldCount: heldPositions.length,
      kpis: Object.freeze({
        lifetimeXirr,
        activeXirr: xirrFraction(view.activeXirr),
        realXirr,
        totalReturn: statement.ok ? { ok: true as const, value: statement.value.totalReturn } : blocked,
        totalReturnRate: !statement.ok
          ? blocked
          : rate === null
            ? unavailableBecause("NOTHING_BOUGHT", "Nothing was ever bought.")
            : { ok: true as const, value: rate.toApproximateNumber() / 100 },
        realisedNet: statement.ok ? { ok: true as const, value: statement.value.realisedGain } : blocked,
        openCost: statement.ok ? { ok: true as const, value: statement.value.openCost } : blocked,
        absoluteReturn: !statement.ok
          ? blocked
          : statement.value.absoluteReturn === null
            ? unavailableBecause("NOTHING_HELD", "Nothing is held, so there is no cost of units held.")
            : { ok: true as const, value: statement.value.absoluteReturn.toApproximateNumber() / 100 },
        breakdown: !statement.ok
          ? blocked
          : { ok: true as const, value: Object.freeze({ marketValue: statement.value.heldMarketValue, unrealised: statement.value.unrealisedGain, realisedNet: statement.value.realisedGain, income: statement.value.income }) },
        twr: TWR_UNAVAILABLE,
        vsBenchmark: BENCHMARK_UNAVAILABLE,
        volatility: TWR_UNAVAILABLE,
        sharpe: TWR_UNAVAILABLE,
      }),
      unlinkedIncome: Object.freeze({
        count: view.dataQuality.unlinkedIncome.length,
        amounts: Object.freeze(view.dataQuality.unlinkedIncome.map((u) => u.amount)),
      }),
      waterfall: this.calc.waterfall.build(view.byAssetGroup),
      movers: this.calc.movers.rank(view.byInstrument),
      monthlyReturns: TWR_UNAVAILABLE,
      rollingReturn: TWR_UNAVAILABLE,
      drawdown: TWR_UNAVAILABLE,
      longTerm,
      exposure: Object.freeze(exposure),
      lookThrough: LOOK_THROUGH_UNAVAILABLE,
      sector: SECTOR_UNAVAILABLE,
      drift,
      riskReturn: Object.freeze({ points: Object.freeze(points), skipped: Object.freeze(skipped) }),
      correlation,
      score,
      scoreHistory: SCORE_HISTORY_UNAVAILABLE,
    }));
  }
}

function xirrFraction(x: Xirr): Measured<number> {
  return x.ok ? { ok: true, value: x.rate.percent.toApproximateNumber() / 100 } : { ok: false, code: x.reason, reason: x.because };
}
