/**
 * History: previous-period comparison (H7) and CSV export (H8).
 * Pure model classes only; the route handler is thin wiring around them.
 */
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { HistoryPeriodSelection } from "../app/(root)/history/_model/history-period-selection";
import { HistoryStatementBuilder, type HistoryMonthlyFlow } from "../app/(root)/history/_model/history-statement-builder";
import { HistoryStatementLoader } from "../app/(root)/history/_feature/history-statement-loader";
import { HistoryPeriodComparison } from "../app/(root)/history/_model/history-period-comparison";
import { HistoryStatementCsvWriter } from "../app/(root)/history/_model/history-statement-csv-writer";
import { check, checkTrue, done, section } from "./harness";

const today = CalendarDate.of(2026, 12, 29);
const selection = new HistoryPeriodSelection(today);
const rupees = (value: number) => Money.fromMinor(BigInt(value) * 100n);
const flow = (month: string, income: number, expense: number): HistoryMonthlyFlow => ({
  month,
  income: rupees(income),
  expense: rupees(expense),
});

section("Period shift: trailing presets");
{
  const period = selection.resolve({ months: "12" });
  const previous = selection.previous(period);
  check("12M current from", period.fromMonth, "2026-01");
  check("12M previous from", previous.fromMonth, "2025-01");
  check("12M previous to", previous.toMonth, "2025-12");
  check("12M previous asOf is the month end", previous.asOf.toISO(), "2025-12-31");
  check("12M previous same length", previous.months, 12);
  const six = selection.previous(selection.resolve({ months: "6" }));
  check("6M previous window", `${six.fromMonth}..${six.toMonth}`, "2026-01..2026-06");
}

section("Period shift: financial year");
{
  const period = selection.resolve({ fy: "current" });
  check("FY months so far", period.months, 9);
  const previous = selection.previous(period);
  check("FY previous window", `${previous.fromMonth}..${previous.toMonth}`, "2025-07..2026-03");
  check("FY previous asOf", previous.asOf.toISO(), "2026-03-31");
  check("FY previous label", previous.label, "Jul 2025 – Mar 2026");
}

section("Period shift: custom range");
{
  const period = selection.resolve({ from: "2026-03", to: "2026-05" });
  const previous = selection.previous(period);
  check("custom previous window", `${previous.fromMonth}..${previous.toMonth}`, "2025-12..2026-02");
  check("custom previous asOf (Feb end)", previous.asOf.toISO(), "2026-02-28");
  check("custom previous months", previous.months, 3);
  const yearBoundary = selection.previous(selection.resolve({ from: "2026-01", to: "2026-01" }));
  check("one-month window crosses the year", `${yearBoundary.fromMonth}..${yearBoundary.toMonth}`, "2025-12..2025-12");
}

section("Compare toggle preserved in links");
{
  check("isComparing on", selection.isComparing({ compare: "prev" }), true);
  check("isComparing off for other values", selection.isComparing({ compare: "yes" }), false);
  check("preset hrefs keep compare", selection.options(true)[1].href, "/history?months=12&compare=prev");
  check("FY href keeps compare", selection.options(true)[4].href, "/history?fy=current&compare=prev");
  check("preset hrefs without compare", selection.options()[0].href, "/history?months=6");
  const custom = selection.resolve({ from: "2026-03", to: "2026-05", compare: "prev" });
  check("toggle off keeps the custom range", selection.compareToggleHref(custom, true), "/history?from=2026-03&to=2026-05");
  check("toggle on keeps the FY", selection.compareToggleHref(selection.resolve({ fy: "current" }), false), "/history?fy=current&compare=prev");
  check("export href mirrors the screen", selection.exportHref(custom, true), "/history/export?from=2026-03&to=2026-05&compare=prev");
}

const builder = new HistoryStatementBuilder();
const current = builder.ledger(["2026-03", "2026-04"], [flow("2026-03", 1000, 400), flow("2026-04", 1000, 600)]);
const previous = builder.ledger(["2026-01", "2026-02"], [flow("2026-01", 1000, 300), flow("2026-02", 500, 200)]);

section("Window months (H9: one row per calendar month, current period ends today)");
{
  const loader = new HistoryStatementLoader({ monthlyCashFlows: async () => [] });
  const twelve = selection.resolve({ months: "12" });
  check("12M asOf is today, not month end", twelve.asOf.toISO(), "2026-12-29");
  const keys = loader.monthKeys(twelve);
  check("12M has 12 month rows", keys.length, 12);
  check("12M rows run Jan..Dec", `${keys[0]}..${keys[11]}`, "2026-01..2026-12");
  check("custom 3-month window", loader.monthKeys(selection.resolve({ from: "2026-03", to: "2026-05" })).join(","), "2026-03,2026-04,2026-05");
}

section("Ledger (raw values shared by screen and CSV)");
{
  check("income total", current.totals.income.toDecimalString(), "2000.00");
  check("saved total", current.totals.saved.toDecimalString(), "1000.00");
  check("month saved", current.months[1].saved?.toDecimalString(), "400.00");
  check("savings rate total", current.totals.savingsRate?.toFixed(2), "50.00");
  const gap = builder.ledger(["2026-05"], []);
  check("month without flows has null saved", gap.months[0].saved, null);
  check("statement with no flows is empty", builder.build(gap).hasFlows, false);
  const view = builder.build(current);
  check("rows newest first", view.rows[0].monthKey, "2026-04");
  check("row saved movement", view.rows[0].saved?.text, "▲ +₹400");
  check("chart oldest first, minor units", view.chart.map((p) => `${p.incomeMinor}/${p.expenseMinor}`).join(","), "100000/40000,100000/60000");
  checkTrue("view model has no worth fields", !("hero" in view));
}

