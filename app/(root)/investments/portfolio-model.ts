/**
 * The platform-first Investments landing (approved mockup screen 1,
 * `_architecture/requirements/investments-redesign.md`).
 *
 * Pure: valued positions + platform names + filters in, view rows out. Every
 * figure is the same `ValuePortfolio` output the old landing and `/platforms`
 * render, regrouped — nothing is stored or recomputed differently, so the
 * screens cannot disagree.
 *
 * A total containing an unpriced holding is null (shown blank and explained),
 * never a lighter number — the same rule `platforms/totals.ts` enforces.
 */

import type { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import { returnFigures } from "@/app/investing.usecases";
import { groupLabel, groupOf, type AssetGroup } from "@/domain/asset-groups";
import type { MarketInstrument } from "@/domain/instruments";
import { sumReporting } from "../platforms/totals";

export const UNASSIGNED = "unassigned";

export interface PositionInput {
  readonly instrumentId: { readonly value: string };
  readonly instrument: MarketInstrument;
  readonly label: string;
  readonly reportingCostBasis: Money | null;
  readonly reportingMarketValue: Money | null;
  readonly isStale: boolean;
  /** Price-only cost in INR (avg-buy-price-incl-excl-tax.md); absent on older inputs. */
  readonly reportingCostGross?: Money | null;
  /** Open lots whose buy recorded no charges (UNKNOWN). */
  readonly unknownChargeLots?: number;
}

export interface PlatformName {
  readonly id: string;
  readonly name: string;
}

export interface PortfolioFilters {
  /** Platform id, or `UNASSIGNED`, or null for all. */
  readonly platform: string | null;
  readonly group: AssetGroup | null;
}

export interface Totals {
  /** All-in cost (Net view). */
  readonly invested: Money | null;
  readonly value: Money | null;
  /** Net P/L · after charges. */
  readonly gain: Money | null;
  readonly gainPercent: Percentage | null;
  /** Price-only cost (Gross view); null where any member lacks it. */
  readonly investedGross: Money | null;
  /** Gross P/L · before charges. */
  readonly gainGross: Money | null;
  readonly gainGrossPercent: Percentage | null;
  /** Open lots, across the members, whose charges were not recorded. */
  readonly unknownChargeLots: number;
}

export interface PlatformCard extends Totals {
  readonly id: string;
  readonly name: string;
  readonly holdings: number;
  readonly groups: readonly string[];
  readonly unpriced: number;
  readonly selected: boolean;
}

export interface GroupChip {
  readonly group: AssetGroup;
  readonly label: string;
  readonly holdings: number;
  readonly selected: boolean;
}

export interface HoldingRow extends Totals {
  readonly instrumentId: string;
  readonly name: string;
  readonly platformId: string;
  readonly platformName: string;
  readonly groupLabel: string;
  readonly stale: boolean;
  readonly unpriced: boolean;
}

export interface PortfolioView {
  /** Totals for whatever the filters select. */
  readonly totals: Totals;
  readonly platforms: readonly PlatformCard[];
  readonly groups: readonly GroupChip[];
  readonly holdings: readonly HoldingRow[];
  readonly unpricedCount: number;
  readonly staleCount: number;
}

function totalsOf(members: readonly PositionInput[]): Totals {
  const invested = sumReporting(members.map((p) => p.reportingCostBasis));
  const value = sumReporting(members.map((p) => p.reportingMarketValue));
  // F27: the single definition of invested and absolute return.
  const investedGross = members.every((p) => p.reportingCostGross !== undefined)
    ? sumReporting(members.map((p) => p.reportingCostGross ?? null))
    : null;
  const figures = returnFigures({ costOfHoldings: invested, marketValue: value, costGross: investedGross });
  return {
    invested,
    value,
    gain: figures.unrealisedGain,
    gainPercent: figures.absoluteReturn,
    investedGross,
    gainGross: figures.gross?.unrealisedGain ?? null,
    gainGrossPercent: figures.gross?.absoluteReturn ?? null,
    unknownChargeLots: members.reduce((n, p) => n + (p.unknownChargeLots ?? 0), 0),
  };
}

const platformOf = (p: PositionInput) => p.instrument.institutionId?.value ?? UNASSIGNED;

export function parseFilters(
  params: { readonly platform?: string | string[]; readonly group?: string | string[] },
  groups: readonly AssetGroup[],
): PortfolioFilters {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  const group = one(params.group);
  return {
    platform: one(params.platform),
    group: group !== null && (groups as readonly string[]).includes(group) ? (group as AssetGroup) : null,
  };
}

export function portfolioView(
  positions: readonly PositionInput[],
  platforms: readonly PlatformName[],
  filters: PortfolioFilters,
): PortfolioView {
  const nameOf = new Map(platforms.map((p) => [p.id, p.name]));
  const platformName = (id: string) => (id === UNASSIGNED ? "Unassigned" : nameOf.get(id) ?? "Unknown platform");

  // Platform cards respect the asset-class filter; group chips respect the platform filter.
  // So each filter shows what is available under the other, and neither empties itself.
  const inGroup = positions.filter((p) => filters.group === null || groupOf(p.instrument) === filters.group);
  const onPlatform = positions.filter((p) => filters.platform === null || platformOf(p) === filters.platform);
  const selected = inGroup.filter((p) => filters.platform === null || platformOf(p) === filters.platform);

  const byPlatform = Map.groupBy(inGroup, platformOf);
  const cards: PlatformCard[] = [...byPlatform.entries()].map(([id, members]) => ({
    id,
    name: platformName(id),
    holdings: members.length,
    groups: [...new Set(members.map((m) => groupLabel(groupOf(m.instrument))))].sort(),
    unpriced: members.filter((m) => m.reportingMarketValue === null).length,
    selected: filters.platform === id,
    ...totalsOf(members),
  }));
  // Largest first; unknown values sink; Unassigned always last.
  cards.sort((a, b) => {
    if ((a.id === UNASSIGNED) !== (b.id === UNASSIGNED)) return a.id === UNASSIGNED ? 1 : -1;
    const av = a.value?.minor ?? -1n;
    const bv = b.value?.minor ?? -1n;
    return av === bv ? a.name.localeCompare(b.name) : bv > av ? 1 : -1;
  });

  const byGroup = Map.groupBy(onPlatform, (p) => groupOf(p.instrument));
  const groups: GroupChip[] = [...byGroup.entries()]
    .map(([group, members]) => ({ group, label: groupLabel(group), holdings: members.length, selected: filters.group === group }))
    .sort((a, b) => b.holdings - a.holdings || a.label.localeCompare(b.label));

  const holdings: HoldingRow[] = selected
    .map((p) => {
      const id = platformOf(p);
      return {
        instrumentId: p.instrumentId.value,
        name: p.label,
        platformId: id,
        platformName: platformName(id),
        groupLabel: groupLabel(groupOf(p.instrument)),
        stale: p.isStale,
        unpriced: p.reportingMarketValue === null,
        ...totalsOf([p]),
      };
    })
    .sort((a, b) => {
      const av = a.value?.minor ?? -1n;
      const bv = b.value?.minor ?? -1n;
      return av === bv ? a.name.localeCompare(b.name) : bv > av ? 1 : -1;
    });

  return {
    totals: totalsOf(selected),
    platforms: cards,
    groups,
    holdings,
    unpricedCount: selected.filter((p) => p.reportingMarketValue === null).length,
    staleCount: selected.filter((p) => p.isStale).length,
  };
}
