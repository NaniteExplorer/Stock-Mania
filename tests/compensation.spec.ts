/**
 * CC-2 acceptance: career compensation domain and metrics
 * (_architecture/requirements/career-compensation-growth.md).
 */
import { readFileSync } from "node:fs";
import { Currency, Money } from "@/core/money";
import { CalendarDate, FinancialYear } from "@/core/time";
import { Count, Months, Years } from "@/core/units";
import {
  breakdownOf, compensationComponent, CompensationRevision, Employment, NO_IN_HAND, resolveInHand,
  type CompensationComponent, type RevisionKind,
} from "@/domain/compensation";
import {
  calendarYearPeriod, financialYearPeriod, financialYearsSpanned, fixedPayCagr, hikes, inHandRatio, periodCompensation,
  rateSegments, variableShare, vestedValue, yearOnYear,
} from "@/domain/compensation-metrics";
import { MUTATION_CLASSES, allows } from "@/domain/mutation-classes";
import { check, checkTrue, done, section, throws } from "./harness";

const d = (s: string) => CalendarDate.parse(s);
const inr = (r: string) => Money.fromRupees(r);
const fy = (label: string) => financialYearPeriod(FinancialYear.parse(label));
const base = (r: string): CompensationComponent => compensationComponent({ kind: "BASE", annual: inr(r) });
const job = (id: string, start: string, end: string | null = null) =>
  new Employment({ id, employerName: `Employer ${id}`, institutionId: null, role: "Engineer", team: null, location: null, startedOn: d(start), endedOn: end ? d(end) : null, endReason: end ? "SWITCH" : null, notes: null });
const rev = (id: string, employmentId: string, on: string, components: CompensationComponent[], ctc: string | null = null, kind: RevisionKind = "APPRAISAL") =>
  new CompensationRevision({ id, employmentId, effectiveOn: d(on), kind, titleAtRevision: null, ctcTotal: ctc ? inr(ctc) : null, inHand: NO_IN_HAND, components, notes: null });

section("employment validation");
throws("end before start is refused", () => job("x", "2025-04-01", "2025-03-01"), "before the start");
throws("empty employer is refused", () => new Employment({ ...job("x", "2025-04-01"), employerName: " " }), "employer");
checkTrue("overlap is detected (allowed, warned)", job("a", "2024-01-01", "2024-06-30").overlaps(job("b", "2024-06-01")));
checkTrue("adjacent jobs do not overlap", !job("a", "2024-01-01", "2024-05-31").overlaps(job("b", "2024-06-01")));
throws("revision outside its employment is refused", () => rev("r", "a", "2023-12-01", [base("100")]).assertWithin(job("a", "2024-01-01")), "within");

section("breakdown and Unallocated");
const r1 = rev("r1", "a", "2024-04-01", [base("1000000"), compensationComponent({ kind: "VARIABLE_TARGET", annual: inr("100000") })], "1200000");
const b1 = breakdownOf(r1);
check("unallocated = total − components, shown not spread", b1.unallocated?.toDecimalString(), "100000.00");
check("components untouched", b1.componentsTotal.toDecimalString(), "1100000.00");
check("over-allocated reads negative", breakdownOf(rev("r", "a", "2024-04-01", [base("1300000")], "1200000")).unallocated?.toDecimalString(), "-100000.00");
check("no stated total: total = components, no unallocated", String(breakdownOf(rev("r", "a", "2024-04-01", [base("1000")])).unallocated), "null");
throws("quick-add needs a total or a component", () => rev("r", "a", "2024-04-01", []), "total CTC");
throws("USD is refused (INR only)", () => compensationComponent({ kind: "BASE", annual: Money.fromRupees("10", Currency.USD) }), "INR");
throws("negative amount is refused", () => compensationComponent({ kind: "BASE", annual: inr("-1") }), "negative");

