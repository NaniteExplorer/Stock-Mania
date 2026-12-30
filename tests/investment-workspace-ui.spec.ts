import { readFileSync } from "node:fs";
import { Currency } from "@/core/money";
import type { InvestmentWorkspacePosition } from "@/app/investing.usecases";
import HoldingsTable, { filterHoldings } from "../app/(root)/investments/holdings/holdings-table";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const rootPage = readFileSync("app/(root)/investments/page.tsx", "utf8");
// 2026-12-30 (investments-v3 T-overview): the root page composes a presenter + view; read all three.
const overviewSource = [
  rootPage,
  readFileSync("src/ui/investments/overview/investment-overview-view.tsx", "utf8"),
  readFileSync("src/ui/investments/overview/investment-overview-presenter.ts", "utf8"),
  readFileSync("src/infra/wiring/investments-overview.ts", "utf8"),
].join("\n");
const nav = readFileSync("app/(root)/investments/investment-nav.tsx", "utf8");
const holdingsPage = readFileSync("app/(root)/investments/holdings/page.tsx", "utf8");
const performancePage = readFileSync("app/(root)/investments/performance/page.tsx", "utf8");
// 2026-12-30 T-analytics: performance redirects to /investments/analysis; its figures live in the analytics view.
const analyticsView = readFileSync("src/ui/investments/analytics/investment-analytics-view.tsx", "utf8");
const analyticsUseCase = readFileSync("src/app/investment-analytics.usecases.ts", "utf8");
const analysisPage = readFileSync("app/(root)/investments/analysis/page.tsx", "utf8");
const activityPage = readFileSync("app/(root)/investments/activity/page.tsx", "utf8");

const amount = (value: string) => ({
  amount: value,
  currency: Currency.reporting.code,
});

const positions: readonly InvestmentWorkspacePosition[] = [
  {
    instrumentId: "ins_infy",
    symbol: "INFY",
    name: "Infosys Ltd",
    platformName: "Zerodha",
    kind: "LISTED_EQUITY",
    assetFamily: "EQUITY",
    quantity: "10",
    nativeCurrency: "INR",
    costBasis: amount("12000.00"),
    marketValue: amount("15000.00"),
    realisedGain: amount("125.00"),
    pricedOn: "2026-09-06",
    marketValueStatus: "AVAILABLE",
    isStale: false,
    unavailableReason: null,
  },
  {
    instrumentId: "ins_tcs",
    symbol: "TCS",
    name: "Tata Consultancy Services",
    platformName: null,
    kind: "LISTED_EQUITY",
    assetFamily: "EQUITY",
    quantity: "4",
    nativeCurrency: "INR",
    costBasis: amount("16000.00"),
    marketValue: amount("17000.00"),
    realisedGain: amount("0.00"),
    pricedOn: "2026-08-20",
    marketValueStatus: "AVAILABLE",
    isStale: true,
    unavailableReason: null,
  },
  {
    instrumentId: "ins_gold",
    symbol: "GOLD999",
    name: "Vaulted gold",
    platformName: "SafeGold",
    kind: "DIGITAL_GOLD",
    assetFamily: "DIGITAL_METALS",
    quantity: "2.5",
    nativeCurrency: "INR",
    costBasis: amount("18000.00"),
    marketValue: null,
    realisedGain: null,
    pricedOn: null,
    marketValueStatus: "NATIVE_PRICE_UNAVAILABLE",
    isStale: false,
    unavailableReason: "No quote in price book",
  },
  {
    instrumentId: "ins_us",
    symbol: "VOO",
    name: "Vanguard S&P 500 ETF",
    platformName: null,
    kind: "ETF",
    assetFamily: "EQUITY",
    quantity: "3",
    nativeCurrency: "USD",
    costBasis: null,
    marketValue: null,
    realisedGain: null,
    pricedOn: "2026-09-05",
    marketValueStatus: "REPORTING_CURRENCY_CONVERSION_UNAVAILABLE",
    isStale: false,
    unavailableReason: "A USD market value is available, but conversion to INR is unavailable.",
  },
];

section("overview source stays narrow and truthful");

