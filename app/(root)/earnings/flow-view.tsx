import type { ReactNode } from "react";
import Link from "next/link";
import { Panel, Section } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { FlowBarRow, FlowSlot, FlowView } from "./flow-model";
import styles from "./earnings.module.css";

/** Display-only bar; the exact figure and share are always printed beside it. */
function Bar({ value, tone = "out" }: { value: number; tone?: "out" | "residual" }) {
  return <svg className={styles.flowBar} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <rect className={styles.flowTrack} width="100" height="1" />
    <rect className={tone === "residual" ? styles.flowResidual : styles.flowFill} width={value} height="1" />
  </svg>;
}

function Line({ row, children }: { row: FlowBarRow; children?: ReactNode }) {
  return <span className={styles.flowLine}>
    <span className={styles.flowLabel}>{row.label}{children}</span>
    <span className={styles.figure}>{row.amount}</span>
    <span className={styles.flowShare}>{row.negative ? "drawn down" : row.share}</span>
    <Bar value={row.bar} />
  </span>;
}

const SLOT_CLASS: Record<FlowSlot, string> = {
  c1: styles.slotC1, c2: styles.slotC2, c3: styles.slotC3, c4: styles.slotC4, c5: styles.slotC5, other: styles.slotOther, residual: styles.flowResidual,
};

