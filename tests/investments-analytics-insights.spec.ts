/**
 * Mockup-parity P-D — Analytics insights (hidden concentration, rebalance plan, hedges).
 * Pure inputs; hand-worked expectations beside each assertion.
 */
import { Money } from "@/core/money";
import type { ExposureSlice, RiskReturnPoint } from "@/app/investment-analytics.usecases";
import { HedgeFinder, HiddenConcentrationFinder, RebalancePlanner } from "@/ui/investments/analytics/analytics-portfolio-insights";
import { check, done, section } from "./harness";

const slice = (id: ExposureSlice["id"], label: string, weightPct: number, holdings: { label: string; weightPct: number }[]): ExposureSlice =>
  ({ id, label, value: Money.zero(), weightPct, holdings });
const exposure = [
  slice("EQUITY" as ExposureSlice["id"], "Equity", 70, [{ label: "HDFC Bank", weightPct: 40 }, { label: "Infosys", weightPct: 30 }]),
  slice("GOLD" as ExposureSlice["id"], "Gold", 30, [{ label: "SafeGold", weightPct: 30 }]),
];

section("hidden concentration");
const top = new HiddenConcentrationFinder().find(exposure);
check("largest issuer first", top[0]!.label, "HDFC Bank");
check("over the 8% line", top[0]!.overLimit, true);
check("three listed", top.length, 3);
check("empty exposure → none", new HiddenConcentrationFinder().find([]).length, 0);

section("rebalance plan");
const pts = (g: string, v: number): RiskReturnPoint => ({ instrumentId: g, label: g, assetGroup: g as RiskReturnPoint["assetGroup"], volatilityPct: v, activeXirrPct: 1 });
// Equal risk: vol equity 30, gold 10 → inverse 1/30 : 1/10 = 1 : 3 → 25% / 75%.
const er = new RebalancePlanner().plan(null, exposure, [pts("EQUITY", 30), pts("GOLD", 10)])!;
check("basis equal-risk", er.basis, "EQUAL_RISK");
check("gold target 75", Math.round(er.steps.find((s) => s.label === "Gold")!.targetPct), 75);
check("equity move −45", Math.round(er.steps.find((s) => s.label === "Equity")!.movePts), -45);
check("one measured class → null", new RebalancePlanner().plan(null, exposure, [pts("EQUITY", 30)]), null);
const tg = new RebalancePlanner().plan({ maxAbsDriftPts: 10, rows: [{ id: "a", label: "Equity", value: Money.zero(), weightPct: 70, targetPct: 60, driftPts: 10 }] }, exposure, [])!;
check("target basis used when stored", tg.basis, "TARGET");
check("target move −10", tg.steps[0]!.movePts, -10);

section("hedges");
const m = { labels: ["Equity", "Funds", "Gold"], cells: [[1, 0.9, 0.05], [0.9, 1, 0.1], [0.05, 0.1, 1]] };
check("gold is the hedge", new HedgeFinder().find(m).sentence, "Gold is your real hedge");
check("no hedge sentence", new HedgeFinder().find({ labels: ["A", "B"], cells: [[1, 0.8], [0.8, 1]] }).hedges.length, 0);
check("hedge not measurable when every off-diagonal is null", new HedgeFinder().find({ labels: ["A", "B", "C"], cells: [[1, null, null], [null, 1, null], [null, null, 1]] }).measurable, false);
check("hedge not measurable sentence", new HedgeFinder().find({ labels: ["A", "B"], cells: [[1, null], [null, 1]] }).sentence.startsWith("Hedge not measurable"), true);

done();
