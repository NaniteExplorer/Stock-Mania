import styles from "./journal.module.css";

/** Display-only horizontal bar; the exact figure is always printed beside it. */
export function Bar({ percent, tone = "in" }: { percent: number; tone?: "in" | "out" | "muted" }) {
  return <svg className={styles.bar} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <rect className={styles.barTrack} width="100" height="1" />
    <rect className={tone === "in" ? styles.fillIn : tone === "out" ? styles.fillOut : styles.fillMuted} width={percent} height="1" />
  </svg>;
}

/** Tiny per-year column pairs for a KPI card. Decorative: the FY table holds the figures. */
export function Spark({ values, tone }: { values: readonly number[]; tone: "in" | "out" }) {
  if (values.length < 2) return null;
  const w = 100 / values.length;
  return <svg className={styles.spark} viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    {values.map((v, i) => {
      const h = Math.max(v > 0 ? 1.5 : 0, (v / 100) * 24);
      return <rect key={i} className={tone === "in" ? styles.fillIn : styles.fillOut} x={i * w + w * 0.2} width={w * 0.6} y={24 - h} height={h} />;
    })}
  </svg>;
}

export interface FyChartRow { key: string; label: string; earnedShort: string; spentShort: string; earnedBar: number; spentBar: number }

/**
 * Paired horizontal bars per financial year, value-labelled, newest first.
 * Server-rendered HTML so every value is readable text (the figures are the labels).
 */
export function JournalFyChart({ rows }: { rows: readonly FyChartRow[] }) {
  return <div className={styles.fy}>
    <ul className={styles.legend} aria-label="Legend">
      <li><span className={styles.swatchIn} aria-hidden="true" />Earned in-hand</li>
      <li><span className={styles.swatchOut} aria-hidden="true" />Major spends</li>
    </ul>
    <ol className={styles.fyList}>
      {[...rows].reverse().map((r) => <li key={r.key} className={styles.fyRow}>
        <span className={styles.fyLabel}>{r.label}</span>
        <span className={styles.fyBars}>
          <span className={styles.fyLine}><Bar percent={r.earnedBar} tone="in" /><span className={styles.fyVal}><span className={styles.sr}>Earned in-hand </span>{r.earnedShort}</span></span>
          <span className={styles.fyLine}><Bar percent={r.spentBar} tone="out" /><span className={styles.fyVal}><span className={styles.sr}>Major spends </span>{r.spentShort}</span></span>
        </span>
      </li>)}
    </ol>
  </div>;
}
