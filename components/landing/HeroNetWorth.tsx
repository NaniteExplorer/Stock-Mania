import s from "./landing.module.css";

/**
 * Hero net-worth card. ILLUSTRATIVE SAMPLE DATA — not the visitor's money and not
 * a live figure; labelled as such on screen. Static, server-rendered.
 */

const ALLOCATION = [
  { label: "Equity", pct: 38, color: "var(--mk-ink)" },
  { label: "Property", pct: 26, color: "var(--mk-accent)" },
  { label: "Cash", pct: 22, color: "var(--mk-t5)" },
  { label: "ESOPs", pct: 14, color: "var(--mk-hl)" },
];

// Deterministic sample curve (60 points), same shape as the approved mockup.
const POINTS = (() => {
  const d = Array.from({ length: 60 }, (_, i) => 100 + i * 1.6 + Math.sin(i / 4) * 6 + Math.sin(i / 1.7) * 2);
  const mn = Math.min(...d);
  const mx = Math.max(...d);
  return d.map((v, i) => `${((i / 59) * 400).toFixed(1)},${(112 - ((v - mn) / (mx - mn)) * 100).toFixed(1)}`).join(" ");
})();
const AREA = `0,120 ${POINTS} 400,120`;

export default function HeroNetWorth() {
  return (
    <figure className={s.nwc} aria-label="Illustrative net-worth preview with sample data" style={{ margin: 0 }}>
      <div className={s.nwHead}>
        <span className={s.eb}>Net worth</span>
        <span className={s.tag}>Illustrative</span>
      </div>
      <div className={s.nwv}>₹2,41,08,500</div>
      <div className={`${s.nwDelta} ${s.num}`}>
        <span className={s.up}>▲ ₹3,40,200 · 1.43%</span> <span className={s.muted}>&nbsp;this month</span>
      </div>
      <svg className={s.nwChart} viewBox="0 0 400 120" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="nw-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--mk-accent)" stopOpacity="0.18" />
            <stop offset="1" stopColor="var(--mk-accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <polygon points={AREA} fill="url(#nw-area)" />
        <polyline
          points={POINTS}
          fill="none"
          stroke="var(--mk-accent)"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className={s.al} aria-hidden="true">
        {ALLOCATION.map((a) => (
          <i key={a.label} style={{ flex: a.pct, background: a.color }} />
        ))}
      </div>
      <ul className={s.leg}>
        {ALLOCATION.map((a) => (
          <li key={a.label}>
            <span>
              <i className={s.swatch} style={{ background: a.color }} aria-hidden="true" />
              {a.label}
            </span>
            <em>{a.pct}%</em>
          </li>
        ))}
      </ul>
      <figcaption className={s.nwNote}>Sample figures for illustration, not real data.</figcaption>
    </figure>
  );
}
