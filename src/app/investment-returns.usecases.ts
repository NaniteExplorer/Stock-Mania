/**
 * ViewInvestmentReturns — the Phase 1 returns model (investments-v3-returns-and-analytics.md).
 *
 * One `asOf`, one valuation call: held value and open cost come from `ValuePortfolio`,
 * realised gain from the FIFO disposals, income from receipts linked to an instrument,
 * lifetime cost-in from every lot ever acquired. Worth never reads anything here except
 * `worthContribution` (= held market value, D1). Read-only: nothing is written.
 */
import { Err, Ok, type AppError, type Result, type UseCase, type UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { groupOf } from "@/domain/asset-groups";
import type { InstitutionRepository } from "@/domain/institutions";
import type { InstrumentRepository, MarketInstrument } from "@/domain/instruments";
import type { Disposal, LotRepository } from "@/domain/lots";
import type { Cashflow, Xirr } from "@/domain/portfolio";
import {
  AssetGroupAttributionKey,
  InvestmentReturnError,
  InvestmentReturnStatement,
  PlatformAttributionKey,
  type ActiveXirrFlowBuilder,
  type AttributablePosition,
  type AttributionRow,
  type ClosedInstrumentHistory,
  type OpenLotCost,
  type PastHolding,
  type PastHoldingSummariser,
  type ReturnAttributionAggregator,
  type XirrCalculator,
} from "@/domain/investment-returns";
import type { AssetGroup } from "@/domain/asset-groups";
import type { PortfolioReturns, ValuePortfolio, ValuePortfolioInput, ValuedPosition } from "./investing.usecases";

/* ═══ Ports ═══════════════════════════════════════════════════════════ */

/** A receipt the ledger links to one instrument. Native currency, gross of TDS. */
export interface LinkedIncome {
  readonly sourceTransactionId: string;
  readonly instrumentId: string;
  readonly kind: "DIVIDEND" | "INTEREST";
  readonly on: CalendarDate;
  readonly amount: Money;
}

/** A dividend the ledger cannot link to any instrument. Listed, never guessed (AC6). */
export interface UnlinkedIncome {
  readonly sourceTransactionId: string;
  readonly kind: "DIVIDEND" | "INTEREST";
  readonly on: CalendarDate;
  readonly amount: Money;
  readonly description: string;
}

export interface InvestmentIncomeReader {
  listLinked(userId: UserId, through: CalendarDate): Promise<readonly LinkedIncome[]>;
  listUnlinked(userId: UserId, through: CalendarDate): Promise<readonly UnlinkedIncome[]>;
}

/** One lot, open or closed, in its native currency. */
export interface LotCostIn {
  readonly lotId: string;
  readonly instrumentId: string;
  readonly acquiredOn: CalendarDate;
  /** Cost + buy charges of the original quantity. */
  readonly costIn: Money;
  /** Cost + buy charges of what remains today. */
  readonly openCost: Money;
}

export interface LifetimeLotCostReader {
  costInByInstrument(userId: UserId, through: CalendarDate): Promise<ReadonlyMap<string, readonly LotCostIn[]>>;
}

/* ═══ Output ══════════════════════════════════════════════════════════ */

export interface InstrumentReturn extends AttributablePosition {
  readonly isHeld: boolean;
  readonly activeXirr: Xirr;
}

export interface InvestmentReturnsView {
  readonly asOf: CalendarDate;
  readonly statement: Result<InvestmentReturnStatement, InvestmentReturnError>;
  /** Linked income in the reporting currency; null when any receipt could not be converted. */
  readonly income: Money | null;
  readonly activeXirr: Xirr;
  readonly lifetimeXirr: Xirr;
  readonly byPlatform: readonly AttributionRow<string | null>[];
  readonly byAssetGroup: readonly AttributionRow<AssetGroup>[];
  readonly byInstrument: readonly InstrumentReturn[];
  readonly pastHoldings: readonly PastHolding[];
  readonly dataQuality: {
    readonly unlinkedIncome: readonly UnlinkedIncome[];
    readonly unconvertedIncome: readonly string[];
  };
}

/* ═══ Use case ════════════════════════════════════════════════════════ */

const INCEPTION = CalendarDate.parse("1900-01-01");

export class ViewInvestmentReturns implements UseCase<ValuePortfolioInput, InvestmentReturnsView> {
  constructor(
    private readonly valuation: ValuePortfolio,
    private readonly returns: PortfolioReturns,
    private readonly incomes: InvestmentIncomeReader,
    private readonly lotCosts: LifetimeLotCostReader,
    private readonly institutions: InstitutionRepository,
    private readonly instruments: InstrumentRepository,
    private readonly lots: LotRepository,
    private readonly aggregator: ReturnAttributionAggregator,
    private readonly activeFlows: ActiveXirrFlowBuilder,
    private readonly past: PastHoldingSummariser,
    private readonly xirr: XirrCalculator,
  ) {}

  async execute(input: ValuePortfolioInput): Promise<Result<InvestmentReturnsView, AppError>> {
    const { userId, asOf } = input;
    const [valuation, portfolioReturns, listed, disposals, linked, unlinked, lotCosts, platforms] = await Promise.all([
      this.valuation.execute(input),
      this.returns.execute(input),
      this.instruments.list(userId, { includeClosed: true }),
      this.lots.disposalsWithin(userId, INCEPTION, asOf),
      this.incomes.listLinked(userId, asOf),
      this.incomes.listUnlinked(userId, asOf),
      this.lotCosts.costInByInstrument(userId, asOf),
      this.institutions.list(userId, { includeArchived: true }),
    ]);
    if (!valuation.ok) return valuation;

    const known = new Map(listed.map((instrument) => [instrument.id.value, instrument]));
    const held = new Map(valuation.value.valued.map((position) => [position.instrumentId.value, position]));

    /* Income, each receipt at its own date (F25). A link to an unknown instrument is not guessed. */
    const unconvertedIncome: string[] = [];
    const unconvertedIncomeFor = new Set<string>();
    const incomeFlows = new Map<string, Cashflow[]>();
    const orphaned: UnlinkedIncome[] = [];
    for (const receipt of linked) {
      if (!known.has(receipt.instrumentId)) {
        orphaned.push({ sourceTransactionId: receipt.sourceTransactionId, kind: receipt.kind, on: receipt.on, amount: receipt.amount, description: "Linked instrument not found" });
        continue;
      }
      const converted = await this.valuation.toReporting(receipt.amount, receipt.on, userId);
      if (!converted) {
        unconvertedIncome.push(`${receipt.on.toISO()} ${receipt.amount.currency.code} ${receipt.kind} ${receipt.sourceTransactionId}`);
        unconvertedIncomeFor.add(receipt.instrumentId);
        continue;
      }
      const flows = incomeFlows.get(receipt.instrumentId) ?? [];
      flows.push({ on: receipt.on, amount: converted.amount, note: `${receipt.kind} ${receipt.sourceTransactionId}` });
      incomeFlows.set(receipt.instrumentId, flows);
    }

    const disposalsFor = new Map<string, Disposal[]>();
    for (const disposal of disposals) {
      const list = disposalsFor.get(disposal.instrumentId.value) ?? [];
      list.push(disposal);
      disposalsFor.set(disposal.instrumentId.value, list);
    }

    const positions: InstrumentReturn[] = [];
    const closed: ClosedInstrumentHistory[] = [];
    const activeLots: OpenLotCost[] = [];
    let activeBlocked: Xirr | null = null;

    for (const instrument of listed) {
      const id = instrument.id.value;
      const position = held.get(id) ?? null;
      const lots = lotCosts.get(id) ?? [];
      const sold = disposalsFor.get(id) ?? [];
      const receipts = incomeFlows.get(id) ?? [];
      if (!position && lots.length === 0 && sold.length === 0 && receipts.length === 0) continue;

      const costIn = await this.sumAtOwnDates(lots.map((lot) => ({ amount: lot.costIn, on: lot.acquiredOn })), userId);
      const realised = await this.realisedNet(sold, userId);
      const income = unconvertedIncomeFor.has(id) ? null : Money.total(receipts.map((flow) => flow.amount), Currency.reporting);
      const statement = this.statementFor(instrument, position, costIn, realised, income);

      let activeXirr: Xirr = { ok: false, reason: "TOO_FEW_FLOWS", because: "Nothing of this holding is still held." };
      if (position) {
        const openLots = await this.openLotsInReporting(lots, userId);
        if (!statement.ok) {
          activeXirr = this.blocked(statement.error);
        } else if (!openLots || !position.reportingCostBasis
          || !Money.total(openLots.map((lot) => lot.openCost), Currency.reporting).equals(position.reportingCostBasis)) {
          activeXirr = {
            ok: false,
            reason: "INCOMPLETE_VALUATION",
            because: `The open lots of ${instrument.symbol} on record do not match its valued position on this date, so their acquisition flows are not known.`,
          };
        } else {
          activeXirr = this.xirr.rate(this.activeFlows.build(openLots, statement.value.heldMarketValue, asOf));
          activeLots.push(...openLots);
        }
        if (!activeXirr.ok && (activeXirr.reason === "INCOMPLETE_VALUATION" || activeXirr.reason === "UNCONVERTED_CURRENCY")) {
          activeBlocked ??= activeXirr;
        }
      } else if (statement.ok) {
        closed.push(await this.closedHistory(instrument, statement.value, lots, sold, receipts, input));
      }

      positions.push(Object.freeze({
        instrumentId: id,
        label: instrument.symbol,
        platformId: instrument.institutionId?.value ?? null,
        assetGroup: groupOf(instrument),
        statement,
        isHeld: position !== null,
        activeXirr,
      }));
    }

    const statement = this.aggregator.total(positions);
    const names = new Map(platforms.map((platform) => [platform.id.value, platform.name]));
    const heldValue = positions
      .filter((position) => position.isHeld && position.statement.ok)
      .reduce((sum, position) => sum.plus(position.statement.ok ? position.statement.value.heldMarketValue : Money.zero()), Money.zero());
    const activeXirr: Xirr = activeBlocked
      ?? (statement.ok
        ? this.xirr.rate(this.activeFlows.build(activeLots, heldValue, asOf))
        : this.blocked(statement.error));

    const allIncomeFlows = [...incomeFlows.values()].flat();
    const lifetimeXirr: Xirr = !portfolioReturns.ok
      ? { ok: false, reason: "TOO_FEW_FLOWS", because: portfolioReturns.error.message }
      : unconvertedIncome.length > 0
        ? { ok: false, reason: "UNCONVERTED_CURRENCY", because: `${unconvertedIncome.length} income receipt(s) could not be converted to ${Currency.reporting.code} on their own dates.` }
        : !portfolioReturns.value.xirr.ok
            && (portfolioReturns.value.xirr.reason === "INCOMPLETE_VALUATION" || portfolioReturns.value.xirr.reason === "UNCONVERTED_CURRENCY")
          ? portfolioReturns.value.xirr
          : this.xirr.rate([...portfolioReturns.value.flows, ...allIncomeFlows]);

    return Ok(Object.freeze({
      asOf,
      statement,
      income: unconvertedIncome.length > 0 ? null : Money.total(allIncomeFlows.map((flow) => flow.amount), Currency.reporting),
      activeXirr,
      lifetimeXirr,
      byPlatform: this.aggregator.aggregate(positions, new PlatformAttributionKey(names)),
      byAssetGroup: this.aggregator.aggregate(positions, new AssetGroupAttributionKey()),
      byInstrument: Object.freeze(positions),
      pastHoldings: this.past.summarise(closed, this.xirr),
      dataQuality: Object.freeze({
        unlinkedIncome: Object.freeze([...unlinked, ...orphaned]),
        unconvertedIncome: Object.freeze(unconvertedIncome),
      }),
    }));
  }

  private statementFor(
    instrument: MarketInstrument,
    position: ValuedPosition | null,
    costIn: Money | null,
    realised: Money | null,
    income: Money | null,
  ): Result<InvestmentReturnStatement, InvestmentReturnError> {
    const zero = Money.zero(Currency.reporting);
    if (position && position.reportingMarketValue === null && position.marketValue === null) {
      return Err(new InvestmentReturnError("INCOMPLETE_VALUATION", position.unpricedReason ?? `There is no closing value for ${instrument.symbol}.`));
    }
    const held = position ? position.reportingMarketValue : zero;
    const openCost = position ? position.reportingCostBasis : zero;
    if (held === null || openCost === null || costIn === null || realised === null || income === null) {
      return Err(new InvestmentReturnError("UNCONVERTED_CURRENCY", `A ${instrument.currency.code} figure of ${instrument.symbol} could not be converted to ${Currency.reporting.code} on its own date.`));
    }
    return InvestmentReturnStatement.of({ heldMarketValue: held, openCost, realisedGain: realised, income, lifetimeCostIn: costIn });
  }

  private blocked(error: InvestmentReturnError): Xirr {
    return {
      ok: false,
      reason: error.code === "UNCONVERTED_CURRENCY" ? "UNCONVERTED_CURRENCY" : "INCOMPLETE_VALUATION",
      because: error.message,
    };
  }

  private async sumAtOwnDates(parts: readonly { amount: Money; on: CalendarDate }[], userId: UserId): Promise<Money | null> {
    const converted = await Promise.all(parts.map((part) => this.valuation.toReporting(part.amount, part.on, userId)));
    if (converted.some((value) => value === null)) return null;
    return Money.total(converted.map((value) => value!.amount), Currency.reporting);
  }

  /** Realised gain net of every charge, proceeds at the sale date and cost at purchase (F26). */
  private async realisedNet(sold: readonly Disposal[], userId: UserId): Promise<Money | null> {
    const pairs = await Promise.all(sold.map((disposal) => this.valuation.realisedViewsInReporting(disposal, userId)));
    if (pairs.some((pair) => pair === null)) return null;
    return Money.total(pairs.map((pair) => pair!.net), Currency.reporting);
  }

  private async openLotsInReporting(lots: readonly LotCostIn[], userId: UserId): Promise<OpenLotCost[] | null> {
    const open = lots.filter((lot) => lot.openCost.isPositive);
    const converted = await Promise.all(open.map((lot) => this.valuation.toReporting(lot.openCost, lot.acquiredOn, userId)));
    if (converted.some((value) => value === null)) return null;
    return open.map((lot, index) => ({ acquiredOn: lot.acquiredOn, openCost: converted[index]!.amount }));
  }

  private async closedHistory(
    instrument: MarketInstrument,
    statement: InvestmentReturnStatement,
    lots: readonly LotCostIn[],
    sold: readonly Disposal[],
    receipts: readonly Cashflow[],
    input: ValuePortfolioInput,
  ): Promise<ClosedInstrumentHistory> {
    const own = await this.returns.execute({ ...input, instrumentId: instrument.id });
    const tradeFlows = own.ok ? own.value.flows : [];
    const firstBuyOn = lots.reduce<CalendarDate | null>((first, lot) => (!first || lot.acquiredOn.isBefore(first) ? lot.acquiredOn : first), null);
    const lastSellOn = sold.reduce<CalendarDate | null>((last, d) => (!last || d.disposedOn.isAfter(last) ? d.disposedOn : last), null);
    return {
      instrumentId: instrument.id.value,
      label: instrument.symbol,
      platformId: instrument.institutionId?.value ?? null,
      assetGroup: groupOf(instrument),
      realisedGain: statement.realisedGain,
      income: statement.income,
      lifetimeCostIn: statement.lifetimeCostIn,
      firstBuyOn,
      lastSellOn,
      flows: [...tradeFlows, ...receipts],
    };
  }
}
