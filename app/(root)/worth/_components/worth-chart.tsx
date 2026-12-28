import type * as React from "react";
import Link from "next/link";
import { axisLabel, monthLabel, niceTicks, type ChartBar } from "../../_shared/worth-chart/worth-chart-model";
import styles from "./worth-chart.module.css";

/**
 * Worth over time (moved from the dashboard to /worth): Short / Mid (/ Long) stacked
 * above zero by white opacity, liabilities in red below, the Net or Total line in the
 * accent. Plot numbers are approximate; exact figures sit in the KPIs above.
 */
export function WorthChart({ bars, line, rangeName, rangeLinks, lineLinks, change }: {
  bars: readonly ChartBar[];
  line: "net" | "total";
  rangeName: string;
  rangeLinks: readonly { label: string; href: string; current: boolean }[];
  lineLinks: readonly { label: string; href: string; current: boolean }[];
  change: React.ReactNode;
}) {
  const W = 1000, H = 280, L = 8, R = 72, T = 14, B = 28;
  const top = Math.max(1, ...bars.map((b) => b.short + b.mid + b.long), ...bars.map((b) => b.line));
  const bottom = Math.min(0, ...bars.map((b) => -b.liabilities), ...bars.map((b) => b.line));
  const ticks = niceTicks(bottom, top * 1.06);
  const hi = Math.max(top, ticks[ticks.length - 1] ?? top), lo = Math.min(bottom, ticks[0] ?? bottom);
  const y = (v: number) => T + ((hi - v) / (hi - lo || 1)) * (H - T - B);
  const slot = (W - L - R) / Math.max(1, bars.length), bw = Math.max(4, Math.min(28, slot * 0.42));
  const cx = (i: number) => L + i * slot + slot / 2;
  const path = bars.map((b, i) => `${i === 0 ? "M" : "L"}${cx(i).toFixed(1)} ${y(b.line).toFixed(1)}`).join(" ");
  const every = Math.max(1, Math.ceil(bars.length / 6));
  const name = line === "net" ? "Net" : "Total";
  const Seg = ({ x, from, to, cls }: { x: number; from: number; to: number; cls: string }) =>
    to > from ? <rect x={x - bw / 2} y={y(to)} width={bw} height={Math.max(0, y(from) - y(to))} className={cls} /> : null;
  return <section aria-labelledby="worth-chart-heading" className={styles.block}>
    <div className={styles.head}>
      <div>
        <h2 id="worth-chart-heading" className={styles.eyebrow}>{name} worth · {rangeName}</h2>
        <p className={styles.muted}>{change}</p>
      </div>
      <div className={styles.controls}>
        <nav aria-label="Worth line" className={styles.chips}>
          {lineLinks.map((l) => <Link key={l.label} href={l.href} scroll={false} aria-current={l.current ? "true" : undefined} className={styles.chip}>{l.label}</Link>)}
        </nav>
        <nav aria-label="Range" className={styles.chips}>
          {rangeLinks.map((l) => <Link key={l.label} href={l.href} scroll={false} aria-current={l.current ? "true" : undefined} className={styles.chip}>{l.label}</Link>)}
        </nav>
      </div>
    </div>
    <p className={styles.legend}>
      <span><i className={styles.keyShort} aria-hidden /> Short</span>
      <span><i className={styles.keyMid} aria-hidden /> Mid</span>
      {line === "total" && <span><i className={styles.keyLong} aria-hidden /> Long</span>}
      <span><i className={styles.keyLiab} aria-hidden /> Liabilities</span>
      <span><i className={styles.keyLine} aria-hidden /> {name}</span>
    </p>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.chart} role="img" aria-label={`${name} worth by month, stacked by horizon, over ${rangeName}`}>
      {ticks.map((t) => <g key={t}>
        <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className={t === 0 ? styles.zero : styles.grid} />
        <text x={W - R + 12} y={y(t) + 4} className={styles.tick}>{axisLabel(t)}</text>
      </g>)}
      {bars.map((b, i) => <g key={b.label}>
        <title>{`${monthLabel(b.label)} · ${name} ${axisLabel(b.line)} · Short ${axisLabel(b.short)} · Mid ${axisLabel(b.mid)}${line === "total" ? ` · Long ${axisLabel(b.long)}` : ""}${b.liabilities ? ` · Liabilities ${axisLabel(b.liabilities)}` : ""}`}</title>
        <Seg x={cx(i)} from={0} to={b.short} cls={styles.barShort} />
        <Seg x={cx(i)} from={b.short} to={b.short + b.mid} cls={styles.barMid} />
        <Seg x={cx(i)} from={b.short + b.mid} to={b.short + b.mid + b.long} cls={styles.barLong} />
        <Seg x={cx(i)} from={-b.liabilities} to={0} cls={styles.barLiab} />
        {i % every === 0 && i < bars.length - 1 && <text x={cx(i)} y={H - 6} textAnchor="middle" className={styles.tick}>{monthLabel(b.label)}</text>}
      </g>)}
      <path d={path} className={styles.line} />
      {bars.length > 0 && <>
        <circle cx={cx(bars.length - 1)} cy={y(bars[bars.length - 1]!.line)} r={9} className={styles.halo} />
        <circle cx={cx(bars.length - 1)} cy={y(bars[bars.length - 1]!.line)} r={4.5} className={styles.dot} />
        <text x={cx(bars.length - 1)} y={H - 6} textAnchor="middle" className={styles.today}>TODAY</text>
      </>}
    </svg>
    <table className={styles.srOnly}>
      <caption>{name} worth by month</caption>
      <thead><tr><th scope="col">Month</th><th scope="col">Short</th><th scope="col">Mid</th>{line === "total" && <th scope="col">Long</th>}<th scope="col">Liabilities</th><th scope="col">{name}</th></tr></thead>
      <tbody>{bars.map((b) => <tr key={b.label}><th scope="row">{b.label}</th><td>{axisLabel(b.short)}</td><td>{axisLabel(b.mid)}</td>{line === "total" && <td>{axisLabel(b.long)}</td>}<td>{axisLabel(b.liabilities)}</td><td>{axisLabel(b.line)}</td></tr>)}</tbody>
    </table>
  </section>;
}
