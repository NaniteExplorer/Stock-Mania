/**
 * investments-v3 T-analytics — Kosh investment score (analytics.md).
 * Hand-worked expectations beside each assertion.
 */
import {
  AllocationDisciplineDimension,
  DiversificationDimension,
  InvestmentScoreCalculator,
  RiskAdjustedReturnDimension,
  SCORE_GRADE_MIN_WEIGHT_COVERAGE,
  SCORE_SCALE,
  SCORE_WEIGHTS,
  type ScoreDimension,
  type ScoreFacts,
} from "@/domain/investment-score";
import { check, checkTrue, done, section } from "./harness";

const none: ScoreFacts = {
  holdingWeights: [],
  valuedShare: 0,
  assetGroupCount: 0,
  maxAbsDriftPts: null,
  sharpe: null,
  drawdownVsMarket: null,
  weightedTerPct: null,
  longTermRealisedShare: null,
  scheduledContributionOnTime: null,
};

section("weights");
check("weights sum to the scale (first proposal)", Object.values(SCORE_WEIGHTS).reduce((a, b) => a + b, 0), SCORE_SCALE);
check("seven dimensions", InvestmentScoreCalculator.standard().score(none).dimensions.length, 7);

section("no data → no score, every dimension excluded with a reason");
{
  const score = InvestmentScoreCalculator.standard().score(none);
  check("total null", score.total, null);
  check("grade null", score.grade, null);
  check("all excluded", score.excluded.length, 7);
  checkTrue("every excluded dimension says why", score.excluded.every((d) => typeof d.reason === "string" && d.reason.length > 0));
  checkTrue("TWR reason code surfaces", score.dimensions.find((d) => d.id === "RISK_ADJUSTED_RETURN")!.reason!.includes("TWR_BOUNDARY_VALUATIONS_UNAVAILABLE"));
}

section("diversification, hand-worked");
{
  // 25 equal holdings → top 4% (≤ 8% → 1), HHI 0.04 → effective 25 (≥ 20 → 1), 4 classes → 1. Fraction 1 → 150.
  const equal = new DiversificationDimension().assess({ ...none, holdingWeights: Array(25).fill(0.04), valuedShare: 1, assetGroupCount: 4 });
  check("perfect diversification = 150", equal.points, 150);
  check("counted", equal.counted, true);
  // One holding: top 100% → 0; effective 1 → 1/20; 1 class → 1/4. (0 + 0.05 + 0.25)/3 = 0.1 → 15.
  const single = new DiversificationDimension().assess({ ...none, holdingWeights: [1], valuedShare: 1, assetGroupCount: 1 });
  check("single holding = 15", single.points, 15);
}

section("coverage floor: < 80% excluded, total rescaled");
{
  const facts: ScoreFacts = { ...none, holdingWeights: Array(25).fill(0.04), valuedShare: 0.79, assetGroupCount: 4, maxAbsDriftPts: 5 };
  const score = InvestmentScoreCalculator.standard().score(facts);
  check("diversification excluded at 79%", score.dimensions.find((d) => d.id === "DIVERSIFICATION")!.counted, false);
  check("allocation also excluded at 79% valued", score.dimensions.find((d) => d.id === "ALLOCATION_DISCIPLINE")!.counted, false);
  check("no counted dimension → null total", score.total, null);

  const ok = InvestmentScoreCalculator.standard().score({ ...facts, valuedShare: 0.8 });
  // Diversification 150/150, allocation drift 5 → 125/125 → 275/275 → 900.
  check("at exactly 80% both counted", ok.countedMax, 275);
  check("rescaled total = 900", ok.total, 900);
  // 275/900 = 30.6% of weight < 60% → no grade, provisional.
  check("grade withheld below weight floor", ok.grade, null);
  check("provisional", ok.provisional, true);
  check("weight coverage 275/900", Math.round(ok.coverage * 1000), 306);
}

section("allocation drift rescale, hand-worked");
{
  // drift 12.5 → 1 − (12.5−5)/15 = 0.5 → 62.5 → 63 (round). Diversification single → 15.
  // counted 78 of 275 → 78/275 × 900 = 255.3 → 255 → grade D.
  const score = InvestmentScoreCalculator.standard().score({ ...none, holdingWeights: [1], valuedShare: 1, assetGroupCount: 1, maxAbsDriftPts: 12.5 });
  check("allocation points 63", score.dimensions.find((d) => d.id === "ALLOCATION_DISCIPLINE")!.points, 63);
  check("total 255", score.total, 255);
  check("grade withheld (275 of 900 = 31% of weight)", score.grade, null);
}

section("open-closed: a custom dimension set is accepted");
{
  const custom: ScoreDimension[] = [new RiskAdjustedReturnDimension(), new AllocationDisciplineDimension()];
  const score = new InvestmentScoreCalculator(custom).score({ ...none, sharpe: 0.5, maxAbsDriftPts: 0, valuedShare: 1 });
  // Sharpe 0.5 → 88 of 175 (87.5 rounds half up); drift 0 → 125. 213/300 × 900 = 639.
  check("risk points", score.dimensions[0]!.points, 88);
  check("total", score.total, 639);
  check("grade B", InvestmentScoreCalculator.gradeOf(639), "B");
  check("grade boundary 720 = A", InvestmentScoreCalculator.gradeOf(720), "A");
  check("grade boundary 719 = B", InvestmentScoreCalculator.gradeOf(719), "B");
}

section("grade weight-coverage floor (SCORE_GRADE_MIN_WEIGHT_COVERAGE = 0.6)");
{
  check("floor constant", SCORE_GRADE_MIN_WEIGHT_COVERAGE, 0.6);
  // Counted: diversification 150 + allocation 125 + risk 175 + drawdown 125 = 575/900 = 63.9% ≥ 60%.
  const full: ScoreFacts = { ...none, holdingWeights: Array(25).fill(0.04), valuedShare: 1, assetGroupCount: 4, maxAbsDriftPts: 0, sharpe: 1, drawdownVsMarket: 0.5 };
  const above = InvestmentScoreCalculator.standard().score(full);
  check("above floor: graded", above.grade, "A+");
  check("above floor: not provisional", above.provisional, false);
  // Below: drop drawdown → 450/900 = 50%.
  const below = InvestmentScoreCalculator.standard().score({ ...full, drawdownVsMarket: null });
  check("below floor: total still shown", below.total, 900);
  check("below floor: grade withheld", below.grade, null);
  check("below floor: provisional", below.provisional, true);
  // Exactly at the floor: 60 of 100 weight counted.
  const at = new InvestmentScoreCalculator([
    { id: "COST_EFFICIENCY", label: "a", maxPoints: 60, assess: () => ({ id: "COST_EFFICIENCY", label: "a", maxPoints: 60, points: 60, coverage: 1, counted: true, measure: "", evidence: "", benchmark: "", reason: null }) },
    { id: "TAX_EFFICIENCY", label: "b", maxPoints: 40, assess: () => ({ id: "TAX_EFFICIENCY", label: "b", maxPoints: 40, points: null, coverage: 0, counted: false, measure: "", evidence: "", benchmark: "", reason: "x" }) },
  ]).score(none);
  check("at floor (60%): graded", at.grade, "A+");
  check("at floor: not provisional", at.provisional, false);
  // Zero dimensions counted.
  const zero = InvestmentScoreCalculator.standard().score(none);
  check("zero: no total", zero.total, null);
  check("zero: no grade", zero.grade, null);
  check("zero: not provisional (unavailable instead)", zero.provisional, false);
}

done();
