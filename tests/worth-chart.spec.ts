/** Dashboard worth chart: range parsing, month-end dates, Net hides Long, params kept. */
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { WorthHistory, type WorthPoint } from "@/app/investment-plans.usecases";
import { chartBars, chartHref, parseLine, parseRange, trimEmptyStart } from "../app/(root)/_shared/worth-chart/worth-chart-model";
import { check, done, section } from "./harness";

section("params");
check("default range", parseRange(undefined), "1Y");
check("bad range falls back", parseRange("9Y"), "1Y");
check("3Y accepted", parseRange("3Y"), "3Y");
check("default line is net", parseLine(undefined), "net");
check("total accepted", parseLine("total"), "total");
check("href keeps other params", chartHref({ view: "full", range: "1Y" }, { worth: "total" }), "/dashboard?view=full&range=1Y&worth=total");

section("dates");
const d = WorthHistory.dates(CalendarDate.parse("2026-12-13"), 3, 1).map((x) => x.toISO()).join(",");
check("month ends then today", d, "2026-09-30,2026-10-31,2026-11-30,2026-12-13");
check("thinned by step", WorthHistory.dates(CalendarDate.parse("2026-12-13"), 12, 6).length, 3);

section("bars");
const r = (v: string) => Money.fromRupees(v);
const p: WorthPoint = { asOf: CalendarDate.parse("2026-12-13"), short: r("100"), mid: r("50"), long: r("400"), nearLiabilities: r("30"), longLiabilities: r("20"), net: r("120"), total: r("500") };
const [net] = chartBars([p], "net"), [total] = chartBars([p], "total");
check("net hides long", net!.long, 0);
check("net line", net!.line, 120);
check("net liabilities are near only", net!.liabilities, 30);
check("total shows long", total!.long, 400);
check("total liabilities include long", total!.liabilities, 50);
check("total line", total!.line, 500);
section("empty months before the first record are dropped");
const z = (d: string): WorthPoint => ({ asOf: CalendarDate.parse(d), short: r("0"), mid: r("0"), long: r("0"), nearLiabilities: r("0"), longLiabilities: r("0"), net: r("0"), total: r("0") });
const series = [z("2023-12-31"), z("2024-06-30"), z("2024-12-31"), { ...p, asOf: CalendarDate.parse("2025-06-30") }, p];
const trimmed = trimEmptyStart(series);
check("keeps one zero point before the first value", trimmed.length, 3);
check("starts at 2024-12", trimmed[0].asOf.toISO(), "2024-12-31");
check("chart bars follow the trim", chartBars(series, "net").length, 3);
check("nothing to trim when the first month has value", trimEmptyStart([p, p]).length, 2);

done();
