"use client";
/**
 * "You vs the Nifty mirror" chart (mockup Main board). Mirror value and net invested are
 * monthly points from the replay; your own value is stored only for today, so "You" is
 * the end marker rather than an invented line. 1Y / 3Y / All only trims the window.
 */
import { useState } from "react";
import type { OverviewMirrorPoint } from "./investment-overview-insight-presenter";
import s from "./investment-overview.module.css";

const RANGES = [
  { key: "1Y", years: 1 },
  { key: "3Y", years: 3 },
  { key: "All", years: null },
] as const;
type RangeKey = (typeof RANGES)[number]["key"];

const W = 640;
const H = 220;
const PAD = 12;

export function InvestmentMirrorChart({ points, you, label }: { points: readonly OverviewMirrorPoint[]; you: number; label: string }) {
  const [range, setRange] = useState<RangeKey>("3Y");
  const years = RANGES.find((r) => r.key === range)?.years ?? null;
  const last = points[points.length - 1];
  const cut = last && years !== null ? shiftYears(last.on, -years) : null;
  const visible = cut ? points.filter((p) => p.on >= cut) : points;
  const series = visible.length >= 2 ? visible : points.slice(-2);

  const values = series.flatMap((p) => [p.mirror, p.invested]).concat(you);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const x = (i: number) => (series.length <= 1 ? W : (i / (series.length - 1)) * W);
  const y = (v: number) => PAD + (1 - (v - min) / span) * (H - PAD * 2);
  const path = (pick: (p: OverviewMirrorPoint) => number) => series.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(pick(p)).toFixed(1)}`).join(" ");

  return (
    <>
      <div className={s.rangeGroup} role="group" aria-label="Chart range">
        {RANGES.map((r) => (
          <button key={r.key} type="button" className={`${s.rangeButton} ${r.key === range ? s.rangeActive : ""}`} aria-pressed={r.key === range} onClick={() => setRange(r.key)}>
            {r.key}
          </button>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={s.mirrorSvg} role="img" aria-label={label}>
        <g stroke="rgba(255,255,255,.06)">
          <line x1="0" y1="55" x2={W} y2="55" />
          <line x1="0" y1="110" x2={W} y2="110" />
          <line x1="0" y1="165" x2={W} y2="165" />
        </g>
        <path d={path((p) => p.invested)} fill="none" stroke="rgba(255,255,255,.35)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        <path d={path((p) => p.mirror)} fill="none" className={s.mirrorLine} strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
        <line x1={x(series.length - 1)} y1={y(series[series.length - 1]?.mirror ?? you)} x2={x(series.length - 1)} y2={y(you)} stroke="rgba(229,254,64,.5)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <circle cx={W - 5} cy={y(you)} r="5" className={s.mirrorDot} />
      </svg>
    </>
  );
}

function shiftYears(iso: string, years: number): string {
  const [year, rest] = [iso.slice(0, 4), iso.slice(4)];
  return `${Number(year) + years}${rest}`;
}
