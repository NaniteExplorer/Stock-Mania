/**
 * investments-v3 T-gains: read-only use cases for the Realised gains screen,
 * its ledger and ITR export, and the Global (foreign-currency) screen.
 *
 * Nothing here writes, and nothing here adds to worth (MEMORY P16): sold units
 * and income appear as returns only. FY realised totals come from
 * `RealisedGainsHistory` so year figures are never derived twice.
 *
 * Two realised figures, always labelled (coordinator rule, 2026-12-30):
 *  - "Taxable realised" — `realisedPnl` (valuation `realisedGain`), for tax.
 *  - "Realised (net of all charges)" — the returns statement, for profit tracking.
 * Unlinked dividends are a notice, never added to a total.
 */

import { Ok, type AppError, type Result, type UseCase, type UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { DaySpan } from "@/core/units";
import { CalendarDate, FinancialYear } from "@/core/time";
import { groupLabel, groupOf, type AssetGroup } from "@/domain/asset-groups";
import {
  CapitalGainsTaxEstimator,
  CapitalGainsTaxRegime,
  LtcgExemptionHarvestPlanner,
  type CapitalGainsTaxEstimate,
  type ClassifiedGain,
  type HarvestPlan,
  type PlannableLot,
} from "@/domain/capital-gains-tax";
import {
  CurrencyReturnSplitCalculator,
  ExactRatio,
  type CurrencyReturnSplit,
  type CurrencyReturnSplitResult,
} from "@/domain/currency-return-split";
import type { InstitutionRepository } from "@/domain/institutions";
import type { InstrumentRepository, MarketInstrument } from "@/domain/instruments";
import type { Disposal, Lot, LotRepository } from "@/domain/lots";
import { OverseasRemittanceTracker, type ForeignBuy, type RemittanceUsage } from "@/domain/overseas-remittance";
import type { Cashflow, Xirr } from "@/domain/portfolio";
import { ActiveXirrFlowBuilder, type XirrCalculator } from "@/domain/investment-returns";
import type { InvestmentIncomeReader, InvestmentReturnsView, UnlinkedIncome } from "./investment-returns.usecases";
import type { RealisedBucket, RealisedHistoryInput, RealisedHistoryOutput } from "./realised-history.usecases";
import { disposalsInReportingCurrency, type ReportingCurrencyConverter, type ValuePortfolioInput, type ValuePortfolioOutput, type ValuedPosition } from "./investing.usecases";

const LIFETIME_START = CalendarDate.parse("1970-01-01");

/** The narrow ports these use cases read. */
export interface PortfolioValuationPort {
  execute(input: ValuePortfolioInput): Promise<Result<ValuePortfolioOutput, AppError>>;
}
export interface RealisedHistoryPort {
  execute(input: RealisedHistoryInput): Promise<Result<RealisedHistoryOutput, AppError>>;
}
export interface InvestmentReturnsPort {
  execute(input: ValuePortfolioInput): Promise<Result<InvestmentReturnsView, AppError>>;
}

/** Names and groups for instruments and platforms, read once per request. */
class InstrumentDirectory {
  private constructor(
    private readonly byId: ReadonlyMap<string, MarketInstrument>,
    private readonly platformNames: ReadonlyMap<string, string>,
  ) {}

  static async load(userId: UserId, instruments: InstrumentRepository, platforms: InstitutionRepository): Promise<InstrumentDirectory> {
    const [listed, institutions] = await Promise.all([
      instruments.list(userId, { includeClosed: true }),
      platforms.list(userId, { includeArchived: true }),
    ]);
    return new InstrumentDirectory(
      new Map(listed.map((i) => [i.id.value, i])),
      new Map(institutions.map((p) => [p.id.value, p.name])),
    );
  }

  all(): readonly MarketInstrument[] {
    return [...this.byId.values()];
  }
  find(id: string): MarketInstrument | undefined {
    return this.byId.get(id);
  }
  platformOf(instrument: MarketInstrument | undefined): string | null {
    const id = instrument?.institutionId?.value;
    return id ? this.platformNames.get(id) ?? null : null;
  }
  isForeign(instrument: MarketInstrument): boolean {
    return instrument.currency.code !== Currency.reporting.code;
  }
}

/* ═══ Disposals in rupees ═════════════════════════════════════════════ */

/** Turns disposals into INR using each lot's stored FX stamp and the sale-date rate (D-R4-1). */
export interface DisposalReportingConverter {
  toReporting(disposals: readonly Disposal[], userId: UserId): Promise<{ converted: Disposal[]; unconverted: Disposal[] }>;
}

/** The same conversion `RealisedGainsHistory` uses, so the hero total and the split agree. */
export class StoredFxDisposalConverter implements DisposalReportingConverter {
  constructor(private readonly fx: ReportingCurrencyConverter | null) {}

  toReporting(disposals: readonly Disposal[], userId: UserId) {
    return disposalsInReportingCurrency(disposals, this.fx, userId);
  }
}

/** One FY bar: long and short term under the per-asset rule. */
export interface RealisedYearBar {
  readonly key: string;
  readonly longTerm: Money;
  readonly shortTerm: Money;
  readonly total: Money;
}

/**
 * Classifies INR disposals with `CapitalGainsTaxRegime` (gold/foreign 24 months)
 * so bars, hero split, estimate, ledger and CSV all use one rule. Slab assets and
 * disposals with no known holding count as short term.
 */
export class RealisedGainClassifier {
  constructor(private readonly regime: CapitalGainsTaxRegime) {}

  classify(d: Disposal, instrument: MarketInstrument | undefined): ClassifiedGain {
    if (!instrument) return { treatment: "SLAB", term: "SHORT", gain: d.gain };
    return this.regime.classify(groupOf(instrument), instrument.currency.code !== Currency.reporting.code, d.holdingDays, d.gain);
  }

  years(disposals: readonly Disposal[], find: (id: string) => MarketInstrument | undefined): readonly RealisedYearBar[] {
    const byYear = new Map<string, { longTerm: Money; shortTerm: Money }>();
    for (const d of disposals) {
      const key = FinancialYear.containing(d.disposedOn).label;
      const bar = byYear.get(key) ?? { longTerm: Money.zero(), shortTerm: Money.zero() };
      const c = this.classify(d, find(d.instrumentId.value));
      if (c.term === "LONG") bar.longTerm = bar.longTerm.plus(c.gain);
      else bar.shortTerm = bar.shortTerm.plus(c.gain);
      byYear.set(key, bar);
    }
    return [...byYear]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, bar]) => ({ key, ...bar, total: bar.longTerm.plus(bar.shortTerm) }));
  }
}

