/**
 * investments-v3 T-overview — Overview presenter and loader.
 *
 * Built on real phase 1 domain classes (statement, aggregator, past-holdings summariser)
 * with hand-worked figures:
 *   HDFC (Groww, equity):  held 52,269 · open 46,875 · realised 6,158 · income 1,635 · cost-in 78,475
 *                          → unrealised 5,394 · total 13,187
 *   PPFAS (Groww, funds):  held 12,000 · open 10,000 · realised 0 · income 0 · cost-in 10,000 → total 2,000
 *   TCS (Zerodha, equity): held 9,000 · open 10,000 · realised 500 · income 200 · cost-in 12,000 → total −300
 *   INFY (Zerodha, sold):  held 0 · realised 1,000 · income 100 · cost-in 5,000 → total 1,100, worth 0
 *   Portfolio: held 73,269 · open 66,875 · unrealised 6,394 · realised 7,658 · income 1,935 → total 15,987
 */
import { Err, Ok, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Rate } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import type { AssetGroup } from "@/domain/asset-groups";
import {
  AssetGroupAttributionKey,
  InvestmentReturnError,
  InvestmentReturnStatement,
  PastHoldingSummariser,
  PlatformAttributionKey,
  ReturnAttributionAggregator,
  type XirrCalculator,
} from "@/domain/investment-returns";
import type { Xirr } from "@/domain/portfolio";
import type { InstrumentReturn, InvestmentReturnsView } from "@/app/investment-returns.usecases";
import { InvestmentOverviewFigureFormatter } from "@/ui/investments/overview/investment-overview-figure-formatter";
import { InvestmentOverviewPresenter } from "@/ui/investments/overview/investment-overview-presenter";
import { InvestmentOverviewLoader } from "@/ui/investments/overview/investment-overview-loader";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const r = (v: string) => Money.fromRupees(v);
const asOf = CalendarDate.parse("2026-12-30");
const ok = (percent: string): Xirr => ({ ok: true, rate: Rate.annual(percent), residual: Money.zero(), iterations: 1 as never, flows: [] });
const no = (because: string): Xirr => ({ ok: false, reason: "TOO_FEW_FLOWS", because });

function stmt(held: string, open: string, realised: string, income: string, costIn: string) {
  const s = InvestmentReturnStatement.of({ heldMarketValue: r(held), openCost: r(open), realisedGain: r(realised), income: r(income), lifetimeCostIn: r(costIn) });
  if (!s.ok) throw new Error(s.error.message);
  return s;
}
function position(id: string, platformId: string | null, assetGroup: AssetGroup, statement: InstrumentReturn["statement"], isHeld = true): InstrumentReturn {
  return { instrumentId: id, label: id, platformId, assetGroup, statement, isHeld, activeXirr: no("n/a") };
}

const fixedXirr: XirrCalculator = { rate: () => ok("9.5") };
const aggregator = new ReturnAttributionAggregator();
const names = new Map([["groww", "Groww"], ["zerodha", "Zerodha"]]);

function viewOf(positions: InstrumentReturn[], overrides: Partial<InvestmentReturnsView> = {}): InvestmentReturnsView {
  const closed = positions.filter((p) => !p.isHeld && p.statement.ok);
  return {
    asOf,
    statement: aggregator.total(positions),
    income: null,
    activeXirr: ok("16.1"),
    lifetimeXirr: ok("15.4"),
    byPlatform: aggregator.aggregate(positions, new PlatformAttributionKey(names)),
    byAssetGroup: aggregator.aggregate(positions, new AssetGroupAttributionKey()),
    byInstrument: positions,
    pastHoldings: new PastHoldingSummariser().summarise(closed.map((p) => {
      const s = p.statement.ok ? p.statement.value : InvestmentReturnStatement.zero();
      return {
        instrumentId: p.instrumentId, label: p.label, platformId: p.platformId, assetGroup: p.assetGroup,
        realisedGain: s.realisedGain, income: s.income, lifetimeCostIn: s.lifetimeCostIn,
        firstBuyOn: CalendarDate.parse("2023-04-10"), lastSellOn: CalendarDate.parse("2025-08-02"), flows: [],
      };
    }), fixedXirr),
    dataQuality: { unlinkedIncome: [], unconvertedIncome: [] },
    ...overrides,
  };
}

