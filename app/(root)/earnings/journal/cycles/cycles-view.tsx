import Link from "next/link";
import { Page, Panel, Section } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { StatusBadge } from "@/components/ui/status-badge";
import { UnknownFigure } from "@/components/ui/data-cell";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { FigureValue } from "@/core/format";
import { Bar } from "../journal-chart";
import { JournalTabs } from "../journal-view";
import { CYCLES_NOT_IN_NET_WORTH, EMPTY_CYCLES, NW_BASIS, NW_LABEL, SAVED_EXPLAINER, type CycleDetailView, type CyclesListView } from "./cycles-model";
import styles from "./cycles.module.css";

/** A figure string, the mask, or an unknown with its reason (em-dash + reason, never a zero). */
function Fig({ value }: { value: FigureValue | string }) {
  return typeof value === "string" ? <>{value}</> : <UnknownFigure value={value} />;
}

function MaskToggle({ masked, href }: { masked: boolean; href: string }) {
  return <Link href={masked ? href : `${href}?mask=1`} className={styles.link}>{masked ? "Show amounts" : "Hide amounts"}</Link>;
}

function Head({ title, subtitle, masked, href }: { title: string; subtitle: string; masked: boolean; href: string }) {
  return <header className={styles.head}>
    <span className={styles.eyebrow}>{CYCLES_NOT_IN_NET_WORTH}</span>
    <h1 className={styles.heading}>{title}</h1>
    <p className={styles.subtitle}>{subtitle}</p>
    <div className={styles.toolbar}><JournalTabs current="cycles" /><MaskToggle masked={masked} href={href} /></div>
  </header>;
}

/** Paired columns per cycle (income vs spent), last 12; values printed under each pair. Table fallback in a disclosure. */
function CycleColumns({ view }: { view: CyclesListView }) {
  if (view.masked) return <p className={styles.note}>The chart is hidden while amounts are hidden.</p>;
  return <figure className={styles.chart}>
    <figcaption className={styles.note}>Income and journal spends per cycle, latest {view.chart.length}. {CYCLES_NOT_IN_NET_WORTH}.</figcaption>
    <ul className={styles.legend} aria-label="Legend">
      <li><span className={styles.swatchIn} aria-hidden="true" />Income (journal)</li>
      <li><span className={styles.swatchOut} aria-hidden="true" />Spent (journal)</li>
    </ul>
    <ol className={styles.columns} aria-hidden="true">
      {view.chart.map((c) => <li key={c.key} className={styles.column}>
        <svg className={styles.pair} viewBox="0 0 20 100" preserveAspectRatio="none" focusable="false">
          <rect className={styles.fillIn} x="1" width="8" y={100 - c.income} height={c.income} />
          <rect className={styles.fillOut} x="11" width="8" y={100 - c.spent} height={c.spent} />
        </svg>
        <span className={styles.colLabel}>{c.label}</span>
        <span className={styles.colVal}>{c.incomeText}</span>
        <span className={styles.colVal}>{c.spentText}</span>
      </li>)}
    </ol>
    <details className={styles.details}>
      <summary>Show as a table</summary>
      <Table density="compact">
        <TableCaption>Income and spends per cycle (journal)</TableCaption>
        <TableHeader><TableRow><TableHead>Cycle starting</TableHead><TableHead align="right">Income</TableHead><TableHead align="right">Spent</TableHead></TableRow></TableHeader>
        <TableBody>{view.chart.map((c) => <TableRow key={c.key}><TableCell>{c.label}</TableCell><TableCell data-align="right">{c.incomeText}</TableCell><TableCell data-align="right">{c.spentText}</TableCell></TableRow>)}</TableBody>
      </Table>
    </details>
  </figure>;
}

