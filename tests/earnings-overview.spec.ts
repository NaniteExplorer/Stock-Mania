/**
 * Earnings hub (earnings-hub.md): the Overview's promised-vs-received story, the
 * hub tabs, and the source rules. Unrecorded years must read as unrecorded, never 0.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { compensationComponent, CompensationRevision, Employment, NO_IN_HAND } from "@/domain/compensation";
import type { JournalEntryInput } from "@/domain/money-journal";
import { EARNED_FROM_WORK, earningsKpis, earningsYears, isEarnedFromWork } from "@/domain/earnings-overview";
import { buildOverviewView, overviewHref, parseOverviewQuery, REFERENCE_LABEL } from "../app/(root)/earnings/overview-model";
import { activeEarningsTab, EARNINGS_TABS } from "../app/(root)/earnings/earnings-tabs-model";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const d = (s: string) => CalendarDate.parse(s);
const inr = (r: string) => Money.fromRupees(r);
const job = (id: string, name: string, start: string, end: string | null, role = "Engineer") => new Employment({ id, employerName: name, institutionId: null, role, team: null, location: null, startedOn: d(start), endedOn: end ? d(end) : null, endReason: end ? "SWITCH" : null, notes: null });
const rev = (id: string, emp: string, on: string, base: string, net: string | null = null, title: string | null = null) => new CompensationRevision({ id, employmentId: emp, effectiveOn: d(on), kind: "APPRAISAL", titleAtRevision: title, ctcTotal: null, inHand: { ...NO_IN_HAND, net: net ? inr(net) : null }, components: [compensationComponent({ kind: "BASE", annual: inr(base) })], notes: null });
let seq = 0;
const entry = (o: Partial<JournalEntryInput> = {}): JournalEntryInput => ({
  occurredOn: d("2023-06-01"), direction: "IN", category: "SALARY", title: `e${++seq}`, counterparty: null, note: null,
  gross: inr("100000"), tds: null, otherDeductions: null, net: null, tags: [], postingId: null, incomeStreamId: null, physicalAssetId: null, ...o,
});
const asOf = d("2026-12-23");
const employments = [job("A", "Alpha", "2023-04-01", "2024-09-30"), job("B", "Beta", "2024-10-01", null, "Senior Engineer")];
const revisions = [rev("a1", "A", "2023-04-01", "1000000", "70000"), rev("b1", "B", "2024-10-01", "1500000", "100000", "Lead")];
const entries = [
  entry({ occurredOn: d("2023-06-01"), gross: inr("900000"), tds: inr("100000") }),          // FY23-24 salary, net 8L
  entry({ occurredOn: d("2024-03-15"), category: "BONUS", gross: inr("50000") }),            // FY23-24 bonus
  entry({ occurredOn: d("2024-03-20"), category: "REFUND_REIMBURSEMENT", gross: inr("7000") }), // not earned
  entry({ occurredOn: d("2024-01-10"), direction: "OUT", category: "TRAVEL", gross: inr("20000") }),
  // FY24-25 has no entry at all → unrecorded
  entry({ occurredOn: d("2025-07-01"), direction: "OUT", category: "GADGET_ELECTRONICS", gross: inr("80000") }), // FY25-26 recorded, no earned IN
  entry({ occurredOn: d("2026-05-01"), category: "SALARY", gross: inr("1200000"), net: inr("1000000") }),
];
const base = { employments, revisions, entries, asOf, basis: "ANNUALISED" as const, includeEquity: false };

section("earned categories");
check("exactly the nine work categories", EARNED_FROM_WORK.length, 9);
checkTrue("refund is not earned", !isEarnedFromWork({ direction: "IN", category: "REFUND_REIMBURSEMENT" }));
checkTrue("gratuity is earned", isEarnedFromWork({ direction: "IN", category: "GRATUITY" }));

section("promised vs received per FY");
const years = earningsYears(base);
check("FYs from first job to today", years.map((y) => y.fy.label).join(","), "2023-24,2024-25,2025-26,2026-27");
check("FY23-24 received = net salary + bonus, refund excluded", years[0].received?.minor, inr("850000").minor);
check("FY23-24 promised = annualised base", years[0].promised?.minor, inr("1000000").minor);
check("FY23-24 realisation 85%", years[0].realisation?.toFixed(0), "85");
check("FY24-25 is unrecorded (null), not zero", years[1].received, null);
check("FY24-25 promised is the new job annualised", years[1].promised?.minor, inr("1500000").minor);
check("FY25-26 recorded with no earned money is a real zero", years[2].received?.minor, 0n);
check("FY26-27 uses the stated net", years[3].received?.minor, inr("1000000").minor);
checkTrue("the current FY is partial", years[3].promisedPartial);
const earned = earningsYears({ ...base, basis: "EARNED" });
checkTrue("earned basis blends the switch year below the annualised figure", earned[1].promised!.minor < years[1].promised!.minor);
check("no records at all → no years", earningsYears({ ...base, employments: [], revisions: [], entries: [] }).length, 0);
const journalOnly = earningsYears({ ...base, employments: [], revisions: [] });
checkTrue("journal-only: promised is unknown, never zero", journalOnly.every((y) => y.promised === null));

section("KPIs");
const k = earningsKpis(base);
check("current CTC", k.currentCtc.ok && k.currentCtc.value.minor, inr("1500000").minor);
check("current in-hand", k.currentInHand.ok && k.currentInHand.value.minor, inr("100000").minor);
check("lifetime earned leaves the refund out", k.lifetimeReceived.ok && k.lifetimeReceived.value.minor, inr("1850000").minor);
check("total received counts every IN entry (refund included)", k.totalReceived.ok && k.totalReceived.value.minor, inr("1857000").minor);
const tagged = earningsKpis({ ...base, entries: [...base.entries, entry({ occurredOn: d("2026-06-01"), category: "OTHER_IN", gross: inr("30000"), tags: ["lent"] }), entry({ occurredOn: d("2026-06-02"), category: "GIFT", gross: inr("20000"), tags: ["family-funded"] })] });
check("lent and family money are received, not earned", tagged.lifetimeReceived.ok && tagged.totalReceived.ok && [tagged.lifetimeReceived.value.minor, tagged.totalReceived.value.minor].join(), [inr("1850000").minor, inr("1907000").minor].join());
check("last hike 50% at the switch", k.lastHike.ok && k.lastHike.value.toFixed(0), "50");
checkTrue("last hike flagged as a switch", k.lastHikeIsSwitch);
const ended = earningsKpis({ ...base, employments: [job("A", "Alpha", "2023-04-01", "2024-09-30")], revisions: [revisions[0]] });
checkTrue("no job today → current CTC unknown with a reason", !ended.currentCtc.ok && ended.currentCtc.reason.length > 0);
checkTrue("every derived figure carries a formula", [k.currentCtc, k.currentInHand, k.lifetimeReceived, k.lastHike].every((x) => x.ok && x.formula.length > 0));

section("view model");
const view = buildOverviewView({ employments, revisions, entries }, asOf, parseOverviewQuery({}));
check("KPI CTC formatted en-IN", view.kpis.ctc.value, "₹15,00,000");
check("unrecorded FY renders an unknown, not ₹0", typeof view.years[1].received === "string" ? view.years[1].received : "unknown", "unknown");
checkTrue("unrecorded FY draws no received bar", view.years[1].chart.received === undefined && view.years[1].chart.promised !== undefined);
check("one unrecorded year counted", view.unrecordedCount, 1);
check("timeline newest first with role progression", view.timeline.map((t) => `${t.employer}:${t.roles}`).join("|"), "Beta:Senior Engineer → Lead|Alpha:Engineer");
check("label text", REFERENCE_LABEL, "Reference record — not in net worth");
check("default href is clean", overviewHref(view.query, {}), "/earnings");
check("toggles are URL-addressable", overviewHref(view.query, { basis: "EARNED", equity: true }), "/earnings?basis=earned&equity=1");
const partial = buildOverviewView({ employments: [], revisions: [], entries }, asOf, parseOverviewQuery({}));
checkTrue("partial: journal only still renders years, with career flagged missing", partial.years.length > 0 && !partial.hasCareer && partial.hasJournal);

section("hub tabs");
checkDeep("four tabs in order", EARNINGS_TABS.map((t) => t.label), ["Overview", "Career", "Journal", "Income"]);
check("/earnings lights Overview", activeEarningsTab("/earnings"), "/earnings");
check("/earnings/journal lights Journal", activeEarningsTab("/earnings/journal"), "/earnings/journal");
check("/earnings/careerx does not light Career", activeEarningsTab("/earnings/careerx"), "/earnings");

section("source rules");
const dir = "app/(root)/earnings";
const own = readdirSync(dir).filter((f) => statSync(`${dir}/${f}`).isFile()).map((f) => readFileSync(`${dir}/${f}`, "utf8")).join("\n");
checkTrue("no raw hex colours", !/#[0-9a-f]{3,8}\b/i.test(own));
checkTrue("no hand-rolled <button>/<input>", !/<button\b/.test(own) && !/<input\b/.test(own));
checkTrue("the label is on the screen", own.includes("REFERENCE_LABEL"));
checkTrue("loading and error states exist", own.includes("EarningsLoading") && own.includes("retry()"));
for (const tab of ["career", "journal", "income"]) checkTrue(`${tab} tab has page, loading and error`, ["page.tsx", "loading.tsx", "error.tsx"].every((f) => statSync(`${dir}/${tab}/${f}`).isFile()));

done();
