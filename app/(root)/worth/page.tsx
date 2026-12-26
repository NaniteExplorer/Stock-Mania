import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import type { Money } from "@/core/money";
import { count, rupee } from "@/core/format";
import { todayInIST } from "@/core/time/today";
import type { WorthLine } from "@/app/investment-plans.usecases";
import { Kpi, KpiStrip, Masthead, Page as PageShell, Panel } from "../../../components/ui/page-shell";
import { Banner } from "../../../components/ui/banner";
import { Button } from "../../../components/ui/button";
import { FigureText } from "../../../components/ui/data-cell";
import { StatusBadge } from "../../../components/ui/status-badge";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { setLineHorizon } from "./actions";
import { WorthChart } from "./worth-chart";
import { chartBars, chartHref, parseLine, parseRange, RANGE_SPAN, RANGES } from "../dashboard/worth-chart-model";

export const metadata: Metadata = { title: "Worth" };

type H = "SHORT" | "MID" | "LONG";
const COLUMNS: readonly { horizon: H; title: string; sub: string }[] = [
  { horizon: "SHORT", title: "Short · under 1 year", sub: "Cash you can reach now" },
  { horizon: "MID", title: "Mid · 1–5 years", sub: "Goals before retirement" },
  { horizon: "LONG", title: "Long · retirement", sub: "Counted only in Total worth" },
];
const LABEL: Record<H, string> = { SHORT: "Short", MID: "Mid", LONG: "Long" };
const eyebrow = "text-[10px] font-semibold uppercase tracking-[0.12em] text-(--fg-secondary)";

/**
 * Worth: Net (Short + Mid − near liabilities) and Total (Net + Long − long liabilities).
 * Every line counts by the horizon the owner gave it, or its default; lines with
 * neither are left out and named in a banner rather than guessed.
 */
export default async function WorthPage({ searchParams }: { searchParams: Promise<{ range?: string; worth?: string }> }) {
  await connection();
  const params = await searchParams;
  const range = parseRange(params.range);
  const line = parseLine(params.worth);
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const today = todayInIST();
  const { plans } = services();
  const [result, history] = await Promise.all([
    plans.worth.execute({ userId, asOf: today }),
    plans.worthHistory.execute({ userId, asOf: today, months: RANGE_SPAN[range].months, step: RANGE_SPAN[range].step }),
  ]);
  if (!result.ok) throw new Error(result.error.message);
  const points = history.ok ? history.value : [];
  const first = points[0], last = points[points.length - 1];
  const delta = first && last ? (line === "net" ? last.net.minus(first.net) : last.total.minus(first.total)) : null;
  const keep = { range: params.range, worth: params.worth };
  const { breakdown: b, lines, atCostCount } = result.value;
  // Family register (family-held-assets-feasibility.md D1): a count of items only, never money.
  const familyCount = await services().familyHeld.count(userId).catch(() => 0);

  // Every card sits with the liabilities, even when paid off or overpaid.
  const isCard = (line: WorthLine) => line.group === "CREDIT_CARD";
  const assets = lines.filter((line) => line.side === "ASSET" && !isCard(line));
  const liabilities = lines.filter((line) => line.side === "LIABILITY" || isCard(line));
  const unclassified = assets.filter((line) => line.horizon === null);

  return (
    <PageShell>
      <Masthead
        title="Worth"
        subtitle="Bank, deposits, investments and liabilities together. Each item counts by the horizon you gave it."
        hero={rupee(b.net)}
      />
      {familyCount > 0 && <p className="text-sm text-(--fg-secondary)"><Link href="/family" className="hover:underline">Bought for family: {count(familyCount, familyCount === 1 ? "item" : "items")} · not counted →</Link></p>}

      {lines.length === 0 ? (
        <Panel title="Nothing to count yet">
          <p className="text-sm text-(--fg-muted)">Add an account or a holding and it will appear here under Short, Mid or Long.</p>
          <Link href="/accounts" className="mt-3 inline-block text-sm text-(--accent) hover:underline">Add an account</Link>
        </Panel>
      ) : (
        <>
          {(b.unclassifiedCount > 0 || atCostCount > 0) && (
            <Banner tone="warning" title="Some of your worth is not fully counted">
              {b.unclassifiedCount > 0 && (
                <p>
                  {count(b.unclassifiedCount, b.unclassifiedCount === 1 ? "item has" : "items have")} no horizon ({rupee(b.unclassified)}), so{" "}
                  {b.unclassifiedCount === 1 ? "it is" : "they are"} left out of both figures. Choose Short, Mid or Long below.
                </p>
              )}
              {atCostCount > 0 && (
                <p>{count(atCostCount, atCostCount === 1 ? "holding is" : "holdings are")} valued at cost because no price was found.</p>
              )}
            </Banner>
          )}

          <KpiStrip>
            <Kpi label="Net worth · Short + Mid − liabilities" value={rupee(b.net)} detail={<Formula parts={[["Short", b.short], ["+ Mid", b.mid], ["− Liabilities", b.nearLiabilities]]} />} />
            <Kpi
              label="Total worth · Net + Long"
              value={rupee(b.total)}
              detail={<Formula parts={[["Net", b.net], ["+ Long", b.long], ...(b.longLiabilities.isZero ? [] : [["− Long liabilities", b.longLiabilities] as [string, Money]])]} />}
            />
          </KpiStrip>

          {points.length > 1 && (
            <WorthChart
              bars={chartBars(points, line)}
              line={line}
              rangeName={RANGE_SPAN[range].name}
              rangeLinks={RANGES.map((r) => ({ label: r, href: chartHref(keep, { range: r }, "/worth"), current: r === range }))}
              lineLinks={[
                { label: "NET", href: chartHref(keep, { worth: "net" }, "/worth"), current: line === "net" },
                { label: "TOTAL", href: chartHref(keep, { worth: "total" }, "/worth"), current: line === "total" },
              ]}
              change={delta ? <><FigureText value={delta} tone="change" /> over {RANGE_SPAN[range].name}. Today&apos;s Short / Mid / Long choices are applied to every month.</> : null}
            />
          )}

          <Panel title="The formula" description="Short + Mid − Liabilities = Net. Net + Long = Total.">
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-2 text-sm tabular-nums" aria-label="Worth formula">
              <Term label="Short" value={b.short} /> <span aria-hidden>+</span>
              <Term label="Mid" value={b.mid} /> <span aria-hidden>−</span>
              <Term label="Liabilities" value={b.nearLiabilities} /> <span aria-hidden>=</span>
              <Term label="Net" value={b.net} strong /> <span aria-hidden>+</span>
              <Term label="Long" value={b.long} />
              {!b.longLiabilities.isZero && (<><span aria-hidden>−</span><Term label="Long liabilities" value={b.longLiabilities} /></>)}
              <span aria-hidden>=</span>
              <Term label="Total" value={b.total} strong />
            </p>
          </Panel>

          <div className="grid gap-4 lg:grid-cols-3">
            {COLUMNS.map((column) => {
              const items = assets.filter((line) => line.horizon === column.horizon);
              const total = column.horizon === "SHORT" ? b.short : column.horizon === "MID" ? b.mid : b.long;
              return (
                <Panel key={column.horizon} title={column.title} description={column.sub} actions={<FigureText value={total} />}>
                  <LineList lines={items} empty={`Nothing set to ${LABEL[column.horizon]} yet.`} />
                </Panel>
              );
            })}
          </div>

          {unclassified.length > 0 && (
            <Panel title="No horizon yet" description="Left out of Net and Total until you choose one." actions={<FigureText value={b.unclassified} />}>
              <LineList lines={unclassified} empty="" />
            </Panel>
          )}

          <Panel title="Liabilities · taken off Net" description="Mark a loan Long to set it against Total worth only." actions={<FigureText value={b.nearLiabilities.plus(b.longLiabilities)} />}>
            <LineList lines={liabilities} empty="No loans or cards recorded." />
          </Panel>

          <p className="text-xs text-(--fg-muted)">
            Defaults: bank = Short · deposits = Mid · funds, stocks, gold = Mid · EPF, PPF, NPS = Long. Change any line with its Short / Mid / Long control.
          </p>
        </>
      )}
    </PageShell>
  );
}

