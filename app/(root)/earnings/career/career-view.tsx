import Link from "next/link";
import { ChartPanel, Kpi, KpiStrip, Masthead, Page, Panel, Section } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { FilterLinks } from "@/components/ui/filter-links";
import { UnknownFigure } from "@/components/ui/data-cell";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { FigureValue } from "@/core/format";
import { CHART_H, CHART_W, hrefFor, type BarChart, type CareerView, type EmploymentView, type RevisionRowView } from "./career-model";
import { FormDialog, RemoveButton, type RevisionInitial } from "./career-forms";
import styles from "./career.module.css";
import { EmployerLogo } from "@/ui/employers/employer-logo";

export const CAREER_NOTE = "A reference record of your pay. It never counts in net worth, standing or ratings.";

function Figure({ value }: { value: FigureValue }) {
  return typeof value === "string" ? <span className={styles.figure}>{value}</span> : <UnknownFigure value={value} />;
}

const slotClass = (slot: number) => styles[`s${slot}`];

function StackSvg({ view }: { view: CareerView }) {
  const c = view.ctc;
  return <>
    <svg className={styles.chart} viewBox={`0 0 ${CHART_W} ${CHART_H}`} role="img" aria-label={c.summary}>
      <line className={styles.axisLine} x1={0} x2={CHART_W} y1={CHART_H - 24} y2={CHART_H - 24} />
      {c.rects.map((r, i) => <rect key={i} className={slotClass(r.slot)} x={r.x} y={r.y} width={r.w} height={r.h}><title>{r.title}</title></rect>)}
      {c.ticks.map((t) => <text key={t.label} className={styles.axis} x={t.x} y={CHART_H - 8} textAnchor="middle">{t.label}</text>)}
    </svg>
    <ul className={styles.legend}>{c.legend.map((l) => <li key={l.label}><span className={`${styles.swatch} ${slotClass(l.slot)}`} aria-hidden="true" />{l.label}</li>)}</ul>
    <Table density="compact">
      <TableHeader><TableRow><TableHead>Year</TableHead><TableHead align="right">CTC</TableHead><TableHead>How</TableHead></TableRow></TableHeader>
      <TableBody>{c.rows.map((r) => <TableRow key={r.label}>
        <TableCell>{r.label}{r.partial && <span className={styles.tag}>Partial</span>}</TableCell>
        <TableCell data-align="right"><Figure value={r.value} /></TableCell>
        <TableCell className={styles.formula}>{r.formula}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
  </>;
}

function BarsSvg({ chart, markedLabel }: { chart: BarChart; markedLabel?: string }) {
  return <>
    <svg className={styles.chart} viewBox={`0 0 ${CHART_W} ${CHART_H}`} role="img" aria-label={chart.summary}>
      <line className={styles.axisLine} x1={0} x2={CHART_W} y1={chart.zeroY} y2={chart.zeroY} />
      {chart.bars.map((b, i) => <g key={i}>
        <rect className={b.marked ? styles.marked : b.negative ? styles.negative : styles.s1} x={b.x} y={b.y} width={b.w} height={b.h}><title>{b.title}</title></rect>
        <text className={styles.axis} x={b.x + b.w / 2} y={CHART_H - 8} textAnchor="middle">{b.label}</text>
      </g>)}
    </svg>
    {markedLabel && chart.bars.some((b) => b.marked) && <ul className={styles.legend}><li><span className={`${styles.swatch} ${styles.s1}`} aria-hidden="true" />Appraisal / promotion</li><li><span className={`${styles.swatch} ${styles.marked}`} aria-hidden="true" />{markedLabel}</li></ul>}
    {chart.refused.length > 0 && <ul className={styles.notes}>{chart.refused.map((r) => <li key={r}>{r}</li>)}</ul>}
  </>;
}

function ChartArea({ view }: { view: CareerView }) {
  const q = view.query;
  const tabs = <FilterLinks label="Chart" options={([["ctc", "CTC by year"], ["inhand", "In-hand"], ["yoy", "YoY %"], ["hike", "Hikes"], ["timeline", "Timeline"]] as const).map(([chart, label]) => ({ href: hrefFor(q, { chart }), label, current: q.chart === chart }))} />;
  const toggles = <div className={styles.toggles}>
    <FilterLinks label="Basis" options={[{ href: hrefFor(q, { basis: "ANNUALISED" }), label: "Annualised at year end", current: q.basis === "ANNUALISED" }, { href: hrefFor(q, { basis: "EARNED" }), label: "Earned in year", current: q.basis === "EARNED" }]} />
    <FilterLinks label="Include ESOP" options={[{ href: hrefFor(q, { equity: false }), label: "Cash", current: !q.equity }, { href: hrefFor(q, { equity: true }), label: "Total incl. ESOP", current: q.equity }]} />
    <FilterLinks label="Axis" options={[{ href: hrefFor(q, { axis: "fy" }), label: "FY (Apr–Mar)", current: q.axis === "fy" }, { href: hrefFor(q, { axis: "cy" }), label: "Calendar year", current: q.axis === "cy" }]} />
  </div>;
  const empty = (reason: string) => ({ kind: "empty" as const, reason, action: <Link href="#add-revision">Add a pay change</Link> });
  let panel;
  switch (q.chart) {
    case "inhand":
      panel = <ChartPanel title="Monthly in-hand pay" description="Step line: each pay change's net pay holds until the next." summary={view.inhand.summary}
        state={view.inhand.dots.length === 0 ? empty("No pay change has in-hand pay yet.") : { kind: "ready", children: <svg className={styles.chart} viewBox={`0 0 ${CHART_W} ${CHART_H}`} role="img" aria-label={view.inhand.summary}>
          <line className={styles.axisLine} x1={0} x2={CHART_W} y1={CHART_H - 24} y2={CHART_H - 24} />
          <path className={styles.step} d={view.inhand.path} />
          {view.inhand.dots.map((d, i) => <rect key={i} className={styles.dot} x={d.x - 3} y={d.y - 3} width={6} height={6}><title>{d.title}</title></rect>)}
          {view.inhand.ticks.map((t) => <text key={t.label} className={styles.axis} x={t.x} y={CHART_H - 8} textAnchor="middle">{t.label}</text>)}
        </svg> }} />;
      break;
    case "yoy":
      panel = <ChartPanel title="Year-on-year growth" description={`${q.equity ? "Total" : "Cash"} CTC, annualised at year end, vs the year before.`} summary={view.yoy.summary}
        state={view.yoy.bars.length === 0 ? empty("Needs two years with pay in force at year end.") : { kind: "ready", children: <BarsSvg chart={view.yoy} /> }} />;
      break;
    case "hike":
      panel = <ChartPanel title="Hike at each pay change" description="Recurring pay vs the pay change before; one-time bonuses are left out. Job switches are marked." summary={view.hike.summary}
        state={view.hike.bars.length === 0 ? empty("Needs two pay changes.") : { kind: "ready", children: <BarsSvg chart={view.hike} markedLabel="Job switch" /> }} />;
      break;
    case "timeline":
      panel = <ChartPanel title="Employers and roles" summary={view.timeline.summary}
        state={view.timeline.bands.length === 0 ? { kind: "empty", reason: "No jobs yet.", action: <Link href="#add-job">Add your first job</Link> } : { kind: "ready", children: <svg className={styles.chart} viewBox={`0 0 ${CHART_W} ${Math.max(...view.timeline.bands.map((b) => b.row)) * 34 + 80}`} role="img" aria-label={view.timeline.summary}>
          {view.timeline.bands.map((b, i) => <g key={i}><rect className={slotClass((i % 5) + 1)} x={b.x} y={12 + b.row * 34} width={b.w} height={22}><title>{b.title}</title></rect><text className={styles.bandLabel} x={b.x + 4} y={27 + b.row * 34}>{b.label}</text></g>)}
          {view.timeline.ticks.map((t) => <text key={t.label} className={styles.axis} x={t.x} y={Math.max(...view.timeline.bands.map((b) => b.row)) * 34 + 70} textAnchor="middle">{t.label}</text>)}
        </svg> }} />;
      break;
    default:
      panel = <ChartPanel title={`${q.equity ? "Total" : "Cash"} CTC by ${q.axis === "fy" ? "financial year" : "calendar year"}`} description={q.basis === "EARNED" ? "Each rate × the days it was in force ÷ the days in the year; one-time bonuses in full." : "The rate in force at year end, plus one-time bonuses dated in the year."} summary={view.ctc.summary}
        state={view.ctc.rects.length === 0 ? empty("No pay in force in any year yet.") : { kind: "ready", children: <StackSvg view={view} /> }} />;
  }
  return <>{tabs}{toggles}{panel}</>;
}

function revisionInitial(row: RevisionRowView): RevisionInitial {
  const r = row.revision;
  const out: RevisionInitial = { id: r.id, employmentId: r.employmentId, effectiveOn: r.effectiveOn.toISO(), kind: r.kind };
  if (r.titleAtRevision) out.titleAtRevision = r.titleAtRevision;
  if (r.ctcTotal) out.ctcTotal = r.ctcTotal.toDecimalString();
  for (const [k, v] of Object.entries(r.inHand)) if (v) out[k] = v.toDecimalString();
  for (const c of r.components) {
    if (c.equity) {
      out.grantValue = c.equity.grantValue.toDecimalString(); out.vestingYears = String(c.equity.vestingYears); out.cliffMonths = String(c.equity.cliffMonths); out.vestingStartOn = c.equity.vestingStartOn.toISO();
      if (c.equity.units !== null) out.units = String(c.equity.units);
    } else out[`c_${c.kind}`] = c.annual.toDecimalString();
  }
  return out;
}

function EmploymentPanel({ e, options }: { e: EmploymentView; options: CareerView["employmentOptions"] }) {
  const emp = e.employment;
  const addPay = (first: boolean) => <FormDialog kind="revision" variant={first ? "default" : "outline"} size="default"
    trigger={first ? "+ Add your joining CTC" : "+ Add pay change (appraisal / promotion)"}
    title={first ? `Joining CTC at ${emp.employerName}` : `Pay change at ${emp.employerName}`}
    description={first ? "The pay you joined at. Only the total is needed." : "An appraisal, promotion or correction at this job. Only the date and total CTC are needed."}
    revisionInitial={{ employmentId: emp.id, kind: first ? "JOINING" : "APPRAISAL" }} />;
  const actions = <div className={styles.rowActions}>
    <FormDialog kind="employment" trigger="Edit job" title={`Edit ${emp.employerName}`} description="Dates must still cover every pay change." variant="link"
      employmentInitial={{ id: emp.id, employerName: emp.employerName, role: emp.role, team: emp.team ?? "", location: emp.location ?? "", startedOn: emp.startedOn.toISO(), endedOn: emp.endedOn?.toISO() ?? "", endReason: emp.endReason ?? "", notes: emp.notes ?? "" }} />
    <RemoveButton target="employment" id={emp.id} label={`${emp.employerName} and its pay changes`} />
  </div>;
  return <Panel title={e.title} description={[e.latestTitle, e.dates, e.subtitle].filter(Boolean).join(" · ")} actions={actions}>
    <div className={styles.jobHead}><EmployerLogo name={emp.employerName} size={32} /><span className={styles.employerTitle}>{e.latestTitle}</span>{e.current && <span className={styles.chip}>Current</span>}<span className={styles.muted}>{e.dates}</span></div>
    {e.overlapWarning && <Banner tone="warning" title="Overlaps another job">Allowed — both rates count while they overlap. Check the dates if that is not right.</Banner>}
    {e.revisions.length === 0
      ? <p className={styles.muted}>No pay recorded for this job yet.</p>
      : <Table density="compact">
          <TableHeader><TableRow>
            <TableHead>Effective</TableHead><TableHead>Change</TableHead><TableHead align="right">Total CTC</TableHead><TableHead align="right">Cash CTC</TableHead>
            <TableHead align="right">In-hand / mo</TableHead><TableHead align="right">Hike</TableHead><TableHead><span className={styles.sr}>Actions</span></TableHead>
          </TableRow></TableHeader>
          <TableBody>{e.revisions.map((r) => <TableRow key={r.id}>
            <TableCell>{r.effectiveOn}</TableCell>
            <TableCell>{r.kind}{r.title && <span className={styles.meta}>{r.title}</span>}
              {r.breakdown.length > 0 && <details className={styles.details}><summary>Breakdown</summary><ul>
                {r.breakdown.map((b) => <li key={b.label}>{b.label}: <span className={styles.figure}>{b.value}</span>{b.note && <span className={styles.meta}> · {b.note}</span>}</li>)}
                {r.unallocated && <li className={styles.warn}>{r.overAllocated ? "Over-allocated" : "Unallocated"}: <span className={styles.figure}>{r.unallocated}</span></li>}
              </ul></details>}
            </TableCell>
            <TableCell data-align="right"><Figure value={r.total} /></TableCell>
            <TableCell data-align="right"><Figure value={r.cash} /></TableCell>
            <TableCell data-align="right"><Figure value={r.inHand} />{r.inHandGap && <span className={`${styles.meta} ${styles.warn}`}>gap {r.inHandGap}</span>}</TableCell>
            <TableCell data-align="right" title={r.hikeFormula ?? undefined}>{r.hike ? <><Figure value={r.hike} />{r.isSwitch && <span className={styles.tag}>Switch</span>}</> : <span className={styles.muted}>—</span>}</TableCell>
            <TableCell><div className={styles.rowActions}>
              <FormDialog kind="revision" trigger="Edit" title={`Edit pay change, ${r.effectiveOn}`} description="Add or correct the breakdown and in-hand pay." variant="link" employments={options} revisionInitial={revisionInitial(r)} />
              <RemoveButton target="revision" id={r.id} label={`pay change of ${r.effectiveOn}`} />
            </div></TableCell>
          </TableRow>)}</TableBody>
        </Table>}
    <div className={styles.addPay}>{addPay(e.revisions.length === 0)}</div>
  </Panel>;
}

export function CareerScreen({ view }: { view: CareerView }) {
  const k = view.kpis;
  const addRevision = <FormDialog kind="revision" trigger="+ Add pay change" title="Add a pay change" description="An appraisal, promotion, joining CTC or correction. Only a date and the total CTC are needed." variant="default" employments={view.employmentOptions} />;
  const addJob = <FormDialog kind="employment" trigger="Add job" title="Add a job" description="Employer, role and dates." />;
  return <Page>
    <Masthead title="Career" subtitle={CAREER_NOTE} hero={k.currentCtc} side={<>{addRevision}{addJob}</>} />
    <KpiStrip>
      <Kpi label="Current CTC" value={k.currentCtc} detail={k.currentCtcDetail} info="Recurring CTC of the pay change in force today: total less one-time bonuses; cash also leaves out notional ESOP/RSU." />
      <Kpi label="In-hand" value={k.inHand} detail={k.inHandDetail} info="Net monthly pay as entered, or gross minus deductions. In-hand ratio = net × 12 ÷ recurring cash CTC." />
      <Kpi label="Last hike" value={k.lastHike} detail={k.lastHikeDetail} info="(recurring CTC after − before) ÷ before. A switch compares the new job's first pay change with the old job's last." />
      <Kpi label="Fixed-pay CAGR" value={k.cagr} detail={view.partial ? "Needs two pay changes" : "First to latest base pay"} info={k.cagrFormula} />
    </KpiStrip>
    {view.partial && <Banner title="Growth needs two pay changes">Add an appraisal or promotion on a job card below, or a previous job, to see hikes, YoY and CAGR.</Banner>}
    <ChartArea view={view} />
    <Section heading="Jobs" actions={addJob} />
    <div className={styles.stack} id="add-revision">{view.employments.map((e) => <EmploymentPanel key={e.id} e={e} options={view.employmentOptions} />)}</div>
  </Page>;
}

export function CareerEmpty() {
  return <Page>
    <Masthead title="Career" subtitle={CAREER_NOTE} />
    <Banner title="Track how your pay has grown">Add your first job — you will be asked for its joining CTC straight after. Appraisals, promotions and switches build the growth charts.</Banner>
    <div id="add-job"><FormDialog kind="employment" trigger="Add your first job" title="Add a job" description="Employer, role and dates." variant="default" /></div>
  </Page>;
}
