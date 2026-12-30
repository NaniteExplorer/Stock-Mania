import type { CalendarDate } from "@/core/time";
import type { Bar } from "@/domain/analysis";
import type { ComparisonPoint, ComparisonSeries } from "../comparison-chart";

export interface PricedSeriesInput {
  readonly id: string;
  readonly label: string;
  readonly bars: readonly Bar[];
}

export interface GrowthOfHundredChart {
  readonly series: readonly ComparisonSeries[];
  readonly data: readonly ComparisonPoint[];
  /** ISO date every drawn line is rebased on; null when nothing has bars. */
  readonly baseDate: string | null;
  /** Series that start after the base date or have no bars at all. */
  readonly partial: readonly string[];
  /** Last index per series id, in hundredths of a point (10 000 = 100.00). */
  readonly latestIndex: ReadonlyMap<string, bigint>;
}

/**
 * Growth of ₹100, rebased on integers.
 *
 * Each series is divided by its own close on the common start date and
 * multiplied by 10 000, as one integer division on scaled closes (C8), so the
 * value that crosses to the client is an index in hundredths of a point. The
 * common start is the **latest** first bar across the drawn series: starting
 * one line earlier than another and calling them comparable is the mistake this
 * chart exists to avoid.
 */
export class GrowthOfHundredRebaser {
  static readonly BASE_INDEX = 10_000n;

  constructor(private readonly maxDrawnPoints: number = 420) {}

  rebase(inputs: readonly PricedSeriesInput[], windowStart: CalendarDate | null): GrowthOfHundredChart {
    const from = windowStart?.toISO() ?? null;
    const loaded = inputs.map((one) => ({
      ...one,
      bars: one.bars.filter((bar) => !bar.supersededBy && (from === null || bar.asOf.toISO() >= from)),
    }));
    const withBars = loaded.filter((one) => one.bars.length > 0);
    const withoutBars = loaded.filter((one) => one.bars.length === 0);

    const baseDate = withBars.length > 0
      ? withBars.map((one) => one.bars[0].asOf.toISO()).reduce((latest, next) => (next > latest ? next : latest))
      : null;

    const rebased = withBars.map((one) => {
      const indexByDate = new Map<string, bigint>();
      let base: bigint | null = null;
      for (const bar of one.bars) {
        const on = bar.asOf.toISO();
        if (baseDate !== null && on < baseDate) continue;
        if (base === null) base = bar.close.scaled;
        if (base === 0n) continue;
        indexByDate.set(on, (bar.close.scaled * GrowthOfHundredRebaser.BASE_INDEX) / base);
      }
      return { ...one, indexByDate, firstPoint: one.bars[0].asOf.toISO() };
    });

    const axis = Array.from(new Set(rebased.flatMap((one) => Array.from(one.indexByDate.keys())))).sort();
    const stride = Math.max(1, Math.ceil(axis.length / this.maxDrawnPoints));
    const drawnAxis = axis.filter((_, index) => index % stride === 0 || index === axis.length - 1);

    const data: ComparisonPoint[] = drawnAxis.map((on) => {
      const point: ComparisonPoint = { x: on };
      for (const one of rebased) {
        const value = one.indexByDate.get(on);
        if (value !== undefined) point[one.id] = Number(value);
      }
      return point;
    });

    const latestIndex = new Map<string, bigint>();
    for (const one of rebased) {
      const last = Array.from(one.indexByDate.values()).at(-1);
      if (last !== undefined) latestIndex.set(one.id, last);
    }

    return {
      series: rebased.map((one) => ({
        id: one.id,
        label: one.label,
        benchmark: false,
        firstPoint: one.firstPoint,
        points: one.indexByDate.size,
      })),
      data,
      baseDate,
      partial: [
        ...rebased
          .filter((one) => baseDate !== null && one.firstPoint > baseDate)
          .map((one) => `${one.label} has no bar before ${one.firstPoint}.`),
        ...withoutBars.map((one) => `${one.label} has no stored daily bars in this window and is not drawn.`),
      ],
      latestIndex,
    };
  }
}
