/**
 * Read-only insights the Analytics mockup shows beside its charts: hidden concentration,
 * a rebalance plan and the hedge line under the correlation matrix. Each class takes only
 * figures `ViewInvestmentAnalytics` already measured — nothing is fetched or invented here —
 * and returns `null`/an explicit basis when the inputs do not support a statement.
 */
import type { ExposureSlice, RiskReturnPoint } from "@/app/investment-analytics.usecases";
import type { AllocationDrift, CorrelationMatrix } from "@/domain/investment-analytics";

/** Single-holding weight above which one instrument is called concentrated. Ranks instruments, not issuers: two instruments from one issuer are not merged (mockup benchmark "Top issuer ≤ 8%" is applied per instrument). */
export const SINGLE_HOLDING_CONCENTRATION_LIMIT_PCT = 8;

export interface HoldingConcentration {
  readonly label: string;
  readonly weightPct: number;
  readonly assetClass: string;
  readonly overLimit: boolean;
}

/** Largest single holdings across every asset class, by market value of units held (P16). */
export class HiddenConcentrationFinder {
  find(exposure: readonly ExposureSlice[], top = 3): readonly HoldingConcentration[] {
    return exposure
      .flatMap((slice) => slice.holdings.map((h) => ({ label: h.label, weightPct: h.weightPct, assetClass: slice.label })))
      .sort((a, b) => b.weightPct - a.weightPct)
      .slice(0, top)
      .map((h) => ({ ...h, overLimit: h.weightPct > SINGLE_HOLDING_CONCENTRATION_LIMIT_PCT }));
  }
}

export interface RebalanceStep {
  readonly label: string;
  readonly weightPct: number;
  readonly targetPct: number;
  /** Target minus actual, percentage points: positive means add. */
  readonly movePts: number;
}

export interface RebalancePlan {
  readonly basis: "TARGET" | "EQUAL_RISK";
  readonly steps: readonly RebalanceStep[];
  /** Asset classes left out of an equal-risk plan because no volatility was measured for them. */
  readonly leftOut: readonly string[];
}

/** Moves smaller than this are not worth a trade and are not listed. */
export const REBALANCE_MIN_MOVE_PTS = 1;

/**
 * Drift against the stored target when one exists; otherwise an equal-risk default
 * (weights inversely proportional to each asset class's mean measured volatility).
 */
export class RebalancePlanner {
  plan(drift: AllocationDrift | null, exposure: readonly ExposureSlice[], points: readonly RiskReturnPoint[]): RebalancePlan | null {
    const targeted = drift?.rows.filter((r) => r.targetPct !== null) ?? [];
    if (targeted.length > 0) {
      return {
        basis: "TARGET",
        leftOut: [],
        steps: this.order(targeted.map((r) => ({ label: r.label, weightPct: r.weightPct, targetPct: r.targetPct!, movePts: r.targetPct! - r.weightPct }))),
      };
    }
    const vols = new Map<string, number[]>();
    for (const p of points) vols.set(p.assetGroup, [...(vols.get(p.assetGroup) ?? []), p.volatilityPct]);
    const measured = exposure.filter((e) => (vols.get(e.id)?.length ?? 0) > 0);
    if (measured.length < 2) return null;
    const inverse = measured.map((e) => {
      const list = vols.get(e.id)!;
      const mean = list.reduce((a, b) => a + b, 0) / list.length;
      return { slice: e, inv: 1 / Math.max(mean, 0.01) };
    });
    const measuredWeight = measured.reduce((a, e) => a + e.weightPct, 0);
    const invSum = inverse.reduce((a, x) => a + x.inv, 0);
    return {
      basis: "EQUAL_RISK",
      leftOut: exposure.filter((e) => !measured.includes(e)).map((e) => e.label),
      steps: this.order(inverse.map(({ slice, inv }) => {
        const targetPct = (inv / invSum) * measuredWeight;
        return { label: slice.label, weightPct: slice.weightPct, targetPct, movePts: targetPct - slice.weightPct };
      })),
    };
  }

  private order(steps: RebalanceStep[]): readonly RebalanceStep[] {
    return steps.sort((a, b) => Math.abs(b.movePts) - Math.abs(a.movePts));
  }
}

/** Average absolute correlation below which a holding is called a hedge. */
export const HEDGE_MAX_MEAN_CORRELATION = 0.3;

export interface HedgeInsight {
  readonly hedges: readonly { readonly label: string; readonly meanCorrelation: number }[];
  /** False when no pair of holdings has a stored correlation, so no hedge claim can be made either way. */
  readonly measurable: boolean;
  readonly sentence: string;
}

/** Holdings whose stored daily returns barely move with the rest of the matrix. */
export class HedgeFinder {
  find(matrix: CorrelationMatrix): HedgeInsight {
    const rows = matrix.labels.map((label, i) => {
      const others = matrix.cells[i]!.filter((v, j) => j !== i && v !== null) as number[];
      return { label, meanCorrelation: others.length ? others.reduce((a, v) => a + Math.abs(v), 0) / others.length : null };
    });
    if (rows.every((r) => r.meanCorrelation === null)) {
      return { hedges: [], measurable: false, sentence: "Hedge not measurable: no pair of holdings has enough overlapping daily returns to correlate." };
    }
    const hedges = rows
      .filter((r): r is { label: string; meanCorrelation: number } => r.meanCorrelation !== null && r.meanCorrelation < HEDGE_MAX_MEAN_CORRELATION)
      .sort((a, b) => a.meanCorrelation - b.meanCorrelation);
    if (hedges.length === 0) return { hedges, measurable: true, sentence: "No real hedge: every holding here moves with at least some of the others." };
    const names = hedges.length === 1 ? hedges[0]!.label : `${hedges.slice(0, -1).map((h) => h.label).join(", ")} and ${hedges.at(-1)!.label}`;
    return { hedges, measurable: true, sentence: `${names} ${hedges.length === 1 ? "is your real hedge" : "are your real hedges"}` };
  }
}
