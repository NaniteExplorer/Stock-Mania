/**
 * Lifetime money journal — domain rules, aggregates, hints, form parsing and the
 * view model's wording. Made-up figures throughout.
 */
import { Currency, Money } from "@/core/money";
import { Count } from "@/core/units";
import { CalendarDate, FinancialYear } from "@/core/time";
import {
  byCategory,
  byFinancialYear,
  derivedNet,
  effectiveNet,
  filterEntries,
  ledgerHint,
  lifetimeTotals,
  majorSpendRatio,
  netGap,
  normaliseTags,
  topSpends,
  unrecordedYears,
  validateJournalEntry,
  type JournalEntryInput,
  type LedgerMovementFact,
  type MoneyJournalEntry,
} from "@/domain/money-journal";
import { parseJournalForm } from "../app/(root)/earnings/journal/journal-form";
import { amountText, barPercent, buildJournalView, humanDate, parseFilter } from "../app/(root)/earnings/journal/journal-model";
import { JournalOverviewQuery } from "@/app/money-journal.usecases";
import { UserId } from "@/core/kernel";
import { check, checkDeep, checkTrue, done, section, throws } from "./harness";

const INR = Currency.INR;
const rs = (rupees: number) => Money.fromMinor(BigInt(rupees) * 100n, INR);
const on = CalendarDate.parse;
const today = on("2026-12-23");
let seq = 0;
const entry = (overrides: Partial<JournalEntryInput> = {}): MoneyJournalEntry => ({
  id: `e${++seq}`, occurredOn: on("2025-05-01"), direction: "IN", category: "SALARY", title: "Salary", counterparty: null, note: null,
  gross: rs(100000), tds: null, otherDeductions: null, net: null, tags: [], postingId: null, incomeStreamId: null, physicalAssetId: null,
  ...overrides,
});

section("validation");
const ok = validateJournalEntry(entry({ title: "  Salary May  ", tags: [" Work ", "work", "ACME"] }), today);
check("title trimmed", ok.title, "Salary May");
checkDeep("tags normalised and de-duplicated", ok.tags, ["work", "acme"]);
throws("category of the other direction is refused", () => validateJournalEntry(entry({ direction: "OUT", category: "SALARY" }), today), "money-in category");
throws("OUT category on IN refused", () => validateJournalEntry(entry({ category: "GADGET_ELECTRONICS" }), today), "money-out category");
throws("deductions above gross refused", () => validateJournalEntry(entry({ tds: rs(60000), otherDeductions: rs(50000) }), today), "cannot exceed the gross");
throws("negative refused", () => validateJournalEntry(entry({ gross: rs(-1) }), today), "cannot be negative");
throws("non-INR refused", () => validateJournalEntry(entry({ gross: Money.fromMinor(100n, Currency.USD) }), today), "INR");
throws("future date refused", () => validateJournalEntry(entry({ occurredOn: on("2026-12-24") }), today), "future");
throws("both links refused", () => validateJournalEntry(entry({ postingId: "p", incomeStreamId: "s" }), today), "not both");
throws("income stream on a spend refused", () => validateJournalEntry(entry({ direction: "OUT", category: "TRAVEL", incomeStreamId: "s" }), today), "Only money in");
throws("deductions on a spend refused", () => validateJournalEntry(entry({ direction: "OUT", category: "TRAVEL", tds: rs(1) }), today), "money in only");
throws("blank title refused", () => validateJournalEntry(entry({ title: "   " }), today), "Title is required");
throws("too many tags", () => normaliseTags(Array.from({ length: 11 }, (_, i) => `t${i}`)), "At most 10");
checkTrue("deductions equal to gross allowed", validateJournalEntry(entry({ tds: rs(100000) }), today).tds !== null);

section("net amount: derived when blank; both kept when they disagree");
const withTds = entry({ tds: rs(10000), otherDeductions: rs(2000) });
check("derived net", derivedNet(withTds).minor, 8800000n);
check("effective = derived when blank", effectiveNet(withTds).minor, 8800000n);
check("no gap when blank", netGap(withTds), null);
const stated = entry({ tds: rs(10000), net: rs(87000) });
check("effective = stated", effectiveNet(stated).minor, 8700000n);
check("gap shown (U+2212 later)", netGap(stated)!.minor, -300000n);
check("agreeing net has no gap", netGap(entry({ tds: rs(10000), net: rs(90000) })), null);
const huge = entry({ gross: Money.fromMinor(9007199254740993n, INR) });
check("bigint beyond 2^53 kept exact", effectiveNet(huge).minor, 9007199254740993n);

