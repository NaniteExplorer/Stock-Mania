/**
 * Domain › Platform (e.g. Equity › Groww): what is held there, its returns kept apart
 * from its worth (P16), each holding's FIFO lots, and the platform grade.
 *
 * One `asOf` feeds every source, so the page reads one snapshot. Read-only.
 */
import { Err, NotFoundError, Ok, type AppError, type Result } from "@/core/kernel";
import type { Money } from "@/core/money";
import { Quantity, type Percentage } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import { ASSET_GROUPS, groupLabel, groupOf, type AssetGroup } from "@/domain/asset-groups";
import { institutionKindLabel } from "@/domain/institutions";
import type { ReturnAttributionAggregator, InvestmentReturnStatement } from "@/domain/investment-returns";
import type { Disposal, Lot } from "@/domain/lots";
import { InstrumentId } from "@/domain/instruments";
import type { InstrumentReturn } from "@/app/investment-returns.usecases";
import type { ValuedPosition } from "@/app/investing.usecases";
import type { PlatformChargeLedger } from "./platform-charge-ledger";
import type { PlatformGrade, PlatformGradeCalculator } from "./platform-grade-calculator";
import type { PlatformLotLadder, PlatformLotLadderBuilder } from "./platform-lot-ladder-builder";
import type { PlatformPositionMetrics } from "./platform-position-metrics";
import type { PlatformYearReturnsCalculator } from "./platform-year-returns";
import {
  UNASSIGNED_PLATFORM,
  type LongTermThresholdPolicy,
  type PlatformDirectory,
  type PlatformIncomeSource,
  type PlatformLotSource,
  type PlatformReadInput,
  type PlatformReturnsSource,
  type PlatformValuationSource,
  type Sourced,
} from "./platform-ports";

export type PlatformHoldingSort = "rating" | "value" | "return" | "name";

export interface PlatformHoldingsQuery extends PlatformReadInput {
  readonly platformId: string;
  readonly group: AssetGroup | null;
  readonly sort: PlatformHoldingSort;
}

export interface PlatformSwitchOption {
  readonly platformId: string;
  readonly name: string;
  readonly isUnassigned: boolean;
  readonly heldValue: Sourced<Money>;
  readonly current: boolean;
}

export interface PlatformHoldingRow {
  readonly instrumentId: string;
  readonly name: string;
  readonly symbol: string;
  readonly groupLabel: string;
  readonly quantity: Quantity;
  /** Native: FIFO remaining cost ÷ remaining quantity (P16). */
  readonly averageCost: Money | null;
  /** Native last price implied by market value ÷ quantity. */
  readonly lastPrice: Money | null;
  readonly isStale: boolean;
  readonly heldValue: Sourced<Money>;
  readonly unrealised: Sourced<Money>;
  readonly unrealisedRate: Percentage | null;
  readonly realised: Sourced<Money>;
  readonly income: Sourced<Money>;
  readonly weight: number | null;
  readonly ladder: PlatformLotLadder;
  /** Distinct sale dates (a disposal row carries no sell-trade id). */
  readonly sales: number;
  readonly unitsSold: Quantity | null;
  readonly rating: Sourced<string>;
}

export interface PlatformConcentrationSlice {
  readonly label: string;
  readonly percent: number;
}