const positions = [
  position("HDFC", "groww", "EQUITY", stmt("52269", "46875", "6158", "1635", "78475")),
  position("PPFAS", "groww", "FUNDS", stmt("12000", "10000", "0", "0", "10000")),
  position("TCS", "zerodha", "EQUITY", stmt("9000", "10000", "500", "200", "12000")),
  position("INFY", "zerodha", "EQUITY", stmt("0", "0", "1000", "100", "5000"), false),
];
const presenter = new InvestmentOverviewPresenter(new InvestmentOverviewFigureFormatter());
const model = presenter.present(viewOf(positions));

section("hero: worth is open units only (P16)");
check("hero whole", model.hero.whole, "₹73,269");
check("hero paise", model.hero.fraction, ".00");
check("scope counts held domains and platforms", model.scope, "Portfolio · 2 domains · 2 platforms");
const strip = Object.fromEntries(model.strip.map((item) => [item.key, item]));
check("invested = open cost", strip.invested.figure.text, "₹66,875");
check("unrealised", strip.unrealised.figure.text, "+₹6,394");
check("realised labelled as the mockup", strip.realised.label, "+ Realised · life");
checkTrue("realised note says net of charges", strip.realised.note.startsWith("Net of charges"));
check("realised", strip.realised.figure.text, "+₹7,658");
check("income", strip.income.figure.text, "+₹1,935");
check("total returns = unrealised + realised + income", strip.total.figure.text, "+₹15,987");
check("total is accent", strip.total.figure.tone, "accent");
checkTrue("both XIRRs labelled distinctly", strip.total.note === "XIRR 16.1% active · 15.4% lifetime");

section("who earned you what reconciles with the hero (AC4)");
const rows = model.platformReturns.rows;
checkDeep("platforms sorted by total", rows.map((row) => row.name), ["Groww", "Zerodha"]);
check("groww total", rows[0].total.text, "+₹15.18K");
check("zerodha total (TCS −300 + INFY 1,100)", rows[1].total.text, "+₹800.00");
check("groww domains", rows[0].domains, "Equity · Mutual funds");
check("totals row = portfolio statement", model.platformReturns.totals.total.text, "+₹15.98K");
check("totals current = hero", model.platformReturns.totals.current.text, "₹73.26K");
check("totals XIRR = lifetime", model.platformReturns.totals.xirr.text, "15.4%");
checkTrue("per-platform XIRR is unavailable with a reason, not 0", rows[0].xirr.unavailable !== null);
const sum = [r("15187"), r("800")].reduce((a, b) => a.plus(b));
check("row totals sum exactly to the total (minor units)", sum.minor, r("15987").minor);

section("domains link Domain › Platform");
checkDeep("held domains in display order", model.domains.map((d) => d.label), ["Equity", "Mutual funds"]);
const equity = model.domains[0];
check("equity value excludes the sold INFY", equity.value.text, "₹61,269");
check("equity holdings counts held only", equity.holdings, 2);
checkDeep("equity platform links carry the group", equity.platforms.map((p) => p.href), ["/investments/platform/groww?group=EQUITY", "/investments/platform/zerodha?group=EQUITY"]);
check("equity weight", equity.weight.text, "83.6%");
check("composition weights", model.composition.map((c) => c.weight.text).join(","), "83.6%,16.4%");

