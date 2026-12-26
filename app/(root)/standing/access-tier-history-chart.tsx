/**
 * Access tier over time — a step chart (access-tier-history.md step 6). Inline SVG,
 * tokens via CSS classes only. One series, so no legend; the tier axis names each
 * step. Low-confidence spans are hatched at 45° and labelled "assumed". Event
 * markers sit on the baseline with a <title> for hover/assistive tech. The table
 * below is the accessible alternative.
 */
import { ACCESS_TIERS } from "@/domain/scoring/access-tier";
import type { IntervalView, LifecycleEventView } from "@/app/access-tier-history.usecases";
import styles from "./access-tier-history.module.css";

const W = 720, H = 220, L = 118, R = 12, T = 12, B = 34;
const LEVELS = ["NONE", ...ACCESS_TIERS] as const;
const LEVEL_LABEL: Record<string, string> = { NONE: "Not known", ENTRY: "Entry", MID: "Mid", PREMIUM: "Premium", SUPER_PREMIUM: "Super premium", INVITE_ONLY: "Invite only" };
const ms = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const KIND_LABEL: Record<string, string> = { OPENED: "Opened", PRODUCT_CHANGED: "Product changed", CLOSED: "Closed", MARKED_INACTIVE: "Marked inactive", REACTIVATED: "Reactivated", ADDON_SET: "Add-on set" };

export function AccessTierStepChart({ intervals, events, asOf, masked = false }: { intervals: readonly IntervalView[]; events: readonly LifecycleEventView[]; asOf: string; masked?: boolean }) {
  if (intervals.length === 0) return null;
  const start = ms(intervals[0].from);
  const end = Math.max(ms(asOf), start + 86_400_000);
  const x = (iso: string | null) => L + ((Math.min(iso ? ms(iso) : end, end) - start) / (end - start)) * (W - L - R);
  const band = (H - T - B) / LEVELS.length;
  const y = (tier: string | null) => T + (LEVELS.length - 1 - LEVELS.indexOf((tier ?? "NONE") as (typeof LEVELS)[number])) * band + band / 2;
  const path = intervals.reduce((d, iv, i) => {
    const x0 = x(iv.from).toFixed(1), x1 = x(iv.to).toFixed(1), yy = y(iv.tier).toFixed(1);
    return `${d}${i === 0 ? `M${x0} ${yy}` : `V${yy}`}H${x1}`;
  }, "");
  const years = yearTicks(start, end);
  const marked = events.filter((e) => ms(e.effectiveOn) >= start && ms(e.effectiveOn) <= end);
  return <figure className={styles.chartFigure}>
    <svg className={styles.chart} viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby="ath-chart-title ath-chart-desc" preserveAspectRatio="xMidYMid meet">
      <title id="ath-chart-title">Access tier over time</title>
      <desc id="ath-chart-desc">Step chart from {intervals[0].from} to {asOf}. Hatched spans are assumed. The table below lists every interval.</desc>
      <defs>
        <pattern id="ath-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" className={styles.hatchLine} />
        </pattern>
      </defs>
      {LEVELS.map((level) => <g key={level}>
        <line x1={L} x2={W - R} y1={y(level === "NONE" ? null : level)} y2={y(level === "NONE" ? null : level)} className={styles.grid} />
        <text x={L - 8} y={y(level === "NONE" ? null : level) + 4} textAnchor="end" className={styles.axisText}>{LEVEL_LABEL[level]}</text>
      </g>)}
      {intervals.filter((iv) => iv.lowConfidence).map((iv) => {
        const x0 = x(iv.from), x1 = x(iv.to);
        return <g key={`h-${iv.from}`}>
          <rect x={x0} y={T} width={Math.max(1, x1 - x0)} height={H - T - B} fill="url(#ath-hatch)" className={styles.hatch} />
          {x1 - x0 > 44 && <text x={x0 + 4} y={T + 11} className={styles.assumedText}>assumed</text>}
        </g>;
      })}
      <path d={path} className={styles.step} />
      <line x1={L} x2={W - R} y1={H - B} y2={H - B} className={styles.baseline} />
      {years.map((t) => <text key={t.label} x={x(t.iso)} y={H - B + 16} textAnchor="middle" className={styles.axisText}>{t.label}</text>)}
      {marked.map((e) => <g key={e.id} className={styles.marker}>
        <rect x={x(e.effectiveOn) - 4} y={H - B - 4} width="8" height="8" className={styles.markerMark} />
        <rect x={x(e.effectiveOn) - 8} y={T} width="16" height={H - T - B + 4} className={styles.markerHit}>
          <title>{masked ? `${e.effectiveOn} · ${KIND_LABEL[e.kind] ?? e.kind}` : `${e.effectiveOn} · ${e.accountName} · ${KIND_LABEL[e.kind] ?? e.kind}`}</title>
        </rect>
      </g>)}
    </svg>
    <figcaption className={styles.caption}>Squares on the baseline are card events. Hatched spans rest on assumed dates or an older catalog.</figcaption>
  </figure>;
}

function yearTicks(start: number, end: number) {
  const out: { iso: string; label: string }[] = [];
  const first = new Date(start).getUTCFullYear() + 1, last = new Date(end).getUTCFullYear();
  const step = Math.max(1, Math.ceil((last - first + 1) / 8));
  for (let yr = first; yr <= last; yr += step) out.push({ iso: `${yr}-01-01`, label: String(yr) });
  return out;
}