export interface PlatformHoldingsView {
  readonly asOf: CalendarDate;
  readonly platformId: string;
  readonly platformName: string;
  readonly isUnassigned: boolean;
  readonly kindLabel: string | null;
  readonly group: AssetGroup | null;
  readonly groupLabel: string | null;
  readonly groups: readonly { readonly group: AssetGroup; readonly label: string; readonly holdings: number }[];
  readonly switcher: readonly PlatformSwitchOption[];
  readonly domainValue: Sourced<Money>;
  readonly holdings: readonly PlatformHoldingRow[];
  readonly heldValue: Sourced<Money>;
  readonly openCost: Sourced<Money>;
  readonly unrealised: Sourced<Money>;
  readonly unrealisedRate: Sourced<Percentage>;
  readonly realised: Sourced<Money>;
  readonly income: Sourced<Money>;
  readonly totalReturn: Sourced<Money>;
  readonly totalReturnRate: Sourced<Percentage>;
  readonly xirr: Sourced<Percentage>;
  readonly chargesInYear: Sourced<Money>;
  /** Disposals inside the FY, net of charges: profit tracking, not worth (P16). */
  readonly realisedInYear: Sourced<Money>;
  readonly dividendsInYear: Sourced<Money>;
  /** Latest buy or sale on record here; Kosh has no broker sync, so this stands in for "last sync". */
  readonly lastTradeOn: CalendarDate | null;
  /** Sector split; instruments carry no sector classification yet. */
  readonly sectors: Sourced<readonly PlatformConcentrationSlice[]>;
  readonly yearLabel: string;
  readonly dayChange: Sourced<Money>;
  readonly alpha: Sourced<Money>;
  readonly grade: PlatformGrade;
  readonly latestPricedOn: CalendarDate | null;
  readonly staleCount: number;
  readonly unpricedCount: number;
  readonly concentration: readonly PlatformConcentrationSlice[];
  readonly scorecard: Sourced<never>;
}

const INCEPTION = CalendarDate.parse("1900-01-01");
const NO_RATING = "No scorecard source yet: Kosh ratings need public price and filing data the analytics track has not shipped";
const NO_SECTOR = "Instruments carry no sector classification yet (no fundamentals feed), so the split is shown by holding";
const NO_XIRR = "There is no per-platform XIRR yet; the portfolio XIRR is on Investments";

export class PlatformHoldingsReader {
  constructor(
    private readonly returns: PlatformReturnsSource,
    private readonly valuation: PlatformValuationSource,
    private readonly lots: PlatformLotSource,
    private readonly directory: PlatformDirectory,
    private readonly threshold: LongTermThresholdPolicy,
    private readonly aggregator: ReturnAttributionAggregator,
    private readonly grader: PlatformGradeCalculator,
    private readonly charges: PlatformChargeLedger,
    private readonly ladders: PlatformLotLadderBuilder,
    private readonly metrics: PlatformPositionMetrics,
    private readonly incomes: PlatformIncomeSource,
    private readonly yearReturns: PlatformYearReturnsCalculator,
  ) {}