/* ═══ Realised gains workspace ═══════════════════════════════════════ */

export interface RealisedGainsWorkspaceInput {
  readonly userId: UserId;
  readonly financialYear: FinancialYear;
  readonly asOf: CalendarDate;
}

/** A labelled figure that may be unavailable, with its reason. */
export type LabelledFigure =
  | { readonly ok: true; readonly label: string; readonly value: Money }
  | { readonly ok: false; readonly label: string; readonly because: string };

export interface RealisedGainsWorkspace {
  readonly financialYear: FinancialYear;
  /** FYs with any disposal, newest first, always including the current and selected one. */
  readonly yearOptions: readonly string[];
  /** FY taxable realised (stored lot matches). */
  readonly year: RealisedBucket;
  /** Per-asset rule (same as the estimate), INR disposals only. */
  readonly years: readonly RealisedYearBar[];
  /** Foreign sales with no ₹ gain (no stored lot FX or sale-date rate) — named, never dropped silently. */
  readonly unconvertedHoldings: readonly string[];
  readonly groups: readonly RealisedBucket[];
  /** Lifetime "Taxable realised" (`realisedPnl`). */
  readonly taxableRealisedLifetime: LabelledFigure;
  /** Lifetime "Realised (net of all charges)" (returns statement). */
  readonly netRealisedLifetime: LabelledFigure;
  readonly estimate: CapitalGainsTaxEstimate;
  readonly plan: HarvestPlan;
  /** Linked dividends + interest in the year (INR). Returns, never worth. */
  readonly income: Money;
  readonly incomeUnconverted: number;
  /** Dividends/interest in the year with no instrument link — notice only, never totalled. */
  readonly unlinkedIncome: readonly UnlinkedIncome[];
  readonly unconvertedSales: number;
  readonly unattributedSales: number;
  /** Open holdings the planner could not price (left out of the plan). */
  readonly unpricedForPlan: readonly string[];
  readonly rulesNote: string;
}

