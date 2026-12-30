/**
 * Kosh investment score (investments-v3 phase 6, `_architecture/requirements/investments-v3/analytics.md`).
 *
 * Seven dimensions, one class each behind {@link ScoreDimension} (open-closed: a new
 * dimension is a new class handed to the calculator). Each returns points, the evidence
 * it used, the benchmark it was held to and the share of its inputs that exist.
 * A dimension under {@link SCORE_COVERAGE_FLOOR} is excluded and the total is rescaled
 * over the dimensions that remain — and the exclusion is reported, never hidden.
 *
 * Weights and grade thresholds are a FIRST PROPOSAL (investment-design-gap-research.md §5):
 * they must be validated on real portfolios before anyone reads the grade as a verdict.
 *
 * Pure: no clock, no I/O.
 */

/** Points per dimension — first proposal; sums to {@link SCORE_SCALE}. */
export const SCORE_WEIGHTS = Object.freeze({
  RISK_ADJUSTED_RETURN: 175,
  DIVERSIFICATION: 150,
  ALLOCATION_DISCIPLINE: 125,
  DRAWDOWN_RESILIENCE: 125,
  COST_EFFICIENCY: 100,
  TAX_EFFICIENCY: 100,
  CONTRIBUTION_DISCIPLINE: 125,
} as const);

export type ScoreDimensionId = keyof typeof SCORE_WEIGHTS;

export const SCORE_SCALE = 900;
/** A dimension with less than this share of its inputs is not counted. */
export const SCORE_COVERAGE_FLOOR = 0.8;

/**
 * Share of the total weight that must be counted before a letter grade is given — first
 * proposal. Below it the score is provisional: a number over a few dimensions is not a grade.
 */
export const SCORE_GRADE_MIN_WEIGHT_COVERAGE = 0.6;

export type ScoreGrade = "A+" | "A" | "B" | "C" | "D";

/** Lower bound of each grade, highest first — first proposal. */
export const SCORE_GRADE_THRESHOLDS: readonly { readonly grade: ScoreGrade; readonly from: number }[] = Object.freeze([
  { grade: "A+", from: 820 },
  { grade: "A", from: 720 },
  { grade: "B", from: 600 },
  { grade: "C", from: 450 },
  { grade: "D", from: 0 },
]);

/** Inputs, each null when the source does not exist. Fractions are 0..1. */
export interface ScoreFacts {
  /** Each held position's share of the valued worth (0..1). */
  readonly holdingWeights: readonly number[];
  /** Share of held positions (by count) that could be valued. */
  readonly valuedShare: number;
  readonly assetGroupCount: number;
  /** Largest |actual − target| in percentage points; null when no target is stored. */
  readonly maxAbsDriftPts: number | null;
  /** Portfolio Sharpe on a time-weighted series; null without daily valuations. */
  readonly sharpe: number | null;
  /** Worst portfolio drawdown ÷ market drawdown over the same window. */
  readonly drawdownVsMarket: number | null;
  /** Value-weighted expense ratio, percent. */
  readonly weightedTerPct: number | null;
  /** Share of realised gains that were long-term (0..1). */
  readonly longTermRealisedShare: number | null;
  /** Share of scheduled contributions made on time (0..1). */
  readonly scheduledContributionOnTime: number | null;
}

export interface DimensionAssessment {
  readonly id: ScoreDimensionId;
  readonly label: string;
  readonly maxPoints: number;
  /** Whole points; null when the dimension cannot be measured at all. */
  readonly points: number | null;
  readonly coverage: number;
  readonly counted: boolean;
  readonly measure: string;
  readonly evidence: string;
  readonly benchmark: string;
  /** Why it is excluded or partial; null when fully measured. */
  readonly reason: string | null;
}

export interface ScoreDimension {
  readonly id: ScoreDimensionId;
  readonly label: string;
  readonly maxPoints: number;
  assess(facts: ScoreFacts): DimensionAssessment;
}

/** Shared shape for every dimension; subclasses supply only the measurement. */
abstract class WeightedScoreDimension implements ScoreDimension {
  abstract readonly id: ScoreDimensionId;
  abstract readonly label: string;
  protected abstract readonly measure: string;
  protected abstract readonly benchmark: string;

  get maxPoints(): number {
    return SCORE_WEIGHTS[this.id];
  }