section("FY derivation, aggregates, earned vs not earned");
const entries = [
  entry({ occurredOn: on("2023-03-31"), gross: rs(50000) }),                                   // FY 2022-23
  entry({ occurredOn: on("2023-04-01"), gross: rs(100000), tds: rs(10000) }),                  // FY 2023-24
  entry({ occurredOn: on("2024-02-10"), direction: "OUT", category: "GADGET_ELECTRONICS", gross: rs(45000), title: "Laptop" }),
  entry({ occurredOn: on("2024-03-01"), category: "REFUND_REIMBURSEMENT", gross: rs(5000) }), // not earned
  entry({ occurredOn: on("2025-06-01"), gross: rs(120000) }),                                  // FY 2025-26 (2024-25 unrecorded)
  entry({ occurredOn: on("2025-07-01"), category: "ASSET_SALE", gross: rs(300000) }),         // not earned
  entry({ occurredOn: on("2025-08-01"), category: "PF_WITHDRAWAL", gross: rs(80000) }),       // not earned
  entry({ occurredOn: on("2025-09-01"), direction: "OUT", category: "VEHICLE", gross: rs(600000), title: "Car", tags: ["big"] }),
];
const life = lifetimeTotals(entries);
check("received gross", life.receivedGross.minor, rs(655000).minor);
check("received TDS", life.receivedTds.minor, rs(10000).minor);
check("received net", life.receivedNet.minor, rs(645000).minor);
check("earned net excludes refund/asset sale/PF", life.earnedNet.minor, rs(260000).minor);
check("spent", life.spent.minor, rs(645000).minor);
check("ratio", majorSpendRatio(life.spent, life.earnedNet)!.scaled, 248076923n);
check("ratio over nothing is null, not 0%", majorSpendRatio(rs(10), Money.zero(INR)), null);
const years = byFinancialYear(entries);
checkDeep("only recorded years", years.map((y) => y.fy.label), ["2022-23", "2023-24", "2025-26"]);
check("31 March is the previous FY", years[0].earnedNet.minor, rs(50000).minor);
check("1 April starts the new FY", years[1].earnedNet.minor, rs(90000).minor);
check("YoY between adjacent recorded years", years[1].earnedYoY!.scaled, 80000000n);
check("no YoY across an unrecorded year", years[2].earnedYoY, null);
checkDeep("unrecorded years listed", unrecordedYears(years).map((f) => f.label), ["2024-25"]);
checkDeep("by category OUT", byCategory(entries, "OUT").map((c) => c.category), ["VEHICLE", "GADGET_ELECTRONICS"]);
checkDeep("top spends", topSpends(entries, Count(1)).map((e) => e.title), ["Car"]);
check("filter by FY", filterEntries(entries, { fy: FinancialYear.parse("2025-26") }).length, 4);
check("filter by tag", filterEntries(entries, { tag: "BIG" }).length, 1);
check("filter by query", filterEntries(entries, { query: "lap" }).length, 1);

section("ledger hints (advisory)");
const mv = (id: string, date: string, rupees: number, isReversed = false): LedgerMovementFact => ({ postingId: id, on: on(date), amount: rs(rupees), isReversed });
const plain = entry({ occurredOn: on("2025-06-10"), gross: rs(100000), tds: rs(10000) });
checkDeep("same net within 3 days → possible duplicate", ledgerHint(plain, new Map(), [mv("p1", "2025-06-13", 90000)]), { kind: "possible-duplicate", postingIds: ["p1"] });
checkDeep("4 days away → none", ledgerHint(plain, new Map(), [mv("p1", "2025-06-14", 90000)]), { kind: "none" });
checkDeep("reversed movement is not a duplicate", ledgerHint(plain, new Map(), [mv("p1", "2025-06-10", 90000, true)]), { kind: "none" });
const linked = entry({ postingId: "p9" });
checkDeep("linked live → also in ledger", ledgerHint(linked, new Map([["p9", mv("p9", "2025-05-01", 100000)]]), []), { kind: "also-in-ledger", via: "posting" });
checkDeep("linked reversed → warning", ledgerHint(linked, new Map([["p9", mv("p9", "2025-05-01", 100000, true)]]), []), { kind: "linked-reversed", postingId: "p9" });
checkDeep("linked gone → warning", ledgerHint(linked, new Map(), []), { kind: "linked-missing", postingId: "p9" });
checkDeep("income stream link → also in ledger", ledgerHint(entry({ incomeStreamId: "s" }), new Map(), []), { kind: "also-in-ledger", via: "income-stream" });