export const TAXABLE_REALISED_LABEL = "Taxable realised";
export const NET_REALISED_LABEL = "Realised (net of all charges)";

export class ViewRealisedGainsWorkspace implements UseCase<RealisedGainsWorkspaceInput, RealisedGainsWorkspace> {
  constructor(
    private readonly realisedHistory: RealisedHistoryPort,
    private readonly valuation: PortfolioValuationPort,
    private readonly returns: InvestmentReturnsPort,
    private readonly lots: LotRepository,
    private readonly instruments: InstrumentRepository,
    private readonly platforms: InstitutionRepository,
    private readonly income: InvestmentIncomeReader,
    private readonly regime: CapitalGainsTaxRegime,
    private readonly estimator: CapitalGainsTaxEstimator,
    private readonly planner: LtcgExemptionHarvestPlanner,
    private readonly converter: DisposalReportingConverter,
    private readonly classifier: RealisedGainClassifier,
  ) {}

  async execute(input: RealisedGainsWorkspaceInput): Promise<Result<RealisedGainsWorkspace, AppError>> {
    const fy = input.financialYear;
    const through = CalendarDate.min(fy.end, input.asOf);
    const [all, scoped, directory, disposals, linked, valued, returns] = await Promise.all([
      this.realisedHistory.execute({ userId: input.userId, asOf: input.asOf }),
      this.realisedHistory.execute({ userId: input.userId, financialYear: fy, asOf: input.asOf }),
      InstrumentDirectory.load(input.userId, this.instruments, this.platforms),
      this.lots.disposalsWithin(input.userId, LIFETIME_START, input.asOf),
      this.income.listLinked(input.userId, through),
      this.valuation.execute({ userId: input.userId, asOf: input.asOf }),
      this.returns.execute({ userId: input.userId, asOf: input.asOf }),
    ]);
    if (!all.ok) return all;
    if (!scoped.ok) return scoped;
    if (!valued.ok) return valued;

    // Every sale in ₹ (foreign via stored lot FX); a sale with no ₹ gain is named, not dropped silently.
    const { converted, unconverted } = await this.converter.toReporting(disposals, input.userId);
    const find = (id: string) => directory.find(id);
    const inFy = converted.filter((d) => fy.contains(d.disposedOn) && d.disposedOn.isOnOrBefore(through));
    const classified: ClassifiedGain[] = inFy.map((d) => this.classifier.classify(d, find(d.instrumentId.value)));
    const estimate = this.estimator.estimate(classified);
    const unconvertedHoldings = [...new Set(unconverted
      .filter((d) => fy.contains(d.disposedOn))
      .map((d) => find(d.instrumentId.value)?.name ?? "Unknown holding"))];

    const { lots: plannable, unpriced } = await this.plannableLots(input.userId, valued.value.valued, directory);
    const plan = this.planner.plan(plannable, estimate, input.asOf);

    const inYear = linked.filter((row) => fy.contains(row.on));
    const inr = inYear.filter((row) => row.amount.currency.code === Currency.reporting.code);
    const yearOptions = new Set(all.value.years.map((y) => y.key));
    yearOptions.add(FinancialYear.containing(input.asOf).label);
    yearOptions.add(fy.label);

    const taxable = valued.value.realisedGain;
    const statement = returns.ok ? returns.value.statement : null;

    return Ok({
      financialYear: fy,
      yearOptions: [...yearOptions].sort((a, b) => b.localeCompare(a)),
      year: scoped.value.total,
      years: this.classifier.years(converted, find),
      unconvertedHoldings,
      groups: scoped.value.groups,
      taxableRealisedLifetime: taxable
        ? { ok: true, label: TAXABLE_REALISED_LABEL, value: taxable }
        : { ok: false, label: TAXABLE_REALISED_LABEL, because: "A foreign sale could not be converted to rupees." },
      netRealisedLifetime: statement && statement.ok
        ? { ok: true, label: NET_REALISED_LABEL, value: statement.value.realisedGain }
        : { ok: false, label: NET_REALISED_LABEL, because: returns.ok ? "The returns statement is unavailable." : returns.error.message },
      estimate,
      plan,
      income: Money.total(inr.map((row) => row.amount)),
      incomeUnconverted: inYear.length - inr.length,
      unlinkedIncome: returns.ok ? returns.value.dataQuality.unlinkedIncome.filter((row) => fy.contains(row.on)) : [],
      unconvertedSales: scoped.value.unconverted.length,
      unattributedSales: scoped.value.unattributed,
      unpricedForPlan: unpriced,
      rulesNote: `Estimate only — cess, surcharge and slab income excluded; funds treated as equity-oriented.${unconvertedHoldings.length > 0 ? ` Excludes ${unconvertedHoldings.join(", ")} (no ₹ rate for the sale).` : ""} Not tax advice.`,
    });
  }