  assess(facts: ScoreFacts): DimensionAssessment {
    const reading = this.read(facts);
    const coverage = clamp01(reading.coverage);
    const counted = reading.fraction !== null && coverage >= SCORE_COVERAGE_FLOOR;
    const points = reading.fraction === null ? null : Math.round(clamp01(reading.fraction) * this.maxPoints);
    return Object.freeze({
      id: this.id,
      label: this.label,
      maxPoints: this.maxPoints,
      points,
      coverage,
      counted,
      measure: this.measure,
      evidence: reading.evidence,
      benchmark: this.benchmark,
      reason: counted
        ? null
        : reading.reason ?? `Data coverage ${Math.round(coverage * 100)}% is under ${SCORE_COVERAGE_FLOOR * 100}%, so it is not counted.`,
    });
  }

  /** `fraction` is the earned share 0..1, null when unmeasurable. */
  protected abstract read(facts: ScoreFacts): DimensionReading;
}

interface DimensionReading {
  readonly fraction: number | null;
  readonly coverage: number;
  readonly evidence: string;
  readonly reason?: string;
}

const unavailable = (reason: string): DimensionReading => ({ fraction: null, coverage: 0, evidence: "Unavailable", reason });

export class RiskAdjustedReturnDimension extends WeightedScoreDimension {
  readonly id = "RISK_ADJUSTED_RETURN" as const;
  readonly label = "Risk-adjusted return";
  protected readonly measure = "Sharpe ratio on the portfolio's time-weighted daily series.";
  protected readonly benchmark = "Sharpe ≥ 1.0 full marks; 0 or below scores nothing.";
  protected read(f: ScoreFacts): DimensionReading {
    if (f.sharpe === null) return unavailable("TWR_BOUNDARY_VALUATIONS_UNAVAILABLE: no daily portfolio valuations are stored.");
    return { fraction: f.sharpe, coverage: 1, evidence: `Sharpe ${f.sharpe.toFixed(2)}` };
  }
}

export class DiversificationDimension extends WeightedScoreDimension {
  readonly id = "DIVERSIFICATION" as const;
  readonly label = "Diversification";
  protected readonly measure = "Largest direct holding, effective number of holdings (1 ÷ HHI) and asset classes held. Direct holdings only — funds are not looked through.";
  protected readonly benchmark = "Top holding ≤ 8%, ≥ 20 effective holdings, ≥ 4 asset classes.";
  protected read(f: ScoreFacts): DimensionReading {
    const weights = f.holdingWeights.filter((w) => w > 0);
    if (weights.length === 0) return unavailable("No valued holdings.");
    const top = Math.max(...weights);
    const hhi = weights.reduce((sum, w) => sum + w * w, 0);
    const effective = hhi > 0 ? 1 / hhi : 0;
    // Top holding: full at ≤ 8%, nothing at ≥ 50%.
    const topPart = 1 - clamp01((top - 0.08) / 0.42);
    const effectivePart = clamp01(effective / 20);
    const classPart = clamp01(f.assetGroupCount / 4);
    return {
      fraction: (topPart + effectivePart + classPart) / 3,
      coverage: f.valuedShare,
      evidence: `Top holding ${(top * 100).toFixed(1)}% · effective holdings ${effective.toFixed(1)} · ${f.assetGroupCount} asset class${f.assetGroupCount === 1 ? "" : "es"}`,
    };
  }
}

export class AllocationDisciplineDimension extends WeightedScoreDimension {
  readonly id = "ALLOCATION_DISCIPLINE" as const;
  readonly label = "Allocation discipline";
  protected readonly measure = "Largest drift of a target sleeve from the stored target allocation.";
  protected readonly benchmark = "Drift within ±5 pts full marks; ±20 pts or more scores nothing.";
  protected read(f: ScoreFacts): DimensionReading {
    if (f.maxAbsDriftPts === null) return unavailable("TARGET_ALLOCATION_NOT_STORED: set a target in Settings → Allocation.");
    return {
      fraction: 1 - clamp01((f.maxAbsDriftPts - 5) / 15),
      coverage: f.valuedShare,
      evidence: `Largest drift ${f.maxAbsDriftPts.toFixed(1)} pts`,
    };
  }
}

export class DrawdownResilienceDimension extends WeightedScoreDimension {
  readonly id = "DRAWDOWN_RESILIENCE" as const;
  readonly label = "Drawdown resilience";
  protected readonly measure = "Worst fall from peak ÷ the market's worst fall over the same window.";
  protected readonly benchmark = "Fall ≤ 0.8 × market full marks; ≥ 1.5 × scores nothing.";
  protected read(f: ScoreFacts): DimensionReading {
    if (f.drawdownVsMarket === null) return unavailable("TWR_BOUNDARY_VALUATIONS_UNAVAILABLE: no daily portfolio valuations or benchmark series are stored.");
    return { fraction: 1 - clamp01((f.drawdownVsMarket - 0.8) / 0.7), coverage: 1, evidence: `${f.drawdownVsMarket.toFixed(2)} × market fall` };
  }
}

