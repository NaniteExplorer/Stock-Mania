import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { Money } from "@/core/money";
import { DateRange } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { Page as PageShell, Panel } from "../../../components/ui/page-shell";
import { Banner } from "../../../components/ui/banner";
import { FigureText } from "../../../components/ui/data-cell";
import { StatusBadge } from "../../../components/ui/status-badge";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { StandingMeasurements, standingSourcesFrom } from "@/app/standing.usecases";
import { scoreCard } from "@/domain/scoring/score-card";
import { NetWorthAgeSection } from "./_net-worth-age/net-worth-age-section";
import { NetWorthAgeLoading } from "./_net-worth-age/net-worth-age-view";
import { NetWorthSummaryBuilder, parseMode, toggleHref, worthChange, type DashboardInputs } from "./_model/net-worth-summary-builder";
import { PendingReconciliationItem } from "./_model/pending-reconciliation-item";
import { chartBars, chartHref, parseRange, RANGE_SPAN, RANGES, type WorthRange } from "../_shared/worth-chart/worth-chart-model";
import type { WorthPoint } from "@/app/investment-plans.usecases";
import { AnalyticsToggle, DashboardHero, FullAnalytics, NetWorthTrend } from "./_components/net-worth-analytics";
import { DashboardOverviewBuilder } from "./_model/dashboard-overview-builder";
import { DashboardPanelState } from "./_model/dashboard-panel-state";
import { ActionItemCards, FinancialHealthAttention, KpiCards, type PanelLinks } from "./_components/dashboard-overview-cards";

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
 * Progressive disclosure: the default is the headline, the health word, action
 * items, KPI cards and pillars needing attention. `?view=full` opens the rest. Anything not
 * derivable renders as an em-dash, because a zero is a claim and an em-dash is an
 * admission.
 */
export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ basis?: string; view?: string; range?: string; panel?: string }> }) {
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

  const [statements, series, personal, pendingRows, worth, history, measured, flows, transit] = await Promise.all([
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
    // Read-only: what the post-sync resolver would still leave unpaired (amendment 2026-12-29).
    services().wallet.resolveTransit.execute({ userId, mode: "dry-run" }),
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
  const pendingImports = new PendingReconciliationItem(pendingRows.flatMap((account) => account.pending));

  const peak = points.reduce(
    (highest, point) => (point.netWorth.isGreaterThan(highest) ? point.netWorth : highest),
    Money.zero(),
  );

  // Earned, not every INCOME account: Wallet pass-through money is a to-do, not income (earned-income-and-wallet-reclassification.md).
  const earnings = statements.value.earnings;
  const yearRows: { label: string; value: React.ReactNode; rule?: boolean }[] = [
    { label: "Earned income", value: <FigureText value={earnings.earnedIncome} /> },
    { label: "Spending", value: <FigureText value={earnings.coreExpenses} /> },
    { label: "Saved", value: <FigureText value={earnings.netSavings} tone="change" />, rule: true },
    { label: "Savings rate", value: <span className="tabular-nums">{earnings.savingsRate ? `${earnings.savingsRate.toFixed(1)}%` : "—"}</span> },
    { label: "Peak book net worth", value: peak.isZero ? "—" : <FigureText value={peak} /> },
  ];
  const card = scoreCard(measured.value.measurements, measured.value.facts, measured.value.previous);
  const inputs: DashboardInputs = {
    breakdown: worth.value.breakdown,
    card,
    change,
    changeSince,
    savingsRate: earnings.savingsRate,
    runwayMonths: personal.value.runwayMonths === null ? null : Number(personal.value.runwayMonths),
    liquid: personal.value.liquidNetWorth,
    liquidShortfall: personal.value.liquidShortfall,
    pendingImports,
    unmatchedTransfers: sheet.unmatchedTransfers,
    ...(transit.ok ? {
      unpairedTransfers: {
        count: transit.value.unmatched.count,
        net: transit.value.unmatched.transitNet,
        legs: transit.value.unmatched.legs.map((leg) => ({ date: leg.date, account: leg.accountName, description: leg.description, amount: leg.transitAmount })),
      },
    } : {}),
    assets: sheet.assets.total,
    liabilities: sheet.liabilities.total,
    peak,
    earnedIncome12: earnings.earnedIncome,
    coreExpense12: earnings.coreExpenses,
    earnedByAccount: earnings.earnedByAccount.map((line) => ({ name: line.name, amount: line.amount })),
    unclassifiedInflows: earnings.unclassifiedInflows,
    unclassifiedOutflows: earnings.unclassifiedOutflows,
    lines: worth.value.lines,
    // Earned in / core out where the read model supplies them; the raw totals otherwise.
    flows: flows.map((f) => ({ month: f.month, income: f.earnedIncome ?? f.income, expense: f.coreExpense ?? f.expense })),
  };
  const view = new NetWorthSummaryBuilder().build(inputs);
  // Action items, KPIs and pillars as cards with detail panels; the open panel lives in `?panel=` (reload and Back work).
  const overview = DashboardOverviewBuilder.standard().build(inputs);
  const panelState = new DashboardPanelState("/dashboard", overview.panelKeys);
  const linkParams = { basis: params.basis, view: params.view, range: params.range };
  const links: PanelLinks = {
    current: panelState.parse(params.panel),
    openHref: (key) => panelState.href(linkParams, key),
    closeHref: panelState.href(linkParams, null),
  };

  return (
    <PageShell>
      <h1 className="sr-only">Net worth</h1>
      <DashboardHero view={view} />

      {pendingImports.rows > 0 && (
        <Banner tone="warning" title="Net worth is missing a part-reviewed import">
          <p>{pendingImports.bannerText()}</p>
          <Link href={pendingImports.href}>Finish the review</Link>
        </Banner>
      )}



      <ActionItemCards overview={overview} links={links} />
      <KpiCards overview={overview} links={links} />
      <FinancialHealthAttention overview={overview} links={links} />

      <div>
        <AnalyticsToggle mode={mode} href={toggleHref(mode, requestedBasis)} />
      </div>
      {mode === "full" && (
        <FullAnalytics view={view}>
          <NetTrendSection points={history.value} range={range} params={linkParams} />
          <Suspense fallback={<NetWorthAgeLoading />}>
            <NetWorthAgeSection userId={userId} today={today} requested={requestedBasis} />
          </Suspense>
          <Panel title="Where it is" description="By asset class, before debts.">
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

      <Panel title="The books" info="Assets less liabilities should equal equity plus income less expenses, and each month should follow from the one before.">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {statements.value.identityHolds
            ? <StatusBadge tone="gain">Balanced</StatusBadge>
            : (
              <>
                <StatusBadge tone="loss">Not balanced</StatusBadge>
                <span className="text-(--loss)">
                  Your books are out by <FigureText value={statements.value.identityDifference} />. This is a bug in Kosh:
                  do not trust the figures above until it is fixed.
                </span>
              </>
            )}
          {!series.value.continuityHolds && (
            <span className="text-(--warn)">One month does not follow from the last, usually because of a backdated entry.</span>
          )}
        </div>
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
