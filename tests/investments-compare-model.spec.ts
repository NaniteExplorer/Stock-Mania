/**
 * T-compare model: winner rules, slot selection, Growth-of-₹100 rebaser, price
 * risk profiler, table builder and the workspace over fake ports.
 * LLD: _architecture/requirements/investments-v3/compare.md
 */
import { Ok, UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage, Quantity, Rate, UnitPrice } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { Days } from "@/core/units";
import type { Bar } from "@/domain/analysis";
import { InvestmentReturnStatement } from "@/domain/investment-returns";
import { RegimeRegistry } from "@/domain/tax";
import {
  HigherIsBetterWinnerRule,
  LowerIsBetterWinnerRule,
  NoWinnerRule,
} from "../app/(root)/investments/compare/_model/comparison-winner-rule";
import { CompareSlotSelection, ComparisonRange } from "../app/(root)/investments/compare/_model/compare-slot-selection";
import { GrowthOfHundredRebaser } from "../app/(root)/investments/compare/_model/growth-of-hundred-rebaser";
import { PriceHistoryRiskProfiler } from "../app/(root)/investments/compare/_model/price-history-risk-profiler";
import {
  InstrumentComparisonTableBuilder,
  type ComparisonSlotFacts,
} from "../app/(root)/investments/compare/_model/instrument-comparison-table-builder";
import { InvestmentComparisonWorkspace } from "../app/(root)/investments/compare/_model/investment-comparison-workspace";
import { OpenLotHoldingPeriodCalculator } from "../app/(root)/investments/compare/_model/open-lot-holding-period-calculator";
import { ComparisonVerdictSummariser } from "../app/(root)/investments/compare/_model/comparison-verdict-summariser";
import { ComparisonViewMode } from "../app/(root)/investments/compare/_model/compare-slot-selection";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const inr = (rupees: string) => Money.fromRupees(rupees);
const day = (iso: string) => CalendarDate.parse(iso);
const bar = (id: string, iso: string, close: string, currency: Currency = Currency.INR): Bar => ({
  instrumentId: id,
  asOf: day(iso),
  granularity: "DAY",
  open: UnitPrice.of(close, currency),
  high: UnitPrice.of(close, currency),
  low: UnitPrice.of(close, currency),
  close: UnitPrice.of(close, currency),
  volume: null,
  currency,
  providerId: "test",
  ingestedAt: new Date(0),
});
/** n consecutive daily bars from a start date following a price function. */
const series = (id: string, start: string, n: number, price: (i: number) => number): Bar[] =>
  Array.from({ length: n }, (_, i) => bar(id, day(start).plusDays(i).toISO(), price(i).toFixed(2)));
const statement = (held: string, open: string, realised: string, income: string, costIn: string) => {
  const result = InvestmentReturnStatement.of({
    heldMarketValue: inr(held), openCost: inr(open), realisedGain: inr(realised), income: inr(income), lifetimeCostIn: inr(costIn),
  });
  if (!result.ok) throw result.error;
  return result.value;
};

section("Winner rules");
const higher = new HigherIsBetterWinnerRule();
const lower = new LowerIsBetterWinnerRule();
check("higher picks the max", higher.pick([1n, 5n, 3n]), 1);
check("lower picks the min", lower.pick([4n, 5n, 3n]), 2);
check("unavailable never wins", higher.pick([null, 2n, 1n]), 1);
check("a tie for first has no winner", higher.pick([5n, 5n, 1n]), null);
check("a tie below first still has a winner", higher.pick([9n, 5n, 5n]), 0);
check("one available value is not a contest", higher.pick([null, 7n, null]), null);
check("no-winner rule never picks", new NoWinnerRule().pick(), null);
check("negative values rank correctly (drawdown)", higher.pick([-2130n, -940n, -1180n]), 1);

section("Slot selection");
const sel = new CompareSlotSelection({ ids: ["a,b", "b", "c", "d", "e"], range: "1y" });
checkDeep("dedupes", sel.ids, ["a", "b", "c", "d", "e"]);
checkDeep("caps at 4 after restricting", sel.restrictTo(new Set(["a", "b", "c", "d", "e"])), ["a", "b", "c", "d"]);
checkDeep("unknown ids dropped before the cap", new CompareSlotSelection({ ids: "x,y,a,b,c,d,e" }).restrictTo(new Set(["a", "b", "c", "d", "e"])), ["a", "b", "c", "d"]);
check("parses range", sel.range.key, "1y");
check("unknown range falls back to since held", new CompareSlotSelection({ range: "zz" }).range.key, "held");
checkDeep("restricts to known ids in chosen order", sel.restrictTo(new Set(["d", "a"])), ["a", "d"]);
check("href drops default range", sel.hrefWith(["a", "b"], "held"), "?ids=a%2Cb");
check("href keeps non-default range", sel.hrefWith(["a"]), "?ids=a&range=1y");
check("since held has no window start", ComparisonRange.parse("held").startFrom(day("2026-12-30")), null);
check("5y window starts five years back", ComparisonRange.parse("5y").startFrom(day("2026-12-30"))?.toISO(), "2021-12-30");