  private async plannableLots(userId: UserId, positions: readonly ValuedPosition[], directory: InstrumentDirectory) {
    const lots: PlannableLot[] = [];
    const unpriced: string[] = [];
    for (const position of positions) {
      const instrument = position.instrument;
      if (directory.isForeign(instrument) || position.quantity.isZero) continue;
      const treatment = this.regime.treatmentOf(groupOf(instrument), false);
      if (treatment === "SLAB") continue;
      if (position.marketValue === null) {
        unpriced.push(position.label);
        continue;
      }
      const open = (await this.lots.openLots(userId, instrument.id)).filter((lot) => !lot.isExhausted);
      for (const lot of open) {
        lots.push({
          instrumentId: instrument.id.value,
          label: instrument.name,
          platform: directory.platformOf(instrument),
          treatment,
          acquiredOn: lot.acquiredOn,
          quantity: lot.remaining,
          openCost: lot.remainingCost.plus(lot.remainingCharges),
          marketValue: lot.remaining.shareOf(position.marketValue, position.quantity),
        });
      }
    }
    return { lots, unpriced };
  }
}

/* ═══ Ledger ═════════════════════════════════════════════════════════ */

export type LedgerEntryKind = "BUY" | "SELL" | "DIVIDEND" | "INTEREST";

export interface LedgerEntry {
  readonly key: string;
  readonly on: CalendarDate;
  readonly instrumentId: string;
  readonly label: string;
  readonly symbol: string;
  readonly platform: string | null;
  readonly assetGroup: AssetGroup;
  readonly domainLabel: string;
  readonly kind: LedgerEntryKind;
  readonly quantity: Quantity | null;
  /** Native amount (cost for a buy, proceeds for a sell, cash for income). */
  readonly amount: Money;
  /** Taxable realised gain on a sell (native), with its term; null otherwise. */
  readonly realised: Money | null;
  readonly term: "LONG" | "SHORT" | null;
  /** Foreign buy: the stored ₹ rate, when stamped. */
  readonly fxStamp: Quantity | null;
}

export interface LedgerMonth {
  readonly monthKey: string;
  readonly bought: Money;
  readonly sold: Money;
  readonly income: Money;
  readonly entries: readonly LedgerEntry[];
}

export type LedgerKindFilter = "TRADES" | "BUY" | "SELL" | "INCOME";

export interface LedgerFilter {
  readonly search?: string;
  readonly assetGroup?: AssetGroup;
  readonly platform?: string;
  readonly kind?: LedgerKindFilter;
}

export interface InvestmentLedgerInput {
  readonly userId: UserId;
  readonly financialYear: FinancialYear;
  readonly asOf: CalendarDate;
  readonly filter: LedgerFilter;
}

