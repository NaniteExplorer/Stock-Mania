/**
 * F39 and F27 UI wiring (robustness review, round 2).
 *
 *  - The compare chart draws only reporting-currency holdings and names the rest.
 *  - The holding page and portfolio totals take invested/return from `returnFigures()`
 *    rather than recomputing it, and "Invested amount" is relabelled to the F27 definition.
 */
import { readFileSync } from "node:fs";
import { splitByReportingCurrency } from "../app/(root)/investments/compare/currency-split";
import { check, checkDeep, checkTrue, done, section } from "./harness";

section("F39: compare splits by currency");
const holdings = [
  { symbol: "INFY", currency: { code: "INR" } },
  { symbol: "AAPL", currency: { code: "USD" } },
  { symbol: "NIFTYBEES", currency: { code: "INR" } },
];
const split = splitByReportingCurrency(holdings, "INR");
checkDeep("INR holdings are drawn", split.drawn.map((h) => h.symbol), ["INFY", "NIFTYBEES"]);
checkDeep("the USD holding is excluded", split.excluded.map((h) => h.symbol), ["AAPL"]);
check("nothing excluded when all share a currency", splitByReportingCurrency(holdings.slice(0, 1), "INR").excluded.length, 0);

const compareWorkspace = readFileSync("app/(root)/investments/compare/_model/investment-comparison-workspace.ts", "utf8");
const comparePage = readFileSync("app/(root)/investments/compare/page.tsx", "utf8");
checkTrue("the workspace loads bars only for drawn (reporting-currency) holdings", compareWorkspace.includes("drawn.map(async"));
checkTrue("and the page tells the owner what was left off", comparePage.includes("otherCurrency.length > 0"));

section("F27: UI uses returnFigures()");
const holdingPage = readFileSync("app/(root)/investments/[instrumentId]/page.tsx", "utf8");
const model = readFileSync("app/(root)/investments/portfolio-model.ts", "utf8");
checkTrue("holding page calls returnFigures", holdingPage.includes("returnFigures({"));
checkTrue("holding page has no inline unrealised ÷ invested", !/Percentage\.ratio\((unrealisedValue|metalUnrealised|holdingUnrealised)/.test(holdingPage));
checkTrue("portfolio totals call returnFigures", model.includes("returnFigures({"));
checkTrue("portfolio totals have no inline ratio", !model.includes("Percentage.ratio("));

// /investments/performance redirects to /investments/analysis (T-analytics); its labels live in the analytics view.
const performance = readFileSync("src/ui/investments/analytics/investment-analytics-view.tsx", "utf8");
const panel = readFileSync("app/(root)/investments/[instrumentId]/returns-panel.tsx", "utf8");
checkTrue("performance no longer says 'Invested amount'", !performance.includes("Invested amount"));
checkTrue("performance says 'Cost of units held'", performance.includes("Cost of units held"));
checkTrue("returns panel says 'Cost of units held'", panel.includes('label="Cost of units held"'));

done();
