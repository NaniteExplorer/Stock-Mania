/**
 * CC-6: the /career view model renders a mid-year switch correctly, states are
 * explicit, and the forms parse without floats. Plus source checks: shared
 * components only, no raw hex.
 */
import { readdirSync, readFileSync } from "node:fs";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { compensationComponent, CompensationRevision, Employment, NO_IN_HAND } from "@/domain/compensation";
import { buildCareerView, parseQuery } from "../app/(root)/earnings/career/career-model";
import { liveFormFigures } from "../app/(root)/earnings/career/career-live";
import { parseEmploymentForm, parseRevisionForm } from "../app/(root)/earnings/career/career-form";
import { check, checkTrue, done, section } from "./harness";

const d = (s: string) => CalendarDate.parse(s);
const inr = (r: string) => Money.fromRupees(r);
const job = (id: string, name: string, start: string, end: string | null) => new Employment({ id, employerName: name, institutionId: null, role: "Engineer", team: null, location: null, startedOn: d(start), endedOn: end ? d(end) : null, endReason: end ? "SWITCH" : null, notes: null });
const rev = (id: string, emp: string, on: string, base: string, net: string | null = null) => new CompensationRevision({ id, employmentId: emp, effectiveOn: d(on), kind: "APPRAISAL", titleAtRevision: null, ctcTotal: null, inHand: { ...NO_IN_HAND, net: net ? inr(net) : null }, components: [compensationComponent({ kind: "BASE", annual: inr(base) })], notes: null });
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };

section("mid-year switch");
const employments = [job("A", "Alpha", "2023-04-01", "2024-09-30"), job("B", "Beta", "2024-10-01", null)];
const revisions = [rev("a1", "A", "2023-04-01", "1000000", "70000"), rev("b1", "B", "2024-10-01", "1500000", "100000")];
const view = buildCareerView({ employments, revisions, overlaps: [] }, d("2026-12-23"), parseQuery({}));
check("current CTC is the new job's", view.kpis.currentCtc, "₹15,00,000");
check("last hike is a switch at 50%", view.kpis.lastHike, "50.0%");
checkTrue("the hike bar for the switch is marked", view.hike.bars.length === 1 && view.hike.bars[0].marked);
check("one bar per FY with pay at year end", view.ctc.rows.map((r) => r.label).join(","), "FY 2023-24,FY 2024-25,FY 2025-26,FY 2026-27");
checkTrue("the switch FY shows the new rate annualised", view.ctc.summary.includes("FY 2024-25 ₹15.00L"));
const earned = buildCareerView({ employments, revisions, overlaps: [] }, d("2026-12-23"), parseQuery({ basis: "earned" }));
checkTrue("earned FY24-25 blends both rates", earned.ctc.summary.includes("FY 2024-25 ₹12.49L"));
checkTrue("the current FY is partial", earned.ctc.rows.at(-1)!.partial);
check("in-hand step line has two steps", view.inhand.dots.length, 2);
check("timeline has two bands", view.timeline.bands.length, 2);
check("jobs list newest first", view.employments.map((e) => e.title).join(","), "Beta,Alpha");

section("partial state");
const single = buildCareerView({ employments: [employments[0]], revisions: [revisions[0]], overlaps: [] }, d("2026-12-23"), parseQuery({}));
checkTrue("one revision: growth reads needs two", single.partial && typeof single.kpis.lastHike !== "string");
check("CAGR refused with a reason", typeof single.kpis.cagr === "string" ? "shown" : single.kpis.cagr.reason, "Needs two pay changes with a base pay line.");