export interface InvestmentLedger {
  readonly months: readonly LedgerMonth[];
  readonly count: number;
  readonly platforms: readonly string[];
  readonly assetGroups: readonly AssetGroup[];
}

/** Filters ledger entries; a class so the page and tests share one rule. */
export class LedgerEntryFilter {
  matches(e: LedgerEntry, f: LedgerFilter): boolean {
    if (f.search && !`${e.label} ${e.symbol}`.toLowerCase().includes(f.search.toLowerCase())) return false;
    if (f.assetGroup && e.assetGroup !== f.assetGroup) return false;
    if (f.platform && e.platform !== f.platform) return false;
    if (f.kind === "TRADES" && !(e.kind === "BUY" || e.kind === "SELL")) return false;
    if (f.kind === "BUY" && e.kind !== "BUY") return false;
    if (f.kind === "SELL" && e.kind !== "SELL") return false;
    if (f.kind === "INCOME" && !(e.kind === "DIVIDEND" || e.kind === "INTEREST")) return false;
    return true;
  }
}

export class ViewInvestmentLedger implements UseCase<InvestmentLedgerInput, InvestmentLedger> {
  constructor(
    private readonly lots: LotRepository,
    private readonly instruments: InstrumentRepository,
    private readonly platforms: InstitutionRepository,
    private readonly income: InvestmentIncomeReader,
    private readonly regime: CapitalGainsTaxRegime,
    private readonly filter: LedgerEntryFilter,
  ) {}

  async execute(input: InvestmentLedgerInput): Promise<Result<InvestmentLedger, AppError>> {
    const fy = input.financialYear;
    const through = CalendarDate.min(fy.end, input.asOf);
    const directory = await InstrumentDirectory.load(input.userId, this.instruments, this.platforms);
    const [disposals, linked, lotsByInstrument] = await Promise.all([
      this.lots.disposalsWithin(input.userId, fy.start, through),
      this.income.listLinked(input.userId, through),
      Promise.all(directory.all().map(async (instrument) => ({
        instrument,
        lots: await this.lots.allLots(input.userId, instrument.id),
        stamps: (await this.lots.lotFxRates?.(input.userId, instrument.id)) ?? new Map<string, Quantity>(),
      }))),
    ]);

    const entries: LedgerEntry[] = [];
    for (const { instrument, lots, stamps } of lotsByInstrument) {
      for (const lot of lots.filter((l) => fy.contains(l.acquiredOn) && l.acquiredOn.isOnOrBefore(through))) {
        entries.push(this.entry(directory, instrument, `buy:${lot.id.value}`, lot.acquiredOn, "BUY",
          lot.props.originalQuantity, this.lotCost(lot), null, null, stamps.get(lot.id.value) ?? null));
      }
    }
    for (const [key, group] of this.salesOf(disposals)) {
      const first = group[0]!;
      const instrument = directory.find(first.instrumentId.value);
      if (!instrument) continue;
      const treatment = this.regime.treatmentOf(groupOf(instrument), directory.isForeign(instrument));
      const shortestHold = DaySpan(Math.min(...group.map((d) => d.holdingDays)));
      entries.push(this.entry(
        directory, instrument, `sell:${key}`, first.disposedOn, "SELL",
        Quantity.sum(group.map((d) => d.quantity)),
        Money.total(group.map((d) => d.proceeds), first.proceeds.currency),
        Money.total(group.map((d) => d.gain), first.gain.currency),
        treatment === "SLAB" ? null : this.regime.termOf(treatment, shortestHold),
        null,
      ));
    }
    for (const row of linked.filter((r) => fy.contains(r.on))) {
      const instrument = directory.find(row.instrumentId);
      if (!instrument) continue;
      entries.push(this.entry(directory, instrument, `inc:${row.sourceTransactionId}`, row.on, row.kind, null, row.amount, null, null, null));
    }

    const platforms = [...new Set(entries.map((e) => e.platform).filter((p): p is string => p !== null))].sort();
    const assetGroups = [...new Set(entries.map((e) => e.assetGroup))];
    const filtered = entries
      .filter((e) => this.filter.matches(e, input.filter))
      .sort((a, b) => b.on.compareTo(a.on) || a.label.localeCompare(b.label));

    const months = new Map<string, LedgerEntry[]>();
    for (const e of filtered) {
      const key = e.on.toMonthKey();
      months.set(key, [...(months.get(key) ?? []), e]);
    }
    const inr = (rows: LedgerEntry[]) =>
      Money.total(rows.filter((r) => r.amount.currency.code === Currency.reporting.code).map((r) => r.amount));
    return Ok({
      months: [...months].map(([monthKey, rows]) => ({
        monthKey,
        bought: inr(rows.filter((r) => r.kind === "BUY")),
        sold: inr(rows.filter((r) => r.kind === "SELL")),
        income: inr(rows.filter((r) => r.kind === "DIVIDEND" || r.kind === "INTEREST")),
        entries: rows,
      })),
      count: filtered.length,
      platforms,
      assetGroups,
    });
  }

