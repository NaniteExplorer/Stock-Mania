import { readFileSync } from "node:fs";
import { checkTrue, done, section } from "./harness";

// 2026-12-30 T-analytics: analysis-chart.tsx was replaced by the analytics view; each assertion keeps its coverage.
const page = readFileSync("app/(root)/investments/analysis/page.tsx", "utf8");
const view = readFileSync("src/ui/investments/analytics/investment-analytics-view.tsx", "utf8");
const useCase = readFileSync("src/app/investment-analytics.usecases.ts", "utf8");
const nav = readFileSync("app/(root)/investments/investment-nav.tsx", "utf8");

section("analysis route contract");
checkTrue("derives current user server-side", page.includes("await currentUserId()"));
checkTrue("calls server-owned analytics with one asOf", page.includes(".execute({ userId, asOf: todayInIST() })"));
checkTrue("stored-bar analysis still feeds it", useCase.includes("this.bars.execute("));
checkTrue("does not accept user ID from URL", !page.includes("searchParams") && !page.includes('name="userId"'));
checkTrue("empty state rendered", page.includes("No investments to analyse yet"));
checkTrue("error state rendered", page.includes('tone="error"'));

section("professional evidence and accessibility");
checkTrue("drawdown panel rendered, UNAVAILABLE with reason", view.includes("Drawdown · from previous peak") && view.includes('<UnavailablePanel figure={view.drawdown} label="Drawdown" />') && useCase.includes("drawdown: TWR_UNAVAILABLE"));
checkTrue("per-holding volatility from stored bars", view.includes("Volatility from stored daily bars") && useCase.includes("this.calc.volatility.estimate"));
checkTrue("reason code rendered for unavailable figures", view.includes('{figure.code || "UNAVAILABLE"}'));
checkTrue("data-quality notes: unlinked income notice", view.includes("could not be linked to a holding"));
checkTrue("score caveat present", view.includes("first proposal"));
checkTrue("charts have text alternatives", view.includes('role="img"') && view.includes("aria-label="));
checkTrue("waterfall provides table view", view.includes("<caption>") && view.includes("srOnly"));
checkTrue("nav exposes analysis", nav.includes('href: "/investments/analysis"'));
done();