section("in-hand pay");
const pay = { gross: inr("100000"), employeePf: inr("1800"), professionalTax: inr("200"), tds: inr("10000"), otherDeductions: null, net: null };
check("blank net = gross − deductions", resolveInHand(pay).net?.toDecimalString(), "88000.00");
const gap = resolveInHand({ ...pay, net: inr("87500") });
check("entered net is kept", gap.net?.toDecimalString(), "87500.00");
check("the gap is shown", gap.gap?.toDecimalString(), "-500.00");
check("derived is kept beside it", gap.derived?.toDecimalString(), "88000.00");

section("ESOP: notional, grant ÷ years, cliff then monthly");
const grant = { grantValue: inr("400000"), units: Count(100), vestingYears: Years(4), cliffMonths: Months(12), vestingStartOn: d("2024-04-01") };
const esop = compensationComponent({ kind: "EQUITY_GRANT", equity: grant });
check("annualised = grant ÷ years", esop.annual.toDecimalString(), "100000.00");
check("nothing vests before the cliff", vestedValue(grant, d("2025-03-31")).toDecimalString(), "0.00");
check("cliff catches up 12 months", vestedValue(grant, d("2025-04-01")).toDecimalString(), "100000.00");
check("then monthly", vestedValue(grant, d("2025-05-01")).toDecimalString(), "108333.33");
check("capped at the grant", vestedValue(grant, d("2040-01-01")).toDecimalString(), "400000.00");
throws("vesting years above 10 refused", () => compensationComponent({ kind: "EQUITY_GRANT", equity: { ...grant, vestingYears: Years(11) } }), "1 to 10");
throws("equity grant only on ESOP kind", () => compensationComponent({ kind: "BASE", annual: inr("1"), equity: grant }), "Only an ESOP");
const withEsop = rev("re", "a", "2024-04-01", [base("1000000"), esop]);
const be = breakdownOf(withEsop);
check("cash CTC excludes equity", be.cashCtc.toDecimalString(), "1000000.00");
check("total CTC includes equity", be.totalCtc.toDecimalString(), "1100000.00");
const esopSeg = rateSegments([job("a", "2024-04-01")], [withEsop]);
const fy2425 = periodCompensation(esopSeg, fy("2024-25"), "ANNUALISED", d("2026-12-23"));
check("before the cliff, annualised equity is zero", String(fy2425.stack?.get("EQUITY_GRANT")), "undefined");
check("after the cliff, annualised equity counts", periodCompensation(esopSeg, fy("2025-26"), "ANNUALISED", d("2026-12-23")).stack?.get("EQUITY_GRANT")?.toDecimalString(), "100000.00");
check("earned FY25-26: vested in the year (12 at cliff + 11 more months)", periodCompensation(esopSeg, fy("2025-26"), "EARNED", d("2026-12-23")).stack?.get("EQUITY_GRANT")?.toDecimalString(), "191666.67");