  private lotCost(lot: Lot): Money {
    return lot.props.cost.plus(lot.props.buyCharges);
  }

  /** One sale = one instrument on one date (disposals carry no sale id). */
  private salesOf(disposals: readonly Disposal[]): Map<string, Disposal[]> {
    const sales = new Map<string, Disposal[]>();
    for (const d of disposals) {
      const key = `${d.instrumentId.value}:${d.disposedOn.toISO()}`;
      sales.set(key, [...(sales.get(key) ?? []), d]);
    }
    return sales;
  }

  private entry(
    directory: InstrumentDirectory, instrument: MarketInstrument, key: string, on: CalendarDate, kind: LedgerEntryKind,
    quantity: Quantity | null, amount: Money, realised: Money | null, term: "LONG" | "SHORT" | null, fxStamp: Quantity | null,
  ): LedgerEntry {
    const group = groupOf(instrument);
    return {
      key, on, kind, quantity, amount, realised, term, fxStamp,
      instrumentId: instrument.id.value,
      label: instrument.name,
      symbol: instrument.symbol,
      platform: directory.platformOf(instrument),
      assetGroup: group,
      domainLabel: directory.isForeign(instrument) ? "Global" : groupLabel(group),
    };
  }
}

/* ═══ ITR export ═════════════════════════════════════════════════════ */

export interface CapitalGainsStatementRow {
  readonly instrument: string;
  readonly symbol: string;
  readonly acquiredOn: string;
  readonly disposedOn: string;
  readonly quantity: string;
  readonly currency: string;
  readonly costBasis: string;
  readonly charges: string;
  readonly proceeds: string;
  readonly taxableGain: string;
  readonly term: string;
  readonly treatment: string;
}

/** RFC 4180 CSV with spreadsheet formula-injection guarding. */
export class CapitalGainsCsvWriter {
  private static readonly HEADER: readonly (keyof CapitalGainsStatementRow)[] = [
    "instrument", "symbol", "acquiredOn", "disposedOn", "quantity", "currency",
    "costBasis", "charges", "proceeds", "taxableGain", "term", "treatment",
  ];

  write(rows: readonly CapitalGainsStatementRow[]): string {
    const head = CapitalGainsCsvWriter.HEADER;
    const lines = [head.join(",")];
    for (const row of rows) lines.push(head.map((k) => this.cell(row[k])).join(","));
    return `${lines.join("\r\n")}\r\n`;
  }

  private cell(value: string): string {
    // Any leading = + - @ (or tab/CR) is neutralised, numbers included ("-2.00" → "'-2.00"), so no cell can be a formula.
    const guarded = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
  }
}

export interface CapitalGainsStatementInput {
  readonly userId: UserId;
  readonly financialYear: FinancialYear;
  readonly asOf: CalendarDate;
}

export class ExportCapitalGainsStatement implements UseCase<CapitalGainsStatementInput, string> {
  constructor(
    private readonly lots: LotRepository,
    private readonly instruments: InstrumentRepository,
    private readonly platforms: InstitutionRepository,
    private readonly regime: CapitalGainsTaxRegime,
    private readonly writer: CapitalGainsCsvWriter,
  ) {}

