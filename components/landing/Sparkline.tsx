import s from "./landing.module.css";

/**
 * Intraday sparkline from `quote.spark`. Renders nothing when there are fewer than
 * two points — never a flat placeholder line. Colour follows the day's direction.
 * Decorative (aria-hidden): the price and change beside it carry the information.
 */
export default function Sparkline({
  points,
  changePct,
  small = false,
}: {
  points: readonly number[] | undefined;
  changePct: number | null;
  small?: boolean;
}) {
  if (!points || points.length < 2) return null;
  const w = small ? 80 : 200;
  const h = small ? 24 : 44;
  const mn = Math.min(...points);
  const mx = Math.max(...points);
  const span = mx - mn || 1;
  const d = points
    .map((v, i) => `${((i / (points.length - 1)) * w).toFixed(1)},${(h - 2 - ((v - mn) / span) * (h - 4)).toFixed(1)}`)
    .join(" ");
  const stroke = changePct == null ? "var(--mk-t5)" : changePct < 0 ? "var(--mk-dn)" : "var(--mk-up)";
  return (
    <svg
      className={small ? s.sparkSm : s.spark}
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      <polyline points={d} fill="none" stroke={stroke} strokeWidth="1.25" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
