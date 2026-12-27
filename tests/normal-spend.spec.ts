/**
 * Normal spend per salary cycle and the spend breakdown (lifetime-money-journal.md,
 * Amendment 2026-12-27, D-NS1..D-NS5). Pure formula, tag switches, neutral spends,
 * unknown reasons, the pie (ranges, left-out cycles), the use case wiring, the view
 * model (mask, range parsing) and the read-only ledger reader on a migrated libSQL file.
 * Made-up figures.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { UserId, newUuid } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { MoneyJournalEntry, MoneyJournalRepository } from "@/domain/money-journal";
import { buildSalaryCycles } from "@/domain/salary-cycles";
import { FUNDED_TAG, LENT_TAG, isEarnedIn, normalSpend, rangeSpend, runningTotal, spendBreakdown, treatmentOf, type BookChangeDay, type BookFigure, type NormalSpendLedgerReader } from "@/domain/normal-spend";
import { SalaryCyclesQuery, type CycleNetWorthReader, type FamilyRegisterReader } from "@/app/money-journal.usecases";
import { MASK, buildCycleDetail, buildCyclesList, parseSpendRange } from "../app/(root)/earnings/journal/cycles/cycles-model";
import * as schema from "@/infra/db/schema";
import { DrizzleNormalSpendLedgerReader } from "@/infra/money-journal-readers";
import { check, checkTrue, done, section } from "./harness";

const INR = Currency.INR;
const rs = (rupees: number) => Money.fromMinor(BigInt(rupees) * 100n, INR);
const on = CalendarDate.parse;
const today = on("2026-12-27");
let seq = 0;
const e = (o: Partial<MoneyJournalEntry> & { occurredOn: CalendarDate }): MoneyJournalEntry => ({
  id: `n${String(++seq).padStart(3, "0")}`, direction: "IN", category: "SALARY", title: "t", counterparty: null, note: null,
  gross: rs(100000), tds: null, otherDeductions: null, net: null, tags: [], postingId: null, incomeStreamId: null, physicalAssetId: null,
  forWhom: "SELF", beneficiaryName: null, beneficiaryRelation: null, ...o,
});
const out = (date: string, rupees: number, o: Partial<MoneyJournalEntry> = {}) => e({ occurredOn: on(date), direction: "OUT", category: "GADGET_ELECTRONICS", gross: rs(rupees), ...o });
const known = (rupees: number): BookFigure => ({ kind: "known", value: rs(rupees) });
const day = (date: string, income: number, book: number): BookChangeDay => ({ on: on(date), investmentIncome: rs(income), otherBookChanges: rs(book) });

section("treatment: defaults, tags, neutral");
check("gadget is major", treatmentOf(out("2026-10-02", 1), false).treatment, "MAJOR");
check("medical is major (owner default)", treatmentOf(out("2026-10-02", 1, { category: "MEDICAL" }), false).treatment, "MAJOR");
check("family support is normal (owner default)", treatmentOf(out("2026-10-02", 1, { category: "FAMILY_SUPPORT" }), false).treatment, "NORMAL");
check("#normal switches a major spend", treatmentOf(out("2026-10-02", 1, { tags: ["normal"] }), false).treatment, "NORMAL");
check("#major switches family support", treatmentOf(out("2026-10-02", 1, { category: "FAMILY_SUPPORT", tags: ["major"] }), false).treatment, "MAJOR");
check("asset-linked spend with a linked purchase is neutral, whatever the tag", treatmentOf(out("2026-10-02", 1, { category: "VEHICLE", physicalAssetId: "car", tags: ["major"] }), false, new Set(["car"])).treatment, "NEUTRAL");
check("QA-D2: asset-linked spend without a linked purchase is major (book net worth did drop)", treatmentOf(out("2026-10-02", 1, { category: "VEHICLE", physicalAssetId: "car" }), false, new Set()).treatment, "MAJOR");
check("loan prepayment with a ledger loan is neutral", treatmentOf(out("2026-10-02", 1, { category: "LOAN_REPAYMENT_LUMP" }), true).treatment, "NEUTRAL");
check("loan prepayment without a ledger loan is major", treatmentOf(out("2026-10-02", 1, { category: "LOAN_REPAYMENT_LUMP" }), false).treatment, "MAJOR");

section("D-NS1 formula, exact");
seq = 0;
const sal1 = e({ occurredOn: on("2026-10-01"), net: rs(100000) });
const bonus = e({ occurredOn: on("2026-10-15"), category: "BONUS", net: rs(50000) });
const interestJ = e({ occurredOn: on("2026-10-16"), category: "INTEREST_DIVIDEND", net: rs(999) }); // ledger is the source: never counted twice
const refund = e({ occurredOn: on("2026-10-17"), category: "REFUND_REIMBURSEMENT", gross: rs(777) }); // not earned
const phone = out("2026-10-10", 30000);
const maaSupport = out("2026-10-12", 5000, { category: "FAMILY_SUPPORT" }); // normal: stays inside normal spend
const car = out("2026-10-20", 400000, { category: "VEHICLE", physicalAssetId: "car" }); // neutral
const sal2 = e({ occurredOn: on("2026-11-01"), net: rs(100000) });
const book = buildSalaryCycles([sal1, bonus, interestJ, refund, phone, maaSupport, car, sal2], today);
const c1 = book.cycles[0];
check("cycle 1 is 31 days", c1.days, 31);
const ns = normalSpend({ cycle: c1, nwBefore: known(500000), nwEnd: known(560000), bookChanges: [day("2026-10-05", 1200, 0), day("2026-10-25", 0, 3000), day("2026-11-03", 50000, 50000)], hasLedgerLoans: false, carriedAssets: new Set(["car"]) });
checkTrue("known", ns.kind === "known");
if (ns.kind === "known") {
  check("earned = salary + bonus (interest and refund left out)", ns.parts.earned.minor, rs(150000).minor);
  check("investment income only inside the window", ns.parts.investmentIncome.minor, rs(1200).minor);
  check("other book changes only inside the window", ns.parts.otherBookChanges.minor, rs(3000).minor);
  check("major = phone only (family normal, car neutral)", ns.parts.majorSpends.minor, rs(30000).minor);
  // 500000 + 150000 + 1200 + 3000 − 30000 − 560000 = 64200
  check("normal spend", ns.value.minor, rs(64200).minor);
  check("per day, half-up", ns.perDay.minor, rs(64200).minor / 31n + (rs(64200).minor % 31n >= 16n ? 1n : 0n));
  checkTrue("not negative", !ns.negative);
}
const neg = normalSpend({ cycle: c1, nwBefore: known(500000), nwEnd: known(700000), bookChanges: [], hasLedgerLoans: false, carriedAssets: new Set(["car"]) });
checkTrue("a negative figure is kept signed and flagged, never clamped", neg.kind === "known" && neg.negative && neg.value.minor === rs(500000 + 150000 - 30000 - 700000).minor);

section("unknown reasons carry through");
const u1 = normalSpend({ cycle: c1, nwBefore: { kind: "unknown", reason: "before first" }, nwEnd: known(1), bookChanges: [], hasLedgerLoans: false, carriedAssets: new Set(["car"]) });
check("start unknown → its reason", u1.kind === "unknown" && u1.reason, "before first");
const u2 = normalSpend({ cycle: c1, nwBefore: known(1), nwEnd: { kind: "unknown", reason: "failed" }, bookChanges: [], hasLedgerLoans: false, carriedAssets: new Set(["car"]) });
check("end unknown → its reason", u2.kind === "unknown" && u2.reason, "failed");
const u3 = normalSpend({ cycle: c1, nwBefore: known(1), nwEnd: known(1), bookChanges: null, hasLedgerLoans: false, carriedAssets: new Set(["car"]) });
checkTrue("ledger unreadable → unknown", u3.kind === "unknown");

section("D-NS5 range spend and D-NS4 pie over a date range");
const allEntries = [sal1, bonus, interestJ, refund, phone, maaSupport, car, sal2];
const octIn = { from: on("2026-10-01"), to: on("2026-10-31"), entries: allEntries, nwBefore: known(500000), nwEnd: known(560000), bookChanges: [day("2026-10-05", 1200, 0), day("2026-10-25", 0, 3000), day("2026-11-03", 50000, 50000)], hasLedgerLoans: false, carriedAssets: new Set(["car"]) };
const octRange = rangeSpend(octIn);
check("a range equal to a cycle gives the cycle's figure", octRange.kind === "known" ? octRange.value.minor : null, rs(64200).minor);
const all = spendBreakdown(octIn, octRange);
check("first slice is the largest", all.slices[0].key, "NORMAL");
check("normal slice", all.slices.find((s) => s.key === "NORMAL")?.amount.minor, rs(64200).minor);
check("gadgets slice", all.slices.find((s) => s.key === "GADGETS")?.amount.minor, rs(30000).minor);
checkTrue("family support (normal) is not a separate slice", !all.slices.some((s) => s.key === "FAMILY"));
check("car is neutral, not in the pie", all.neutral.minor, rs(400000).minor);
checkTrue("slices sum exactly to total", all.slices.reduce((t, s) => t + s.amount.minor, 0n) === all.total.minor);
check("range days are inclusive", all.days, 31);
const unknownRange = spendBreakdown(octIn, { kind: "unknown", reason: "x" });
checkTrue("unknown normal is left out, majors stay", unknownRange.normalLeftOut && unknownRange.slices.every((s) => s.key !== "NORMAL") && unknownRange.slices.length > 0);
// Unlogged money in during one range and spent in the next: each half is off, the whole is right.
const gift = { from: on("2026-10-01"), to: on("2026-10-31"), entries: [], nwBefore: known(100), nwEnd: known(200100), bookChanges: [], hasLedgerLoans: false };
const spentIt = { ...gift, from: on("2026-11-01"), to: on("2026-11-30"), nwBefore: known(200100), nwEnd: known(80) };
const whole = { ...gift, to: on("2026-11-30"), nwEnd: known(80) };
const g1 = rangeSpend(gift), g2 = rangeSpend(spentIt), gw = rangeSpend(whole);
checkTrue("month the money came in does not add up", g1.kind === "known" && g1.negative);
check("over both months, only own spending is left", gw.kind === "known" ? gw.value.minor : null, rs(20).minor);
check("ranges telescope: halves sum to the whole", g1.kind === "known" && g2.kind === "known" ? g1.value.plus(g2.value).minor : null, rs(20).minor);

section("running total");
const run = runningTotal([{ cycle: { key: "a", end: on("2026-10-31") }, normal: g1 }, { cycle: { key: "b", end: on("2026-11-30") }, normal: g2 }]);
check("two points", run.length, 2);
check("running total cancels the swing", run[1].total.minor, rs(20).minor);
check("an unknown newest cycle ends the line", runningTotal([{ cycle: { key: "a", end: on("2026-10-31") }, normal: g1 }, { cycle: { key: "b", end: on("2026-11-30") }, normal: { kind: "unknown", reason: "x" } }]).length, 0);

section("D-NS6 #family-funded");
const fundedBuy = out("2026-10-18", 25000, { category: "GADGET_ELECTRONICS", tags: [FUNDED_TAG] });
check("a funded spend is paid by family", treatmentOf(fundedBuy, false).treatment, "FUNDED");
const fundedIn = e({ occurredOn: on("2026-10-17"), category: "GIFT", net: rs(25000), tags: [FUNDED_TAG] });
checkTrue("funded money in is not money received", !isEarnedIn(fundedIn));
const withFunded = { ...octIn, entries: [...allEntries, fundedBuy, fundedIn] };
const wf = rangeSpend(withFunded);
check("logging both sides changes nothing", wf.kind === "known" ? wf.value.minor : null, rs(64200).minor);
const onlySpend = rangeSpend({ ...octIn, entries: [...allEntries, fundedBuy] });
check("logging only the funded spend changes nothing either", onlySpend.kind === "known" ? onlySpend.value.minor : null, rs(64200).minor);
const fb = spendBreakdown(withFunded, wf);
check("funded amount listed, not in the pie", fb.funded.minor, rs(25000).minor);
check("gadgets slice unchanged", fb.slices.find((s) => s.key === "GADGETS")?.amount.minor, rs(30000).minor);

section("D-NS7 #lent");
const lend = out("2026-10-12", 40000, { category: "OTHER_OUT", tags: [LENT_TAG] });
const back = e({ occurredOn: on("2026-10-25"), category: "REFUND_REIMBURSEMENT", net: rs(30000), tags: [LENT_TAG] });
check("a lent spend is treated as lent", treatmentOf(lend, false).treatment, "LENT");
checkTrue("a repayment is not earnings", !isEarnedIn(back));
const endOf = (f: BookFigure, d: number): BookFigure => (f.kind === "known" ? { kind: "known", value: f.value.minus(rs(d)) } : f);
// Lent 40k, 30k came back: book net worth ends 10k lower, normal spend must not move.
const withLoan = { ...octIn, entries: [...allEntries, lend, back], nwEnd: endOf(octIn.nwEnd, 10000) };
const wl = rangeSpend(withLoan);
check("lending and part repayment leave normal spend unchanged", wl.kind === "known" ? wl.value.minor : null, rs(64200).minor);
const onlyOut = rangeSpend({ ...octIn, entries: [...allEntries, lend], nwEnd: endOf(octIn.nwEnd, 40000) });
check("a loan not yet repaid is not spend", onlyOut.kind === "known" ? onlyOut.value.minor : null, rs(64200).minor);
const lb = spendBreakdown(withLoan, wl);
check("lent out listed", lb.lentOut.minor, rs(40000).minor);
check("paid back listed", lb.lentBack.minor, rs(30000).minor);
checkTrue("a loan is not a pie slice", lb.slices.every((x) => x.key !== "LIFESTYLE" || x.amount.minor !== rs(40000).minor));
check("pie total unchanged by the loan", lb.total.minor, spendBreakdown({ ...octIn, entries: allEntries }, rangeSpend({ ...octIn, entries: allEntries })).total.minor);

section("D-NS9 household kept apart");
// 30k household money came in, 12k went on the house: net worth ends 18k higher, normal spend unchanged.
const hhDay: BookChangeDay = { on: on("2026-10-20"), investmentIncome: rs(0), otherBookChanges: rs(0), household: rs(18000) };
const hh = rangeSpend({ ...octIn, entries: allEntries, nwEnd: endOf(octIn.nwEnd, -18000), bookChanges: [...octIn.bookChanges, hhDay] });
check("household money in and out leaves normal spend unchanged", hh.kind === "known" ? hh.value.minor : null, rs(64200).minor);

section("use case: day-before reads, ledger window, failure is partial");
const repo: MoneyJournalRepository = {
  list: async () => [sal1, bonus, phone, maaSupport, car, sal2],
  find: async () => null, removed: async () => [], ledgerFacts: async () => ({ linked: new Map(), movements: [] }),
} as unknown as MoneyJournalRepository;
const reads: string[] = [];
const nwReader: CycleNetWorthReader = {
  firstActivityOn: async () => on("2020-01-01"),
  netWorthAsOf: async (_u, d) => { reads.push(d.toISO()); return d.toISO() === "2026-09-30" ? rs(500000) : d.toISO() === "2026-10-31" ? rs(560000) : rs(600000); },
};
const register: FamilyRegisterReader = { live: async () => [] };
let window = "";
const ledger: NormalSpendLedgerReader = { bookChanges: async (_u, from, to) => { window = `${from.toISO()}..${to.toISO()}`; return { days: [day("2026-10-05", 1200, 0), day("2026-10-25", 0, 3000)], hasLoans: false, carriedAssets: new Set(["car"]) }; } };
const owner = UserId.from("ns-owner");
const view = await new SalaryCyclesQuery(repo, nwReader, register, ledger).execute({ userId: owner, asOf: today });
checkTrue("reads the day before the first salary", reads.includes("2026-09-30"));
check("one ledger read over all cycles", window, "2026-10-01..2026-12-27");
const nov = view.rows.find((r) => r.cycle.key === "2026-11-01")!;
const life = view.totals.lifetime!;
check("lifetime starts at the first salary", life.from.toISO(), "2026-10-01");
check("lifetime equals the cycles added up", life.normal.kind === "known" && nov.normal.kind === "known" ? life.normal.value.minor : null, (() => { const o = view.rows.find((r) => r.cycle.key === "2026-10-01")!.normal; return o.kind === "known" && nov.normal.kind === "known" ? o.value.plus(nov.normal.value).minor : -1n; })());
const early = await new SalaryCyclesQuery(repo, nwReader, register, ledger).execute({ userId: owner, asOf: today, range: { from: on("2026-01-01"), to: on("2026-10-31") } });
check("a range before the first salary is moved up to it", early.totals.range?.from.toISO(), "2026-10-01");
checkTrue("and says so", early.totals.range?.clamped === true);
check("range figure", early.totals.range?.normal.kind === "known" ? early.totals.range.normal.value.minor : null, rs(64200).minor);
const oct = view.rows.find((r) => r.cycle.key === "2026-10-01")!;
check("October normal spend through the use case", oct.normal.kind === "known" ? oct.normal.value.minor : null, rs(64200).minor);
const broken: NormalSpendLedgerReader = { bookChanges: async () => { throw new Error("down"); } };
const partial = await new SalaryCyclesQuery(repo, nwReader, register, broken).execute({ userId: owner, asOf: today });
checkTrue("ledger failure → unknown normal spend, page still renders", partial.rows.every((r) => r.normal.kind === "unknown"));
const legacy = await new SalaryCyclesQuery(repo, nwReader, register).execute({ userId: owner, asOf: today });
checkTrue("without a ledger reader, normal spend is unknown with a reason", legacy.rows.every((r) => r.normal.kind === "unknown" && r.normal.reason.length > 0));

section("view model: KPIs, mask, range parsing, detail working");
const list = buildCyclesList(view, false);
checkTrue("lifetime KPI is a figure", typeof list.kpis.lifetime === "string" && list.kpis.lifetime.startsWith("₹") && list.kpis.lifetimeLabel.startsWith("Normal spend since"));
checkTrue("running line has two points", list.running?.points.length === 2);
check("card normal figure", list.cycles.find((c) => c.key === "2026-10-01")?.normal, "₹64,200");
check("donut slices", list.breakdown.slices.map((s) => s.key).join(","), "NORMAL,GADGETS");
check("normal slice keeps its colour", list.breakdown.slices[0].slot, "c1");
const masked = buildCyclesList(view, true);
check("masked card figure", masked.cycles.find((c) => c.key === "2026-10-01")?.normal, MASK);
checkTrue("masked donut draws no arcs", masked.breakdown.slices.every((s) => s.arc === null));
checkTrue("masked KPI is a dash with a reason", typeof masked.kpis.lifetime !== "string" && "reason" in masked.kpis.lifetime);
check("masked hides the running line", masked.running, null);
check("range: fy", parseSpendRange({ range: "fy-2026-27" }).kind, "fy");
check("range: junk falls back to all", parseSpendRange({ range: "fy-nope" }).kind, "all");
const swapped = parseSpendRange({ range: "custom", from: "2026-12-01", to: "2026-10-01" });
check("range: custom bounds swapped into order", swapped.kind === "custom" ? swapped.from?.toISO() : null, "2026-10-01");
check("range: custom with bad dates is all", parseSpendRange({ range: "custom", from: "2026-02-31" }).kind, "all");
const detail = await new SalaryCyclesQuery(repo, nwReader, register, ledger).detail({ userId: owner, asOf: today, key: "2026-10-01" });
const dv = buildCycleDetail(detail!, false);
check("working ends with the normal spend", dv.working?.[dv.working.length - 1].amount, "₹64,200");
check("entries say what counts as major", dv.entries.find((x) => x.id === phone.id)?.countsAs?.label, "Major");
check("family support counts as normal", dv.entries.find((x) => x.id === maaSupport.id)?.countsAs?.label, "Normal");
check("asset-linked counts as neutral", dv.entries.find((x) => x.id === car.id)?.countsAs?.label, "Neutral");

section("ledger reader on a migrated file: income, equity, reversals, owner scope");
const client = createClient({ url: `file:tmp/normal-spend-${newUuid()}.db` });
const db = drizzle(client, { schema });
const exec = (sql: string, args: (string | number | null)[] = []) => client.execute({ sql, args });
for (const name of readdirSync("src/infra/db/migrations").filter((f) => f.endsWith(".sql")).sort()) {
  for (const stmt of readFileSync(`src/infra/db/migrations/${name}`, "utf8").split("--> statement-breakpoint")) if (stmt.trim()) await client.execute(stmt);
}
const other = UserId.from("ns-other");
for (const u of [owner, other]) await exec("INSERT INTO user(id,name,email) VALUES(?,?,?)", [u.value, u.value, `${u.value}@example.test`]);
async function account(user: UserId, code: string, type: string, subtype: string | null) {
  const id = newUuid();
  await exec("INSERT INTO ledger_accounts(id,user_id,code,name,type,subtype,currency,is_system) VALUES(?,?,?,?,?,?,?,0)", [id, user.value, code, code, type, subtype, "INR"]);
  return id;
}
async function txn(user: UserId, date: string, type: string, legs: [string, "DEBIT" | "CREDIT", number][], o: { reverses?: string } = {}) {
  const t = newUuid();
  await exec("INSERT INTO transactions(id,user_id,txn_type,txn_date,description,is_forecast,reverses_transaction_id) VALUES(?,?,?,?,?,0,?)", [t, user.value, type, date, type, o.reverses ?? null]);
  let n = 0;
  for (const [acc, dir, rupees] of legs) await exec("INSERT INTO postings(id,transaction_id,account_id,direction,amount_minor,currency,seq) VALUES(?,?,?,?,?,'INR',?)", [newUuid(), t, acc, dir, rupees * 100, n++]);
  return t;
}
const bank = await account(owner, "Assets:Bank", "ASSET", "BANK");
const salaryAcc = await account(owner, "Income:Salary", "INCOME", null);
const interestAcc = await account(owner, "Income:Interest", "INCOME", null);
const equity = await account(owner, "Equity:Opening", "EQUITY", "OPENING");
const adjust = await account(owner, "Equity:Adjustments", "EQUITY", "ADJUSTMENT");
const carAcc = await account(owner, "Assets:Car", "ASSET", "VEHICLE");
const bikeAcc = await account(owner, "Assets:Bike", "ASSET", "VEHICLE");
const food = await account(owner, "Expenses:Food", "EXPENSE", null);
const otherBank = await account(other, "Assets:Bank", "ASSET", "BANK");
const otherEq = await account(other, "Equity:Adjustments", "EQUITY", null);
await txn(owner, "2026-10-01", "DEPOSIT", [[bank, "DEBIT", 100000], [salaryAcc, "CREDIT", 100000]]); // salary: from the journal, never here
await txn(owner, "2026-10-05", "INTEREST", [[bank, "DEBIT", 1200], [interestAcc, "CREDIT", 1200]]);
await txn(owner, "2026-10-25", "RECONCILIATION", [[bank, "DEBIT", 3000], [equity, "CREDIT", 3000]]);
const wrong = await txn(owner, "2026-10-26", "RECONCILIATION", [[bank, "CREDIT", 500], [equity, "DEBIT", 500]]);
await txn(owner, "2026-10-27", "REVERSAL", [[bank, "DEBIT", 500], [equity, "CREDIT", 500]], { reverses: wrong });
await txn(owner, "2026-10-29", "RECONCILIATION", [[adjust, "DEBIT", 20000], [bank, "CREDIT", 20000]]); // QA-D1: stands for missed spending
const buy = await txn(owner, "2026-11-02", "WITHDRAWAL", [[carAcc, "DEBIT", 400000], [bank, "CREDIT", 400000]]);
const leg = (await exec("SELECT id FROM postings WHERE transaction_id = ? AND direction = 'DEBIT'", [buy])).rows[0].id as string;
await exec("INSERT INTO asset_acquisitions(id,user_id,asset_account_id,posting_id) VALUES(?,?,?,?)", [newUuid(), owner.value, carAcc, leg]);
await txn(owner, "2026-10-28", "WITHDRAWAL", [[food, "DEBIT", 900], [bank, "CREDIT", 900]]);
const home = await account(owner, "Expenses:Home", "EXPENSE", null);
const allowance = await account(owner, "Income:Other", "INCOME", null);
const hh1 = await txn(owner, "2026-11-03", "DEPOSIT", [[bank, "DEBIT", 30000], [allowance, "CREDIT", 30000]]);
const hh2 = await txn(owner, "2026-11-06", "WITHDRAWAL", [[home, "DEBIT", 12000], [bank, "CREDIT", 12000]]);
await exec("UPDATE transactions SET description = ? WHERE id IN (?, ?)", ["Rent · HouseHold", hh1, hh2]);
const snack = await txn(owner, "2026-11-07", "WITHDRAWAL", [[home, "DEBIT", 400], [bank, "CREDIT", 400]]);
await exec("UPDATE transactions SET description = ? WHERE id = ?", ["Milk · Household eadibles", snack]);
const goldAcc = await account(owner, "Assets:Gold", "ASSET", "BROKERAGE");
const collect = await account(owner, "Expenses:Collections", "EXPENSE", null);
await txn(owner, "2026-11-14", "WITHDRAWAL", [[collect, "DEBIT", 20000], [bank, "CREDIT", 20000]]); // D-NS8: gold bought from the bank…
await txn(owner, "2026-11-14", "OPENING_BALANCE", [[goldAcc, "DEBIT", 20000], [equity, "CREDIT", 20000]]); // …and the holding opened: a move, not money in
await txn(owner, "2026-11-20", "OPENING_BALANCE", [[goldAcc, "DEBIT", 7000], [equity, "CREDIT", 7000]]); // an existing holding added: still counts
await txn(owner, "2026-12-30", "INTEREST", [[bank, "DEBIT", 7], [interestAcc, "CREDIT", 7]]); // outside the window
await txn(other, "2026-10-05", "RECONCILIATION", [[otherBank, "DEBIT", 99999], [otherEq, "CREDIT", 99999]]);
const got = await new DrizzleNormalSpendLedgerReader(db).bookChanges(owner, on("2026-10-01"), on("2026-12-27"));
const total = (k: "investmentIncome" | "otherBookChanges") => got.days.reduce((t, d) => t + d[k].minor, 0n);
check("investment income: interest only, not salary", total("investmentIncome"), rs(1200).minor);
check("other book changes: the adjustment and the unmatched opening; reversed pair, the purchase opening and the other owner ignored", total("otherBookChanges"), rs(10000).minor);
checkTrue("expenses are not book changes", got.days.every((d) => d.on.toISO() !== "2026-10-28" || (d.investmentIncome.isZero && d.otherBookChanges.isZero)));
check("no loans", got.hasLoans, false);
check("QA-D1: balance adjustments are not book changes", total("otherBookChanges"), rs(10000).minor);
check("D-NS9: household money in minus household spend", got.days.reduce((t, d) => t + (d.household?.minor ?? 0n), 0n), rs(18000).minor);
checkTrue("D-NS9: only the exact HouseHold category, not Household eadibles", got.days.every((d) => d.on.toISO() !== "2026-11-07" || (d.household?.isZero ?? true)));
checkTrue("D-NS8: an opening that records a purchase is not money in", got.days.every((d) => d.on.toISO() !== "2026-11-14" || d.otherBookChanges.isZero));
check("QA-D2: only the asset with a linked purchase is carried", [...got.carriedAssets], [carAcc]);
checkTrue("bike without a purchase link is not carried", !got.carriedAssets.has(bikeAcc));
const readerSrc = readFileSync("src/infra/money-journal-readers.ts", "utf8");
checkTrue("reader never writes", !/\.(insert|update|delete)\(/.test(readerSrc) && !/\b(INSERT|UPDATE|DELETE)\b/.test(readerSrc));

done();