export function CyclesScreen({ view }: { view: CyclesListView }) {
  const base = "/earnings/journal/cycles";
  const q = view.masked ? "?mask=1" : "";
  return <Page>
    <Head title="Salary cycles" subtitle="Each salary opens a cycle that runs to the day before the next one." masked={view.masked} href={base} />
    {!view.hasCycles
      ? <Banner title={EMPTY_CYCLES}>
          <p>{view.hasEntries ? "Your journal has entries but no salary yet. " : ""}Add a Salary entry in the journal; cycles are worked out from your salaries and never stored.</p>
          <Link href="/earnings/journal#add-entry" className={styles.link}>Add a salary</Link>
        </Banner>
      : <>
          {view.partial && <Banner tone="warning" title="Some book net worth figures are unavailable"><p>Those cells show a dash with the reason. Journal figures are complete.</p></Banner>}
          {view.registerUnavailable && <Banner tone="warning" title="The family register could not be read"><p>Register memos are hidden. Journal figures are complete.</p></Banner>}
          <Panel title="Cycles at a glance" description={`${CYCLES_NOT_IN_NET_WORTH}. No pie: income and spends are compared side by side.`}><CycleColumns view={view} /></Panel>
          <Section heading="Cycles" />
          <p className={styles.note}>{NW_LABEL}. {NW_BASIS}</p>
          <ol className={styles.list}>
            {view.cycles.map((c) => <li key={c.key}>
              <Link href={`${base}/${c.key}${q}`} className={styles.card}>
                <span className={styles.cardMain}>
                  <span className={styles.eyebrow}>{c.eyebrow}{c.chips.map((chip) => <StatusBadge key={chip.label} tone={chip.tone}>{chip.label}</StatusBadge>)}</span>
                  <span className={styles.display}><Fig value={c.saved} /> <span className={styles.meta}>saved (journal)</span></span>
                  <span className={styles.metrics}>
                    <span><span className={styles.metricLabel}>Income</span> {c.income}</span>
                    <span><span className={styles.metricLabel}>Spent</span> {c.spent}</span>
                    <span><span className={styles.metricLabel}>Family share</span> {c.familyShare}</span>
                  </span>
                  {c.longNote && <span className={styles.warnText}>{c.longNote}</span>}
                </span>
                <span className={styles.cardSide}>
                  <span className={styles.metricLabel}>Book net worth</span>
                  <span className={styles.nw}><Fig value={c.nwStart} /> <span aria-hidden="true">→</span><span className={styles.sr}> to </span> <Fig value={c.nwEnd} /></span>
                </span>
              </Link>
            </li>)}
          </ol>
        </>}
    {view.before && <Panel title="Before first salary" description="Not a cycle: entries dated before your first recorded salary.">
      <p className={styles.note}>{view.before.count} {view.before.count === 1 ? "entry" : "entries"} up to {view.before.until} · income {view.before.income} · spent {view.before.spent}</p>
    </Panel>}
    <p className={styles.scope}>{CYCLES_NOT_IN_NET_WORTH}</p>
  </Page>;
}

function Ranked({ rows, empty }: { rows: CycleDetailView["byWhom"]; empty: string }) {
  if (rows.length === 0) return <p className={styles.note}>{empty}</p>;
  return <ol className={styles.ranked}>{rows.map((r) => <li key={r.key} className={styles.rankRow}>
    <span className={styles.rankTop}><span>{r.label}<span className={styles.meta}> · {r.count} {r.count === 1 ? "entry" : "entries"}</span></span><span className={styles.figure}>{r.amount} <span className={styles.meta}>{r.share}</span></span></span>
    <Bar percent={r.bar} tone="out" />
  </li>)}</ol>;
}