  async execute(query: PlatformHoldingsQuery): Promise<Result<PlatformHoldingsView, AppError>> {
    const { userId, asOf } = query;
    const [returns, valuation, platforms, disposals, receipts] = await Promise.all([
      this.returns.execute({ userId, asOf }),
      this.valuation.execute({ userId, asOf }),
      this.directory.list(userId, { includeArchived: true }),
      this.lots.disposalsWithin(userId, INCEPTION, asOf),
      this.incomes.listLinked(userId, asOf),
    ]);
    if (!returns.ok) return returns;
    if (!valuation.ok) return valuation;

    const isUnassigned = query.platformId === UNASSIGNED_PLATFORM;
    const platform = platforms.find((p) => p.id.value === query.platformId) ?? null;
    if (!platform && !isUnassigned) return Err(new NotFoundError("Platform", query.platformId));

    const keyOf = (position: ValuedPosition) => position.instrument.institutionId?.value ?? UNASSIGNED_PLATFORM;
    const inGroup = (position: ValuedPosition) => query.group === null || groupOf(position.instrument) === query.group;
    const allHeld = valuation.value.valued;
    const onPlatform = allHeld.filter((p) => keyOf(p) === query.platformId);
    const scoped = onPlatform.filter(inGroup);

    const platformKey = isUnassigned ? null : query.platformId;
    const platformReturns = returns.value.byInstrument.filter((r) => r.platformId === platformKey);
    const scopedReturns = platformReturns.filter((r) => query.group === null || r.assetGroup === query.group);
    const returnFor = new Map(returns.value.byInstrument.map((r) => [r.instrumentId, r]));

    // Lots of every instrument with history on this platform (closed ones carry charges too).
    const lotEntries = await Promise.all(platformReturns.map(async (r) => {
      const held = onPlatform.find((p) => p.instrumentId.value === r.instrumentId);
      const lots = held ? await this.lots.allLots(userId, held.instrumentId) : await this.lotsById(userId, r.instrumentId);
      return [r.instrumentId, lots] as const;
    }));
    const lotsFor = new Map<string, readonly Lot[]>(lotEntries);
    const disposalsFor = this.groupDisposals(disposals);
    const year = FinancialYear.containing(asOf);
    const collect = (ids: readonly string[]) => ({
      lots: ids.flatMap((id) => lotsFor.get(id) ?? []),
      disposals: ids.flatMap((id) => disposalsFor.get(id) ?? []),
    });
    const scopedFlows = collect(scopedReturns.map((r) => r.instrumentId));
    const platformFlows = collect(platformReturns.map((r) => r.instrumentId));
    const scopedCharges = this.charges.summarise(scopedFlows.lots, scopedFlows.disposals, year);
    const platformCharges = this.charges.summarise(platformFlows.lots, platformFlows.disposals, year);

    const scopedIds = new Set(scopedReturns.map((r) => r.instrumentId));
    const realisedInYear = this.yearReturns.realisedInYear(scopedFlows.disposals, year);
    const dividendsInYear = this.yearReturns.dividendsInYear(receipts, scopedIds, year);
    const lastTradeOn = this.yearReturns.latestTradeOn(scopedFlows.lots.map((l) => l.acquiredOn), scopedFlows.disposals.map((d) => d.disposedOn));
    const statement = this.aggregator.total(scopedReturns);
    const heldValue = this.metrics.heldValue(scoped);
    const fromStatement = <T>(pick: (s: InvestmentReturnStatement) => T, rule: string): Sourced<T> =>
      statement.ok ? { ok: true, value: pick(statement.value), rule } : { ok: false, reason: statement.error.message };
    const rateFrom = (rate: Sourced<Percentage | null>, reason: string): Sourced<Percentage> =>
      !rate.ok ? rate : rate.value === null ? { ok: false, reason } : { ok: true, value: rate.value, rule: rate.rule };

    const holdings = this.sortRows(
      scoped.map((position) => this.row(position, returnFor.get(position.instrumentId.value) ?? null, lotsFor.get(position.instrumentId.value) ?? [], disposalsFor.get(position.instrumentId.value) ?? [], heldValue, asOf)),
      query.sort,
    );

    const total = returns.value.statement;
    const platformRow = returns.value.byPlatform.find((row) => row.key === platformKey) ?? null;
    const sharePercent: Sourced<number> = !total.ok
      ? { ok: false, reason: total.error.message }
      : !platformRow || !platformRow.statement.ok
        ? { ok: false, reason: platformRow && !platformRow.statement.ok ? platformRow.statement.error.message : "Nothing held here" }
        : this.sourcedPercent(platformRow.statement.value.heldMarketValue, total.value.heldMarketValue, "platform-share-of-investments");

    const groupsHere = ASSET_GROUPS
      .map((group) => ({ group, label: groupLabel(group), holdings: onPlatform.filter((p) => groupOf(p.instrument) === group).length }))
      .filter((g) => g.holdings > 0);

    const switchable = allHeld.filter(inGroup);
    const switchKeys = [...new Set(switchable.map(keyOf))];
    const nameOf = (key: string) => (key === UNASSIGNED_PLATFORM ? "Unassigned" : platforms.find((p) => p.id.value === key)?.name ?? "Unknown platform");
    const switcher = switchKeys
      .map((key) => ({
        platformId: key,
        name: nameOf(key),
        isUnassigned: key === UNASSIGNED_PLATFORM,
        heldValue: this.metrics.heldValue(switchable.filter((p) => keyOf(p) === key)),
        current: key === query.platformId,
      }))
      .sort((a, b) => Number((b.heldValue.ok ? b.heldValue.value.minor : 0n) - (a.heldValue.ok ? a.heldValue.value.minor : 0n)));

    return Ok(Object.freeze<PlatformHoldingsView>({
      asOf,
      platformId: query.platformId,
      platformName: platform?.name ?? "Unassigned",
      isUnassigned,
      kindLabel: platform ? institutionKindLabel(platform.kind) : null,
      group: query.group,
      groupLabel: query.group ? groupLabel(query.group) : null,
      groups: groupsHere,
      switcher,
      domainValue: this.metrics.heldValue(switchable),
      holdings,
      heldValue,
      openCost: fromStatement((s) => s.openCost, "fifo-cost-of-open-lots"),
      unrealised: fromStatement((s) => s.unrealisedGain, "market-value-less-open-cost"),
      unrealisedRate: rateFrom(fromStatement((s) => s.absoluteReturn, "unrealised-over-open-cost"), "Nothing held, so there is no open cost"),
      realised: fromStatement((s) => s.realisedGain, "fifo-disposals-net-of-charges"),
      income: fromStatement((s) => s.income, "instrument-linked-receipts"),
      totalReturn: fromStatement((s) => s.totalReturn, "unrealised-plus-realised-plus-income"),
      totalReturnRate: rateFrom(fromStatement((s) => s.totalReturnRate, "total-return-over-lifetime-cost-in"), "Nothing was ever bought here"),
      xirr: { ok: false, reason: NO_XIRR },
      chargesInYear: scopedCharges.chargesInYear,
      realisedInYear,
      dividendsInYear,
      lastTradeOn,
      sectors: { ok: false, reason: NO_SECTOR },
      yearLabel: year.label,
      dayChange: { ok: false, reason: "Day change needs the previous close, which the valuation does not carry yet" },
      alpha: { ok: false, reason: "Alpha needs a benchmark mirror of these buys, which no data source provides yet" },
      grade: this.grader.grade({
        freshShare: this.metrics.freshShare(onPlatform),
        chargesPercent: this.charges.percentOf(platformCharges.lifetimeCharges, platformCharges.lifetimeCostIn),
        sharePercent,
      }),
      latestPricedOn: this.metrics.latestPricedOn(scoped),
      staleCount: scoped.filter((p) => p.isStale).length,
      unpricedCount: scoped.filter((p) => p.reportingMarketValue === null).length,
      concentration: this.concentration(holdings),
      scorecard: { ok: false, reason: "The holding scorecard needs public price and filing data (valuation, financial health, red flags) that Kosh does not ingest yet" },
    }));
  }

