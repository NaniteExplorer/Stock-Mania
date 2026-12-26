/**
 * P12 — for-whom rules, salary-to-salary cycles, register memo/duplicate hint, the
 * cycles use case (net worth read-only, unknown reasons, owner scoping, no writer),
 * the view model (masking, signed saved) and the CSV export. Made-up figures.
 */
import { readFileSync } from "node:fs";
import { UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { beneficiaryKey, validateForWhom, validateJournalEntry, type JournalEntryInput, type MoneyJournalEntry, type MoneyJournalRepository } from "@/domain/money-journal";
import { buildSalaryCycles, registerDuplicateIds, registerMemo, type RegisterFact } from "@/domain/salary-cycles";
import { BeneficiarySuggestionsQuery, NW_REASONS, SalaryCyclesQuery, type CycleNetWorthReader, type FamilyRegisterReader } from "@/app/money-journal.usecases";
import { MASK, buildCycleDetail, buildCyclesList, rangeLabel } from "../app/(root)/earnings/journal/cycles/cycles-model";
import { journalCsv, rupeesText } from "../app/(root)/earnings/journal/journal-export";
import { parseJournalForm } from "../app/(root)/earnings/journal/journal-form";
import { RELATIONS, RELATION_LABELS } from "@/domain/family-held";
import { BENEFICIARY_RELATION_LABELS, BENEFICIARY_RELATIONS } from "@/domain/money-journal";
import { BENEFICIARY_RELATION_VALUES } from "@/infra/money-journal-table";
import { check, checkDeep, checkTrue, done, section, throws } from "./harness";

const INR = Currency.INR;
const rs = (rupees: number) => Money.fromMinor(BigInt(rupees) * 100n, INR);
const on = CalendarDate.parse;
const today = on("2026-12-26");
let seq = 0;
const e = (o: Partial<MoneyJournalEntry> & { occurredOn: CalendarDate }): MoneyJournalEntry => ({
  id: `e${String(++seq).padStart(3, "0")}`, direction: "IN", category: "SALARY", title: "t", counterparty: null, note: null,
  gross: rs(100000), tds: null, otherDeductions: null, net: null, tags: [], postingId: null, incomeStreamId: null, physicalAssetId: null,
  forWhom: "SELF", beneficiaryName: null, beneficiaryRelation: null, ...o,
});
const out = (date: string, rupees: number, o: Partial<MoneyJournalEntry> = {}) => e({ occurredOn: on(date), direction: "OUT", category: "GADGET_ELECTRONICS", gross: rs(rupees), ...o });
const fam = (name: string, relation: "PARENT" | "SIBLING" | "CHILD") => ({ forWhom: "FAMILY" as const, beneficiaryName: name, beneficiaryRelation: relation });

section("P12-AC2 for-whom: four combinations");
checkDeep("SELF + nothing ok", validateForWhom({ forWhom: "SELF", beneficiaryName: null, beneficiaryRelation: null }), { forWhom: "SELF", beneficiaryName: null, beneficiaryRelation: null });
throws("SELF + name refused", () => validateForWhom({ forWhom: "SELF", beneficiaryName: "Maa", beneficiaryRelation: null }), "Self entry");
throws("SELF + relation refused", () => validateForWhom({ forWhom: "SELF", beneficiaryName: null, beneficiaryRelation: "PARENT" }), "Self entry");
throws("FAMILY without name refused", () => validateForWhom({ forWhom: "FAMILY", beneficiaryName: "  ", beneficiaryRelation: "PARENT" }), "name is required");
throws("FAMILY without relation refused", () => validateForWhom({ forWhom: "FAMILY", beneficiaryName: "Maa", beneficiaryRelation: null }), "Relation is required");
throws("FAMILY name > 60 refused", () => validateForWhom({ forWhom: "FAMILY", beneficiaryName: "x".repeat(61), beneficiaryRelation: "PARENT" }), "at most 60");
checkDeep("FAMILY trimmed", validateForWhom({ forWhom: "FAMILY", beneficiaryName: "  Maa ", beneficiaryRelation: "PARENT" }), { forWhom: "FAMILY", beneficiaryName: "Maa", beneficiaryRelation: "PARENT" });
check("absent fields read as SELF", validateJournalEntry({ ...e({ occurredOn: on("2026-01-01") }), forWhom: undefined, beneficiaryName: undefined, beneficiaryRelation: undefined } as JournalEntryInput, today).forWhom, "SELF");
checkTrue("relation list mirrors the family register", JSON.stringify([...RELATIONS]) === JSON.stringify([...BENEFICIARY_RELATION_VALUES]));
checkTrue("journal domain relations mirror the register", JSON.stringify([...RELATIONS]) === JSON.stringify([...BENEFICIARY_RELATIONS]));
checkTrue("journal relation labels mirror the register", JSON.stringify(RELATION_LABELS) === JSON.stringify(BENEFICIARY_RELATION_LABELS));

section("P12-AC4 identity");
check("Maa/maa  with PARENT are one", beneficiaryKey(fam("Maa", "PARENT")), beneficiaryKey(fam(" maa ", "PARENT")));
checkTrue("same name, other relation: two", beneficiaryKey(fam("Rani", "SIBLING")) !== beneficiaryKey(fam("Rani", "CHILD")));
check("SELF has no key", beneficiaryKey({ forWhom: "SELF" }), null);

section("P12-AC5 cycles: boundaries, same-day, before-first, open, LONG");
seq = 0;
const s1a = e({ occurredOn: on("2026-09-01"), net: rs(80000), counterparty: "Acme" });
const s1b = e({ occurredOn: on("2026-09-01"), net: rs(20000), counterparty: "Side Co" });
const pre = out("2026-08-15", 5000);
const bonus = e({ occurredOn: on("2026-09-10"), category: "BONUS", net: rs(30000) });
const refund = e({ occurredOn: on("2026-09-12"), category: "REFUND_REIMBURSEMENT", gross: rs(1500) });
const gadget = out("2026-09-20", 60000);
const maa = out("2026-09-21", 10000, { category: "MEDICAL", ...fam("Maa", "PARENT") });
const maa2 = out("2026-09-22", 2500, { category: "GIFT_GIVEN", ...fam(" maa", "PARENT") });
const rani1 = out("2026-09-23", 700, { ...fam("Rani", "SIBLING") });
const rani2 = out("2026-09-24", 300, { ...fam("Rani", "CHILD") });
const s2 = e({ occurredOn: on("2026-10-01"), net: rs(80000) });
const arrears = e({ occurredOn: on("2026-10-05"), category: "ARREARS", net: rs(9000) });
const big = out("2026-10-06", 120000);
const s3 = e({ occurredOn: on("2026-11-20"), net: rs(80000) });   // 50-day gap after 1 Oct → LONG
const book = buildSalaryCycles([s3, big, arrears, s2, rani2, rani1, maa2, maa, gadget, refund, bonus, pre, s1b, s1a], today);
check("three cycles (same-day salaries share one)", book.cycles.length, 3);
const [c1, c2, c3] = book.cycles;
check("c1 key = start ISO", c1.key, "2026-09-01");
check("c1 end = day before next salary", c1.end.toISO(), "2026-09-30");
check("c1 days", c1.days, 30);
check("c1 salary income sums both same-day salaries", c1.salaryIncome.toString(), rs(100000).toString());
check("bonus is other earnings, inside the cycle", c1.otherEarnings.toString(), rs(30000).toString());
check("income = salary + other earnings", c1.income.toString(), rs(130000).toString());
check("refund is other money in, not income", c1.otherMoneyIn.toString(), rs(1500).toString());
check("c1 spent", c1.spent.toString(), rs(73500).toString());
check("c1 saved signed", c1.saved.toString(), rs(56500).toString());
checkDeep("employers", c1.employers, ["Acme", "Side Co"]);
check("bonus never opens a cycle; arrears land in c2", c2.otherEarnings.toString(), rs(9000).toString());
check("c2 saved negative, not clamped", c2.saved.toString(), rs(80000 + 9000 - 120000).toString());
check("c2 runs 1 Oct – 19 Nov", `${c2.start.toISO()}..${c2.end.toISO()}`, "2026-10-01..2026-11-19");
checkTrue("c2 is LONG (> 45 days)", c2.long && c2.days === 50);
checkTrue("c1 not LONG", !c1.long);
checkTrue("last cycle open to today", c3.open && c3.end.toISO() === "2026-12-26" && !c1.open);
checkTrue("open cycle of 37 days not LONG", c3.days === 37 && !c3.long);
check("before first salary holds the pre-salary spend", book.beforeFirstSalary?.entries.length, 1);
check("before first salary ends the day before", book.beforeFirstSalary?.end.toISO(), "2026-08-31");

section("P12-AC6 splits sum exactly");
const whomSum = c1.byWhom.reduce((t, w) => t + w.total.minor, 0n);
const catSum = c1.byCategory.reduce((t, k) => t + k.total.minor, 0n);
check("for-whom split sums to spent (bigint)", whomSum, c1.spent.minor);
check("category split sums to spent (bigint)", catSum, c1.spent.minor);
check("Self first", c1.byWhom[0].label, "Self");
check("Maa merged across case/space", c1.byWhom[1].total.toString(), rs(12500).toString());
checkDeep("same name, two relations: suffixed", c1.byWhom.slice(2).map((w) => w.label), ["Rani (Sibling)", "Rani (Child)"]);
check("family permille", c1.familyPermille, Number((rs(13500).minor * 1000n) / rs(73500).minor));
check("IN for-whom not split (OD7)", buildSalaryCycles([e({ occurredOn: on("2026-12-01"), ...fam("Maa", "PARENT") })], today).cycles[0].byWhom.length, 0);

section("no salary at all");
const none = buildSalaryCycles([out("2026-12-01", 100)], today);
checkTrue("no cycles; all before first salary", none.cycles.length === 0 && none.beforeFirstSalary?.end.toISO() === "2026-12-26");
checkTrue("empty journal", buildSalaryCycles([], today).cycles.length === 0 && buildSalaryCycles([], today).beforeFirstSalary === null);

section("24 cycles, deterministic");
const many: MoneyJournalEntry[] = [];
for (let m = 0; m < 24; m++) many.push(e({ occurredOn: on("2024-12-01").plusMonths(m) }));
const manyBook = buildSalaryCycles([...many].reverse(), today);
checkTrue("24 cycles in order", manyBook.cycles.length === 24 && manyBook.cycles.every((c, i) => i === 0 || c.start.isAfter(manyBook.cycles[i - 1].start)));

section("P12-AC9 register memo + duplicate hint");
const reg: RegisterFact[] = [
  { id: "r1", on: on("2026-09-23"), cost: rs(10000), charges: rs(0) },
  { id: "r2", on: on("2026-09-05"), cost: rs(2000), charges: rs(500) },
  { id: "r3", on: on("2026-10-02"), cost: rs(1), charges: rs(0) },
];
const memo = registerMemo(reg, c1.start, c1.end);
checkTrue("memo counts only records in the window", memo.count === 2 && memo.total.toString() === rs(12500).toString());
check("memo never changes journal spent", c1.spent.toString(), rs(73500).toString());
checkDeep("FAMILY OUT same amount within 3 days → hint", registerDuplicateIds(maa, reg), ["r1"]);
checkDeep("cost + charges also matches", registerDuplicateIds(out("2026-09-07", 2500, fam("Maa", "PARENT")), reg), ["r2"]);
checkDeep("SELF OUT never hinted", registerDuplicateIds(out("2026-09-23", 10000), reg), []);
checkDeep("outside ±3 days not hinted", registerDuplicateIds(out("2026-09-28", 10000, fam("Maa", "PARENT")), reg), []);

section("use case: NW read-only, unknown reasons, owner scoping");
const owner = UserId.from("owner"), other = UserId.from("other");
const entries = [s1a, s1b, gadget, maa, s2, big, s3];
const repo: MoneyJournalRepository = {
  find: async () => null,
  list: async (u) => (u.value === owner.value ? entries : []),
  removed: async () => [],
  ledgerFacts: async () => ({ linked: new Map(), movements: [] }),
};
const nwCalls: string[] = [];
const nw = (first: string | null, fail = false): CycleNetWorthReader => ({
  firstActivityOn: async () => (first ? on(first) : null),
  netWorthAsOf: async (_u, d) => { nwCalls.push(d.toISO()); if (fail) throw new Error("db down"); return rs(Number(d.toISO().slice(5, 7)) * 1000); },
});
const register: FamilyRegisterReader = { live: async (u) => (u.value === owner.value ? reg.map((r) => ({ ...r, name: "Maa", relation: "PARENT" })) : []) };
const brokenRegister: FamilyRegisterReader = { live: async () => { throw new Error("no table"); } };

(async () => {
  const q = new SalaryCyclesQuery(repo, nw("2026-09-15"), register);
  const v = await q.execute({ userId: owner, asOf: today });
  check("newest first", v.rows[0].cycle.key, "2026-11-20");
  const first = v.rows[v.rows.length - 1];
  check("start before first transaction → unknown with reason", first.nwStart.kind === "unknown" ? first.nwStart.reason : "known", NW_REASONS.beforeFirst);
  check("end after first transaction → known", first.nwEnd.kind, "known");
  check("NW start includes the start day (as of start, inclusive)", nwCalls.includes("2026-10-01"), true);
  check("register memo attached", v.rows[2].register?.count, 2);
  checkTrue("journal spent unchanged by NW or register", v.rows[2].cycle.spent.toString() === rs(70000).toString());

  const none = await new SalaryCyclesQuery(repo, nw(null), register).execute({ userId: owner, asOf: today });
  check("no accounts → unknown", none.rows[0].nwEnd.kind === "unknown" ? none.rows[0].nwEnd.reason : "", NW_REASONS.noAccounts);
  const failed = await new SalaryCyclesQuery(repo, nw("2020-01-01", true), brokenRegister).execute({ userId: owner, asOf: today });
  checkTrue("ledger read fails → partial, page still renders", failed.rows.length === 3 && failed.rows.every((r) => r.nwStart.kind === "unknown"));
  checkTrue("register fails → memo absent, flagged", failed.registerUnavailable && failed.rows.every((r) => r.register === null));

  const detail = await q.detail({ userId: owner, asOf: today, key: "2026-09-01" });
  checkTrue("detail found", detail !== null);
  checkDeep("detail duplicate hint for Maa", [...(detail?.registerHints.keys() ?? [])], [maa.id]);
  check("detail prev/next", `${detail?.previousKey}|${detail?.nextKey}`, "null|2026-10-01");
  check("another owner's cycle key → not found", await q.detail({ userId: other, asOf: today, key: "2026-09-01" }), null);
  check("unknown key → not found", await q.detail({ userId: owner, asOf: today, key: "2026-09-02" }), null);
  check("malformed key → not found", await q.detail({ userId: owner, asOf: today, key: "../x" }), null);

  section("view model: masking, signed saved, unknown NW");
  const list = buildCyclesList(v, false);
  check("eyebrow", list.cycles[2].eyebrow, "Cycle · 1 Sept – 30 Sept 2026 · 30 days".replace("Sept", "Sep").replace("Sept", "Sep"));
  checkTrue("OPEN chip on current, LONG on long", list.cycles[0].chips.some((c) => c.label === "Open") && list.cycles[1].chips.some((c) => c.label === "Long"));
  checkTrue("negative saved uses U+2212", list.cycles[1].saved.startsWith("−"));
  checkTrue("unknown NW keeps its reason", typeof list.cycles[2].nwStart !== "string");
  const masked = buildCyclesList(v, true);
  checkTrue("masked hides amounts", [masked.cycles[0].saved, masked.cycles[0].income, masked.cycles[0].spent, masked.cycles[0].familyShare].every((x) => x === MASK));
  check("masked hides known NW", masked.cycles[2].nwEnd, MASK);
  check("masked hides the chart", masked.chart.length, 0);
  const dm = buildCycleDetail(detail!, true);
  checkTrue("masked detail keeps names", dm.byWhom.some((w) => w.label === "Maa") && dm.entries.some((x) => x.forWhom === "Maa · Parent"));
  checkTrue("masked detail hides every amount", dm.entries.every((x) => x.amount === MASK) && dm.figures.income === MASK && dm.byWhom.every((w) => w.amount === MASK));
  const d = buildCycleDetail(detail!, false);
  checkTrue("ΔNW unknown when start unknown", typeof d.figures.nwDelta !== "string");
  checkTrue("register memo text + link", d.register !== null && d.register.href === "/family?from=2026-09-01&to=2026-09-30" && d.register.text.startsWith("Family register (posted to your accounts):"));
  check("hint wording", d.entries.find((x) => x.id === maa.id)?.hint, "Possible duplicate of a family register record");
  check("range across years", rangeLabel(on("2025-12-20"), on("2026-01-19")), "20 Dec 2025 – 19 Jan 2026");

  section("suggestions");
  const sug = await new BeneficiarySuggestionsQuery({ beneficiaries: async () => [{ name: "maa ", relation: "PARENT" }, { name: "Rani", relation: "SIBLING" }, { name: "X", relation: "BOGUS" }] }, register).execute({ userId: owner });
  checkDeep("deduped by identity, register first, bad relation dropped", sug.map((s) => `${s.name}|${s.relation}`), ["Maa|PARENT", "Rani|SIBLING"]);

  section("P4 form parse");
  const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, val] of Object.entries({ occurredOn: "2026-12-01", direction: "OUT", category: "MEDICAL", gross: "1000", ...o })) f.set(k, val); return f; };
  const famOk = parseJournalForm(fd({ forWhom: "FAMILY", beneficiaryName: " Maa ", beneficiaryRelation: "PARENT" }));
  checkTrue("family parsed", famOk.ok && famOk.input.forWhom === "FAMILY" && famOk.input.beneficiaryRelation === "PARENT");
  const famBad = parseJournalForm(fd({ forWhom: "FAMILY" }));
  checkTrue("family without name/relation → field errors", !famBad.ok && Boolean(famBad.fieldErrors.beneficiaryName) && Boolean(famBad.fieldErrors.beneficiaryRelation));
  const selfLeft = parseJournalForm(fd({ forWhom: "SELF", beneficiaryName: "Maa", beneficiaryRelation: "PARENT" }));
  checkTrue("self ignores leftover name", selfLeft.ok && selfLeft.input.beneficiaryName === null && selfLeft.input.beneficiaryRelation === null);
  const legacy = parseJournalForm(fd({}));
  checkTrue("no forWhom field → SELF", legacy.ok && legacy.input.forWhom === "SELF");

  section("P12-AC12 export");
  const csv = journalCsv([maa, s1a]);
  const [header, row] = csv.split("\r\n");
  checkTrue("header carries the for-whom columns", header.includes("for_whom,beneficiary_name,beneficiary_relation"));
  checkTrue("row carries FAMILY,Maa,PARENT", row.includes(",FAMILY,Maa,PARENT,"));
  check("exact rupee text", rupeesText(1234567n), "12345.67");
  check("formula defused", journalCsv([out("2026-09-01", 1, { title: "=cmd" })]).split("\r\n")[1].includes(`"'=cmd"`), true);

  section("P12-AC10 the cycle use case holds no writer");
  const src = readFileSync("src/app/money-journal.usecases.ts", "utf8");
  const cls = src.slice(src.indexOf("export class SalaryCyclesQuery"), src.indexOf("export class BeneficiarySuggestionsQuery"));
  checkTrue("no writer in SalaryCyclesQuery", !/Writer|\.create\(|\.update\(|\.tombstone\(|\.restore\(|insert|delete/i.test(cls.replace(/deleted/gi, "")));
  const readers = readFileSync("src/infra/money-journal-readers.ts", "utf8");
  checkTrue("readers only read", !/\.(insert|update|delete)\(/.test(readers));
  done();
})();