export class CostEfficiencyDimension extends WeightedScoreDimension {
  readonly id = "COST_EFFICIENCY" as const;
  readonly label = "Cost efficiency";
  protected readonly measure = "Value-weighted fund expense ratio (TER).";
  protected readonly benchmark = "TER ≤ 0.5% full marks; ≥ 2% scores nothing.";
  protected read(f: ScoreFacts): DimensionReading {
    if (f.weightedTerPct === null) return unavailable("FUND_TER_SOURCE_UNAVAILABLE: no expense-ratio source is connected.");
    return { fraction: 1 - clamp01((f.weightedTerPct - 0.5) / 1.5), coverage: 1, evidence: `Weighted TER ${f.weightedTerPct.toFixed(2)}%` };
  }
}

export class TaxEfficiencyDimension extends WeightedScoreDimension {
  readonly id = "TAX_EFFICIENCY" as const;
  readonly label = "Tax efficiency";
  protected readonly measure = "Share of realised gains that were long-term.";
  protected readonly benchmark = "≥ 80% long-term full marks.";
  protected read(f: ScoreFacts): DimensionReading {
    if (f.longTermRealisedShare === null) return unavailable("REALISED_TERM_SPLIT_UNAVAILABLE: the tax report is not read by this view yet.");
    return { fraction: clamp01(f.longTermRealisedShare / 0.8), coverage: 1, evidence: `${Math.round(f.longTermRealisedShare * 100)}% of realised gains long-term` };
  }
}

export class ContributionDisciplineDimension extends WeightedScoreDimension {
  readonly id = "CONTRIBUTION_DISCIPLINE" as const;
  readonly label = "Contribution discipline";
  protected readonly measure = "Scheduled contributions (SIPs) made on time.";
  protected readonly benchmark = "100% on time.";
  protected read(f: ScoreFacts): DimensionReading {
    if (f.scheduledContributionOnTime === null) return unavailable("SCHEDULE_ADHERENCE_UNAVAILABLE: schedules are not matched to executed trades yet.");
    return { fraction: f.scheduledContributionOnTime, coverage: 1, evidence: `${Math.round(f.scheduledContributionOnTime * 100)}% on time` };
  }
}

export interface InvestmentScore {
  /** 0..900 rescaled over counted dimensions; null when none is counted. */
  readonly total: number | null;
  /** Null when no total, or when weight coverage is under {@link SCORE_GRADE_MIN_WEIGHT_COVERAGE}. */
  readonly grade: ScoreGrade | null;
  /** True when a total exists but too little weight is counted for a grade. */
  readonly provisional: boolean;
  readonly scale: number;
  /** Counted weight ÷ full weight. */
  readonly coverage: number;
  readonly countedMax: number;
  readonly dimensions: readonly DimensionAssessment[];
  readonly excluded: readonly DimensionAssessment[];
}

export class InvestmentScoreCalculator {
  constructor(private readonly dimensions: readonly ScoreDimension[]) {}

  /** The seven dimensions, in the order the methodology lists them. */
  static standard(): InvestmentScoreCalculator {
    return new InvestmentScoreCalculator([
      new RiskAdjustedReturnDimension(),
      new DiversificationDimension(),
      new AllocationDisciplineDimension(),
      new DrawdownResilienceDimension(),
      new CostEfficiencyDimension(),
      new TaxEfficiencyDimension(),
      new ContributionDisciplineDimension(),
    ]);
  }

  static gradeOf(total: number): ScoreGrade {
    return SCORE_GRADE_THRESHOLDS.find((t) => total >= t.from)?.grade ?? "D";
  }

  score(facts: ScoreFacts): InvestmentScore {
    const assessed = this.dimensions.map((dimension) => dimension.assess(facts));
    const counted = assessed.filter((a) => a.counted);
    const fullMax = assessed.reduce((sum, a) => sum + a.maxPoints, 0);
    const countedMax = counted.reduce((sum, a) => sum + a.maxPoints, 0);
    const earned = counted.reduce((sum, a) => sum + (a.points ?? 0), 0);
    const total = countedMax > 0 ? Math.round((earned / countedMax) * SCORE_SCALE) : null;
    const coverage = fullMax > 0 ? countedMax / fullMax : 0;
    const provisional = total !== null && coverage < SCORE_GRADE_MIN_WEIGHT_COVERAGE;
    return Object.freeze({
      total,
      grade: total === null || provisional ? null : InvestmentScoreCalculator.gradeOf(total),
      provisional,
      scale: SCORE_SCALE,
      coverage,
      countedMax,
      dimensions: Object.freeze(assessed),
      excluded: Object.freeze(assessed.filter((a) => !a.counted)),
    });
  }
}


function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