  private row(
    position: ValuedPosition,
    returns: InstrumentReturn | null,
    lots: readonly Lot[],
    disposals: readonly Disposal[],
    platformValue: Sourced<Money>,
    asOf: CalendarDate,
  ): PlatformHoldingRow {
    const statement = returns?.statement ?? null;
    const gap = (reason: string): Sourced<Money> => ({ ok: false, reason });
    const pick = (fn: (s: InvestmentReturnStatement) => Money, rule: string): Sourced<Money> =>
      !statement ? gap("No returns record for this holding") : statement.ok ? { ok: true, value: fn(statement.value), rule } : gap(statement.error.message);
    const heldValue = pick((s) => s.heldMarketValue, "held-units-at-market");
    const weight = heldValue.ok && platformValue.ok ? this.metrics.percent(heldValue.value, platformValue.value) : null;
    const lastPrice = position.marketValue && position.quantity.isPositive ? position.quantity.perUnit(position.marketValue, "HALF_EVEN") : null;
    return Object.freeze<PlatformHoldingRow>({
      instrumentId: position.instrumentId.value,
      name: position.instrument.name,
      symbol: position.instrument.symbol,
      groupLabel: groupLabel(groupOf(position.instrument)),
      quantity: position.quantity,
      averageCost: position.averageCostPerUnit,
      lastPrice,
      isStale: position.isStale,
      heldValue,
      unrealised: pick((s) => s.unrealisedGain, "market-value-less-open-cost"),
      unrealisedRate: statement?.ok ? statement.value.absoluteReturn : null,
      realised: pick((s) => s.realisedGain, "fifo-disposals-net-of-charges"),
      income: pick((s) => s.income, "instrument-linked-receipts"),
      weight,
      ladder: this.ladders.build({
        lots,
        positionQuantity: position.quantity,
        positionMarketValue: position.marketValue,
        longTermDays: this.threshold.daysFor(position.instrument, asOf),
        asOf,
      }),
      sales: new Set(disposals.map((d) => `${d.disposedOn.toISO()}`)).size,
      unitsSold: disposals.length > 0 ? Quantity.sum(disposals.map((d) => d.quantity)) : null,
      rating: { ok: false, reason: NO_RATING },
    });
  }