export function CycleDetailScreen({ view }: { view: CycleDetailView }) {
  const f = view.figures;
  const href = `/earnings/journal/cycles/${view.key}`;
  return <Page>
    <Head title={view.title} subtitle={view.eyebrow} masked={view.masked} href={href} />
    <div className={styles.chips}>{view.chips.map((chip) => <StatusBadge key={chip.label} tone={chip.tone}>{chip.label}</StatusBadge>)}</div>
    {view.longNote && <Banner tone="warning" title={view.longNote}><p>Nothing is inferred; record the missing salary if there was one.</p></Banner>}
    {view.partial && <Banner tone="warning" title="Book net worth is unavailable for part of this cycle"><p>The dash shows the reason. Journal figures are complete.</p></Banner>}
    <dl className={styles.figures}>
      <div><dt>Salary</dt><dd>{f.salary}</dd></div>
      <div><dt>Other earnings</dt><dd>{f.otherEarnings}</dd></div>
      <div><dt>Income (journal)</dt><dd>{f.income}</dd></div>
      {f.otherMoneyIn && <div><dt>Other money in</dt><dd>{f.otherMoneyIn}</dd></div>}
      <div><dt>Spent (journal)</dt><dd>{f.spent}</dd></div>
      <div><dt>Saved (journal)</dt><dd><Fig value={f.saved} /></dd></div>
      <div className={styles.book}><dt>Book NW start</dt><dd><Fig value={f.nwStart} /></dd></div>
      <div className={styles.book}><dt>Book NW end</dt><dd><Fig value={f.nwEnd} /></dd></div>
      <div className={styles.book}><dt>Δ book NW</dt><dd><Fig value={f.nwDelta} /></dd></div>
    </dl>
    <p className={styles.note}>{NW_LABEL}. {NW_BASIS} {SAVED_EXPLAINER}</p>
    <Panel title="For whom" description={`Spends only, Self first. Each split adds up exactly to Spent. ${CYCLES_NOT_IN_NET_WORTH}.`}><Ranked rows={view.byWhom} empty="No spends in this cycle." /></Panel>
    <Panel title="By category" description={`Spends only, largest first. ${CYCLES_NOT_IN_NET_WORTH}.`}><Ranked rows={view.byCategory} empty="No spends in this cycle." /></Panel>
    <Panel title="Entries" description={CYCLES_NOT_IN_NET_WORTH} flush>
      <Table density="compact">
        <TableCaption>Journal entries in this cycle, oldest first</TableCaption>
        <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Entry</TableHead><TableHead>For whom</TableHead><TableHead align="right">Amount</TableHead><TableHead>Hint</TableHead></TableRow></TableHeader>
        <TableBody>{view.entries.map((e) => <TableRow key={e.id}>
          <TableCell><time dateTime={e.iso}>{e.on}</time></TableCell>
          <TableCell><span className={styles.title}>{e.title}</span><span className={styles.meta}>{e.category}</span></TableCell>
          <TableCell>{e.forWhom}</TableCell>
          <TableCell data-align="right"><span className={styles.figure}>{e.amount}</span></TableCell>
          <TableCell>{e.hint ? <StatusBadge tone="neutral">{e.hint}</StatusBadge> : null}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </Panel>
    <Panel title="Family register memo" description="Read-only. Register records are posted to your accounts, so they are already in book net worth and are never added to journal spends.">
      {view.registerUnavailable ? <p className={styles.note}>The family register could not be read just now.</p>
        : view.register === null || view.register.count === 0 ? <p className={styles.note}>No family register records in this cycle.</p>
        : <p className={styles.note}>{view.register.text}. <Link href={view.register.href} className={styles.link}>Open the family register</Link></p>}
    </Panel>
    <nav className={styles.toolbar} aria-label="Other cycles">
      {view.previousHref ? <Link href={view.previousHref} className={styles.link}>Previous cycle</Link> : <span />}
      <Link href={`/earnings/journal/cycles${view.masked ? "?mask=1" : ""}`} className={styles.link}>All cycles</Link>
      {view.nextHref ? <Link href={view.nextHref} className={styles.link}>Next cycle</Link> : <span />}
    </nav>
    <p className={styles.scope}>{CYCLES_NOT_IN_NET_WORTH}</p>
  </Page>;
}