  async execute(input: CapitalGainsStatementInput): Promise<Result<string, AppError>> {
    const fy = input.financialYear;
    const [directory, disposals] = await Promise.all([
      InstrumentDirectory.load(input.userId, this.instruments, this.platforms),
      this.lots.disposalsWithin(input.userId, fy.start, CalendarDate.min(fy.end, input.asOf)),
    ]);
    const rows: CapitalGainsStatementRow[] = disposals.map((d) => {
      const instrument = directory.find(d.instrumentId.value);
      const treatment = instrument ? this.regime.treatmentOf(groupOf(instrument), directory.isForeign(instrument)) : "SLAB";
      return {
        instrument: instrument?.name ?? "Unknown holding",
        symbol: instrument?.symbol ?? "",
        acquiredOn: d.acquiredOn.toISO(),
        disposedOn: d.disposedOn.toISO(),
        quantity: d.quantity.toDecimalString(),
        currency: d.proceeds.currency.code,
        costBasis: d.costBasis.toDecimalString(),
        charges: d.buyCharges.plus(d.sellCharges).toDecimalString(),
        proceeds: d.proceeds.toDecimalString(),
        taxableGain: d.gain.toDecimalString(),
        term: treatment === "SLAB" ? "SLAB" : this.regime.termOf(treatment, d.holdingDays),
        treatment,
      };
    });
    return Ok(this.writer.write(rows));
  }
}

/* ═══ Global holdings ════════════════════════════════════════════════ */

export interface GlobalHoldingRow {
  readonly instrumentId: string;
  readonly label: string;
  readonly symbol: string;
  readonly platform: string | null;
  readonly currency: Currency;
  readonly split: CurrencyReturnSplitResult;
}

export interface GlobalHoldingsView {
  readonly asOf: CalendarDate;
  readonly rows: readonly GlobalHoldingRow[];
  /** Total over rows with an available split, in one native currency. */
  readonly total: CurrencyReturnSplit | null;
  readonly excludedFromTotal: readonly string[];
  readonly rateNow: { readonly rate: Quantity; readonly ratedOn: CalendarDate | null; readonly isStale: boolean } | null;
  /** Foreign value ÷ whole portfolio value; null when the portfolio total is unknown. */
  readonly exposure: ExactRatio | null;
  /** INR change if the rupee strengthens 5%. */
  readonly stressMinus5: Money | null;
  readonly xirrReporting: Xirr | null;
  readonly xirrNative: Xirr | null;
  readonly xirrBlockedBecause: string | null;
  readonly remittance: RemittanceUsage;
  readonly byPlatform: readonly { readonly platform: string; readonly valueReporting: Money }[];
}

export class ViewGlobalHoldings implements UseCase<ValuePortfolioInput, GlobalHoldingsView> {
  constructor(
    private readonly valuation: PortfolioValuationPort,
    private readonly lots: LotRepository,
    private readonly instruments: InstrumentRepository,
    private readonly platforms: InstitutionRepository,
    private readonly splitter: CurrencyReturnSplitCalculator,
    private readonly remittance: OverseasRemittanceTracker,
    private readonly flows: ActiveXirrFlowBuilder,
    private readonly xirr: XirrCalculator,
  ) {}