function Formula({ parts }: { parts: readonly (readonly [string, Money])[] }) {
  return (
    <span className="tabular-nums">
      {parts.map(([label, value], index) => (
        <span key={label}>{index > 0 ? " " : ""}{label} {rupee(value)}</span>
      ))}
    </span>
  );
}

function Term({ label, value, strong = false }: { label: string; value: Money; strong?: boolean }) {
  return (
    <span className="inline-flex flex-col">
      <span className={eyebrow}>{label}</span>
      <span className={strong ? "font-semibold text-(--fg)" : "text-(--fg-secondary)"}>{rupee(value)}</span>
    </span>
  );
}

function LineList({ lines, empty }: { lines: readonly WorthLine[]; empty: string }) {
  if (lines.length === 0) return empty ? <p className="py-3 text-sm text-(--fg-muted)">{empty}</p> : null;
  return (
    <ul>
      {lines.map((line) => (
        <li key={`${line.kind}:${line.id}`} className="border-t border-(--border) py-3 text-sm first:border-t-0">
          <div className="flex items-baseline justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate font-semibold">
                <Link href={line.kind === "ACCOUNT" ? `/accounts/${line.id}` : `/investments/${line.id}`} className="hover:underline">{line.name}</Link>
              </p>
              <p className="text-xs text-(--fg-muted)">
                {line.group === "RECEIVABLE" ? "TAX REFUND DUE · reclaimed when you file your return" : line.group}
                {line.group === "CREDIT_CARD" && line.value.isZero && " · paid off"}
                {line.group === "CREDIT_CARD" && line.side === "ASSET" && " · overpaid, counted in Short"}
                {line.atCost && " · at cost"}
              </p>
            </div>
            <FigureText value={line.value} />
          </div>
          <HorizonControl line={line} />
        </li>
      ))}
    </ul>
  );
}

function HorizonControl({ line }: { line: WorthLine }) {
  const marker = line.source === "OWNER" ? "your choice" : line.source === "DEFAULT" ? "default" : "not set";
  return (
    <form action={setLineHorizon} className="mt-2 flex flex-wrap items-center gap-2" aria-label={`Horizon for ${line.name}`}>
      <input type="hidden" name="kind" value={line.kind} />
      <input type="hidden" name="id" value={line.id} />
      {(["SHORT", "MID", "LONG"] as const).map((horizon) => (
        <Button
          key={horizon}
          type="submit"
          name="horizon"
          value={horizon}
          size="xs"
          variant={line.horizon === horizon ? "default" : "outline"}
          aria-pressed={line.horizon === horizon}
        >
          {LABEL[horizon]}
        </Button>
      ))}
      <StatusBadge tone={line.source === "OWNER" ? "accent" : "neutral"}>{marker}</StatusBadge>
      {line.source === "OWNER" && (
        <Button type="submit" name="horizon" value="DEFAULT" size="xs" variant="link">Reset to default</Button>
      )}
    </form>
  );
}