section("form parsing");
const form = (fields: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };
const parsed = parseJournalForm(form({ occurredOn: "2025-04-01", direction: "IN", category: "BONUS", gross: "150000.50" }));
checkTrue("quick-add needs only four fields", parsed.ok);
if (parsed.ok) {
  check("amount exact", parsed.input.gross.minor, 15000050n);
  check("title defaults to category", parsed.input.title, "Bonus");
  check("blank TDS is null, not zero", parsed.input.tds, null);
}
const mismatch = parseJournalForm(form({ occurredOn: "2025-04-01", direction: "OUT", category: "BONUS", gross: "1" }));
checkTrue("category/direction mismatch is a field error", !mismatch.ok && "category" in mismatch.fieldErrors);
const family = parseJournalForm(form({ occurredOn: "2025-06-01", direction: "OUT", category: "FAMILY_SUPPORT", gross: "20000" }));
checkTrue("family support is an OUT category", family.ok);
if (family.ok) check("family support title defaults to its label", family.input.title, "Family support");
const familyIn = parseJournalForm(form({ occurredOn: "2025-06-01", direction: "IN", category: "FAMILY_SUPPORT", gross: "1" }));
checkTrue("family support as IN is a field error", !familyIn.ok && "category" in familyIn.fieldErrors);
const badDate = parseJournalForm(form({ occurredOn: "2025-02-30", direction: "IN", category: "BONUS", gross: "1" }));
checkTrue("impossible date refused", !badDate.ok);
const floaty = parseJournalForm(form({ occurredOn: "2025-04-01", direction: "IN", category: "BONUS", gross: "1.234" }));
checkTrue("three decimals refused", !floaty.ok);

section("view model wording");
const repo = {
  find: async () => null, removed: async () => [], list: async () => entries,
  ledgerFacts: async () => { throw new Error("ledger down"); },
};
const overview = await new JournalOverviewQuery(repo).execute({ userId: UserId.from("u"), filter: {}, asOf: today });
checkTrue("ledger failure degrades to partial, not error", overview.hintsUnavailable);
const noHints = await new JournalOverviewQuery(repo).execute({ userId: UserId.from("u"), filter: {}, asOf: today, withHints: false });
checkTrue("withHints:false never reads the ledger", !noHints.hintsUnavailable && noHints.rows.every((r) => r.hint.kind === "none"));
const view = buildJournalView(overview, parseFilter({}));
check("en-IN grouping", view.lifetime.receivedNet, "₹6,45,000");
checkTrue("fy summary names unrecorded year", view.fySummary.includes("FY 2024-25") && view.fySummary.includes("unrecorded"));
const spendRow = view.rows.find((r) => r.title === "Car")!;
check("spend uses U+2212", spendRow.amount, "\u2212₹6,00,000");
const gapRow = buildJournalView({ ...overview, rows: [{ entry: stated, hint: { kind: "none" } }] }, {}).rows[0];
check("gap shown signed", gapRow.gap, "\u2212₹3,000");
checkTrue("ratio formula visible", view.ratioFormula.includes("÷"));
check("unknown filter values ignored", parseFilter({ dir: "SIDEWAYS", cat: "NOPE", fy: "garbage" }).direction, undefined);

check("human date", humanDate(on("2025-05-23")), "23 May 2025");
check("bar percent half", barPercent(rs(50), rs(100)), 50);
check("bar percent capped", barPercent(rs(300), rs(100)), 100);
check("bar percent of zero whole", barPercent(rs(5), rs(0)), 0);
checkTrue("rows show human dates", /^\d{1,2} [A-Z][a-z]{2} \d{4}$/.test(spendRow.on) && /^\d{4}-\d{2}-\d{2}$/.test(spendRow.iso));
checkTrue("left after spends is received less spends, no duplicate of hero", view.lifetime.left !== view.lifetime.receivedNet);
check("left after spends = received − spends", view.lifetime.left, view.lifetime.spentFull === "₹6,45,000" ? "₹0" : "mismatch");
check("spent bar of received", view.lifetime.spentBar, 100);
checkTrue("fy bars within 0–100", view.years.every((y) => y.earnedBar >= 0 && y.earnedBar <= 100 && y.spentBar <= 100));
checkTrue("top spend bar is 100", view.topSpends.length === 0 || view.topSpends[0].bar === 100);


section("edit: links ride along, amounts round-trip");
const edited = parseJournalForm(form({ occurredOn: "2026-01-14", direction: "OUT", category: "MEDICAL", gross: "67000", forWhom: "FAMILY", beneficiaryName: "Maa", beneficiaryRelation: "PARENT", postingId: "p-1", physicalAssetId: "" }));
checkTrue("edit form parses", edited.ok);
if (edited.ok) {
  check("posting link kept", edited.input.postingId, "p-1");
  check("blank link stays null", edited.input.physicalAssetId, null);
  check("for whom changes to family", edited.input.forWhom, "FAMILY");
}
const addOnly = parseJournalForm(form({ occurredOn: "2025-04-01", direction: "IN", category: "BONUS", gross: "1" }));
check("add form without link fields has no links", addOnly.ok && addOnly.input.postingId, null);
check("amount text, whole rupees", amountText(Money.fromRupees("67000", Currency.INR)), "67000");
check("amount text, paise kept", amountText(Money.fromRupees("1500.05", Currency.INR)), "1500.05");
check("amount text, not stated is blank", amountText(null), "");

done();