/** Per-FY stacked bars on one absolute scale, newest first (D-MF5). Exact figures in the focus/hover note and the table. */
function FlowYears({ years }: { years: FlowView["years"] }) {
  if (years.rows.length < 1) return <Panel title="By financial year"><p className={styles.muted}>No financial year has a recorded salary yet.</p></Panel>;
  return <Panel title="By financial year" description="April to March, newest first, on one scale. The tick marks what came in; anything past it was paid from drawdowns or is an unexplained surplus.">
    <ul className={styles.yearLegend} aria-label="Colour key">
      {years.legend.map((l) => <li key={l.key}><svg className={styles.legendSwatch} viewBox="0 0 1 1" aria-hidden="true" focusable="false"><rect className={SLOT_CLASS[l.slot]} width="1" height="1" /></svg>{l.label}</li>)}
    </ul>
    <ol className={styles.yearRows} aria-label="Destinations by financial year">
      {years.rows.map((r) => <li key={r.key} className={styles.yearRow} tabIndex={0} aria-label={r.summary}>
        <span className={styles.flowLabel}>{r.label}</span>
        <span className={styles.figure}>{r.received}</span>
        <svg className={styles.yearBar} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          {r.segments.map((g) => <rect key={g.key} className={SLOT_CLASS[g.slot]} x={g.x} width={g.width} height="1"><title>{`${g.label}: ${g.amount} (${g.share})`}</title></rect>)}
          <rect className={styles.yearTick} x={Math.max(r.receivedAt - 0.4, 0)} width="0.4" height="1" />
        </svg>
        <span className={styles.yearDetail} aria-hidden="true">{r.segments.map((g) => `${g.label} ${g.amount} (${g.share})`).join(" · ")}</span>
        {r.overhang && <span className={styles.yearOverhang}>{r.overhang}</span>}
      </li>)}
    </ol>
    <Table density="compact" aria-label="Destinations by financial year: table view">
      <TableCaption>Destinations by financial year</TableCaption>
      <TableHeader><TableRow><TableHead>Year</TableHead><TableHead align="right">Received</TableHead>{years.legend.map((l) => <TableHead key={l.key} align="right">{l.label}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{years.rows.map((r) => <TableRow key={r.key}><TableCell>{r.label}</TableCell><TableCell data-align="right">{r.received}</TableCell>{years.legend.map((l) => <TableCell key={l.key} data-align="right">{r.cells[l.key]}</TableCell>)}</TableRow>)}</TableBody>
    </Table>
  </Panel>;
}

export function FlowUnavailable({ reason }: { reason: string }) {
  return <><Section heading="Where it went" /><Banner title="Where it went is unavailable"><p>{reason} Reload the page to try again.</p></Banner></>;
}

export function FlowEmpty() {
  return <><Section heading="Where it went" /><Banner title="No salary recorded yet"><p>The breakdown starts at your first salary in the journal (opening ₹0). <Link href="/earnings/journal">Add a salary entry</Link>.</p></Banner></>;
}

/** "Where it went" (earnings-money-flow.md D-MF5): ranked groups, each expandable, then the waterfall. Principal only. */
export function FlowCard({ view, premiumsUnavailable }: { view: FlowView; premiumsUnavailable: boolean }) {
  return <>
    <Section heading="Where it went" />
    {premiumsUnavailable && <Banner title="Insurance premiums are missing"><p>Wallet premiums could not be read, so they sit inside the inferred figure for now.</p></Banner>}
    <Panel title={`${view.total} received`} description={`Principal only, ${view.window}. Gains, interest and dividends are left out on both sides.${view.borrowed ? ` Includes ${view.borrowed} net borrowing.` : ""}`}>
      <ul className={styles.flowGroups} aria-label="Destinations of money received, largest first">
        {view.groups.map((g) => <li key={g.key}>
          <details className={styles.flowDetails}>
            <summary className={styles.flowSummary}><Line row={g} /></summary>
            <ul className={styles.flowChildren} aria-label={`${g.label} breakdown`}>
              {g.children.map((c) => <li key={c.key}>
                <Line row={c} />
                {c.entries.length > 0 && <ol className={styles.flowEntries} aria-label={`Largest ${c.label} entries`}>
                  {c.entries.map((e) => <li key={e.key}><span>{e.title} <span className={styles.muted}>{e.on}</span></span><span className={styles.figure}>{e.amount}</span></li>)}
                </ol>}
              </li>)}
            </ul>
            <Table density="compact" aria-label={`${g.label}: table view`}>
              <TableCaption>{g.label}, by sub-category</TableCaption>
              <TableHeader><TableRow><TableHead>Sub-category</TableHead><TableHead align="right">Amount</TableHead><TableHead align="right">Share of received</TableHead></TableRow></TableHeader>
              <TableBody>{g.children.map((c) => <TableRow key={c.key}><TableCell>{c.label}</TableCell><TableCell data-align="right">{c.amount}</TableCell><TableCell data-align="right">{c.share}</TableCell></TableRow>)}</TableBody>
            </Table>
          </details>
        </li>)}
        <li className={styles.flowResidualRow}>
          <span className={styles.flowLine}>
            <span className={styles.flowLabel}>{view.residual.label}</span>
            <span className={styles.figure}>{view.residual.amount}</span>
            <span className={styles.flowShare}>{view.residual.share}</span>
            <Bar value={view.residual.bar} tone="residual" />
          </span>
          <p className={styles.muted}>{view.residual.note}</p>
        </li>
      </ul>
    </Panel>

    <Panel title="From received to destinations" description="Each step takes its slice off what was received; a step back up means money was drawn down from savings or assets.">
      <ol className={styles.waterfall} aria-label="Waterfall from received to destinations">
        {view.waterfall.map((s) => <li key={s.key}>
          <span className={styles.flowLabel}>{s.label}</span>
          <span className={styles.figure}>{s.amount}</span>
          <svg className={styles.flowBar} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <rect className={styles.flowTrack} width="100" height="1" />
            <rect className={s.tone === "total" ? styles.flowTotal : s.tone === "residual" ? styles.flowResidual : s.tone === "back" ? styles.flowBack : styles.flowFill} x={s.x} width={s.width} height="1" />
          </svg>
        </li>)}
      </ol>
    </Panel>

    <FlowYears years={view.years} />

    {view.payrollFunded && <p className={styles.muted}>Employer-funded (not from in-hand): {view.payrollFunded} of EPF/NPS contributions, left out on both sides.</p>}
    {view.excluded.length > 0 && <Panel title="Left out" flush>
      <Table aria-label="Amounts left out of the breakdown and why">
        <TableHeader><TableRow><TableHead>Item</TableHead><TableHead align="right">Amount</TableHead><TableHead>Why</TableHead></TableRow></TableHeader>
        <TableBody>{view.excluded.map((x) => <TableRow key={x.label}><TableCell>{x.label}</TableCell><TableCell data-align="right">{x.amount}</TableCell><TableCell>{x.reason}</TableCell></TableRow>)}</TableBody>
      </Table>
    </Panel>}
    <p className={styles.formula}>{view.formula}. A negative remainder is shown as an unexplained surplus, never set to zero.</p>
  </>;
}
