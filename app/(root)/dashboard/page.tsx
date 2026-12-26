import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { Money } from "@/core/money";
import { count } from "@/core/format";
import { DateRange } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { Page as PageShell, Panel } from "../../../components/ui/page-shell";
import { Banner } from "../../../components/ui/banner";
import { FigureText } from "../../../components/ui/data-cell";
import { StatusBadge } from "../../../components/ui/status-badge";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { StandingMeasurements, standingSourcesFrom } from "@/app/standing.usecases";
import { scoreCard } from "@/domain/scoring/score-card";
import { NetWorthAgeSection } from "./net-worth-age-section";
import { NetWorthAgeLoading } from "./net-worth-age-view";
import { buildDashboardView, parseMode, toggleHref, worthChange } from "./dashboard-model";
import { chartBars, chartHref, parseRange, RANGE_SPAN, RANGES, type WorthRange } from "./worth-chart-model";
import type { WorthPoint } from "@/app/investment-plans.usecases";
import { DashboardHero, DisclosureToggle, FullAnalytics, InsightRow, NextMoves, PillarList, NetWorthTrend } from "./dashboard-view";

export const metadata: Metadata = { title: "Net Worth" };

/**
 * The dashboard.
 *
 * The headline is Net worth (owner, 2026-12-24, reversing Q1); headline, change and trend all
 * read one series (`plans.worthHistory`). Net worth and Total worth come from the horizon breakdown (`plans.worth`), derived
 * from postings at request time and stored nowhere. The figure that makes the books
 * checkable is on this page too: **B02**, the accounting identity, evaluated on the
 * same balances. When it holds, the balance sheet and the income statement are the
 * same system; when it does not, the page says so.
 *
 * Progressive disclosure: the default is the headline, the chart, the health word,
 * three moves and a few insights. `?view=full` opens the rest. Anything not
 * derivable renders as an em-dash, because a zero is a claim and an em-dash is an
 * admission.
 */
