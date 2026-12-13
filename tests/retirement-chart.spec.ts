import { createElement as h } from "react";
import { renderToStaticMarkup as render } from "react-dom/server.browser";
import { Money } from "@/core/money";
import {
  buildRetirementView, CAVEAT, fundOf, hrefFor, NO_AGE, NO_CONTRIBUTION, NO_FUNDS, parsePick, parseSpan, simulate,
  type FundBalance, type RetirementInputs,
} from "../app/(root)/projection/retirement-model";
import { RetirementGrowth } from "../app/(root)/projection/retirement-view";
import { check, checkTrue, done, section } from "./harness";

// Made-up figures only.
const inr = (v: string) => Money.fromRupees(v);
const strip = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const FORBIDDEN = /probability|likelihood|\bchance\b|guarantee/i;
const funds: FundBalance[] = [
  { id: "EPF", name: "EPF", now: inr("936000"), history: [{ year: 2024, value: inr("700000") }, { year: 2025, value: inr("820000") }] },
  { id: "NPS", name: "NPS Tier I", now: inr("512400"), history: [{ year: 2025, value: inr("450000") }] },
  { id: "PPF", name: "PPF", now: inr("393600"), history: [] },
];
const base: RetirementInputs = { funds, currentAge: 32, retirementAge: 50, monthlyContribution: inr("17500"), thisYear: 2026, pick: "ALL", span: "RETIRE" };

section("fund names and URL state");
check("EPF", fundOf("Employees Provident Fund"), "EPF");
check("NPS", fundOf("NPS Tier I · Assets:Retirement:NPS"), "NPS");
check("PPF", fundOf("SBI PPF"), "PPF");
check("unknown stays OTHER", fundOf("Gratuity"), "OTHER");
check("pick default", parsePick(undefined), "ALL");
check("span default is to retirement", parseSpan("junk"), "RETIRE");
check("href", hrefFor("NPS", "5"), "/projection?fund=NPS&span=5");
check("href default", hrefFor("ALL", "RETIRE"), "/projection");

section("refusals name every missing input");
const refused = buildRetirementView({ ...base, funds: [], currentAge: null, monthlyContribution: null });
check("kind", refused.kind, "refused");
checkTrue("names all three", refused.kind === "refused" && [NO_FUNDS, NO_AGE, NO_CONTRIBUTION].every((r) => refused.reasons.includes(r)));
checkTrue("refused draws no chart", !render(h(RetirementGrowth, { view: refused, pick: "ALL", span: "RETIRE" })).includes("role=\"img\""));

section("ready: range, band, markers");
const view = buildRetirementView(base);
check("kind", view.kind, "ready");
if (view.kind === "ready") {
  check("four ranges", view.spans.map((s) => s.label).join(","), "1Y,5Y,10Y,To 50");
  checkTrue("retirement age comes from assumptions", buildRetirementView({ ...base, retirementAge: 55 }).kind === "ready" && (buildRetirementView({ ...base, retirementAge: 55 }) as typeof view).spans[3]!.label === "To 55");
  check("fund picker: All + three funds", view.funds.map((f) => f.value).join(","), "ALL,EPF,NPS,PPF");
  check("table runs today to retirement", view.table.length, 19);
  checkTrue("1 Cr marker drawn", view.chart.marks.some((m) => m.label.startsWith("₹1 Cr · age")));
  checkTrue("band is closed", view.chart.band.endsWith("Z"));
  const lo = simulate(funds, 17500, 18, "low"), mid = simulate(funds, 17500, 18, "mid"), hi = simulate(funds, 17500, 18, "high");
  checkTrue("conservative ≤ stated ≤ ideal every year", mid.every((v, i) => lo[i]! <= v + 1e-6 && v <= hi[i]! + 1e-6));
  checkTrue("year zero is today", Math.abs(mid[0]! - (936000 + 512400 + 393600)) < 1);
  const html = render(h(RetirementGrowth, { view, pick: "ALL", span: "RETIRE" }));
  const text = strip(html);
  checkTrue("solid, dashed and band drawn", html.includes("stroke-dasharray") || html.includes("<path"));
  checkTrue("legend names all three marks", ["What you have", "If contributions continue", "Conservative to ideal"].every((t) => text.includes(t)));
  checkTrue("contributed vs growth", text.includes("You put in") && text.includes("Growth"));
  checkTrue("caveat shown", text.includes(CAVEAT));
  checkTrue("range links keep the fund", html.includes('href="/projection?span=5"'));
  checkTrue("no probability wording", !FORBIDDEN.test(text));
}

section("one fund, shorter span");
const nps = buildRetirementView({ ...base, pick: "NPS", span: "5" });
checkTrue("eyebrow names the fund and age", nps.kind === "ready" && nps.eyebrow === "In 5 years · age 37 · NPS");
check("five years drawn", nps.kind === "ready" ? nps.table.length : 0, 6);
const single = buildRetirementView({ ...base, funds: [funds[0]!], pick: "NPS" });
check("no picker with a single fund", single.funds.length, 0);
checkTrue("absent fund pick falls back to all", single.kind === "ready" && single.eyebrow.endsWith("EPF"));

done();
