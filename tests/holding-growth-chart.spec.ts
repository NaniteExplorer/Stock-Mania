import { readFileSync } from "node:fs";
import { check, checkTrue, done, section } from "./harness";
import {
  EQUITY_ASSUMPTION,
  buildGrowthSeries,
  chartPaths,
  isThinCoverage,
  latestValue,
  projectFrom,
  windowByRange,
} from "../app/(root)/investments/[instrumentId]/holding-growth-model";

section("invested line steps up with each buy and falls by average cost on a sell");
const series = buildGrowthSeries(
  [
    { on: "2024-01-01", closeMinor: 10_000 },
    { on: "2024-02-01", closeMinor: null },
    { on: "2024-03-01", closeMinor: 12_000 },
    { on: "2024-04-01", closeMinor: 11_000 },
  ],
  [
    { on: "2024-01-01", side: "BUY", units: 10, investedMinor: 100_500 },
    { on: "2024-03-01", side: "BUY", units: 10, investedMinor: 120_400 },
    { on: "2024-04-01", side: "SELL", units: 5, investedMinor: 0 },
  ],
);
check("first point invested includes charges", series[0].investedMinor, 100_500);
check("value is units × close", series[0].valueMinor, 100_000);
check("missing close stays null, not interpolated", series[1].valueMinor, null);
check("second buy adds to invested", series[2].investedMinor, 220_900);
check("sell removes average cost share", series[3].investedMinor, Math.round(220_900 * 0.75));
check("value after sell uses remaining units", series[3].valueMinor, 15 * 11_000);

section("nothing is plotted before the first buy");
const early = buildGrowthSeries(
  [{ on: "2023-12-01", closeMinor: 9_000 }, { on: "2024-01-01", closeMinor: 10_000 }],
  [{ on: "2024-01-01", side: "BUY", units: 1, investedMinor: 10_000 }],
);
check("pre-holding dates dropped", early.length, 1);

section("live quote extends the series");
const withLive = buildGrowthSeries(
  [{ on: "2024-01-01", closeMinor: 100 }],
  [{ on: "2024-01-01", side: "BUY", units: 2, investedMinor: 200 }],
  { on: "2024-01-05", closeMinor: 150 },
);
check("latest value uses live close", latestValue(withLive)?.valueMinor, 300);

section("range window and projection");
check("1Y window drops older points", windowByRange(series, "1Y", "2025-03-15").length, 1);
check("All keeps everything", windowByRange(series, "All", "2025-03-15").length, 4);
const proj = projectFrom(100_000, "2025-01-01", "1Y");
check("1Y projects 12 months plus today", proj.length, 13);
check("projection starts at today's value", proj[0].midMinor, 100_000);
check("mid compounds at assumed rate", proj[12].midMinor, Math.round(100_000 * (1 + EQUITY_ASSUMPTION.rate)));
checkTrue("band brackets the mid line", proj[12].lowMinor < proj[12].midMinor && proj[12].midMinor < proj[12].highMinor);

section("thin coverage and geometry");
checkTrue("four stored closes is thin", isThinCoverage(series));
const paths = chartPaths(series, proj);
checkTrue("value path joins stored points only (3 priced)", (paths.value.match(/[ML]/g) ?? []).length === 3);
checkTrue("invested path is stepped", paths.invested.includes("H") && paths.invested.includes("V"));
checkTrue("band is closed", paths.band.endsWith("Z"));
checkTrue("today marker placed", paths.todayX !== null);

section("page wiring and copy");
const chart = readFileSync("app/(root)/investments/[instrumentId]/holding-growth-chart.tsx", "utf8");
const page = readFileSync("app/(root)/investments/[instrumentId]/page.tsx", "utf8");
checkTrue("projection is labelled an assumption", chart.includes("an assumption, not a prediction"));
checkTrue("thin coverage is disclosed", chart.includes("joins only the closes that are stored"));
checkTrue("range buttons", chart.includes("GROWTH_RANGES.map"));
checkTrue("page renders growth chart on the performance view, metals included", page.includes("{showGrowth && (\n        <Panel title=\"Growth\"") && page.includes('const showGrowth = activeView === "performance"'));
checkTrue("funds and metals fall back to stored quotes (NAV, then CLOSE)", page.includes("growthPriceSeries(historyPoints, instrument.kind === \"MUTUAL_FUND\"") && page.includes("prices={growthPrices}"));
checkTrue("key facts include charges paid and XIRR", page.includes('"Charges paid"') && page.includes("<XirrValue value={holdingReturns.xirr} />"));

done();