section("Growth of ₹100 rebaser");
const rebaser = new GrowthOfHundredRebaser();
const chart = rebaser.rebase(
  [
    { id: "A", label: "A", bars: [bar("A", "2026-01-01", "50"), bar("A", "2026-01-02", "100"), bar("A", "2026-01-03", "150")] },
    { id: "B", label: "B", bars: [bar("B", "2026-01-02", "20"), bar("B", "2026-01-03", "10")] },
    { id: "C", label: "C", bars: [] },
  ],
  null,
);
check("common start is the latest first bar", chart.baseDate, "2026-01-02");
check("A is 100.00 (10000) on the base date", chart.data[0].A, 10000);
check("A grows to 150.00", chart.latestIndex.get("A"), 15000n);
check("B halves to 50.00", chart.latestIndex.get("B"), 5000n);
checkTrue("index values are integers", chart.data.every((p) => [p.A, p.B].every((v) => v === undefined || Number.isInteger(v))));
checkTrue("series without bars is named as partial", chart.partial.some((line) => line.startsWith("C ")));
check("only drawn series are returned", chart.series.length, 2);
const windowed = rebaser.rebase([{ id: "A", label: "A", bars: [bar("A", "2026-01-01", "50"), bar("A", "2026-01-03", "150")] }], day("2026-01-02"));
check("window start drops earlier bars", windowed.baseDate, "2026-01-03");

section("Price risk profiler");
const noRf = new PriceHistoryRiskProfiler(null);
const withRf = new PriceHistoryRiskProfiler({ annual: Rate.annual("6") });
const wavy = series("W", "2025-01-01", 60, (i) => 100 + (i % 2 === 0 ? 0 : 3) + i * 0.1);
const profile = noRf.profile(wavy, null);
checkTrue("volatility available with 59 returns", profile.volatilityOneYear.available);
checkTrue("Sharpe unavailable without a risk-free rate", !profile.sharpe.available && profile.sharpe.reason.includes("risk-free"));
checkTrue("Sharpe available with a configured rate", withRf.profile(wavy, null).sharpe.available);
const falling = series("F", "2025-01-01", 30, (i) => (i < 10 ? 100 : 80));
const dd = noRf.profile(falling, null).maxDrawdown;
checkTrue("drawdown is negative (−20%)", dd.available && dd.display.startsWith("−20.0"));
const empty = noRf.profile([bar("X", "2026-01-01", "10")], null);
checkTrue("a single bar makes every risk row unavailable", !empty.volatilityOneYear.available && !empty.maxDrawdown.available && !empty.sharpe.available);
const thin = noRf.profile(series("T", "2025-01-01", 5, (i) => 100 + i), null);
checkTrue("too few returns → volatility unavailable with reason", !thin.volatilityOneYear.available && thin.volatilityOneYear.reason.includes("daily returns"));

section("Table builder");
const unavailableRisk = noRf.profileUnavailable("No prices.");
const slotFacts = (id: string, s: InvestmentReturnStatement | null, lifetime: ComparisonSlotFacts["lifetimeXirr"]): ComparisonSlotFacts => ({
  instrumentId: id,
  statement: s ? Ok(s) : null,
  statementGap: "Not in the returns model for this date.",
  activeXirr: null,
  lifetimeXirr: lifetime,
  portfolioTotalReturn: inr("1000"),
  risk: unavailableRisk,
  tax: { longTermDays: Days(365), slabTaxedAlways: false, lockInMonths: null },
  holdingPeriod: { available: false, reason: "No units held today." },
});
const sections = new InstrumentComparisonTableBuilder().build([
  slotFacts("A", statement("1200", "1000", "50", "10", "1500"), "held"),
  slotFacts("B", statement("900", "1000", "300", "0", "2000"), "held"),
  slotFacts("C", null, "gap"),
]);
const row = (label: string) => sections.flatMap((s) => s.rows).find((r) => r.label === label)!;
checkDeep("three sections in mockup order", sections.map((s) => s.title), ["Your money", "Risk", "Cost & tax"]);
check("total returns: A 260 vs B 200 → A wins", row("Total returns").winner, 0);
check("realised: B wins", row("Realised · net of all charges").winner, 1);
const labels = sections.flatMap((s) => s.rows).map((r) => r.label);
checkTrue("D1: realised labelled net of all charges", labels.includes("Realised · net of all charges") && !labels.includes("Realised"));
checkTrue("D1: lifetime XIRR labelled incl. income", labels.includes("XIRR · lifetime (incl. income)"));
checkTrue("D1: active XIRR labelled open lots only", labels.includes("XIRR · active (open lots only)") && /open lots only/i.test(row("XIRR · active (open lots only)").caption));
checkTrue("D1: every XIRR/realised row is qualified", labels.filter((l) => /xirr|realised/i.test(l) && !/unrealised/i.test(l)).every((l) => /net of all charges|incl\. income|open lots only/.test(l)));
check("invested has no winner", row("Invested · open").winner, null);
const missing = row("Total returns").cells[2];
checkTrue("missing statement → UNAVAILABLE with reason", !missing.available && missing.reason.includes("returns model"));
checkTrue("risk rows unavailable carry the reason", sections[1].rows.every((r) => r.cells.every((c) => !c.available)));
check("no winner when nothing is available", row("Volatility · 1Y").winner, null);
const share = row("Share of total returns").cells[0];
checkTrue("share of total returns = 260/1000 = 26.0%", share.available && share.display === "26.0%");
checkTrue("long-term threshold is 12 months", row("Long-term after").cells[0].available && (row("Long-term after").cells[0] as { display: string }).display === "12 months");
checkTrue("no row named worth (P16)", !sections.flatMap((s) => s.rows).some((r) => /worth/i.test(r.label)));
checkTrue("total return rate uses lifetime cost-in (260/1500)", (row("Total return rate").cells[0] as { display: string }).display === "+17.3%");