  async execute(input: ValuePortfolioInput): Promise<Result<GlobalHoldingsView, AppError>> {
    const [valued, directory] = await Promise.all([
      this.valuation.execute(input),
      InstrumentDirectory.load(input.userId, this.instruments, this.platforms),
    ]);
    if (!valued.ok) return valued;

    const positions = new Map(valued.value.valued.map((p) => [p.instrumentId.value, p]));
    const rows: GlobalHoldingRow[] = [];
    const buys: ForeignBuy[] = [];
    const flowsReporting: Cashflow[] = [];
    const flowsNative: Cashflow[] = [];
    let rateNow: GlobalHoldingsView["rateNow"] = null;

    for (const instrument of directory.all().filter((i) => directory.isForeign(i))) {
      const [all, stamps] = await Promise.all([
        this.lots.allLots(input.userId, instrument.id),
        this.lots.lotFxRates ? this.lots.lotFxRates(input.userId, instrument.id) : Promise.resolve(new Map<string, Quantity>()),
      ]);
      for (const lot of all) {
        buys.push({ acquiredOn: lot.acquiredOn, cost: lot.props.cost.plus(lot.props.buyCharges), fxStamp: stamps.get(lot.id.value) ?? null });
      }
      const position = positions.get(instrument.id.value);
      const open = all.filter((lot) => !lot.isExhausted && lot.acquiredOn.isOnOrBefore(input.asOf));
      if (!position || open.length === 0) continue;
      if (position.fxRate && rateNow === null) {
        rateNow = { rate: position.fxRate, ratedOn: position.fxRatedOn, isStale: position.fxIsStale };
      }
      const openLots = open.map((lot) => ({
        lotId: lot.id.value,
        acquiredOn: lot.acquiredOn,
        openCost: lot.remainingCost.plus(lot.remainingCharges),
        fxStamp: stamps.get(lot.id.value) ?? null,
      }));
      const split = this.splitter.forHolding({
        instrumentId: instrument.id.value,
        lots: openLots,
        valueNative: position.marketValue,
        valueReporting: position.reportingMarketValue,
      });
      rows.push({
        instrumentId: instrument.id.value,
        label: instrument.name,
        symbol: instrument.symbol,
        platform: directory.platformOf(instrument),
        currency: instrument.currency,
        split,
      });
      if (split.ok) {
        for (const lot of openLots) {
          flowsNative.push(...this.flows.build([{ acquiredOn: lot.acquiredOn, openCost: lot.openCost }], Money.zero(lot.openCost.currency), input.asOf));
          flowsReporting.push(...this.flows.build(
            [{ acquiredOn: lot.acquiredOn, openCost: lot.fxStamp!.valueAt(Money.fromMinor(lot.openCost.minor, Currency.reporting)) }],
            Money.zero(), input.asOf));
        }
      }
    }

    const available = rows.flatMap((r) => (r.split.ok ? [r.split.split] : []));
    const excluded = rows.filter((r) => !r.split.ok).map((r) => r.label);
    const total = this.splitter.total(available);
    const totalValue = valued.value.totalMarketValue;
    const foreignValue = Money.total(rows.flatMap((r) => {
      const v = positions.get(r.instrumentId)?.reportingMarketValue;
      return v ? [v] : [];
    }));
    const byPlatform = new Map<string, Money>();
    for (const r of rows) {
      const v = positions.get(r.instrumentId)?.reportingMarketValue;
      if (!v) continue;
      const key = r.platform ?? "No platform";
      byPlatform.set(key, (byPlatform.get(key) ?? Money.zero()).plus(v));
    }

    let xirrReporting: Xirr | null = null;
    let xirrNative: Xirr | null = null;
    let xirrBlockedBecause: string | null = null;
    if (!total) xirrBlockedBecause = "No foreign holding has a complete split.";
    else if (excluded.length > 0) xirrBlockedBecause = `Left out while ${excluded.join(", ")} has no stored ₹ rate.`;
    else {
      xirrReporting = this.xirr.rate([...flowsReporting, ...this.flows.build([], total.valueReporting, input.asOf)]);
      xirrNative = this.xirr.rate([...flowsNative, ...this.flows.build([], total.valueNative, input.asOf)]);
    }

    return Ok({
      asOf: input.asOf,
      rows,
      total,
      excludedFromTotal: excluded,
      rateNow,
      exposure: totalValue && totalValue.isPositive && rows.length > 0 ? new ExactRatio(foreignValue.minor, totalValue.minor) : null,
      stressMinus5: total ? total.stressedChange(new ExactRatio(-5n, 100n)) : null,
      xirrReporting,
      xirrNative,
      xirrBlockedBecause,
      remittance: this.remittance.usage(buys, input.asOf),
      byPlatform: [...byPlatform].map(([platform, valueReporting]) => ({ platform, valueReporting }))
        .sort((a, b) => b.valueReporting.compareTo(a.valueReporting)),
    });
  }
}
