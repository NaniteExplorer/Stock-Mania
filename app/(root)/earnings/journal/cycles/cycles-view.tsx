import Link from "next/link";
import { Kpi, KpiStrip, Page, Panel, Section } from "@/components/ui/page-shell";
import { Button } from "@/components/ui/button";
import { FilterLinks } from "@/components/ui/filter-links";
import { DatePicker } from "@/ui/date-picker";
import { Banner } from "@/components/ui/banner";
import { StatusBadge } from "@/components/ui/status-badge";
import { UnknownFigure } from "@/components/ui/data-cell";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { FigureValue } from "@/core/format";
import { Bar } from "../journal-chart";
import { JournalTabs } from "../journal-view";
import { CYCLES_NOT_IN_NET_WORTH, EMPTY_CYCLES, NEGATIVE_NOTE, NORMAL_EXPLAINER, RANGE_EXPLAINER, ROUGH_NOTE, NORMAL_FORMULA, NW_BASIS, NW_LABEL, SAVED_EXPLAINER, type CycleDetailView, type CyclesListView, type SpendSlot } from "./cycles-model";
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

const SLOT_CLASS: Record<SpendSlot, string> = { c1: styles.slotC1, c2: styles.slotC2, c3: styles.slotC3, c4: styles.slotC4, c5: styles.slotC5, other: styles.slotOther };

/** Running total of normal spend: one line, square markers, latest value labelled; the table holds every point. */
function RunningLine({ view }: { view: CyclesListView }) {
  if (view.masked) return <p className={styles.note}>The chart is hidden while amounts are hidden.</p>;
  const r = view.running;
  if (r === null) return <p className={styles.note}>The running total needs two cycles in a row with book net worth at both ends.</p>;
  const pts = r.points.map((p) => `${p.x},${p.y}`).join(" ");
  const last = r.points[r.points.length - 1];
  return <figure className={styles.chart}>
    <figcaption className={styles.note}>Normal spend added up since {r.from}. Now {r.last}; top of the scale {r.top}.</figcaption>
    <svg className={styles.runChart} viewBox="-2 -6 104 112" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <line className={styles.runBase} x1="0" x2="100" y1="100" y2="100" />
      <polyline className={styles.runLine} points={pts} vectorEffect="non-scaling-stroke" />
      {r.points.map((p) => <rect key={p.key} className={styles.runDot} x={p.x - 1.2} y={p.y - 2.4} width="2.4" height="4.8"><title>{`${p.label}: ${p.text}`}</title></rect>)}
    </svg>
    <div className={styles.runAxis} aria-hidden="true"><span>{r.points[0].label}</span><span>{last.label} · {last.text}</span></div>
    <details className={styles.details}>
      <summary>Show as a table</summary>
      <Table density="compact">
        <TableCaption>Normal spend, running total by cycle end</TableCaption>
        <TableHeader><TableRow><TableHead>Up to</TableHead><TableHead align="right">Running total</TableHead></TableRow></TableHeader>
        <TableBody>{r.points.map((p) => <TableRow key={p.key}><TableCell>{p.label}</TableCell><TableCell data-align="right">{p.text}</TableCell></TableRow>)}</TableBody>
      </Table>
    </details>
  </figure>;
}

/** One series (normal spend per cycle), latest 12. A cycle with no reliable figure has no bar and gives its reason in the table. */
function NormalColumns({ view }: { view: CyclesListView }) {
  if (view.masked) return <p className={styles.note}>The chart is hidden while amounts are hidden.</p>;
  return <figure className={styles.chart}>
    <figcaption className={styles.note}>Normal spend per cycle, latest {view.normalChart.length}. The running cycle is so far. {ROUGH_NOTE}</figcaption>
    <ol className={styles.columns} aria-hidden="true">
      {view.normalChart.map((c) => <li key={c.key} className={styles.column}>
        <svg className={styles.pair} viewBox="0 0 20 100" preserveAspectRatio="none" focusable="false">
          <rect className={c.open ? styles.fillOpen : styles.fillNormal} x="4" width="12" y={100 - c.bar} height={c.bar}><title>{`${c.label}: ${c.text}`}</title></rect>
        </svg>
        <span className={styles.colLabel}>{c.label}</span>
        <span className={styles.colVal}>{c.text}</span>
      </li>)}
    </ol>
    <details className={styles.details}>
      <summary>Show as a table</summary>
      <Table density="compact">
        <TableCaption>Normal spend per cycle</TableCaption>
        <TableHeader><TableRow><TableHead>Cycle starting</TableHead><TableHead align="right">Normal spend</TableHead><TableHead align="right">Per day</TableHead><TableHead>Note</TableHead></TableRow></TableHeader>
        <TableBody>{view.normalChart.map((c) => <TableRow key={c.key}><TableCell>{c.label}{c.open ? " (so far)" : ""}</TableCell><TableCell data-align="right">{c.text}</TableCell><TableCell data-align="right">{c.perDay}</TableCell><TableCell>{c.reason ?? ""}</TableCell></TableRow>)}</TableBody>
      </Table>
    </details>
  </figure>;
}