export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ basis?: string; view?: string; range?: string }> }) {
  await connection();
  // Real is the default (DESIGN §8); only an explicit "nominal" switches it.
  const params = await searchParams;
  const requestedBasis = params.basis === "nominal" ? "nominal" : "real";
  const mode = parseMode(params.view);
  const range = parseRange(params.range);

  const userId = await currentUserId();
  await ensureSeeded(userId);

  const today = todayInIST();
  const { reports, repositories, plans } = services();
  // Started once and shared: the headline and readiness read the same measure, at no extra cost.
  const worthCall = plans.worth.execute({ userId, asOf: today });

  const [statements, series, personal, pendingRows, worth, history, measured, flows] = await Promise.all([
    reports.statements.execute({
      userId,
      asOf: today,
      period: DateRange.of(today.startOfMonth().plusMonths(-11), today),
    }),
    reports.netWorthSeries.execute({ userId, months: 12, asOf: today }),
    reports.personal.execute({ userId, asOf: today }),
    repositories.imports.pendingRowCounts(userId),
    worthCall,
    plans.worthHistory.execute({ userId, asOf: today, months: RANGE_SPAN[range].months, step: RANGE_SPAN[range].step }),
    // Built here, as /standing does: the sources are the container's repositories.
    new StandingMeasurements(standingSourcesFrom({ ...repositories, worth: () => worthCall })).execute({ userId, today }),
    repositories.balances.monthlyFlows(userId, DateRange.of(today.startOfMonth().plusMonths(-11), today)),
  ]);
  if (!statements.ok) throw new Error(statements.error.message);
  if (!series.ok) throw new Error(series.error.message);
  if (!personal.ok) throw new Error(personal.error.message);
  if (!worth.ok) throw new Error(worth.error.message);
  if (!history.ok) throw new Error(history.error.message);
  if (!measured.ok) throw new Error(measured.error.message);

  const sheet = statements.value.balanceSheet;
  // Book month-ends: only for B03 and "Peak book net worth", both labelled book.
  const points = series.value.series;
  // Headline, change and trend: one series, Net worth (worth-basis-consistency.md step 5).
  const { change, since: changeSince } = worthChange(history.value);
  /*
   * Rows staged by an import and never posted.
   *
   * The headline above is summed from the journal and cannot be wrong about what
   * is in it — which is exactly why it needs this. An import left half-reviewed
   * makes a truthful figure answer a different question than the one being asked,
   * and the queue is rarely balanced: leave the outflows unposted and net worth
   * reads high by however much they came to.
   */
  const pendingImportRows = pendingRows.reduce((total, pending) => total + pending.rows, 0);

  const peak = points.reduce(
    (highest, point) => (point.netWorth.isGreaterThan(highest) ? point.netWorth : highest),
    Money.zero(),
  );

  const income = statements.value.incomeStatement;
  const yearRows: { label: string; value: React.ReactNode; rule?: boolean }[] = [
    { label: "Income", value: <FigureText value={income.income.total} /> },
    { label: "Expenses", value: <FigureText value={income.expenses.total} /> },
    { label: "Saved", value: <FigureText value={income.net} tone="change" />, rule: true },
    { label: "Savings rate", value: <span className="tabular-nums">{income.savingsRate ? `${income.savingsRate.toFixed(1)}%` : "—"}</span> },
    { label: "Peak book net worth", value: peak.isZero ? "—" : <FigureText value={peak} /> },
  ];
  const card = scoreCard(measured.value.measurements, measured.value.facts, measured.value.previous);
  const view = buildDashboardView({
    breakdown: worth.value.breakdown,
    card,
    change,
    changeSince,
    savingsRate: income.savingsRate,
    runwayMonths: personal.value.runwayMonths === null ? null : Number(personal.value.runwayMonths),
    liquid: personal.value.liquidNetWorth,
    liquidShortfall: personal.value.liquidShortfall,
    pendingImportRows,
    unmatchedTransfers: sheet.unmatchedTransfers,
    assets: sheet.assets.total,
    liabilities: sheet.liabilities.total,
    peak,
    income12: income.income.total,
    expense12: income.expenses.total,
    lines: worth.value.lines,
    flows: flows.map((f) => ({ month: f.month, income: f.income, expense: f.expense })),
  });

  return (
    <PageShell>
      <h1 className="sr-only">Net worth</h1>
      <DashboardHero view={view} />

      {pendingImportRows > 0 && (
        <Banner tone="warning" title="Net worth is missing a part-reviewed import">
          <p>{count(pendingImportRows, pendingImportRows === 1 ? "imported row" : "imported rows")} {pendingImportRows === 1 ? "has" : "have"} not been added to your transactions yet, so {pendingImportRows === 1 ? "it is" : "they are"} not in the figure below.</p>
          <Link href="/imports">Finish the review</Link>
        </Banner>
      )}



      <NetTrendSection points={history.value} range={range} params={{ basis: params.basis, view: params.view, range: params.range }} />

      <NextMoves view={view} />
      <PillarList view={view} />
      <InsightRow insights={view.insights} label="Insights" />

      <div>
        <DisclosureToggle mode={mode} href={toggleHref(mode, requestedBasis)} />
      </div>
      {mode === "full" && (
        <FullAnalytics view={view}>
          <Suspense fallback={<NetWorthAgeLoading />}>
            <NetWorthAgeSection userId={userId} today={today} requested={requestedBasis} />
          </Suspense>
          <Panel title="Where it is" description="By asset class, from the account subtypes. Liabilities are not netted off.">
            {statements.value.allocation.length === 0 ? (
              <p className="text-sm text-(--fg-muted)">Nothing recorded yet.</p>
            ) : (
              <div className="space-y-3">
                {statements.value.allocation.map((bucket) => (
                  <div key={bucket.label}>
                    <div className="mb-1 flex items-baseline justify-between text-xs">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-(--fg-secondary)">{bucket.label}</span>
                      <span className="tabular-nums text-(--fg-muted)">
                        <FigureText value={bucket.value} format="compact" /> · {bucket.weight.toFixed(1)}%
                      </span>
                    </div>
                    <svg aria-hidden className="block h-1 w-full" preserveAspectRatio="none" viewBox="0 0 100 2">
                      <rect width="100" height="2" fill="var(--border)" />
                      <rect width={Math.max(0, Math.min(100, bucket.weight.toApproximateNumber()))} height="2" fill="var(--fg-secondary)" />
                    </svg>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel title="This year" description="Twelve months to today.">
            <dl className="space-y-3 text-sm">
              {yearRows.map((row) => (
                <div key={row.label} className={row.rule ? "flex items-baseline justify-between border-t border-(--border) pt-3" : "flex items-baseline justify-between"}>
                  <dt className="text-(--fg-muted)">{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          </Panel>
        </FullAnalytics>
      )}

      <Panel
        title="The books"
        description="Assets − liabilities = equity + (income − expenses). Checked on the same balances the figures above came from."
      >
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {statements.value.identityHolds ? (
            <>
              <StatusBadge tone="gain">B02 holds</StatusBadge>
              <span className="text-(--fg-secondary)">
                The balance sheet and the income statement are the same system.
              </span>
            </>
          ) : (
            <>
              <StatusBadge tone="loss">B02 fails</StatusBadge>
              <span className="text-(--loss)">
                The statements are out by <FigureText value={statements.value.identityDifference} /> — this is a bug
                in the ledger, not a rounding difference, and the figures above should not be
                trusted until it is found.
              </span>
            </>
          )}
        </div>
        <p className="mt-3 text-xs text-(--fg-muted)">
          {series.value.continuityHolds
            ? "Book net worth is continuous month to month (B03): every change is explained by the movements in that month."
            : "A month's net worth does not follow from the previous one — usually a backdated entry that a cached figure has not caught up with."}
        </p>
      </Panel>

      <Panel title="Go to">
        <nav aria-label="Sections" className="flex flex-wrap gap-4 text-sm">
          {[
            { label: "Accounts", href: "/accounts" },
            { label: "Transactions", href: "/transactions" },
            { label: "Investments", href: "/investments" },
            { label: "Deposits", href: "/deposits" },
            { label: "Cards", href: "/cards" },
          ].map((item) => (
            <Link key={item.href} href={item.href} className="text-(--accent) hover:underline">
              {item.label}
            </Link>
          ))}
        </nav>
      </Panel>
    </PageShell>
  );
}

/** The worth chart with its Net / Total and range links (mockup screen 6). */
function NetTrendSection({ points, range, params }: {
  points: readonly WorthPoint[];
  range: WorthRange;
  params: Readonly<Record<string, string | undefined>>;
}) {
  const first = points[0], last = points[points.length - 1];
  const delta = first && last ? last.net.minus(first.net) : null;
  return (
    <NetWorthTrend
      bars={chartBars(points, "net")}
      rangeName={RANGE_SPAN[range].name}
      rangeLinks={RANGES.map((r) => ({ label: r, href: chartHref(params, { range: r }), current: r === range }))}
      change={delta ? <><FigureText value={delta} tone="change" /> over {RANGE_SPAN[range].name}. <Link href="/worth" className="underline-offset-4 hover:underline">Short, Mid and Long on Worth →</Link></> : null}
    />
  );
}