section("Holding period calculator");
const periods = new OpenLotHoldingPeriodCalculator();
{
  const lotOf = (iso: string, qty: string) => ({ acquiredOn: day(iso), remaining: Quantity.fromString(qty) });
  const p = periods.of([lotOf("2025-12-30", "3"), lotOf("2024-12-30", "1")], day("2026-12-30"));
  checkTrue("weighted days = (3×365 + 1×730)/4 = 456", p.available && p.weightedDays === 456n);
  checkTrue("first buy is the earliest open lot", p.available && p.firstBuy.toISO() === "2024-12-30");
  checkTrue("exhausted lots ignored → unavailable", !periods.of([lotOf("2024-01-01", "0")], day("2026-12-30")).available);
  check("label years and months", periods.label(1004n), "2y 9m");
  check("label under a month in days", periods.label(12n), "12d");
  check("label months only", periods.label(100n), "3m");
}

section("Verdict summariser");
{
  const summariser = new ComparisonVerdictSummariser();
  const mk = (title: string, winners: (number | null)[]) => ({ title, rows: winners.map((winner, i) => ({ label: `${title}${i}`, caption: "", cells: [], winner })) });
  const v = summariser.summarise([mk("Your money", [0, 0, 1, null]), mk("Risk", [1, 1])], 3);
  check("contested rows counted", v.contestedRows, 5);
  checkDeep("slot 1 leads with 3", v.leaders, [1]);
  checkDeep("slot 1 strongest in Risk", v.slots[1].strongest, ["Risk"]);
  check("slot 2 wins nothing", v.slots[2].rowsWon, 0);
  const tie = summariser.summarise([mk("Your money", [0, 1]), mk("Risk", [0, 1])], 2);
  checkDeep("equal wins are a tie", tie.leaders, [0, 1]);
  checkDeep("equal section wins name both sections", tie.slots[0].strongest, ["Your money", "Risk"]);
  checkDeep("nothing contested → no leaders", summariser.summarise([mk("Risk", [null])], 2).leaders, []);
  check("market view shows only Risk", ComparisonViewMode.parse("market").shows("Your money"), false);
  check("returns view shows everything", ComparisonViewMode.parse("bogus").shows("Cost & tax"), true);
  check("href keeps market view", new CompareSlotSelection({ view: "market" }).hrefWith(["a"]), "?ids=a&view=market");
}

