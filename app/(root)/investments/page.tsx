import type { Metadata } from "next";
import Link from "next/link";
import { PlusCircle } from "lucide-react";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import type { Money } from "@/core/money";
import { ASSET_GROUPS, groupLabel } from "@/domain/asset-groups";
import { count, percentage, rupee, signed, unknown, type FigureValue } from "@/core/format";
import { Page as Shell, Masthead, KpiStrip, Kpi, Panel } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { FilterLinks } from "@/components/ui/filter-links";
import { PlatformTile, PlatformTileGrid } from "@/components/ui/platform-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { InstitutionMark } from "@/ui/provider-picker";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { parseFilters, portfolioView, UNASSIGNED, type PortfolioFilters, type Totals } from "./portfolio-model";
import { GrossOnly, NetOnly, PlViewSwitch } from "./pl-view";
import { PL_LABELS, PL_TOOLTIPS, chargesNotRecordedTag, chargesNotRecordedTooltip } from "@/domain/pl-labels";

export const metadata: Metadata = { title: "Investments" };

const UNPRICED = "Withheld: a holding has no price yet";

/**
 * Investments, platform first (approved mockup screen 1, 2026-12-13).
 *
 * Where the money is comes first — one tile per platform with invested, current
 * and gain — then asset classes, then the holdings themselves. Both filters are
 * URLs (`?platform=` and `?group=`), so a filtered view survives reload and Back.
 * Worth (Net / Total) is not here: it includes bank, cash and liabilities and
 * lives on the Worth screen.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ platform?: string | string[]; group?: string | string[] }> }) {
  await connection();
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const { investing, repositories } = services();
  const [portfolio, platforms] = await Promise.all([
    investing.valuePortfolio.execute({ userId, asOf: todayInIST() }),
    repositories.platforms.list(userId, { includeArchived: true }),
  ]);
  if (!portfolio.ok) throw new Error(portfolio.error.message);

  const positions = portfolio.value.valued;
  if (positions.length === 0) {
    return (
      <Shell>
        <Masthead title="Investments" side={<AddInvestmentLink />} />
        <Banner title="Nothing invested yet">
          <p>Add your first investment through the platform you bought it on — Groww, Zerodha, SafeGold or your bank. Each platform then gets its own tile here.</p>
          <AddInvestmentLink />
        </Banner>
      </Shell>
    );
  }

  const filters = parseFilters(await searchParams, ASSET_GROUPS);
  const view = portfolioView(
    positions,
    platforms.map((p) => ({ id: p.id.value, name: p.name })),
    filters,
  );
  const scope = scopeLabel(filters, view.platforms.find((p) => p.id === filters.platform)?.name);

  return (
    <Shell>
      <Masthead
        title="Investments"
        subtitle={`Portfolio value · ${scope}`}
        hero={view.totals.value ? rupee(view.totals.value) : unknown(UNPRICED)}
        side={<AddInvestmentLink />}
      />

      <KpiStrip>
        <Kpi label="Invested" value={money(view.totals.invested)} detail="Cost of what you still hold, after charges" />
        <Kpi label="Current" value={money(view.totals.value)} detail="At the latest resolved price" />
        <Kpi
          label={PL_LABELS.netPl}
          info={PL_TOOLTIPS.net}
          value={gainFigure(view.totals)}
          detail={
            <>
              {view.totals.gainPercent ? text(percentage(view.totals.gainPercent)) : "—"}
              {" · "}
              {PL_LABELS.grossPl} {view.totals.gainGross ? text(signed(view.totals.gainGross)) : "—"}
              {view.totals.gainGrossPercent ? ` (${text(percentage(view.totals.gainGrossPercent))})` : ""}
            </>
          }
        />
        <Kpi label="Holdings" value={count(view.holdings.length)} detail={`${count(view.platforms.length)} platforms`} />
      </KpiStrip>

      {view.totals.unknownChargeLots > 0 && (
        <p className="text-xs text-(--warn)" role="note" title={chargesNotRecordedTooltip(view.totals.unknownChargeLots)}>
          {chargesNotRecordedTag(view.totals.unknownChargeLots)} — {PL_LABELS.netPl} may be overstated until they are added from the contract notes.
        </p>
      )}

      {(view.unpricedCount > 0 || view.staleCount > 0) && (
        <Banner title="Some prices need attention">
          <p>
            {view.unpricedCount > 0 && `${view.unpricedCount} holding${view.unpricedCount === 1 ? " has" : "s have"} no price, so totals that include ${view.unpricedCount === 1 ? "it" : "them"} are left blank rather than understated. `}
            {view.staleCount > 0 && `${view.staleCount} price${view.staleCount === 1 ? " is" : "s are"} out of date.`}
          </p>
        </Banner>
      )}

      <PlatformTileGrid label="Platforms">
        {view.platforms.map((p) => (
          <PlatformTile
            key={p.id}
            href={`/investments/platform/${encodeURIComponent(p.id)}`}
            current={p.selected}
            mark={<InstitutionMark institution={p.id === UNASSIGNED ? null : p.name} size={28} />}
            name={p.name}
            meta={`${p.holdings} holding${p.holdings === 1 ? "" : "s"}`}
            value={text(p.value ? rupee(p.value) : unknown(UNPRICED))}
            invested={text(money(p.invested))}
            gain={p.gain ? `${text(signed(p.gain, { compact: true }))}${p.gainPercent ? ` · ${text(percentage(p.gainPercent))}` : ""}` : "—"}
            gainTone={!p.gain || p.gain.isZero ? "neutral" : p.gain.isNegative ? "loss" : "gain"}
            warning={p.unpriced > 0 ? `${p.unpriced} unpriced` : p.id === UNASSIGNED ? "Set a platform on these holdings" : undefined}
          />
        ))}
      </PlatformTileGrid>

      <FilterLinks
        label="Asset class"
        options={[
          { href: hrefFor({ ...filters, group: null }), label: "All classes", current: filters.group === null },
          ...view.groups.map((g) => ({ href: hrefFor({ ...filters, group: g.selected ? null : g.group }), label: g.label, count: g.holdings, current: g.selected })),
        ]}
      />

      <PlViewSwitch caption=" · Invested and Gain columns follow this switch">
      <Panel title={`Holdings · ${scope}`} flush>
        <Table aria-label={`Holdings, ${scope}, with platform, invested, current value and gain`}>
          <TableHeader>
            <TableRow>
              <TableHead>Holding</TableHead>
              <TableHead>Platform</TableHead>
              <TableHead className="text-right">Invested</TableHead>
              <TableHead className="text-right">Current</TableHead>
              <TableHead className="text-right">Gain</TableHead>
              <TableHead className="text-right"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.holdings.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="text-(--fg-muted)">
                  No holdings match these filters. <Link href="/investments" className="underline">Clear filters</Link>
                </TableCell>
              </TableRow>
            )}
            {view.holdings.map((h) => (
              <TableRow key={`${h.platformId}:${h.instrumentId}`}>
                <TableCell>
                  <Link href={`/investments/${h.instrumentId}`} className="font-medium text-(--fg) hover:underline">{h.name}</Link>
                  <p className="text-xs text-(--fg-muted)">{h.groupLabel}{h.stale ? " · price out of date" : ""}</p>
                </TableCell>
                <TableCell>{h.platformName}</TableCell>
                <TableCell className="text-right tabular-nums">
                  <NetOnly>{text(money(h.invested))}</NetOnly>
                  <GrossOnly>{h.investedGross ? text(rupee(h.investedGross)) : "—"}</GrossOnly>
                  {h.unknownChargeLots > 0 && (
                    <span className="ml-1" title={chargesNotRecordedTooltip(h.unknownChargeLots)} aria-label={chargesNotRecordedTag(h.unknownChargeLots)}>
                      <StatusBadge tone="warning">!</StatusBadge>
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">{h.unpriced ? "No price" : text(money(h.value))}</TableCell>
                <TableCell className="text-right tabular-nums">
                  <NetOnly>
                    <span className={toneClass(h.gain)}>{h.gain ? `${text(signed(h.gain))}${h.gainPercent ? ` (${text(percentage(h.gainPercent))})` : ""}` : "—"}</span>
                  </NetOnly>
                  <GrossOnly>
                    <span className={toneClass(h.gainGross)}>{h.gainGross ? `${text(signed(h.gainGross))}${h.gainGrossPercent ? ` (${text(percentage(h.gainGrossPercent))})` : ""}` : "—"}</span>
                  </GrossOnly>
                </TableCell>
                <TableCell className="text-right">
                  <Button asChild variant="ghost" size="xs">
                    <Link href={`/investments/${h.instrumentId}/record`} aria-label={`Record a transaction for ${h.name}`}>Record</Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Panel>
      </PlViewSwitch>

      <p className="text-xs text-(--fg-muted)">
        More views: <Link className="underline" href="/investments/holdings">all holdings</Link> · <Link className="underline" href="/investments/performance">performance</Link> · <Link className="underline" href="/investments/activity">activity</Link> · <Link className="underline" href="/platforms">manage platforms</Link> · <Link className="underline" href="/investments/data">Advanced: live data status</Link>
      </p>
    </Shell>
  );
}

function hrefFor(filters: PortfolioFilters): string {
  const q = new URLSearchParams();
  if (filters.platform) q.set("platform", filters.platform);
  if (filters.group) q.set("group", filters.group);
  const s = q.toString();
  return s ? `/investments?${s}` : "/investments";
}

function scopeLabel(filters: PortfolioFilters, platformName: string | undefined): string {
  const parts = [platformName ?? (filters.platform ? "Selected platform" : "All platforms")];
  if (filters.group) parts.push(groupLabel(filters.group));
  return parts.join(" · ");
}

function money(value: Money | null): FigureValue {
  return value ? rupee(value) : unknown(UNPRICED);
}

function toneClass(gain: Money | null): string {
  return !gain || gain.isZero ? "" : gain.isNegative ? "text-(--loss)" : "text-(--gain)";
}

function gainFigure(t: Totals): FigureValue {
  return t.gain ? signed(t.gain) : unknown(UNPRICED);
}

/** A figure as plain text, for places that take a string. */
function text(value: FigureValue): string {
  return typeof value === "string" ? value : "—";
}

function AddInvestmentLink() {
  return (
    <Button asChild>
      <Link href="/investments/new">
        <PlusCircle className="h-4 w-4" aria-hidden />
        Add investment
      </Link>
    </Button>
  );
}
