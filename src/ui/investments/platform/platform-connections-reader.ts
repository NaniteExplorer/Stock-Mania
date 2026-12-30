/**
 * Platforms as connections: where the portfolio is held, how fresh each platform's
 * data is, what it cost in charges, how much rides on it, and what it earned you.
 *
 * Value = open units only (P16); "earned you" is the returns attribution by platform.
 * Read-only, one `asOf` for every source.
 */
import { Ok, type AppError, type Result } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate, FinancialYear } from "@/core/time";
import { groupLabel, groupOf } from "@/domain/asset-groups";
import { institutionKindLabel, type InstitutionKind } from "@/domain/institutions";
import { InstrumentId } from "@/domain/instruments";
import type { InvestmentReturnStatement } from "@/domain/investment-returns";
import type { Disposal, Lot } from "@/domain/lots";
import type { ValuedPosition } from "@/app/investing.usecases";
import type { PlatformChargeLedger, PlatformChargeSummary } from "./platform-charge-ledger";
import type { PlatformGrade, PlatformGradeCalculator } from "./platform-grade-calculator";
import type { PlatformFreshnessStatus, PlatformPositionMetrics } from "./platform-position-metrics";
import {
  UNASSIGNED_PLATFORM,
  type PlatformDirectory,
  type PlatformLotSource,
  type PlatformReadInput,
  type PlatformReturnsSource,
  type PlatformValuationSource,
  type Sourced,
} from "./platform-ports";

/** A platform filter: an institution kind, or OVERSEAS for platforms holding non-INR units. */
export type PlatformConnectionFilter = InstitutionKind | "OVERSEAS";

export interface PlatformConnectionsQuery extends PlatformReadInput {
  readonly kind: PlatformConnectionFilter | null;
}

export interface PlatformConnectionCard {
  readonly platformId: string;
  readonly name: string;
  readonly kind: InstitutionKind;
  readonly kindLabel: string | null;
  readonly sellSpread: string;
  readonly isUnassigned: boolean;
  readonly isArchived: boolean;
  readonly holdings: number;
  readonly heldValue: Sourced<Money>;
  readonly sharePercent: number | null;
  readonly groups: readonly string[];
  readonly grade: PlatformGrade;
  readonly status: PlatformFreshnessStatus;
  readonly latestPricedOn: CalendarDate | null;
  readonly freshPercent: number | null;
  /** Lifetime returns on this platform: unrealised + realised (net of charges) + income. */
  readonly totalReturn: Sourced<Money>;
  readonly realised: Sourced<Money>;
  readonly income: Sourced<Money>;
  /** Holds at least one non-INR instrument (a US broker, say). */
  readonly isOverseas: boolean;
  readonly chargesInYear: Sourced<Money>;
}

export interface PlatformIdleEntry {
  readonly platformId: string;
  readonly name: string;
  readonly kind: InstitutionKind;
  readonly kindLabel: string;
  readonly sellSpread: string;
  readonly holdings: number;
}

export type CustodyRisk = "Low" | "Medium" | "High";

export interface PlatformConnectionsView {
  readonly asOf: CalendarDate;
  readonly totalValue: Sourced<Money>;
  readonly platformsInUse: number;
  readonly holdings: number;
  readonly cards: readonly PlatformConnectionCard[];
  readonly kinds: readonly { readonly kind: PlatformConnectionFilter; readonly label: string; readonly count: number }[];
  readonly selectedKind: PlatformConnectionFilter | null;
  readonly statusCounts: Readonly<Record<PlatformFreshnessStatus, number>>;
  readonly foreignSharePercent: Sourced<number>;
  readonly shares: readonly { readonly platformId: string; readonly name: string; readonly percent: number; readonly isUnassigned: boolean }[];
  readonly largest: { readonly name: string; readonly percent: number } | null;
  readonly custodyRisk: Sourced<CustodyRisk>;
  readonly chargesInYear: Sourced<Money>;
  readonly chargesRateInYear: Sourced<number>;
  readonly yearLabel: string;
  readonly freshPercent: Sourced<number>;
  readonly unassignedHoldings: number;
  readonly idle: readonly PlatformIdleEntry[];
  readonly archived: readonly PlatformIdleEntry[];
}

const INCEPTION = CalendarDate.parse("1900-01-01");

export class PlatformConnectionsReader {
  static readonly MEDIUM_RISK_PERCENT = 40;
  static readonly HIGH_RISK_PERCENT = 60;

  constructor(
    private readonly returns: PlatformReturnsSource,
    private readonly valuation: PlatformValuationSource,
    private readonly lots: PlatformLotSource,
    private readonly directory: PlatformDirectory,
    private readonly grader: PlatformGradeCalculator,
    private readonly charges: PlatformChargeLedger,
    private readonly metrics: PlatformPositionMetrics,
  ) {}