section("mid-year switch, gap year, joining bonus, 31 Mar boundary");
const A = job("A", "2022-04-01", "2023-09-30");
const B = job("B", "2023-10-01", "2024-12-31");
const C = job("C", "2026-04-01");
const revisions = [
  rev("a1", "A", "2022-04-01", [base("1200000")], null, "JOINING"),
  rev("a2", "A", "2023-04-01", [base("1320000")]),
  rev("b1", "B", "2023-10-01", [base("1800000"), compensationComponent({ kind: "JOINING_BONUS", annual: inr("200000"), isOneTime: true })], null, "JOINING"),
  rev("c1", "C", "2026-04-01", [base("2400000")], null, "JOINING"),
];
const segs = rateSegments([A, B, C], revisions);
const asOf = d("2026-12-23");
check("annualised at FY end after a switch = new job's rate + its joining bonus", periodCompensation(segs, fy("2023-24"), "ANNUALISED", asOf).total?.toDecimalString(), "2000000.00");
const earned = periodCompensation(segs, fy("2023-24"), "EARNED", asOf);
// FY23-24 has 366 days (Feb 2024). A: 183 days at 13.2L, B: 183 days at 18L, + 2L bonus in full.
check("earned mid-year switch pro-rates by days (leap year, 366)", earned.stack?.get("BASE")?.toDecimalString(), "1560000.00");
check("joining bonus is not pro-rated", earned.stack?.get("JOINING_BONUS")?.toDecimalString(), "200000.00");
const gapYear = periodCompensation(segs, fy("2025-26"), "EARNED", asOf);
check("a gap year is a gap, not zero", String(gapYear.total), "null");
const left = periodCompensation(segs, fy("2024-25"), "ANNUALISED", asOf);
check("not employed on 31 Mar: annualised is a gap", String(left.total), "null");
checkTrue("partial earned year is labelled partial", periodCompensation(segs, fy("2024-25"), "EARNED", asOf).partial);
const boundary = rateSegments([job("D", "2024-04-01")], [rev("d1", "D", "2024-04-01", [base("1000000")]), rev("d2", "D", "2025-03-31", [base("2000000")])]);
check("a revision effective 31 Mar is the FY-end rate", periodCompensation(boundary, fy("2024-25"), "ANNUALISED", asOf).total?.toDecimalString(), "2000000.00");
check("a revision effective 1 Apr is not", periodCompensation(rateSegments([job("D", "2024-04-01")], [rev("d1", "D", "2024-04-01", [base("1000000")]), rev("d2", "D", "2025-04-01", [base("2000000")])]), fy("2024-25"), "ANNUALISED", asOf).total?.toDecimalString(), "1000000.00");
check("calendar-year period works too", periodCompensation(segs, calendarYearPeriod(d("2022-06-01")), "ANNUALISED", asOf).total?.toDecimalString(), "1200000.00");
check("FY axis spans first start to today", financialYearsSpanned([A, B, C], asOf).map((y) => y.label).join(","), "2022-23,2023-24,2024-25,2025-26,2026-27");

section("hikes, YoY, CAGR, ratios");
const h = hikes(revisions);
check("appraisal hike on fixed pay", h[0].fixed.ok ? h[0].fixed.value.scaled : "refused", "10000000");
checkTrue("appraisal is not a switch", !h[0].isSwitch);
checkTrue("first revision of a new job is a switch", h[1].isSwitch);
check("switch hike excludes the joining bonus", h[1].cash.ok ? h[1].cash.value.scaled : "refused", "36363636");
const rows = financialYearsSpanned([A, B, C], asOf).map((y) => periodCompensation(segs, financialYearPeriod(y), "ANNUALISED", asOf));
const yoy = yearOnYear(rows, false);
check("YoY against a gap is refused, not 0%", yoy[1].change.ok, false);
const cagr = fixedPayCagr(revisions);
checkTrue("CAGR over 4+ years is computed with a formula", cagr.ok && cagr.formula.includes("^"));
check("CAGR refused for a span under one year", fixedPayCagr([revisions[0], rev("z", "A", "2022-10-01", [base("1300000")])]).ok, false);
check("CAGR refused from zero", fixedPayCagr([rev("z0", "A", "2022-04-01", [base("0")]), rev("z1", "A", "2024-04-01", [base("10")])]).ok, false);
const ih = inHandRatio(inr("80000"), rev("i", "A", "2022-04-01", [base("1200000")]));
check("in-hand ratio = net × 12 ÷ cash CTC", ih.ok ? ih.value.scaled : "refused", "80000000");
const vs = variableShare(r1);
check("variable share uses recurring cash CTC", vs.ok ? vs.value.scaled : "refused", "8333333");

section("bigint only");
const src = readFileSync("src/domain/compensation-metrics.ts", "utf8") + readFileSync("src/domain/compensation.ts", "utf8");
checkTrue("no amount ever becomes a float", !/toApproximateNumber|toMinorNumber|parseFloat|Number\([^)]*\.minor/.test(src));

section("mutation classes");
for (const t of ["employments", "compensation_revisions", "compensation_components"] as const) {
  check(`${t} is class B`, MUTATION_CLASSES[t].class, "B");
  checkTrue(`${t} is never posted`, !allows(t, "post") && allows(t, "tombstone") && allows(t, "restore"));
}
done();