/** Where spending went: a donut (owner asked for a pie), at most five coloured groups plus Other, with a legend of amounts and a table. */
function SpendBreakdown({ view }: { view: CyclesListView }) {
  const b = view.breakdown;
  return <section id="spend-breakdown" className={styles.breakdown} aria-labelledby="spend-breakdown-title">
    <div className={styles.breakdownHead}>
      <span className={styles.eyebrow}>Where your spending went</span>
      <h2 id="spend-breakdown-title" className={styles.breakdownTitle}>{b.title}</h2>
      <p className={styles.note}>{b.span}. Normal spend over the range plus every major spend in it. Normal spend: <Fig value={b.normal} />.</p>
      {b.perMonth && <p className={styles.perMonth}><span className={styles.eyebrow}>Average per month</span> <strong>{b.perMonth}</strong></p>}
    </div>
    <div className={styles.rangeBar}>
      <FilterLinks label="Range" options={b.presets} />
      <form method="get" action="/earnings/journal/cycles#spend-breakdown" className={styles.customRange}>
        <input type="hidden" name="range" value="custom" />
        {view.masked && <input type="hidden" name="mask" value="1" />}
        <DatePicker name="from" defaultValue={b.customFrom} max={view.asOf} aria-label="From" placeholder="From" />
        <DatePicker name="to" defaultValue={b.customTo} max={view.asOf} aria-label="To" placeholder="To" />
        <Button type="submit" size="sm" variant="outline">Apply</Button>
      </form>
    </div>
    {b.empty
      ? <p className={styles.note}>Nothing to show: this range has no reliable normal spend and no major spend.</p>
      : <div className={styles.donutWrap}>
          <figure className={styles.donutFigure}>
            {view.masked ? <p className={styles.note}>The chart is hidden while amounts are hidden.</p>
              : <svg className={styles.donut} viewBox="0 0 42 42" role="img" aria-label={`Spending split, ${b.title}: ${b.slices.map((s) => `${s.label} ${s.share}`).join(", ")}`}>
                  <circle className={styles.donutTrack} cx="21" cy="21" r="15.915" />
                  {b.slices.map((s) => s.arc && <circle key={s.key} className={`${styles.donutArc} ${SLOT_CLASS[s.slot]}`} cx="21" cy="21" r="15.915"
                    strokeDasharray={`${s.arc.length} ${100 - s.arc.length}`} strokeDashoffset={25 - s.arc.start}><title>{`${s.label}: ${s.amount} (${s.share})`}</title></circle>)}
                </svg>}
            <figcaption className={styles.donutCenter} aria-hidden={view.masked ? undefined : "true"}>
              <span className={styles.metricLabel}>Spent</span>
              <span className={styles.donutTotal}>{b.total}</span>
            </figcaption>
          </figure>
          <ul className={styles.sliceList} aria-label="Spending by group, largest first">
            {b.slices.map((s) => <li key={s.key} className={styles.sliceRow}>
              <svg className={styles.swatch} viewBox="0 0 1 1" aria-hidden="true" focusable="false"><rect className={SLOT_CLASS[s.slot]} width="1" height="1" /></svg>
              <span className={styles.sliceLabel}>{s.label}{s.key !== "NORMAL" && <span className={styles.meta}> · {s.count} {s.count === 1 ? "entry" : "entries"}</span>}</span>
              <span className={styles.figure}>{s.amount}</span>
              <span className={styles.sliceShare}>{s.share}</span>
            </li>)}
          </ul>
        </div>}
    <p className={styles.note}>
      {RANGE_EXPLAINER}
      {b.normalLeftOut && " Normal spend is left out of the pie here because it is unknown or does not add up."}
      {b.funded && ` ${b.funded} was paid with family money (#family-funded), so it is not your spend.`}
      {b.lent && ` You lent ${b.lent.out} and got ${b.lent.back} back (#lent); neither counts as spend.`}
      {b.neutral && ` ${b.neutral} moved into assets or loan repayment, so it is not counted as spending.`}
    </p>
    {!b.empty && <details className={styles.details}>
      <summary>Show as a table</summary>
      <Table density="compact">
        <TableCaption>Spending by group, {b.title}</TableCaption>
        <TableHeader><TableRow><TableHead>Group</TableHead><TableHead align="right">Amount</TableHead><TableHead align="right">Share</TableHead></TableRow></TableHeader>
        <TableBody>{b.slices.map((s) => <TableRow key={s.key}><TableCell>{s.label}</TableCell><TableCell data-align="right">{s.amount}</TableCell><TableCell data-align="right">{s.share}</TableCell></TableRow>)}</TableBody>
      </Table>
    </details>}
  </section>;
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
          <KpiStrip>
            <Kpi label={view.kpis.lifetimeLabel} value={view.kpis.lifetime} detail={view.kpis.lifetimeDetail} info={`${NORMAL_EXPLAINER} ${RANGE_EXPLAINER}`} />
            <Kpi label={view.kpis.fyLabel} value={view.kpis.fy} detail={view.kpis.fyDetail} />
            <Kpi label="This cycle" value={view.kpis.current} detail={view.kpis.currentDetail} />
          </KpiStrip>
          <Panel title="Normal spend, running total" description="Everyday spending you did not log, added up cycle by cycle from book net worth." info={RANGE_EXPLAINER}><RunningLine view={view} /></Panel>
          <Panel title="Normal spend per cycle" description="A rough guide: see the running total for the true picture." info={NORMAL_EXPLAINER}><NormalColumns view={view} /></Panel>
          <SpendBreakdown view={view} />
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
                    <span><span className={styles.metricLabel}>Major spends</span> {c.spent}</span>
                    <span><span className={styles.metricLabel}>Normal spend</span> <Fig value={c.normal} /> <span className={styles.meta}><Fig value={c.perDay} /></span></span>
                    <span><span className={styles.metricLabel}>Family share</span> {c.familyShare}</span>
                  </span>
                  {c.longNote && <span className={styles.warnText}>{c.longNote}</span>}
                  {c.negative && <span className={styles.warnText}>{NEGATIVE_NOTE}</span>}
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
      <div className={styles.lead}><dt>{view.open ? "Normal spend so far" : "Normal spend"}</dt><dd><Fig value={f.normal} /></dd></div>
      <div><dt>Per day</dt><dd><Fig value={f.perDay} /></dd></div>
      <div className={styles.book}><dt>Book NW start</dt><dd><Fig value={f.nwStart} /></dd></div>
      <div className={styles.book}><dt>Book NW end</dt><dd><Fig value={f.nwEnd} /></dd></div>
      <div className={styles.book}><dt>Δ book NW</dt><dd><Fig value={f.nwDelta} /></dd></div>
    </dl>
    <p className={styles.note}>{NW_LABEL}. {NW_BASIS} {SAVED_EXPLAINER}</p>
    {view.negative && <Banner tone="warning" title={NEGATIVE_NOTE}><p>Check that every salary and bonus in this cycle is in the journal and that your bank and card balances are up to date.</p></Banner>}
    {view.working && <Panel title="How normal spend is worked out" description={NORMAL_FORMULA} info={NORMAL_EXPLAINER}>
      <dl className={styles.working}>{view.working.map((w) => <div key={w.key} className={w.key === "normal" ? styles.workingTotal : undefined}><dt>{w.label}</dt><dd className={styles.figure}>{w.amount}</dd></div>)}</dl>
    </Panel>}
    <Panel title="For whom" description={`Spends only, Self first. Each split adds up exactly to Spent. ${CYCLES_NOT_IN_NET_WORTH}.`}><Ranked rows={view.byWhom} empty="No spends in this cycle." /></Panel>
    <Panel title="By category" description={`Spends only, largest first. ${CYCLES_NOT_IN_NET_WORTH}.`}><Ranked rows={view.byCategory} empty="No spends in this cycle." /></Panel>
    <Panel title="Entries" description={CYCLES_NOT_IN_NET_WORTH} flush>
      <Table density="compact">
        <TableCaption>Journal entries in this cycle, oldest first</TableCaption>
        <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Entry</TableHead><TableHead>For whom</TableHead><TableHead align="right">Amount</TableHead><TableHead>Counts as</TableHead><TableHead>Hint</TableHead></TableRow></TableHeader>
        <TableBody>{view.entries.map((e) => <TableRow key={e.id}>
          <TableCell><time dateTime={e.iso}>{e.on}</time></TableCell>
          <TableCell><span className={styles.title}>{e.title}</span><span className={styles.meta}>{e.category}</span></TableCell>
          <TableCell>{e.forWhom}</TableCell>
          <TableCell data-align="right"><span className={styles.figure}>{e.amount}</span></TableCell>
          <TableCell>{e.countsAs ? <span className={styles.countsAs}><StatusBadge tone={e.countsAs.label === "Major" ? "warning" : "neutral"}>{e.countsAs.label}</StatusBadge><span className={styles.meta}>{e.countsAs.reason}</span></span> : <span className={styles.meta}>Money in</span>}</TableCell>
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