section("past holdings add 0 to worth (AC5)");
check("one past holding", model.pastHoldings.length, 1);
check("past total", model.pastHoldings[0].totalReturn.text, "+₹1.10K");
check("past platform name", model.pastHoldings[0].platformName, "Zerodha");
check("past period", model.pastHoldings[0].detail, "Apr 23 → exited Aug 25");
check("past worth contribution", model.pastHoldingsWorth.text, "₹0");

section("without sources the panels stay, each with a reason (D4)");
checkDeep("quick rail keys", model.insights.quick.map((q) => q.key), ["score", "mirror", "realXirr"]);
checkTrue("score, mirror and real XIRR unavailable", model.insights.quick.every((p) => p.figure.unavailable !== null && p.figure.text === "Unavailable"));
check("mirror panel has a reason", model.insights.mirror.ok, false);
check("score panel has a reason", model.insights.scoreBreakdown.ok, false);
checkDeep("four signal tiles", model.insights.signals.map((g) => g.key), ["longTerm", "concentration", "drift", "stale"]);

check("today unavailable", model.today.figure.text, "Unavailable");
checkTrue("today has a reason", (model.today.figure.unavailable ?? "").includes("previous-close"));

section("compact money carries the full en-IN value");
check("groww total exact", rows[0].total.exact, "+₹15,187.00");
check("totals current exact", model.platformReturns.totals.current.exact, "₹73,269.00");
check("past total exact", model.pastHoldings[0].totalReturn.exact, "+₹1,100.00");
check("whole-rupee figure has no exact twin", strip.invested.figure.exact, null);

section("unpriced position: totals unavailable, never partial");
const unpriced = [...positions, position("GOLD", null, "DIGITAL_METALS", Err(new InvestmentReturnError("INCOMPLETE_VALUATION", "GOLD has no price.")))];
const blocked = presenter.present(viewOf(unpriced));
check("hero unavailable", blocked.hero.whole, null);
checkTrue("hero carries the reason", (blocked.hero.figure.unavailable ?? "").includes("GOLD"));
checkTrue("strip total unavailable", blocked.strip.every((item) => item.figure.unavailable !== null));
checkTrue("totals row unavailable", blocked.platformReturns.totals.total.unavailable !== null);
check("composition hidden when the total is unknown", blocked.composition.length, 0);
check("unassigned platform row keyed for the platform route", blocked.platformReturns.rows.find((row) => row.name === "No platform")?.href, "/investments/platform/unassigned");
checkTrue("groww row still has figures", blocked.platformReturns.rows.find((row) => row.name === "Groww")?.total.unavailable === null);

section("XIRR failure shows its reason; unlinked income is a notice");
const failing = presenter.present(viewOf(positions, {
  lifetimeXirr: no("Flows do not change sign."),
  dataQuality: { unlinkedIncome: [{ sourceTransactionId: "t1", kind: "DIVIDEND", on: asOf, amount: r("50"), description: "x" }], unconvertedIncome: [] },
}));
check("lifetime xirr reason", failing.platformReturns.totals.xirr.unavailable, "Flows do not change sign.");
checkTrue("unlinked notice", failing.dataQuality[0].includes("1 dividend or interest receipt is not linked"));
check("unlinked not added to income", Object.fromEntries(failing.strip.map((i) => [i.key, i])).income.figure.text, "+₹1,935");

section("loader states");
const user = UserId.from("u1");
async function run() {
  const err = await new InvestmentOverviewLoader({ execute: async () => Err(new InvestmentReturnError("INCOMPLETE_VALUATION", "boom")) }, presenter).load(user, asOf);
  check("error state", err.kind === "ERROR" ? err.message : err.kind, "boom");
  const empty = await new InvestmentOverviewLoader({ execute: async () => Ok(viewOf([])) }, presenter).load(user, asOf);
  check("empty state", empty.kind, "EMPTY");
  const ready = await new InvestmentOverviewLoader({ execute: async () => Ok(viewOf(positions)) }, presenter).load(user, asOf);
  check("ready state", ready.kind, "READY");
  done();
}
void run();
