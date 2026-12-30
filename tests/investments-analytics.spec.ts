/**
 * investments-v3 T-analytics — analytics builders and ViewInvestmentAnalytics (analytics.md).
 * Pure fakes, no database. Hand-worked expectations beside each assertion.
 */
import { Err, Ok, UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import {
  AllocationDriftBuilder,
  HoldingCorrelationMatrix,
  HoldingVolatilityEstimator,
  LongTermLotTimeline,
  RealReturnDeflator,
  ReturnMoverRanker,
  ReturnWaterfallBuilder,
  UNTARGETED_SLEEVE,
  type ClosingSeries,
} from "@/domain/investment-analytics";
import { InvestmentReturnError, InvestmentReturnStatement } from "@/domain/investment-returns";
import { ViewInvestmentAnalytics } from "@/app/investment-analytics.usecases";
import type { InvestmentReturnsView } from "@/app/investment-returns.usecases";
import type { InstrumentRepository } from "@/domain/instruments";
import { check, checkTrue, done, section } from "./harness";

const on = (iso: string) => CalendarDate.parse(iso);
const inr = (v: string) => Money.fromRupees(v, Currency.INR);
const stmt = (held: string, open: string, realised: string, income: string, costIn: string) => {
  const r = InvestmentReturnStatement.of({ heldMarketValue: inr(held), openCost: inr(open), realisedGain: inr(realised), income: inr(income), lifetimeCostIn: inr(costIn) });
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
};
const blocked = Err(new InvestmentReturnError("INCOMPLETE_VALUATION", "No price for X."));

section("waterfall sums exactly");
{
  // Equity: 1,200 − 1,000 + 300 + 50 = 550. Crypto: 400 − 500 = −100. Total 450.
  const wf = new ReturnWaterfallBuilder().build([
    { label: "Equity", statement: Ok(stmt("1200", "1000", "300", "50", "1500")) },
    { label: "Crypto", statement: Ok(stmt("400", "500", "0", "0", "500")) },
  ]);
  checkTrue("available", wf.ok);
  if (wf.ok) {
    check("two steps", wf.value.steps.length, 2);
    check("equity step", wf.value.steps[0]!.amount.toDecimalString(), "550.00");
    check("crypto starts where equity ended", wf.value.steps[1]!.from.toDecimalString(), "550.00");
    check("total = Σ steps", wf.value.total.toDecimalString(), "450.00");
  }
  const partial = new ReturnWaterfallBuilder().build([{ label: "Equity", statement: Ok(stmt("1", "1", "0", "0", "1")) }, { label: "Funds", statement: blocked }]);
  check("one unavailable row → never a partial total", partial.ok, false);
  if (!partial.ok) check("reason code kept", partial.code, "INCOMPLETE_VALUATION");
}

section("movers rank by total return, sold included, unavailable listed");
{
  const movers = new ReturnMoverRanker(2).rank([
    { instrumentId: "a", label: "A", isHeld: true, statement: Ok(stmt("200", "100", "0", "0", "100")) }, // +100
    { instrumentId: "b", label: "B", isHeld: false, statement: Ok(stmt("0", "0", "400", "0", "1000")) }, // +400 sold
    { instrumentId: "c", label: "C", isHeld: true, statement: Ok(stmt("50", "100", "0", "0", "100")) }, // −50
    { instrumentId: "d", label: "D", isHeld: true, statement: Ok(stmt("110", "100", "0", "0", "100")) }, // +10
    { instrumentId: "e", label: "E", isHeld: true, statement: blocked },
  ]);
  check("top contributor is the sold holding", movers.contributors[0]!.label, "B");
  check("limited per side", movers.contributors.length, 2);
  check("drag", movers.drags[0]!.label, "C");
  check("largest magnitude = 1", movers.contributors[0]!.magnitude, 1);
  check("C magnitude 50/400", movers.drags[0]!.magnitude, 0.125);
  check("unavailable listed", movers.unavailable.join(","), "E");
}

section("long-term timeline: more than N months, within horizon");
{
  const resolver = { monthsFor: (id: string) => (id === "eq" ? 12 : id === "debt" ? null : 24) };
  const lots = new LongTermLotTimeline(resolver, 120).build([
    { lotId: "1", instrumentId: "eq", label: "EQ", acquiredOn: on("2026-02-10"), openCost: inr("100") }, // LT 2027-02-11 → 43 days
    { lotId: "2", instrumentId: "eq", label: "EQ", acquiredOn: on("2025-01-01"), openCost: inr("100") }, // already LT
    { lotId: "3", instrumentId: "debt", label: "DEBT", acquiredOn: on("2026-01-01"), openCost: inr("100") }, // never LT
    { lotId: "4", instrumentId: "gold", label: "AU", acquiredOn: on("2025-03-01"), openCost: inr("100") }, // LT 2027-03-02 → 62 days
    { lotId: "5", instrumentId: "eq", label: "EQ", acquiredOn: on("2026-06-01"), openCost: inr("100") }, // 2027-06-02 > 120 days
  ], on("2026-12-30"));
  check("two lots in horizon", lots.length, 2);
  check("first LT date is the day after the anniversary", lots[0]!.longTermOn.toISO(), "2027-02-11");
  check("days away", lots[0]!.daysAway, 43);
  check("24-month asset", lots[1]!.longTermOn.toISO(), "2027-03-02");
}

section("allocation drift: instrument sleeve first, then group, else untargeted");
{
  const drift = new AllocationDriftBuilder().build(
    [
      { instrumentId: "nifty", assetGroup: "FUNDS", value: inr("600") },
      { instrumentId: "hdfc", assetGroup: "EQUITY", value: inr("300") },
      { instrumentId: "btc", assetGroup: "CRYPTO", value: inr("100") },
    ],
    [{ id: "nifty", share: Percentage.of("50") }, { id: "EQUITY", share: Percentage.of("50") }],
    (id) => id,
  );
  checkTrue("available", drift.ok);
  if (drift.ok) {
    // nifty 60% vs 50 → +10; EQUITY 30% vs 50 → −20; untargeted 10%.
    check("nifty drift", drift.value.rows[0]!.driftPts, 10);
    check("equity drift", drift.value.rows[1]!.driftPts, -20);
    check("untargeted row", drift.value.rows[2]!.id, UNTARGETED_SLEEVE);
    check("max |drift|", drift.value.maxAbsDriftPts, 20);
  }
  const none = new AllocationDriftBuilder().build([], [], (id) => id);
  check("no target → unavailable", none.ok ? "" : none.code, "TARGET_ALLOCATION_NOT_STORED");
}

section("volatility and correlation need ≥ 30 aligned returns");
{
  const series = (id: string, n: number, f: (i: number) => number): ClosingSeries => ({
    instrumentId: id,
    label: id,
    closes: Array.from({ length: n }, (_, i) => ({ on: on("2026-01-01").plusDays(i).toISO(), close: f(i) })),
  });
  const zig = (i: number) => (i % 2 === 0 ? 100 : 101);
  check("too few bars", new HoldingVolatilityEstimator().estimate(series("x", 10, zig)).ok, false);
  const vol = new HoldingVolatilityEstimator().estimate(series("x", 60, zig));
  checkTrue("volatility positive", vol.ok && vol.value > 0);
  const m = new HoldingCorrelationMatrix().build([series("a", 60, zig), series("b", 60, zig), series("c", 60, (i) => (i % 2 === 0 ? 101 : 100))]);
  check("diagonal 1", m.cells[0]![0], 1);
  check("identical series correlate 1", Math.round(m.cells[0]![1]! * 1000) / 1000, 1);
  check("mirrored series correlate −1", Math.round(m.cells[0]![2]! * 1000) / 1000, -1);
  const short = new HoldingCorrelationMatrix().build([series("a", 10, zig), series("b", 10, zig)]);
  check("short overlap → null", short.cells[0]![1], null);
}

section("real return: Fisher over stored CPI");
{
  // CPI 100 → 110 over 24 months: inflation √1.1 − 1 = 4.881%. Nominal 15% → 1.15/1.04881 − 1 = 9.648%.
  const cpi = [
    { month: "2024-12", base: "2012" as const, indexScaled: 1_000_000n, source: "test" },
    { month: "2026-12", base: "2012" as const, indexScaled: 1_100_000n, source: "test" },
  ];
  const real = new RealReturnDeflator().deflate(0.15, cpi, on("2024-12-05"), on("2026-12-30"));
  checkTrue("available", real.ok);
  if (real.ok) check("real rate", real.value.real.toFixed(5), "0.09648");
  check("no CPI → unavailable", new RealReturnDeflator().deflate(0.15, [], on("2024-01-01"), on("2026-12-30")).ok, false);
}

section("ViewInvestmentAnalytics: D1 worth, TWR unavailable, unlinked income noticed not added");
await (async () => {
  const userId = UserId.from("user-analytics");
  const asOf = on("2026-12-30");
  const eq = stmt("750", "500", "100", "20", "800"); // total 250 + 100 + 20 = 370
  const sold = stmt("0", "0", "60", "0", "300");
  const view = {
    asOf,
    statement: Ok(eq.plus(sold)),
    income: inr("20"),
    activeXirr: { ok: false, reason: "TOO_FEW_FLOWS", because: "x" },
    lifetimeXirr: { ok: false, reason: "TOO_FEW_FLOWS", because: "too few" },
    byPlatform: [],
    byAssetGroup: [{ key: "EQUITY", label: "Equity", instrumentIds: ["a", "b"], statement: Ok(eq.plus(sold)) }],
    byInstrument: [
      { instrumentId: "a", label: "A", platformId: null, assetGroup: "EQUITY", statement: Ok(eq), isHeld: true, activeXirr: { ok: false, reason: "TOO_FEW_FLOWS", because: "x" } },
      { instrumentId: "b", label: "B", platformId: null, assetGroup: "EQUITY", statement: Ok(sold), isHeld: false, activeXirr: { ok: false, reason: "TOO_FEW_FLOWS", because: "x" } },
    ],
    pastHoldings: [],
    dataQuality: { unlinkedIncome: [{ sourceTransactionId: "t", kind: "DIVIDEND", on: asOf, amount: inr("999"), description: "?" }], unconvertedIncome: [] },
  } as unknown as InvestmentReturnsView;
  const useCase = new ViewInvestmentAnalytics(
    { execute: async () => Ok(view) },
    { execute: async () => ({ generatedAt: "", range: { from: "", through: "" }, selection: "AVAILABLE", rows: [] }) },
    { execute: async () => Ok(null) },
    { execute: async () => Ok([]) },
    { costInByInstrument: async () => new Map() },
    { list: async () => [] } as unknown as InstrumentRepository,
  );
  const result = await useCase.execute({ userId, asOf });
  checkTrue("ok", result.ok);
  if (!result.ok) return;
  const v = result.value;
  check("held count excludes sold", v.heldCount, 1);
  check("exposure = held value only (D1)", v.exposure[0]!.value.toDecimalString(), "750.00");
  check("total returns include sold + income", v.kpis.totalReturn.ok ? v.kpis.totalReturn.value.toDecimalString() : "", "430.00");
  check("realised net", v.kpis.realisedNet.ok ? v.kpis.realisedNet.value.toDecimalString() : "", "160.00");
  check("unlinked income noticed", v.unlinkedIncome.count, 1);
  check("unlinked never added to waterfall", v.waterfall.ok ? v.waterfall.value.total.toDecimalString() : "", "430.00");
  check("TWR reason code", v.kpis.twr.code, "TWR_BOUNDARY_VALUATIONS_UNAVAILABLE");
  check("heatmap unavailable", v.monthlyReturns.code, "TWR_BOUNDARY_VALUATIONS_UNAVAILABLE");
  check("look-through blocked", v.lookThrough.code, "FUND_HOLDINGS_SOURCE_UNAVAILABLE");
  check("lifetime XIRR reason carried", v.kpis.lifetimeXirr.ok ? "" : v.kpis.lifetimeXirr.code, "TOO_FEW_FLOWS");
  check("drift unavailable without target", v.drift.ok ? "" : v.drift.code, "TARGET_ALLOCATION_NOT_STORED");
  check("correlation unavailable without bars", v.correlation.ok, false);
  // Single holding: diversification 15/150 counted (valued 100%); everything else excluded → 15/150 × 900 = 90.
  check("score rescaled over counted dimensions", v.score.total, 90);
  check("six excluded", v.score.excluded.length, 6);
  check("150/900 weight → provisional, no grade", v.score.provisional && v.score.grade === null, true);
  // absolute = unrealised 250 ÷ cost of units held 500 = 0.5.
  check("absolute return on cost of units held", v.kpis.absoluteReturn.ok ? v.kpis.absoluteReturn.value : null, 0.5);
  check("breakdown market value = held only", v.kpis.breakdown.ok ? v.kpis.breakdown.value.marketValue.toDecimalString() : "", "750.00");
})();

done();