  async execute(query: PlatformConnectionsQuery): Promise<Result<PlatformConnectionsView, AppError>> {
    const { userId, asOf } = query;
    const [returns, valuation, platforms, disposals] = await Promise.all([
      this.returns.execute({ userId, asOf }),
      this.valuation.execute({ userId, asOf }),
      this.directory.list(userId, { includeArchived: true }),
      this.lots.disposalsWithin(userId, INCEPTION, asOf),
    ]);
    if (!returns.ok) return returns;
    if (!valuation.ok) return valuation;

    const positions = valuation.value.valued;
    const keyOf = (p: ValuedPosition) => p.instrument.institutionId?.value ?? UNASSIGNED_PLATFORM;
    const byKey = Map.groupBy(positions, keyOf);
    const totalValue = this.metrics.heldValue(positions);
    const year = FinancialYear.containing(asOf);

    // Every instrument with history, for charges (closed ones included).
    const instrumentIds = returns.value.byInstrument.map((r) => r.instrumentId);
    const lotEntries = await Promise.all(instrumentIds.map(async (id) => [id, await this.lots.allLots(userId, InstrumentId.from(id))] as const));
    const lotsFor = new Map<string, readonly Lot[]>(lotEntries);
    const disposalsFor = new Map<string, Disposal[]>();
    for (const d of disposals) disposalsFor.set(d.instrumentId.value, [...(disposalsFor.get(d.instrumentId.value) ?? []), d]);
    const chargesFor = (key: string): PlatformChargeSummary => {
      const platformKey = key === UNASSIGNED_PLATFORM ? null : key;
      const ids = returns.value.byInstrument.filter((r) => r.platformId === platformKey).map((r) => r.instrumentId);
      return this.charges.summarise(ids.flatMap((id) => lotsFor.get(id) ?? []), ids.flatMap((id) => disposalsFor.get(id) ?? []), year);
    };

    const card = (key: string, name: string, kind: InstitutionKind, kindLabel: string | null, sellSpread: string, isArchived = false): PlatformConnectionCard => {
      const members = byKey.get(key) ?? [];
      const heldValue = this.metrics.heldValue(members);
      const sharePercent = heldValue.ok && totalValue.ok ? this.metrics.percent(heldValue.value, totalValue.value) : null;
      const attribution = returns.value.byPlatform.find((row) => row.key === (key === UNASSIGNED_PLATFORM ? null : key)) ?? null;
      const pick = (fn: (s: InvestmentReturnStatement) => Money, rule: string): Sourced<Money> =>
        !attribution ? { ok: false, reason: "No returns record for this platform" }
          : attribution.statement.ok ? { ok: true, value: fn(attribution.statement.value), rule }
            : { ok: false, reason: attribution.statement.error.message };
      const fresh = this.metrics.freshShare(members);
      const charges = chargesFor(key);
      return Object.freeze({
        platformId: key,
        name,
        kind,
        kindLabel,
        sellSpread,
        isUnassigned: key === UNASSIGNED_PLATFORM,
        isArchived,
        holdings: members.length,
        heldValue,
        sharePercent,
        groups: [...new Set(members.map((p) => groupLabel(groupOf(p.instrument))))].sort(),
        grade: this.grader.grade({
          freshShare: fresh,
          chargesPercent: this.charges.percentOf(charges.lifetimeCharges, charges.lifetimeCostIn),
          sharePercent: sharePercent === null ? { ok: false, reason: totalValue.ok ? "Nothing of value held" : totalValue.reason } : { ok: true, value: sharePercent, rule: "platform-share-of-investments" },
        }),
        status: this.metrics.status(members),
        latestPricedOn: this.metrics.latestPricedOn(members),
        freshPercent: fresh.ok ? Math.round(fresh.value * 100) : null,
        totalReturn: pick((s) => s.totalReturn, "unrealised-plus-realised-plus-income"),
        realised: pick((s) => s.realisedGain, "fifo-disposals-net-of-charges"),
        income: pick((s) => s.income, "instrument-linked-receipts"),
        isOverseas: members.some((p) => p.instrument.currency.code !== Currency.reporting.code),
        chargesInYear: charges.chargesInYear,
      });
    };

    const live = platforms.filter((p) => !p.isArchived);
    const inUse = live.filter((p) => (byKey.get(p.id.value)?.length ?? 0) > 0)
      .map((p) => card(p.id.value, p.name, p.kind, institutionKindLabel(p.kind), p.sellSpread.toFixed(2)));
    const unassigned = byKey.has(UNASSIGNED_PLATFORM) ? card(UNASSIGNED_PLATFORM, "Unassigned", "OTHER", null, "0.00") : null;
    // An archived platform that still holds units is still custody: it stays in the totals.
    const archivedHolding = platforms.filter((p) => p.isArchived && (byKey.get(p.id.value)?.length ?? 0) > 0)
      .map((p) => card(p.id.value, p.name, p.kind, institutionKindLabel(p.kind), p.sellSpread.toFixed(2), true));
    const all = [...inUse, ...archivedHolding, ...(unassigned ? [unassigned] : [])]
      .sort((a, b) => Number((b.heldValue.ok ? b.heldValue.value.minor : 0n) - (a.heldValue.ok ? a.heldValue.value.minor : 0n)));

    const kinds = [...new Set(all.filter((c) => !c.isUnassigned).map((c) => c.kind))]
      .map((kind) => ({ kind: kind as PlatformConnectionFilter, label: institutionKindLabel(kind), count: all.filter((c) => c.kind === kind && !c.isUnassigned).length }));
    // Overseas is always offered (mockup Platforms.dc); a zero count says none holds non-INR units.
    kinds.push({ kind: "OVERSEAS", label: "Overseas", count: all.filter((c) => c.isOverseas).length });
    const cards = query.kind === "OVERSEAS" ? all.filter((c) => c.isOverseas)
      : query.kind ? all.filter((c) => c.kind === query.kind && !c.isUnassigned) : all;

    const shares = all.filter((c) => c.sharePercent !== null).map((c) => ({ platformId: c.platformId, name: c.name, percent: c.sharePercent ?? 0, isUnassigned: c.isUnassigned }));
    const largestCard = shares.filter((s) => !s.isUnassigned).sort((a, b) => b.percent - a.percent)[0] ?? null;
    const custodyRisk: Sourced<CustodyRisk> = !totalValue.ok
      ? { ok: false, reason: totalValue.reason }
      : !largestCard
        ? { ok: false, reason: "Nothing held on a named platform" }
        : { ok: true, value: largestCard.percent >= PlatformConnectionsReader.HIGH_RISK_PERCENT ? "High" : largestCard.percent >= PlatformConnectionsReader.MEDIUM_RISK_PERCENT ? "Medium" : "Low", rule: "largest-platform-share" };

    const allCharges = this.charges.summarise(instrumentIds.flatMap((id) => lotsFor.get(id) ?? []), disposals, year);

    const reportingCode = Currency.reporting.code;
    const foreign = positions.filter((p) => p.instrument.currency.code !== reportingCode);
    const foreignValue = this.metrics.heldValue(foreign);
    const foreignSharePercent: Sourced<number> = !totalValue.ok ? { ok: false, reason: totalValue.reason }
      : !foreignValue.ok ? { ok: false, reason: foreignValue.reason }
        : this.metrics.percent(foreignValue.value, totalValue.value) === null ? { ok: false, reason: "Nothing of value held" }
          : { ok: true, value: this.metrics.percent(foreignValue.value, totalValue.value) ?? 0, rule: "non-inr-value-over-value" };

    const fresh = this.metrics.freshShare(positions);
    const entry = (p: (typeof platforms)[number]): PlatformIdleEntry => ({
      platformId: p.id.value, name: p.name, kind: p.kind, kindLabel: institutionKindLabel(p.kind), sellSpread: p.sellSpread.toFixed(2), holdings: byKey.get(p.id.value)?.length ?? 0,
    });

    return Ok(Object.freeze<PlatformConnectionsView>({
      asOf,
      totalValue: positions.length === 0 ? { ok: true, value: Money.zero(Currency.reporting), rule: "held-units-at-market" } : totalValue,
      platformsInUse: inUse.length + archivedHolding.length,
      holdings: positions.length,
      cards,
      kinds,
      selectedKind: query.kind,
      statusCounts: {
        CURRENT: all.filter((c) => c.status === "CURRENT").length,
        STALE: all.filter((c) => c.status === "STALE").length,
        UNPRICED: all.filter((c) => c.status === "UNPRICED").length,
      },
      foreignSharePercent,
      shares,
      largest: largestCard ? { name: largestCard.name, percent: largestCard.percent } : null,
      custodyRisk,
      chargesInYear: allCharges.chargesInYear,
      chargesRateInYear: this.charges.percentOf(allCharges.chargesInYear, allCharges.tradedInYear),
      yearLabel: year.label,
      freshPercent: fresh.ok ? { ok: true, value: Math.round(fresh.value * 100), rule: fresh.rule } : fresh,
      unassignedHoldings: unassigned?.holdings ?? 0,
      idle: live.filter((p) => (byKey.get(p.id.value)?.length ?? 0) === 0).map(entry),
      archived: platforms.filter((p) => p.isArchived).map(entry),
    }));
  }
}
