import type { FundBenchmarkSeries } from "./fund-benchmark-comparison";
import styles from "./holding.module.css";

const WIDTH = 640;
const HEIGHT = 220;
const PAD = 8;

const compact = (minor: number): string => {
  const rupees = minor / 100;
  const abs = Math.abs(rupees);
  const sign = rupees < 0 ? "−" : "";
  if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(1)} Cr`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(1)} L`;
  if (abs >= 1e3) return `${sign}₹${(abs / 1e3).toFixed(1)} K`;
  return `${sign}₹${abs.toFixed(0)}`;
};

/** Server-rendered SVG: you (solid), benchmark (dashed), invested (thin). */
export default function FundBenchmarkChart({ series, reason }: { series: FundBenchmarkSeries | null; reason: string | null }) {
  if (!series) return <p className={styles.empty}>{reason ?? "Not enough data to draw this chart yet."}</p>;
  const values = series.points.flatMap((p) => [p.youMinor, p.investedMinor, ...(p.benchmarkMinor === null ? [] : [p.benchmarkMinor])]);
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const n = series.points.length;
  const x = (i: number) => (n <= 1 ? 0 : (i / (n - 1)) * WIDTH);
  const y = (v: number) => PAD + (1 - (v - min) / (max - min || 1)) * (HEIGHT - 2 * PAD);
  const path = (pick: (i: number) => number | null) =>
    series.points.map((_, i) => pick(i)).reduce<string>((d, v, i) => (v === null ? d : `${d}${d ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`), "");
  const latest = series.latest;
  const beat = latest.benchmarkMinor === null ? null : latest.youMinor - latest.benchmarkMinor;
  return (
    <>
      <svg className={styles.chart} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img"
        aria-label={`Your value ${compact(latest.youMinor)}, invested ${compact(latest.investedMinor)}${latest.benchmarkMinor !== null ? `, ${series.benchmarkLabel} ${compact(latest.benchmarkMinor)}` : ""} from ${series.points[0]?.on} to ${latest.on}`}>
        <path className={styles.chartInvested} d={path((i) => series.points[i]!.investedMinor)} />
        {!series.benchmarkReason && <path className={styles.chartBench} d={path((i) => series.points[i]!.benchmarkMinor)} />}
        <path className={styles.chartYou} d={path((i) => series.points[i]!.youMinor)} />
      </svg>
      <p className={styles.legend}>
        <span><span className={styles.accent}>━</span> You {compact(latest.youMinor)}</span>
        <span><span className={styles.t7}>┅</span> {series.benchmarkLabel} {latest.benchmarkMinor === null ? <span className={styles.unavailable}>unavailable · {series.benchmarkReason}</span> : compact(latest.benchmarkMinor)}</span>
        <span><span className={styles.t5}>━</span> Invested {compact(latest.investedMinor)}</span>
        {beat !== null && (
          <span className={beat >= 0 ? styles.up : styles.down}>{beat >= 0 ? "Beating" : "Trailing"} benchmark by {beat >= 0 ? "+" : ""}{compact(beat)}</span>
        )}
      </p>
    </>
  );
}