section("HistoryPeriodComparison");
{
  const view = new HistoryPeriodComparison().compare(current, previous, 2);
  check("saved previous", view.totals.saved.previous, "₹1,000");
  check("saved delta", view.totals.saved.delta?.text, "■ ₹0");
  check("income previous", view.totals.income.previous, "₹1,500");
  check("income delta", view.totals.income.delta?.text, "▲ +₹500");
  check("expense delta arrow follows the sign", view.totals.expense.delta?.text, "▲ +₹500");
  check("expense increase is toned as a loss", view.totals.expense.delta?.direction, "loss");
  check("savings-rate previous", view.totals.savingsRate.previous, "66.7%");
  check("savings-rate delta in points", view.totals.savingsRate.delta?.text, "▼ −16.7 pp");
  check("savings-rate drop toned as loss", view.totals.savingsRate.delta?.direction, "loss");
  check("Apr pairs with Feb", view.months.get("2026-04")?.previousMonthKey, "2026-02");
  check("Apr vs Feb saved delta", view.months.get("2026-04")?.delta?.text, "▲ +₹100");
  check("Mar vs Jan saved delta", view.months.get("2026-03")?.delta?.text, "▼ −₹100");
  check("Feb saved shown", view.months.get("2026-04")?.previousSaved, "₹300");

  const empty = builder.ledger([], []);
  const none = new HistoryPeriodComparison().compare(current, empty, 2);
  check("no previous data: income previous null", none.totals.income.previous, null);
  check("no previous data: saved previous null", none.totals.saved.previous, null);
  check("no previous data: no month pairs", none.months.size, 0);

  const flat = new HistoryPeriodComparison().compare(current, current, 0);
  check("identical periods: flat marker", flat.totals.savingsRate.delta?.text, "■ 0.0 pp");
  check("identical periods: flat money", flat.totals.income.delta?.direction, "flat");
}

section("HistoryStatementCsvWriter");
{
  const writer = new HistoryStatementCsvWriter();
  const loss = builder.ledger(["2026-03", "2026-04"], [flow("2026-04", 100, 250)]);
  const csv = writer.write(loss, "Mar 2026 – Apr 2026");
  const lines = csv.split("\r\n");
  check("CRLF line ends with trailing CRLF", csv.endsWith("\r\n"), true);
  check("header row", lines[0], "Month,Income,Expenses,Saved,Savings rate %");
  check("newest month first, negative numbers unguarded", lines[1], "2026-04,100.00,250.00,-150.00,-150.00");
  check("month without flows has empty cells", lines[2], "2026-03,,,,");
  check("totals row", lines[3], "Total Mar 2026 – Apr 2026,100.00,250.00,-150.00,-150.00");
  checkTrue("no worth column in the CSV", !/worth|Assets|Liabilities/i.test(lines[0]));
  check("row count (header + 2 + totals + trailing)", lines.length, 5);

  check("formula in text guarded", writer.encode({ kind: "text", value: "=HYPERLINK(\"x\")" }), "\"'=HYPERLINK(\"\"x\"\")\"");
  check("plus guarded", writer.encode({ kind: "text", value: "+1" }), "'+1");
  check("minus text guarded", writer.encode({ kind: "text", value: "-cmd" }), "'-cmd");
  check("at guarded", writer.encode({ kind: "text", value: "@SUM(A1)" }), "'@SUM(A1)");
  check("tab guarded", writer.encode({ kind: "text", value: "\tx" }), "'\tx");
  check("CR guarded and quoted", writer.encode({ kind: "text", value: "\rx" }), "\"'\rx\"");
  check("negative number untouched", writer.encode({ kind: "number", value: "-12.50" }), "-12.50");
  check("comma quoted", writer.encode({ kind: "text", value: "a,b" }), "\"a,b\"");
  check("quote doubled", writer.encode({ kind: "text", value: "say \"hi\"" }), "\"say \"\"hi\"\"\"");
  check("newline quoted", writer.encode({ kind: "text", value: "a\nb" }), "\"a\nb\"");

  const injected = writer.write(loss, "=cmd|' /C calc'!A0");
  checkTrue("period label is never a leading formula (prefixed by Total)", injected.split("\r\n")[3].startsWith("Total =cmd|' /C calc'!A0,"));
  checkTrue("no ₹ or grouping in output", !/[₹]/.test(csv) && !/\d,\d{2},\d/.test(csv));

  const compared = writer.write(current, "Mar 2026 – Apr 2026", { ledger: previous, shiftMonths: 2 });
  const rows = compared.split("\r\n");
  checkTrue("compare header adds previous columns", rows[0].endsWith(",Previous period month,Previous saved,Change vs previous period"));
  checkTrue("Apr row pairs with Feb", rows[1].endsWith(",2026-02,300.00,100.00"));
  checkTrue("Mar row pairs with Jan", rows[2].endsWith(",2026-01,700.00,-100.00"));
  checkTrue("totals row compares saved totals", rows[3].endsWith(",2026-01..2026-02,1000.00,0.00"));
  check("savings rate decimal", rows[3].split(",")[4], "50.00");
}

done();