section("Workspace over fake ports");
const userId = UserId.from("u1");
const instrument = (id: string, currency: Currency) => ({
  id: { value: id }, symbol: id, name: `${id} name`, currency,
  taxProfile: () => ({ category: "EQUITY_LISTED", slabTaxedAlways: false, exemptOnMaturity: false, lockInMonths: null, securitiesTransactionTax: true, lossesSetOffAllowed: true }),
});
const failXirr = { ok: false as const, reason: "TOO_FEW_FLOWS" as const, because: "Too few flows." };
const position = (id: string, s: InvestmentReturnStatement) => ({
  instrumentId: id, label: id, platformId: "p1", assetGroup: "EQUITY" as const, statement: Ok(s), isHeld: true, activeXirr: failXirr,
});
const pastStatement = statement("0", "0", "80", "5", "400");
const fakeView = {
  asOf: day("2026-12-30"),
  statement: Ok(statement("2100", "2000", "430", "15", "3900")),
  income: inr("15"),
  activeXirr: failXirr,
  lifetimeXirr: failXirr,
  byPlatform: [{ key: "p1", label: "Groww", instrumentIds: [], statement: Ok(InvestmentReturnStatement.zero()) }],
  byAssetGroup: [],
  byInstrument: [position("INFY", statement("1200", "1000", "50", "10", "1500")), position("AAPL", statement("900", "1000", "300", "0", "2000"))],
  pastHoldings: [{
    instrumentId: "GOLD", label: "GOLD", platformId: null, assetGroup: "DIGITAL_METALS" as const, realisedGain: inr("80"), income: inr("5"),
    totalReturn: inr("85"), lifetimeCostIn: inr("400"), firstBuyOn: day("2024-01-01"), lastSellOn: day("2025-01-01"),
    lifetimeXirr: { ok: true as const, rate: Rate.annual("11.5"), residual: inr("0"), iterations: 3, flows: [] },
    worthContribution: inr("0"), statement: pastStatement,
  }],
  dataQuality: { unlinkedIncome: [], unconvertedIncome: [] },
};
const lot = (iso: string, qty: string) => ({ acquiredOn: day(iso), remaining: Quantity.fromString(qty) });
const asked: string[] = [];
const workspace = new InvestmentComparisonWorkspace(
  { execute: async () => Ok(fakeView) } as never,
  { list: async () => [instrument("INFY", Currency.INR), instrument("AAPL", Currency.USD), instrument("GOLD", Currency.INR)] } as never,
  { findRange: async (id: string) => { asked.push(id); return id === "INFY" ? series("INFY", "2025-01-01", 40, (i) => 100 + i) : series("GOLD", "2025-01-10", 40, (i) => 50 + i); } },
  new RegimeRegistry() as never,
  new GrowthOfHundredRebaser(),
  noRf,
  new InstrumentComparisonTableBuilder(),
  { openLots: async (_u: unknown, id: { value: string }) => (id.value === "INFY" ? [lot("2024-12-30", "10"), lot("2026-06-30", "30")] : []) },
  new OpenLotHoldingPeriodCalculator(),
);
(async () => {
  const result = await workspace.compare(userId, day("2026-12-30"), new CompareSlotSelection({ ids: "INFY,AAPL,GOLD,NOPE" }));
  checkTrue("workspace succeeds", result.ok);
  if (!result.ok) done();
  const view = result.value;
  checkDeep("unknown id dropped, order kept", view.slots.map((s) => s.instrumentId), ["INFY", "AAPL", "GOLD"]);
  checkDeep("USD holding excluded from chart (F39)", view.otherCurrency.map((s) => s.symbol), ["AAPL"]);
  checkTrue("bars never read for the USD holding", !asked.includes("AAPL"));
  check("chart rebases on the later first bar", view.chart.baseDate, "2025-01-10");
  const rows = view.sections.flatMap((s) => s.rows);
  const life = rows.find((r) => r.label === "XIRR · lifetime (incl. income)")!;
  checkTrue("sold holding shows its lifetime XIRR", life.cells[2].available && (life.cells[2] as { display: string }).display === "+11.5%");
  checkTrue("held holding lifetime XIRR is UNAVAILABLE with reason", !life.cells[0].available);
  const vol = rows.find((r) => r.label === "Volatility · 1Y")!;
  checkTrue("USD risk unavailable naming the currency", !vol.cells[1].available && vol.cells[1].reason.includes("USD"));
  checkTrue("descriptor includes platform", view.slots[0].descriptor.includes("Groww"));
  checkTrue("sold holding marked as sold", view.slots[2].descriptor.includes("Sold"));
  const held = rows.find((r) => r.label === "Holding period")!;
  checkTrue("holding period from open lots", held.cells[0].available && (held.cells[0] as { display: string }).display.endsWith("since 2024-12-30"));
  checkTrue("no open lots → UNAVAILABLE with reason", !held.cells[2].available && held.cells[2].reason.includes("No units held"));
  check("holding period has no winner", held.winner, null);
  check("INFY is not a fund (logo lookup)", view.slots[0].isFund, false);
  checkTrue("percentages stay value objects (sanity)", Percentage.of("1").scaled > 0n);

  const failing = new InvestmentComparisonWorkspace(
    { execute: async () => ({ ok: false, error: { code: "X", userMessage: "down", message: "down" } }) } as never,
    { list: async () => [] } as never,
    { findRange: async () => [] },
    new RegimeRegistry() as never,
    new GrowthOfHundredRebaser(),
    noRf,
    new InstrumentComparisonTableBuilder(),
    { openLots: async () => [] },
    new OpenLotHoldingPeriodCalculator(),
  );
  const failed = await failing.compare(userId, day("2026-12-30"), new CompareSlotSelection({}));
  checkTrue("returns-model failure surfaces as a failed result", !failed.ok);
  done();
})();
