import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import type { Money } from "@/core/money";
import { ASSET_GROUPS } from "@/domain/asset-groups";
import { count, percentage, rupee, signed, unknown, type FigureValue } from "@/core/format";
import { Page as Shell, Masthead, KpiStrip, Kpi, Panel } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { FilterLinks } from "@/components/ui/filter-links";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { InstitutionMark } from "@/ui/provider-picker";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { parseFilters, portfolioView, UNASSIGNED } from "../../portfolio-model";

export const metadata: Metadata = { title: "Platform" };

const UNPRICED = "Withheld: a holding has no price yet";

/**
 * One platform's detail (opened from its tile on Investments): what you hold
 * there, its totals, and its asset classes. The class filter is a URL (`?group=`).
 */
export default async function Page({ params, searchParams }: {
  params: Promise<{ platformId: string }>;
  searchParams: Promise<{ group?: string | string[] }>;
}) {
  await connection();
  const { platformId } = await params;
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const { investing, repositories } = services();
  const [portfolio, platforms] = await Promise.all([
    investing.valuePortfolio.execute({ userId, asOf: todayInIST() }),
    repositories.platforms.list(userId, { includeArchived: true }),
  ]);
  if (!portfolio.ok) throw new Error(portfolio.error.message);

  const { group } = parseFilters(await searchParams, ASSET_GROUPS);
  const names = platforms.map((p) => ({ id: p.id.value, name: p.name }));
  const view = portfolioView(portfolio.value.valued, names, { platform: platformId, group });
  const card = view.platforms.find((p) => p.id === platformId);
  if (!card) notFound();

  // Class chips for this platform only (the shared view counts every platform).
  const own = portfolioView(portfolio.value.valued, names, { platform: platformId, group: null });
  const classes = own.groups.filter((g) => own.holdings.some((h) => h.groupLabel === g.label));
  const base = `/investments/platform/${encodeURIComponent(platformId)}`;
  const totals = group ? view.totals : card;

  return (
    <Shell>
      <p className="text-xs text-(--fg-muted)"><Link href="/investments" className="underline">Investments</Link> / {card.name}</p>
      <Masthead
        title={card.name}
        subtitle={`${count(card.holdings)} holding${card.holdings === 1 ? "" : "s"}${group ? ` · ${classes.find((g) => g.group === group)?.label ?? ""}` : ""}`}
        hero={totals.value ? rupee(totals.value) : unknown(UNPRICED)}
        side={
          <div className="flex flex-wrap items-center gap-3">
            {card.holdings === 1 && view.holdings.length === 1 && (
              <Button asChild>
                <Link href={`/investments/${view.holdings[0].instrumentId}/record`}>Record transaction</Link>
              </Button>
            )}
            <InstitutionMark institution={platformId === UNASSIGNED ? null : card.name} size={44} />
          </div>
        }
      />

      <KpiStrip>
        <Kpi label="Invested" value={money(totals.invested)} detail="Cost of what you still hold, after charges" />
        <Kpi label="Current" value={money(totals.value)} detail="At the latest resolved price" />
        <Kpi label="Gain" value={totals.gain ? signed(totals.gain) : unknown(UNPRICED)} detail={totals.gainPercent ? percentage(totals.gainPercent) : "—"} />
        <Kpi label="Asset classes" value={count(classes.length)} detail={classes.map((g) => g.label).join(", ") || "—"} />
      </KpiStrip>

      {platformId === UNASSIGNED && (
        <Banner title="No platform set">
          <p>These holdings have no platform yet. Set one on each holding so it joins its platform&apos;s tile.</p>
        </Banner>
      )}
      {card.unpriced > 0 && (
        <Banner title="Some prices need attention">
          <p>{card.unpriced} holding{card.unpriced === 1 ? " has" : "s have"} no price, so totals that include {card.unpriced === 1 ? "it" : "them"} are left blank rather than understated.</p>
        </Banner>
      )}

      {classes.length > 1 && (
        <FilterLinks
          label="Asset class"
          options={[
            { href: base, label: "All classes", current: group === null },
            ...classes.map((g) => ({ href: g.group === group ? base : `${base}?group=${g.group}`, label: g.label, count: g.holdings, current: g.group === group })),
          ]}
        />
      )}

      <Panel title="Holdings" flush>
        <Table aria-label={`Holdings on ${card.name}, with invested, current value and gain`}>
          <TableHeader>
            <TableRow>
              <TableHead>Holding</TableHead>
              <TableHead className="text-right">Invested</TableHead>
              <TableHead className="text-right">Current</TableHead>
              <TableHead className="text-right">Gain</TableHead>
              <TableHead className="text-right"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.holdings.length === 0 && (
              <TableRow><TableCell colSpan={5} className="text-(--fg-muted)">No holdings in this class. <Link href={base} className="underline">Show all</Link></TableCell></TableRow>
            )}
            {view.holdings.map((h) => (
              <TableRow key={h.instrumentId}>
                <TableCell>
                  <Link href={`/investments/${h.instrumentId}`} className="font-medium text-(--fg) hover:underline">{h.name}</Link>
                  <p className="text-xs text-(--fg-muted)">{h.groupLabel}{h.stale ? " · price out of date" : ""}</p>
                </TableCell>
                <TableCell className="text-right tabular-nums">{text(money(h.invested))}</TableCell>
                <TableCell className="text-right tabular-nums">{h.unpriced ? "No price" : text(money(h.value))}</TableCell>
                <TableCell className={`text-right tabular-nums ${!h.gain || h.gain.isZero ? "" : h.gain.isNegative ? "text-(--loss)" : "text-(--gain)"}`}>
                  {h.gain ? `${text(signed(h.gain))}${h.gainPercent ? ` (${text(percentage(h.gainPercent))})` : ""}` : "—"}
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

      <p className="text-xs text-(--fg-muted)">
        <Link className="underline" href="/investments/schedules">SIPs &amp; autopay</Link> · <Link className="underline" href="/investments/activity">activity</Link> · <Link className="underline" href="/platforms">manage platforms</Link>
      </p>
    </Shell>
  );
}

function money(value: Money | null): FigureValue {
  return value ? rupee(value) : unknown(UNPRICED);
}

function text(value: FigureValue): string {
  return typeof value === "string" ? value : "—";
}

