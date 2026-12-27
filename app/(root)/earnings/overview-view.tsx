import type { ReactNode } from "react";
import Link from "next/link";
import { Kpi, KpiStrip, Masthead, Page, Panel, Section } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FilterLinks } from "@/components/ui/filter-links";
import { UnknownFigure } from "@/components/ui/data-cell";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { FigureValue } from "@/core/format";
import { OverviewChart } from "./overview-chart";
import { REFERENCE_LABEL, overviewHref, type OverviewView } from "./overview-model";
import styles from "./earnings.module.css";
import { EmployerLogo } from "@/ui/employers/employer-logo";

function Fig({ value }: { value: FigureValue }) {
  return typeof value === "string" ? <span className={styles.figure}>{value}</span> : <UnknownFigure value={value} />;
}
const text = (value: FigureValue) => (typeof value === "string" ? value : "Unrecorded");

/** Neither record has anything yet: say what each tab is for and where to start. */
export function OverviewEmpty() {
  return <Page>
    <Masthead title="Earnings" subtitle={<span className={styles.scope}>{REFERENCE_LABEL}</span>} />
    <Banner title="Start your earnings story">
      <p>Add your jobs and pay revisions in Career to see what you were promised, and your salary credits, bonuses and other major money in the Journal to see what actually arrived. The Overview puts the two side by side, year by year.</p>
      <div className={styles.links}>
        <Button asChild size="sm"><Link href="/earnings/career">Add a job</Link></Button>
        <Button asChild size="sm" variant="outline"><Link href="/earnings/journal">Add a journal entry</Link></Button>
      </div>
    </Banner>
  </Page>;
}

export function OverviewScreen({ view, flow }: { view: OverviewView; flow?: ReactNode }) {
  const q = view.query;
  const k = view.kpis;
  return <Page>
    <Masthead title="Earnings" subtitle={<span className={styles.scope}>{REFERENCE_LABEL}</span>} hero={k.ctc.value} />
    <KpiStrip>
      <Kpi label="Current CTC" value={k.ctc.value} detail={k.ctc.detail} info={k.ctc.formula} />
      <Kpi label="Monthly in-hand" value={k.inHand.value} detail={k.inHand.detail} info={k.inHand.formula} />
      <Kpi label="Lifetime earned" value={k.lifetime.value} detail={k.lifetime.detail} info={k.lifetime.formula} />
      <Kpi label="Total received" value={k.received.value} detail={k.received.detail} info={k.received.formula} />
      <Kpi label="Last hike" value={k.hike.value} detail={k.hike.detail} info={k.hike.formula} />
    </KpiStrip>

    {!view.hasCareer && <Banner title="No career record yet"><p>Promised pay comes from your jobs and pay revisions. <Link href="/earnings/career">Add a job in Career</Link>.</p></Banner>}
    {!view.hasJournal && <Banner title="No journal entries yet"><p>Cash received comes from journal money-in entries. <Link href="/earnings/journal">Add one in the Journal</Link>.</p></Banner>}

    <Section heading="Promised vs received" />
    <div className={styles.toggles}>
      <FilterLinks label="Promised basis" options={[
        { href: overviewHref(q, { basis: "ANNUALISED" }), label: "Annualised at year end", current: q.basis === "ANNUALISED" },
        { href: overviewHref(q, { basis: "EARNED" }), label: "Earned in year", current: q.basis === "EARNED" },
      ]} />
      <FilterLinks label="Include ESOP" options={[
        { href: overviewHref(q, { equity: false }), label: "Cash", current: !q.equity },
        { href: overviewHref(q, { equity: true }), label: "Total incl. ESOP", current: q.equity },
      ]} />
    </div>
    {view.years.length === 0
      ? <Banner title="No years to compare yet"><p>Add a job or a journal entry to start the year-by-year view.</p></Banner>
      : <>
        <OverviewChart
          subtitle={view.unrecordedCount > 0 ? `${view.chartSummary} A year with no bar is unrecorded, not zero.` : view.chartSummary}
          rows={view.years.map((y) => ({ key: y.key, label: y.label, promised: text(y.promised), received: text(y.received), chart: y.chart }))} />
        <Panel title="Year by year" description="How much of your offer reached your account." flush>
          <Table aria-label="Promised CTC, cash received and realisation per financial year">
            <TableHeader><TableRow>
              <TableHead>Year</TableHead><TableHead align="right">Promised</TableHead><TableHead align="right">Received</TableHead><TableHead align="right">Received ÷ promised</TableHead><TableHead>How promised is worked out</TableHead>
            </TableRow></TableHeader>
            <TableBody>{view.years.map((y) => <TableRow key={y.key}>
              <TableCell>{y.label}{y.partial && <span className={styles.muted}> · partial</span>}</TableCell>
              <TableCell data-align="right"><Fig value={y.promised} /></TableCell>
              <TableCell data-align="right"><Fig value={y.received} /></TableCell>
              <TableCell data-align="right"><Fig value={y.realisation} /></TableCell>
              <TableCell className={styles.formula}>{y.promisedFormula}</TableCell>
            </TableRow>)}</TableBody>
          </Table>
        </Panel>
        <p className={styles.formula}>{view.receivedFormula}. Realisation = received ÷ promised × 100.</p>
      </>}

    {flow}

    <Section heading="Employers and roles" actions={<Link href="/earnings/career">Open Career</Link>} />
    <Panel title="Timeline">
      {view.timeline.length === 0
        ? <p className={styles.muted}>No jobs yet. <Link href="/earnings/career">Add your first job</Link>.</p>
        : <ol className={styles.timeline}>{view.timeline.map((t) => <li key={t.key}>
          <span className={styles.when}>{t.when}</span>
          <span className={styles.who}><EmployerLogo name={t.employer} size={32} /><span><span className={styles.employer}>{t.employer}</span><span className={styles.roles}>{t.roles} · {t.revisions}</span></span></span>
        </li>)}</ol>}
    </Panel>
  </Page>;
}