// Superseded 2026-12-30 by investments-v3 T-overview (overview.md, "Contract change").
check("root reads the returns view through the wiring factory", rootPage.includes("InvestmentsOverviewFactory") && overviewSource.includes("investing.investmentReturns"), true);
check("presenter groups returns by domain (asset group)", overviewSource.includes("view.byAssetGroup"), true);
check("presenter groups returns by platform", overviewSource.includes("view.byPlatform"), true);
check("domain cards link into the platform with the group", overviewSource.includes("?group=${row.key}"), true);
check("worth is not on the investments page", /net worth|total worth/i.test(overviewSource.replace(/\/\*[\s\S]*?\*\//g, "")), false);
for (const forbidden of ["AddInstrumentForm", "OpenLeaseForm", "LeaseRowActions", "InstrumentAdmin", "RecordBuy", "RecordSell"]) {
  check(`${forbidden} is absent from overview`, overviewSource.includes(forbidden), false);
}
for (const href of ["/investments/holdings", "/investments/activity", "/investments/new", "/investments/analysis", "/investments/compare"]) {
  check(`overview routes to ${href}`, overviewSource.includes(`"${href}"`), true);
}

section("workspace navigation is URL-addressable");

for (const href of ["/investments", "/investments/analysis", "/investments/compare", "/investments/history", "/investments/global", "/investments/holdings", "/investments/activity", "/investments/new"]) {
  check(`nav includes ${href}`, nav.includes(href), true);
}
check("Performance tab replaced by Analytics", nav.includes('"/investments/performance"'), false);
check("nav marks the active route", nav.includes("aria-current"), true);

section("holdings filter and render states");

checkDeep(
  "search narrows by symbol",
  filterHoldings(positions, { query: "inf", status: "", kind: "" }).map((row) => row.symbol),
  ["INFY"],
);
checkDeep(
  "search narrows by platform",
  filterHoldings(positions, { query: "safegold", status: "", kind: "" }).map((row) => row.symbol),
  ["GOLD999"],
);
checkDeep(
  "kind filter keeps gold separate",
  filterHoldings(positions, { query: "", status: "", kind: "DIGITAL_GOLD" }).map((row) => row.symbol),
  ["GOLD999"],
);
checkDeep(
  "stale filter is explicit",
  filterHoldings(positions, { query: "", status: "stale", kind: "" }).map((row) => row.symbol),
  ["TCS"],
);
checkDeep(
  "unpriced filter is explicit",
  filterHoldings(positions, { query: "", status: "unpriced", kind: "" }).map((row) => row.symbol),
  ["GOLD999"],
);
checkDeep(
  "FX-unavailable filter is distinct from native unpriced",
  filterHoldings(positions, { query: "", status: "fx-unavailable", kind: "" }).map((row) => row.symbol),
  ["VOO"],
);

const holdingsTree = HoldingsTable({ positions, query: "", status: "", kind: "" });
const holdingsText = renderedText(holdingsTree).replace(/\s+/g, " ");
check("holdings table links durable holding record", holdingsText.includes("/investments/ins_infy"), true);
check("holdings table renders stale state", holdingsText.includes("Stale"), true);
check("holdings table renders native unpriced state", holdingsText.includes("Native price unavailable"), true);
check("holdings table renders FX conversion state", holdingsText.includes("FX conversion unavailable"), true);
check("holdings table uses concrete instrument classification", holdingsText.includes("Equity"), true);
check("holdings table renders the platform", holdingsText.includes("SafeGold"), true);
check("holdings table renders an em dash for an unassigned platform", holdingsText.includes("—"), true);
check("FX state retains native currency context", holdingsText.includes("Native USD price observed"), true);
check("FX state retains observation date", holdingsText.includes("2026-09-05"), true);
check("holdings page withholds incomplete totals", holdingsPage.includes("Complete totals are unavailable"), true);
check("holdings route parser accepts FX-unavailable status", holdingsPage.includes('value === "fx-unavailable"'), true);

section("performance does not invent unavailable analytics");

check("performance page redirects to /investments/analysis", performancePage.includes('redirect("/investments/analysis'), true);
check("analysis page renders the analytics view", analysisPage.includes("InvestmentAnalyticsScreen"), true);
const ANALYTICS_LABELS: Record<string, string> = {
  investedAmount: 'label="Cost of units held"',
  marketValue: "<dt>Market value of units held</dt>",
  unrealisedPnl: "<dt>Unrealised gain</dt>",
  realisedPnl: 'label="Realised · net of charges"',
  income: "<dt>Linked income</dt>",
  totalInvestmentGain: 'label="Total returns"',
  absoluteReturn: "% on cost of units held",
  totalReturnRate: "of lifetime cost-in",
  xirr: 'label="Lifetime XIRR · incl. income"',
  twr: 'label="TWR · 3Y"',
};
for (const [metric, label] of Object.entries(ANALYTICS_LABELS)) {
  check(`analytics view renders ${metric}`, analyticsView.includes(label), true);
}
check("taxable realised is named as distinct from net realised", analyticsView.includes("Not the taxable realised figure"), true);
check("TWR is UNAVAILABLE with its reason code", analyticsUseCase.includes("twr: TWR_UNAVAILABLE") && analyticsUseCase.includes('"TWR_BOUNDARY_VALUATIONS_UNAVAILABLE"'), true);
check("unavailable reason remains visible", analyticsView.includes("figure.reason") && analyticsView.includes("figure.code"), true);
check("unavailable KPI renders a dash and its reason code, never zero", analyticsView.includes('aria-label={`${label} unavailable`}>—</b>') && analyticsView.includes('{figure.code || "UNAVAILABLE"}</span>'), true);
check("absolute return comes from the statement", analyticsUseCase.includes("statement.value.absoluteReturn"), true);

section("activity stays compact and links durable records");

check("activity links realised history", activityPage.includes("/investments/history"), true);
check("activity links holding detail records", activityPage.includes("/investments/${position.instrumentId}"), true);
checkTrue("activity avoids order or trading lab language", !/Trading Lab|order placement|live execution/i.test(activityPage));

done();

function renderedText(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(renderedText).join(" ");
  if (typeof node === "object" && "props" in node) {
    const element = node as {
      type?: unknown;
      props: { children?: unknown; href?: unknown };
    };
    if (typeof element.type === "function" && element.type.name === "PriceState") {
      return renderedText(element.type(element.props));
    }
    const props = element.props;
    return [typeof props.href === "string" ? props.href : "", renderedText(props.children)]
      .filter(Boolean)
      .join(" ");
  }
  return "";
}