section("forms");
const e = parseEmploymentForm(fd({ employerName: "Acme", role: "SDE", startedOn: "2025-04-01", endedOn: "2025-03-01" }));
checkTrue("end before start refused at the form", !e.ok && "endedOn" in e.fieldErrors);
const r = parseRevisionForm(fd({ employmentId: "A", effectiveOn: "2025-04-01", kind: "JOINING", ctcTotal: "1500000.50" }));
checkTrue("quick-add with only total parses", r.ok && r.fields.ctcTotal?.minor === 150000050n && r.fields.components.length === 0);
const r2 = parseRevisionForm(fd({ employmentId: "A", effectiveOn: "2025-04-01", kind: "JOINING", c_BASE: "1000000", c_JOINING_BONUS: "50000", grantValue: "400000", vestingYears: "4", cliffMonths: "12" }));
checkTrue("breakdown parses; bonus one-time; ESOP derived", r2.ok && r2.fields.components.length === 3 && r2.fields.components.some((c) => c.isOneTime) && r2.fields.components.some((c) => c.equity?.vestingStartOn.toISO() === "2025-04-01"));
checkTrue("neither total nor breakdown refused", !parseRevisionForm(fd({ employmentId: "A", effectiveOn: "2025-04-01", kind: "JOINING" })).ok);
checkTrue("1.5 paise refused (no float rounding)", !parseRevisionForm(fd({ employmentId: "A", effectiveOn: "2025-04-01", kind: "JOINING", ctcTotal: "1.505" })).ok);
const live = liveFormFigures({ ctcTotal: "1200000", c_BASE: "1000000", gross: "100000", tds: "10000", net: "89000" });
check("live Unallocated", live.unallocated, "₹2,00,000");
check("live in-hand gap", live.gap, "−₹1,000");

section("end-of-job and promotion rules (owner feedback 2026-12-23)");
checkTrue("current job: end fields ignored", (() => { const x = parseEmploymentForm(fd({ employerName: "Acme", role: "SDE", startedOn: "2025-04-01", current: "on", endedOn: "2025-06-01", endReason: "SWITCH" })); return x.ok && x.fields.endedOn === null && x.fields.endReason === null; })());
checkTrue("left date without reason refused", (() => { const x = parseEmploymentForm(fd({ employerName: "Acme", role: "SDE", startedOn: "2025-04-01", endedOn: "2025-06-01" })); return !x.ok && "endReason" in x.fieldErrors; })());
checkTrue("reason without left date refused", (() => { const x = parseEmploymentForm(fd({ employerName: "Acme", role: "SDE", startedOn: "2025-04-01", endReason: "SWITCH" })); return !x.ok && "endedOn" in x.fieldErrors; })());
checkTrue("promotion needs a new title", (() => { const x = parseRevisionForm(fd({ employmentId: "A", effectiveOn: "2025-04-01", kind: "PROMOTION", ctcTotal: "100" })); return !x.ok && "titleAtRevision" in x.fieldErrors; })());
checkTrue("appraisal needs no title", parseRevisionForm(fd({ employmentId: "A", effectiveOn: "2025-04-01", kind: "APPRAISAL", ctcTotal: "100" })).ok);
check("current job reads Present", view.employments[0].dates.endsWith("Present") && view.employments[0].current, true);
check("latest title shown on the card", view.employments[0].latestTitle, "Engineer");
checkTrue("no blank option in career selects", !/<option value="">/.test(readFileSync("app/(root)/earnings/career/career-forms.tsx", "utf8")));

section("source rules");
const dir = "app/(root)/earnings/career";
const sources = readdirSync(dir).map((f) => readFileSync(`${dir}/${f}`, "utf8")).join("\n");
checkTrue("no raw hex colours", !/#[0-9a-f]{3,8}\b/i.test(sources.replace(/href="#[\w-]+"/g, "").replace(/href=\{?"#[\w-]+"/g, "").replace(/id="[\w-]+"/g, "")));
checkTrue("no hand-rolled <button> or <input type=text>", !/<button\b/.test(sources) && !/<input (?!type="hidden")/.test(sources));
checkTrue("every chart goes through ChartPanel", (sources.match(/<svg /g) ?? []).length <= (sources.match(/ChartPanel/g) ?? []).length + 2);
done();
