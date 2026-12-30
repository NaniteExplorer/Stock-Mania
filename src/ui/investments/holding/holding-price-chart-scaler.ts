/**
 * Pixel geometry for the holding price chart. Pure: paise in, SVG coordinates out.
 * Money never passes through a float on its way to a figure — only to a pixel.
 */
export interface PricePointInput {
  readonly on: string; // ISO date
  readonly closeMinor: number;
}

export interface TradeMarkerInput {
  readonly on: string;
  readonly side: "BUY" | "SELL";
  readonly label: string;
}

export interface HoldingPriceChartGeometry {
  readonly path: string;
  readonly markers: readonly { readonly x: number; readonly y: number; readonly side: "BUY" | "SELL"; readonly label: string }[];
  readonly averageY: number | null;
  readonly ticks: readonly { readonly y: number; readonly minor: number }[];
  readonly from: string;
  readonly to: string;
}

export class HoldingPriceChartScaler {
  constructor(
    readonly width: number,
    readonly height: number,
    private readonly pad = 12,
  ) {}

  scale(points: readonly PricePointInput[], markers: readonly TradeMarkerInput[], averageMinor: number | null): HoldingPriceChartGeometry | null {
    const sorted = [...points].sort((a, b) => a.on.localeCompare(b.on));
    if (sorted.length < 2) return null;
    const t0 = Date.parse(sorted[0]!.on);
    const t1 = Date.parse(sorted[sorted.length - 1]!.on);
    const values = sorted.map((point) => point.closeMinor).concat(averageMinor !== null ? [averageMinor] : []);
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    if (hi === lo) { hi += 1; lo -= 1; }
    const span = (hi - lo) * 0.08;
    lo -= span; hi += span;
    const x = (iso: string) => this.pad + ((Date.parse(iso) - t0) / Math.max(1, t1 - t0)) * (this.width - 2 * this.pad);
    const y = (minor: number) => this.pad + (1 - (minor - lo) / (hi - lo)) * (this.height - 2 * this.pad);
    const path = sorted.map((point, index) => `${index === 0 ? "M" : "L"}${x(point.on).toFixed(1)},${y(point.closeMinor).toFixed(1)}`).join(" ");
    const closeOn = (iso: string): number => {
      let best = sorted[0]!;
      for (const point of sorted) if (point.on <= iso) best = point;
      return best.closeMinor;
    };
    const inRange = markers.filter((marker) => marker.on >= sorted[0]!.on && marker.on <= sorted[sorted.length - 1]!.on);
    return {
      path,
      markers: inRange.map((marker) => ({ x: x(marker.on), y: y(closeOn(marker.on)), side: marker.side, label: marker.label })),
      averageY: averageMinor !== null ? y(averageMinor) : null,
      ticks: [hi - span, (hi + lo) / 2, lo + span].map((minor) => ({ y: y(minor), minor: Math.round(minor) })),
      from: sorted[0]!.on,
      to: sorted[sorted.length - 1]!.on,
    };
  }
}