  private sortRows(rows: PlatformHoldingRow[], sort: PlatformHoldingSort): readonly PlatformHoldingRow[] {
    const minor = (value: Sourced<Money>) => (value.ok ? value.value.minor : -(2n ** 62n));
    const order: Record<PlatformHoldingSort, (a: PlatformHoldingRow, b: PlatformHoldingRow) => number> = {
      value: (a, b) => Number(minor(b.heldValue) - minor(a.heldValue)) || a.name.localeCompare(b.name),
      return: (a, b) => (b.unrealisedRate?.toScaledNumber() ?? -Infinity) - (a.unrealisedRate?.toScaledNumber() ?? -Infinity) || a.name.localeCompare(b.name),
      name: (a, b) => a.name.localeCompare(b.name),
      // Ratings come from the scorecard; rows without one fall back to value order.
      rating: (a, b) => (b.rating.ok ? 1 : 0) - (a.rating.ok ? 1 : 0) || (a.rating.ok && b.rating.ok ? a.rating.value.localeCompare(b.rating.value) : 0) || Number(minor(b.heldValue) - minor(a.heldValue)) || a.name.localeCompare(b.name),
    };
    return Object.freeze([...rows].sort(order[sort]));
  }

  private concentration(rows: readonly PlatformHoldingRow[]): readonly PlatformConcentrationSlice[] {
    const weighted = rows.filter((row) => row.weight !== null).sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
    if (weighted.length !== rows.length || weighted.length === 0) return [];
    const top = weighted.slice(0, 4).map((row) => ({ label: row.name, percent: row.weight ?? 0 }));
    const rest = weighted.slice(4).reduce((sum, row) => sum + (row.weight ?? 0), 0);
    return Object.freeze(rest > 0 ? [...top, { label: "Other", percent: Math.round(rest * 100) / 100 }] : top);
  }

  private sourcedPercent(part: Money, whole: Money, rule: string): Sourced<number> {
    const value = this.metrics.percent(part, whole);
    return value === null ? { ok: false, reason: "Nothing of value is held anywhere" } : { ok: true, value, rule };
  }

  private groupDisposals(disposals: readonly Disposal[]): Map<string, Disposal[]> {
    const out = new Map<string, Disposal[]>();
    for (const d of disposals) {
      const list = out.get(d.instrumentId.value) ?? [];
      list.push(d);
      out.set(d.instrumentId.value, list);
    }
    return out;
  }

  /** A closed instrument: its lots are still read by id for lifetime charges. */
  private async lotsById(userId: PlatformReadInput["userId"], instrumentId: string): Promise<readonly Lot[]> {
    return this.lots.allLots(userId, InstrumentId.from(instrumentId));
  }
}

