import type { HoldingPriceChartGeometry } from "./holding-price-chart-scaler";
import styles from "./holding.module.css";

const WIDTH = 640;
const HEIGHT = 220;

const fmtMinor = (minor: number, currency: string): string =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(minor / 100);

/** Server-rendered SVG; geometry comes from `HoldingPriceChartScaler`. */
export default function HoldingPriceChart({ geometry, currency }: { geometry: HoldingPriceChartGeometry | null; currency: string }) {
  if (!geometry) {
    return <p className={styles.empty}>No price history stored for this instrument yet. Refresh prices to load it.</p>;
  }
  return (
    <svg className={styles.chart} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={`Price from ${geometry.from} to ${geometry.to} with ${geometry.markers.length} trade markers`}>
      {geometry.ticks.map((tick) => (
        <g key={tick.y}>
          <line className={styles.chartGrid} x1={0} x2={WIDTH} y1={tick.y} y2={tick.y} />
          <text className={styles.chartTick} x={4} y={tick.y - 3}>{fmtMinor(tick.minor, currency)}</text>
        </g>
      ))}
      {geometry.averageY !== null && <line className={styles.chartAvg} x1={0} x2={WIDTH} y1={geometry.averageY} y2={geometry.averageY} />}
      <path className={styles.chartLine} d={geometry.path} />
      {geometry.markers.map((marker, index) => (
        <path
          key={`${marker.label}-${index}`}
          className={marker.side === "BUY" ? styles.buy : styles.sell}
          d={marker.side === "BUY"
            ? `M${marker.x},${marker.y + 4} l-5,9 h10 z`
            : `M${marker.x},${marker.y - 4} l-5,-9 h10 z`}
        >
          <title>{marker.label}</title>
        </path>
      ))}
    </svg>
  );
}

export const HOLDING_CHART_SIZE = { width: WIDTH, height: HEIGHT } as const;
