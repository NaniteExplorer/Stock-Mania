import type * as React from "react";
import Link from "next/link";
import { compact, rupee } from "@/core/format";
import { Button } from "../../../components/ui/button";
import { FigureText } from "../../../components/ui/data-cell";
import { Panel } from "../../../components/ui/page-shell";
import { NO_MOVES, TOGGLE_LABEL, type DashboardMode, type DashboardView, type FlowBar, type HorizonRow, type Insight } from "./dashboard-model";
import styles from "./dashboard.module.css";
import { axisLabel, monthLabel, niceTicks, type ChartBar } from "./worth-chart-model";

/** One serif figure — Net worth (owner, 2026-12-24, reversing Q1) — Total worth secondary, the health word beside (mockup: Dashboard.dc.html hero). */
export function DashboardHero({ view }: { view: DashboardView }) {
  return <section className={styles.hero} aria-label="Net worth">
    <div>
      <p className={styles.eyebrow}>Net worth</p>
      <p className={styles.heroFigure}>{view.net}</p>
      <p className={styles.heroSub}>
        {view.change !== null && <><FigureText value={view.change} tone="change" /> since {view.changeSince} · </>}
        Total worth {view.total} · <Link href="/worth" className={styles.heroLink}>Short, Mid and Long →</Link>
      </p>
    </div>
    <div className={styles.healthHead}>
      <p className={styles.eyebrow}>Money health</p>
      <p className={styles.healthWord}>{view.health.word}</p>
      <p className={styles.muted}>{view.health.sub}</p>
      {view.health.waiting.length > 0 && <ul className={styles.waiting} aria-label="Pillars still building history">
        {view.health.waiting.map((w) => <li key={w.name}>
          <span className={styles.waitingName}>{w.name}</span>
          <span className={styles.muted}>{w.progress}{w.eta ? ` · ${w.eta}` : ""}</span>
          {w.percent !== null && <span className={styles.waitingBar} role="meter" aria-label={`${w.name} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.percent}><svg viewBox="0 0 100 3" preserveAspectRatio="none" aria-hidden="true"><rect width={Math.max(0, Math.min(100, w.percent))} height={3} /></svg></span>}
        </li>)}
        <li><a href="#pillars-heading" className={styles.textLink}>All pillars ↓</a></li>
      </ul>}
    </div>
  </section>;
}

/** The six pillars as a quiet list: name, score or em-dash, one line of why. */
export function PillarList({ view }: { view: DashboardView }) {
  return <section aria-labelledby="pillars-heading" className={styles.block}>
    <h2 id="pillars-heading" className={styles.eyebrow}>Health, pillar by pillar</h2>
    <ul className={styles.pillars}>
      {view.health.pillars.map((p) => <li key={p.name} className={styles.pillar} data-known={p.known}>
        <span className={styles.pillarName}>{p.name}</span>
        <span className={styles.num}>{p.value}</span>
        <span className={styles.muted}>{p.note}</span>
      </li>)}
    </ul>
    <Link href="/standing" className={styles.textLink}>How the score is made →</Link>
  </section>;
}

/** The one raised card on the screen. */
export function NextMoves({ view }: { view: DashboardView }) {
  return <section aria-labelledby="moves-heading" className={styles.moves}>
    <h2 id="moves-heading" className={styles.eyebrow}>Your next {view.moves.length === 1 ? "move" : "moves"}</h2>
    {view.moves.length === 0
      ? <p className={styles.movesEmpty}>{NO_MOVES}</p>
      : <ol className={styles.moveList}>
        {view.moves.map((m) => <li key={m.text}><Link href={m.href} className={styles.move}>{m.text} →</Link></li>)}
      </ol>}
  </section>;
}

export function InsightRow({ insights, label }: { insights: readonly Insight[]; label: string }) {
  return <ul className={styles.insights} aria-label={label}>
    {insights.map((i) => <li key={i.label} className={styles.insight}>
      <span className={styles.eyebrow}>{i.label}</span>
      <span className={styles.insightValue}>{i.value}</span>
      <span className={styles.muted}>{i.note}</span>
    </li>)}
  </ul>;
}

export function HorizonTable({ rows }: { rows: readonly HorizonRow[] }) {
  if (rows.length === 0) return <p className={styles.muted}>Nothing recorded yet.</p>;
  return <table className={styles.table}>
    <caption className={styles.srOnly}>Assets by class and horizon</caption>
    <thead><tr><th scope="col">Class</th><th scope="col">Short</th><th scope="col">Mid</th><th scope="col">Long</th><th scope="col">No horizon</th></tr></thead>
    <tbody>{rows.map((r) => <tr key={r.label}>
      <th scope="row">{r.label}</th>
      {[r.short, r.mid, r.long, r.unset].map((v, i) => <td key={i} className={styles.num}>{v.isZero ? "—" : compact(v)}</td>)}
    </tr>)}</tbody>
  </table>;
}

/** Income against spending per month: paired thin bars on one axis, legend above, table beneath for screen readers. */
export function CashFlowBars({ flows }: { flows: readonly FlowBar[] }) {
  if (flows.length === 0) return <p className={styles.muted}>No months recorded yet.</p>;
  const top = Math.max(1, ...flows.flatMap((f) => [f.income.toApproximateNumber(), f.expense.toApproximateNumber()]));
  const W = 720, H = 160, slot = W / flows.length, bar = Math.max(2, Math.min(10, slot / 3 - 2));
  const y = (v: number) => H - (Math.max(0, v) / top) * (H - 8);
  return <figure className={styles.figure}>
    <p className={styles.legend}><span className={styles.keyIncome} aria-hidden /> In <span className={styles.keyExpense} aria-hidden /> Out</p>
    <svg viewBox={`0 0 ${W} ${H + 18}`} className={styles.chart} role="img" aria-label={`Money in and out over the last ${flows.length} months`}>
      <line x1={0} x2={W} y1={H} y2={H} className={styles.axisLine} />
      {flows.map((f, i) => {
        const x = i * slot + slot / 2;
        const iy = y(f.income.toApproximateNumber()), ey = y(f.expense.toApproximateNumber());
        return <g key={f.month}>
          <title>{`${f.month}: in ${rupee(f.income, 0)}, out ${rupee(f.expense, 0)}`}</title>
          <rect x={x - bar - 1} y={iy} width={bar} height={H - iy} className={styles.barIncome} />
          <rect x={x + 1} y={ey} width={bar} height={H - ey} className={styles.barExpense} />
          {(i === 0 || i === flows.length - 1) && <text x={x} y={H + 14} textAnchor="middle" className={styles.axisText}>{f.month}</text>}
        </g>;
      })}
    </svg>
    <table className={styles.srOnly}>
      <caption>Money in and out by month</caption>
      <thead><tr><th scope="col">Month</th><th scope="col">In</th><th scope="col">Out</th></tr></thead>
      <tbody>{flows.map((f) => <tr key={f.month}><th scope="row">{f.month}</th><td>{rupee(f.income, 0)}</td><td>{rupee(f.expense, 0)}</td></tr>)}</tbody>
    </table>
  </figure>;
}

/** The disclosure toggle is a link (`?view=full`), so it survives reload and needs no client JS. */
export function DisclosureToggle({ mode, href }: { mode: DashboardMode; href: string }) {
  return <Button asChild variant="outline">
    <Link href={href} scroll={false} aria-expanded={mode === "full"} aria-controls="full-analytics">{TOGGLE_LABEL[mode]}</Link>
  </Button>;
}

export function FullAnalytics({ view, children }: { view: DashboardView; children?: React.ReactNode }) {
  return <div id="full-analytics" className={styles.full}>
    <InsightRow insights={view.moreInsights} label="More insights" />
    <Panel title="Where it sits" description="Assets by class and horizon. Short and Mid make Net worth; Long joins them in Total worth.">
      <HorizonTable rows={view.horizons} />
    </Panel>
    <Panel title="Money in and out" description="Each month, from your posted entries.">
      <CashFlowBars flows={view.flows} />
    </Panel>
    {children}
  </div>;
}

/**
 * Total worth over time, dashboard edition: one quiet line, a flat tint below it,
 * hairline gridlines with labels on the right, the lime dot on today. Short / Mid /
 * Long detail lives on /worth.
 */
export function NetWorthTrend({ bars, rangeName, rangeLinks, change }: {
  bars: readonly ChartBar[];
  rangeName: string;
  rangeLinks: readonly { label: string; href: string; current: boolean }[];
  change: React.ReactNode;
}) {
  const W = 1000, H = 260, L = 8, R = 72, T = 16, B = 28;
  const vals = bars.map((b) => b.line);
  const mn = Math.min(...vals), mx = Math.max(...vals);
  const pad = (mx - mn) * 0.12 || Math.abs(mx) * 0.1 || 1;
  const ticks = niceTicks(mn - pad, mx + pad);
  const lo = Math.min(ticks[0] ?? mn, mn), hi = Math.max(ticks[ticks.length - 1] ?? mx, mx);
  const x = (i: number) => L + (bars.length <= 1 ? (W - L - R) : (i / (bars.length - 1)) * (W - L - R));
  const y = (v: number) => T + ((hi - v) / (hi - lo || 1)) * (H - T - B);
  const pts = bars.map((b, i) => `${x(i).toFixed(1)},${y(b.line).toFixed(1)}`);
  const line = `M${pts.join(" L")}`;
  const area = `${line} L${x(bars.length - 1).toFixed(1)},${(H - B).toFixed(1)} L${x(0).toFixed(1)},${(H - B).toFixed(1)} Z`;
  const every = Math.max(1, Math.ceil(bars.length / 6));
  const last = bars[bars.length - 1];
  return <section aria-labelledby="net-trend-heading" className={styles.block}>
    <div className={styles.chartHead}>
      <h2 id="net-trend-heading" className={styles.eyebrow}>Net worth · {rangeName}</h2>
      <nav aria-label="Range" className={styles.chips}>
        {rangeLinks.map((l) => <Link key={l.label} href={l.href} scroll={false} aria-current={l.current ? "true" : undefined} className={styles.chip}>{l.label}</Link>)}
      </nav>
    </div>
    <p className={styles.muted}>{change}</p>
    {bars.length < 2 ? <p className={styles.muted}>The line starts once there is more than one month of history.</p> :
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.chart} role="img" aria-label={`Net worth by month over ${rangeName}`}>
      {ticks.map((t) => <g key={t}>
        <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className={t === 0 ? styles.trendZero : styles.trendGrid} />
        <text x={W - R + 12} y={y(t) + 4} className={styles.trendTick}>{axisLabel(t)}</text>
      </g>)}
      <path d={area} className={styles.trendArea} />
      <path d={line} className={styles.trendLine} />
      {bars.map((b, i) => <g key={b.label}>
        <circle cx={x(i)} cy={y(b.line)} r={10} className={styles.trendHit}><title>{`${monthLabel(b.label)} · ${axisLabel(b.line)}`}</title></circle>
        {(i % every === 0 && i < bars.length - 1) && <text x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : "middle"} className={styles.trendTick}>{monthLabel(b.label)}</text>}
      </g>)}
      {last && <>
        <line x1={x(bars.length - 1)} x2={x(bars.length - 1)} y1={y(last.line)} y2={H - B} className={styles.trendDrop} />
        <circle cx={x(bars.length - 1)} cy={y(last.line)} r={9} className={styles.trendHalo} />
        <circle cx={x(bars.length - 1)} cy={y(last.line)} r={4.5} className={styles.trendDot} />
        <text x={x(bars.length - 1)} y={H - 6} textAnchor="end" className={styles.trendToday}>TODAY</text>
      </>}
    </svg>}
    <table className={styles.srOnly}>
      <caption>Net worth by month</caption>
      <thead><tr><th scope="col">Month</th><th scope="col">Net worth</th></tr></thead>
      <tbody>{bars.map((b) => <tr key={b.label}><th scope="row">{monthLabel(b.label)}</th><td>{axisLabel(b.line)}</td></tr>)}</tbody>
    </table>
  </section>;
}

