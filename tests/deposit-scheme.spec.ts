/**
 * Deposits slice 3 — PPF/EPF/NPS dated contributions, SIP, backfill, opening balance.
 *
 * Pure domain checks (validators, PPF monthly rule incl. the 5th-of-month edge,
 * schedule generator, SIP derivation, passbook no-double-count) and integration on
 * a migrated libSQL file (atomic batch with an injected failure, ledger shape,
 * EPF employer share never touching the bank, NPS without units, delete/edit as
 * reversal + tombstone, SIP skip).
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Quantity, Rate, UnitPrice } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { Account, AccountType, AccountCode } from "@/domain/accounts";
import { PublicProvidentFund } from "@/domain/deposits";
import { Count } from "@/core/units";
import {
  changeSip,
  deriveSipConfigRows,
  draftAsRow,
  effectiveRows,
  generateSchedule,
  monthlyDates,
  sipFromJson,
  sipToJson,
  validateDrafts,
  yearTotals,
  type SchemeDraft,
} from "@/domain/scheme-contribution";
import { DrizzleAccountRepository, DrizzleBalanceQuery, DrizzleDepositEventRepository, DrizzleDepositRepository, DrizzleTransactionRepository } from "@/infra/repositories";
import { OpenAccount, RecordTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { ClosePpfEarly, ConfigureSchemeSip, DeleteSchemeContribution, ListDeposits, ListSchemeContributions, OpenDeposit, depositIdFor, RecordSchemeContributions, SetSchemeRate, SkipSchemeSip } from "@/app/lending.usecases";
import { FinancialYear } from "@/core/time";
import { check, checkTrue, done, section } from "./harness";
import type { Transaction, SaveBatchOptions } from "@/domain/transactions";
import { parseAddFormSip } from "../app/(root)/deposits/deposit-schema";

const r = (v: string) => Money.fromRupees(v);
const on = (v: string) => CalendarDate.parse(v);
const zero = Money.zero();
const draft = (date: string, amount: string, extra: Partial<SchemeDraft> = {}): SchemeDraft => ({
  kind: "CONTRIBUTION", on: on(date), amount: r(amount), employee: zero, employer: zero, voluntary: zero,
  npsScheme: null, units: null, nav: null, sipDueOn: null, ...extra,
});
const epfDraft = (date: string, e: string, er: string, v = "0", extra: Partial<SchemeDraft> = {}): SchemeDraft => ({
  ...draft(date, "0"), employee: r(e), employer: r(er), voluntary: r(v), amount: r(e).plus(r(er)).plus(r(v)), ...extra,
});

section("validators");
const ctx = { kind: "PPF" as const, today: on("2026-12-21"), openedOn: on("2014-06-01"), existing: [] };
checkTrue("PPF over 1.5L in a year refused", validateDrafts([draft("2026-05-01", "100000"), draft("2026-06-01", "60000")], ctx).errors.some((e) => /yearly limit/.test(e)));
checkTrue("PPF exactly 1.5L ok", validateDrafts([draft("2026-05-01", "150000")], ctx).errors.length === 0);
checkTrue("PPF not multiple of 50 warns", validateDrafts([draft("2026-05-01", "1025")], ctx).warnings.some((w) => /multiples/.test(w)));
checkTrue("PPF finished year under 500 warns", validateDrafts([draft("2025-05-01", "300")], ctx).warnings.some((w) => /minimum/.test(w)));
checkTrue("PPF current year under 500 does not warn yet", !validateDrafts([draft("2026-05-01", "300")], ctx).warnings.some((w) => /minimum/.test(w)));
checkTrue("zero amount refused", validateDrafts([draft("2026-05-01", "0")], ctx).errors.length > 0);
checkTrue("future date refused", validateDrafts([draft("2026-12-22", "500")], ctx).errors.some((e) => /future/.test(e)));
checkTrue("today allowed", validateDrafts([draft("2026-12-21", "500")], ctx).errors.length === 0);
checkTrue("before opening refused", validateDrafts([draft("2014-05-01", "500")], ctx).errors.some((e) => /opened/.test(e)));
checkTrue("NPS Tier I finished year under 1000 warns", validateDrafts([draft("2025-05-01", "800")], { ...ctx, kind: "NPS", npsTier: "TIER_I" }).warnings.some((w) => /frozen/.test(w)));
checkTrue("NPS Tier II no minimum", validateDrafts([draft("2025-05-01", "800")], { ...ctx, kind: "NPS", npsTier: "TIER_II" }).warnings.length === 0);
checkTrue("EPF own > 2.5L flagged", validateDrafts([epfDraft("2025-05-01", "200000", "10000", "60000")], { ...ctx, kind: "EPF" }).warnings.some((w) => /taxable/.test(w)));
checkTrue("existing rows count toward the cap", validateDrafts([draft("2026-08-01", "60000")], { ...ctx, existing: [draftAsRow(draft("2026-05-01", "100000"))] }).errors.length > 0);

section("schedule generator and SIP derivation");
check("monthly dates clamp to month end", monthlyDates(on("2027-01-31"), on("2027-04-30"), 31).map((d) => d.toISO()).join(","), "2027-01-31,2027-02-28,2027-03-31,2027-04-30");
const sched = generateSchedule({ kind: "EPF", start: on("2026-04-01"), end: on("2026-06-30"), day: 1, amount: zero, employee: r("1800"), employer: r("550"), voluntary: r("200") });
check("EPF schedule rows", sched.length, 3);
check("EPF row total", sched[0].amount.toDecimalString(), "2550.00");
const plan = { startOn: on("2026-09-10"), day: 10, amount: r("5000"), employee: zero, employer: zero, voluntary: zero, fromAccountId: null, npsScheme: null, endOn: null, mode: "AUTO" as const, frequency: "MONTHLY" as const };
const derived = deriveSipConfigRows("PPF", { segments: [plan] }, [], on("2026-12-21"));
check("SIP assumed paid up to today", derived.map((d) => d.on.toISO()).join(","), "2026-09-10,2026-10-10,2026-11-10,2026-12-10");
const skip = { ...draftAsRow(draft("2026-10-10", "0")), kind: "SIP_SKIP" as const, sipDueOn: on("2026-10-10") };
check("a skip removes that due date", deriveSipConfigRows("PPF", { segments: [plan] }, [skip], on("2026-12-21")).length, 3);
const changed = changeSip({ segments: [plan] }, on("2026-11-01"), { ...plan, amount: r("8000") });
const after = deriveSipConfigRows("PPF", changed, [], on("2026-12-21"));
check("SIP change applies from a date forward", after.map((d) => d.amount.toDecimalString()).join(","), "5000.00,5000.00,8000.00,8000.00");
check("MANUAL SIP assumes nothing", deriveSipConfigRows("PPF", { segments: [{ ...plan, mode: "MANUAL" }] }, [], on("2026-12-21")).length, 0);
const toManual = changeSip({ segments: [plan] }, on("2026-11-01"), { ...plan, mode: "MANUAL" });
check("AUTO then MANUAL: only AUTO months assumed", deriveSipConfigRows("PPF", toManual, [], on("2026-12-21")).map((d) => d.on.toISO()).join(","), "2026-09-10,2026-10-10");
check("quarterly SIP due dates", deriveSipConfigRows("PPF", { segments: [{ ...plan, frequency: "QUARTERLY" }] }, [], on("2027-06-30")).map((d) => d.on.toISO()).join(","), "2026-09-10,2026-12-10,2027-03-10,2027-06-10");
check("yearly SIP due dates", deriveSipConfigRows("PPF", { segments: [{ ...plan, frequency: "YEARLY" }] }, [], on("2028-12-21")).length, 3);
check("half-yearly backfill generator", generateSchedule({ kind: "PPF", start: on("2025-04-05"), end: on("2026-12-21"), day: 5, amount: r("1000"), frequency: "HALF_YEARLY" }).map((d) => d.on.toISO()).join(","), "2025-04-05,2025-10-05,2026-04-05,2026-10-05");
check("frequency round-trips; absent = MONTHLY", [sipFromJson(sipToJson({ segments: [{ ...plan, frequency: "QUARTERLY" }] }), Currency.of)!.segments[0].frequency, sipFromJson(JSON.stringify({ segments: [{ startOn: "2026-09-10", day: 10, amount: "1" }] }), Currency.of)!.segments[0].frequency].join(","), "QUARTERLY,MONTHLY");
check("mode round-trips through sip_json", sipFromJson(sipToJson({ segments: [{ ...plan, mode: "MANUAL" }] }), Currency.of)!.segments[0].mode, "MANUAL");
check("sip_json without a mode reads as AUTO (pre-mode configs)", sipFromJson(JSON.stringify({ segments: [{ startOn: "2026-09-10", day: 10, currency: "INR", amount: "500000" }] }), Currency.of)!.segments[0].mode, "AUTO");

section("add form SIP parsing (slice 3b)");
checkTrue("SIP toggle off: no SIP", (() => { const r0 = parseAddFormSip({ sip_amount: "5000" }); return r0.ok && r0.value === null; })());
checkTrue("SIP fields parsed by the SIP sheet schema", (() => { const r0 = parseAddFormSip({ sipEnabled: "on", sip_amount: "5,000", sip_from: "2026-04-05", sip_mode: "MANUAL", sip_frequency: "QUARTERLY" }); return r0.ok && r0.value?.amount === "5000" && r0.value.mode === "MANUAL" && r0.value.frequency === "QUARTERLY"; })());
checkTrue("SIP bad start date gives a sip_from field error", (() => { const r0 = parseAddFormSip({ sipEnabled: "on", sip_amount: "5000", sip_from: "2026-02-30" }); return !r0.ok && !!r0.fieldErrors.sip_from; })());

section("passbook vs monthly — no double count");
const rows = [
  ...["2025-04-01", "2025-05-01", "2025-06-01"].map((d) => draftAsRow(epfDraft(d, "1800", "550"))),
  draftAsRow({ ...epfDraft("2025-04-01", "21600", "6600"), kind: "PASSBOOK_YEAR", financialYear: "2025-26" }),
  draftAsRow(epfDraft("2026-04-01", "1800", "550")),
];
const totals = yearTotals(effectiveRows(rows));
check("passbook year replaces its months", totals.get("2025-26")!.employee.toDecimalString(), "21600.00");
check("other years keep monthly rows", totals.get("2026-27")!.employee.toDecimalString(), "1800.00");

section("PPF monthly rule (lowest balance 5th to month end)");
const acct = Account.open({ userId: UserId.from("u"), code: AccountCode.parse("Assets:PPF"), name: "PPF", type: AccountType.ASSET, subtype: "OTHER" as never });
const rates = new Map([["2026-27", Rate.annual("12")]]);
const ppfOn = (date: string) => new PublicProvidentFund(acct, { openedOn: on("2026-04-01"), contributions: [], dated: [{ on: on(date), amount: r("12000") }], ratesByFinancialYear: rates });
// 12% p.a. = 1% a month on 12,000 = 120 per month counted.
check("deposit on 5 Apr earns 12 months", ppfOn("2026-04-05").schedule().rows[0].interest.toDecimalString(), "1440.00");
check("deposit on 6 Apr earns 11 months", ppfOn("2026-04-06").schedule().rows[0].interest.toDecimalString(), "1320.00");
check("deposit on 5 Mar earns 1 month", ppfOn("2027-03-05").schedule().rows[0].interest.toDecimalString(), "120.00");
check("deposit on 6 Mar earns nothing that year", ppfOn("2027-03-06").schedule().rows[0].interest.toDecimalString(), "0.00");
// 2026-12-22: mid-year value includes interest earned, not yet credited: ended
// months in full plus a daily share of the running month once its 5th has closed.
// Deposit on 1 Jun counts from June. By 21 Dec: Jun–Nov = 6 × ₹120, plus
// December 21/31 × ₹120 = ₹81.29.
check("mid-year value includes money paid in plus accrued interest", ppfOn("2026-06-01").valueOn(on("2026-12-21")).toDecimalString(), "12801.29");
check("accrued: 6 ended months + 21/31 of December", ppfOn("2026-06-01").accruedInRunningYear(on("2026-12-21")).toDecimalString(), "801.29");
check("a full month earns its ₹120", ppfOn("2026-06-01").accruedInRunningYear(on("2026-06-30")).toDecimalString(), "120.00");
check("daily share mid-month (15/30 of ₹120)", ppfOn("2026-06-01").accruedInRunningYear(on("2026-06-15")).toDecimalString(), "60.00");
check("on or before the 5th: no running-month estimate yet", ppfOn("2026-06-01").accruedInRunningYear(on("2026-06-05")).toDecimalString(), "0.00");
check("deposit after the 5th earns nothing this month", ppfOn("2026-12-10").accruedInRunningYear(on("2026-12-21")).toDecimalString(), "0.00");
check("it starts earning the next month", ppfOn("2026-12-10").accruedInRunningYear(on("2027-01-20")).toDecimalString(), "77.42");
check("at FY end the credited row and the accrual agree", ppfOn("2026-06-01").valueOn(on("2027-03-31")).toDecimalString(), ppfOn("2026-06-01").schedule().rows[0].closing.toDecimalString());
// QA 2026-12-22 coverage: multi-year, opening balance, no rate, maturity, FY boundary.
{
  const r71 = new Map(["2024-25", "2025-26", "2026-27"].map((fy) => [fy, Rate.annual("7.1")] as const));
  const multi = new PublicProvidentFund(acct, {
    openedOn: on("2024-04-01"), contributions: [], ratesByFinancialYear: r71,
    openingBalances: [{ on: on("2024-04-01"), amount: r("100000") }],
  });
  check("opening balance earns a full first year", multi.valueOn(on("2025-03-31")).toDecimalString(), "107100.00");
  check("31 Mar → 1 Apr has no jump", multi.valueOn(on("2025-04-01")).toDecimalString(), "107100.00");
  // Year 2 accrues on the prior closing incl. credited interest: 2 months × 107,100 × 7.1% ÷ 12, one rounding.
  check("second year accrues on prior closing", multi.accruedInRunningYear(on("2025-05-31")).toDecimalString(), "1267.35");
  check("FY end credits, accrual resets to zero", multi.accruedInRunningYear(on("2026-03-31")).toDecimalString(), "0.00");
  let previous = multi.valueOn(on("2025-03-20"));
  let monotonic = true;
  for (let d = on("2025-03-21"); d.isOnOrBefore(on("2026-04-10")); d = d.plusDays(1)) {
    const now = multi.valueOn(d);
    if (now.isLessThan(previous)) monotonic = false;
    previous = now;
  }
  checkTrue("value never drops day to day across a FY boundary", monotonic);
  const noRate = new PublicProvidentFund(acct, { openedOn: on("2026-04-01"), contributions: [], dated: [{ on: on("2026-04-01"), amount: r("12000") }], ratesByFinancialYear: new Map() });
  check("no rate notified: nothing accrues", noRate.accruedInRunningYear(on("2026-12-21")).toDecimalString(), "0.00");
  check("past maturity: nothing accrues", multi.accruedInRunningYear(on("2040-06-20")).toDecimalString(), "0.00");
  const ext = new PublicProvidentFund(acct, { openedOn: on("2024-04-01"), contributions: [], ratesByFinancialYear: r71, extensionBlocks: Count(1) });
  check("an extension block moves maturity 5 years", ext.maturesOn.toISO(), "2045-03-31");
}

// 2026-12-22: PPF account rate entered like an RD's — used for years with no FY rate.
{
  const own = new PublicProvidentFund(acct, { openedOn: on("2026-04-01"), contributions: [], dated: [{ on: on("2026-04-01"), amount: r("12000") }], ratesByFinancialYear: new Map(), rate: Rate.annual("12") });
  check("account rate used when the FY has none", own.schedule().rows[0].interest.toDecimalString(), "1440.00");
  check("account rate drives the daily accrual (8 months + 21/31 Dec)", own.accruedInRunningYear(on("2026-12-21")).toDecimalString(), "1041.29");
  const both = new PublicProvidentFund(acct, { openedOn: on("2026-04-01"), contributions: [], dated: [{ on: on("2026-04-01"), amount: r("12000") }], ratesByFinancialYear: new Map([["2026-27", Rate.annual("6")]]), rate: Rate.annual("12") });
  check("an FY's own rate wins over the account rate", both.schedule().rows[0].interest.toDecimalString(), "720.00");
}

// 2026-12-22: PPF premature closure (after 5 complete FYs; every year at 1% less).
{
  const early = new PublicProvidentFund(acct, { openedOn: on("2024-04-01"), contributions: [], ratesByFinancialYear: new Map(), rate: Rate.annual("7.1") });
  check("closure allowed from the day after 5 complete FYs", early.earliestClosureOn.toISO(), "2030-04-01");
  const closing = ppfOn("2026-04-05").prematureClosure(on("2027-03-31"));
  check("closure: normal value (12% on 12,000)", closing.normalValue.toDecimalString(), "13440.00");
  check("closure: proceeds at 11%", closing.proceeds.toDecimalString(), "13320.00");
  check("closure: penalty impact", closing.penaltyImpact.toDecimalString(), "120.00");
  check("closure: paid in", closing.paidIn.toDecimalString(), "12000.00");
  check("closure pays no daily estimate for the running month", ppfOn("2026-04-05").prematureClosure(on("2026-05-20")).normalValue.toDecimalString(), "12120.00");
}

const lump = new PublicProvidentFund(acct, { openedOn: on("2026-04-01"), contributions: [{ financialYear: "2026-27", amount: r("150000") }], ratesByFinancialYear: new Map([["2026-27", Rate.annual("7.1")]]) });
check("legacy FY lump still earns a full year", lump.schedule().rows[0].closing.toDecimalString(), "160650.00");

const DB_FILE = "./tmp/deposit-scheme.db";
async function main() {
  for (const suffix of ["", "-shm", "-wal"]) {
    try { rmSync(DB_FILE + suffix); } catch { /* none */ }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await client.execute(statement.trim());
    }
  }
  const userId = UserId.from("user_scheme");
  const now = new Date("2026-12-21T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "T", email: "s@example.com", emailVerified: true, createdAt: now, updatedAt: now });
  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  const lending = new DrizzleDepositRepository(db);
  const record = new RecordTransaction(accounts, journal);
  const openAccount = new OpenAccount(accounts, journal, clock);
  const openDeposit = new OpenDeposit(openAccount, lending, record);
  const deps = [accounts, lending, lending, journal, record, clock] as const;
  const add = new RecordSchemeContributions(...deps);
  const del = new DeleteSchemeContribution(...deps);
  const skipSip = new SkipSchemeSip(...deps);
  const sip = new ConfigureSchemeSip(...deps);
  const history = new ListSchemeContributions(...deps);
  const list = new ListDeposits(accounts, lending, balances, new DrizzleDepositEventRepository(db), lending);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  const bank = await openAccount.execute({ userId, name: "Bank", type: "ASSET", subtype: "BANK", openingBalance: r("1000000"), openingBalanceOn: on("2014-01-01") });
  if (!bank.ok) throw new Error("bank");
  const bankId = bank.value.accountId;
  const bal = async (id: typeof bankId) => (await balances.balanceOf(userId, id, on("2026-12-21"))).toDecimalString();
  const live = async (table: string) => Number((await client.execute(`SELECT COUNT(*) AS n FROM ${table} WHERE deleted_at IS NULL`)).rows[0].n);

  section("PPF opened 2014: opening balance + extra deposit + SIP, value not zero");
  const ppf = await openDeposit.execute({ userId, name: "PPF", kind: "PPF", openedOn: on("2014-06-01") });
  if (!ppf.ok) throw new Error("ppf");
  const ppfId = ppf.value.accountId;
  await new SetSchemeRate(lending).execute({ userId, schemeKey: "PPF", financialYear: FinancialYear.parse("2025-26"), rate: Rate.annual("7.1") });
  const ob = await add.execute({ userId, accountId: ppfId, requestKey: "ob1", drafts: [{ ...draft("2025-04-01", "800000"), kind: "OPENING_BALANCE" }] });
  checkTrue("opening balance saved", ob.ok);
  check("opening balance never touches the bank", await bal(bankId), "1000000.00");
  const one = await add.execute({ userId, accountId: ppfId, requestKey: "a1", fromAccountId: bankId, drafts: [draft("2026-05-03", "50000")] });
  const two = await add.execute({ userId, accountId: ppfId, requestKey: "a2", fromAccountId: bankId, drafts: [draft("2026-07-03", "40000")] });
  checkTrue("two deposits in one FY both saved", one.ok && two.ok);
  check("funded deposits reduce the bank exactly once", await bal(bankId), "910000.00");
  const replay = await add.execute({ userId, accountId: ppfId, requestKey: "a1", fromAccountId: bankId, drafts: [draft("2026-05-03", "50000")] });
  checkTrue("same request key re-submitted is refused, nothing doubled", !replay.ok);
  check("bank still once", await bal(bankId), "910000.00");
  const over = await add.execute({ userId, accountId: ppfId, requestKey: "a3", fromAccountId: bankId, drafts: [draft("2026-08-03", "70000")] });
  checkTrue("over 1.5L in the FY refused", !over.ok);
  const sipSet = await sip.execute({ userId, accountId: ppfId, from: on("2026-09-10"), plan: { day: 10, amount: r("5000"), fromAccountId: bankId } });
  if (!sipSet.ok) console.log("SIP error:", sipSet.error.message);
  checkTrue("SIP set", sipSet.ok);
  const listed = await list.execute({ userId, asOf: on("2026-12-21") });
  const ppfPos = listed.ok ? listed.value.positions.find((p) => p.deposit.id.equals(ppfId)) : undefined;
  checkTrue("PPF value is not zero", !!ppfPos && ppfPos.value.isPositive);
  check("SIP rows assumed paid shown in history", ppfPos?.scheme?.rows.filter((row) => row.derived).length, 4);
  // 800,000 at 7.1% for FY25-26 → 856,800; + 90,000 + 4 × 5,000 SIP this year.
  // 2026-12-22 (dated rate history): FY26-27 now earns the official 7.1% too —
  // Apr–Nov lowest balances 7,419,400 × 7.1% ÷ 12 = 43,898.12, plus 21/31 of
  // December on 961,800 = 3,854.96 → 47,753.08 accrued.
  check("PPF value = opening + interest + deposits + SIP + accrued", ppfPos?.value.toDecimalString(), "1014553.08");
  // QA 2026-12-22: the listing carries PPF's maturity (opened FY14-15 → 31 Mar 2015 + 15y).
  check("listing gives PPF a maturity date", ppfPos?.maturesOn?.toISO(), "2030-03-31");
  check("PPF status before maturity", ppfPos?.status, "ACTIVE");
  const late = await list.execute({ userId, asOf: on("2031-06-01") });
  const latePos = late.ok ? late.value.positions.find((p) => p.deposit.id.equals(ppfId)) : undefined;
  check("PPF past maturity stays ACTIVE (no mature action exists)", latePos?.status, "ACTIVE");
  const skipped = await skipSip.execute({ userId, accountId: ppfId, dueOn: on("2026-10-10") });
  checkTrue("skip a SIP date", skipped.ok);
  const hist = await history.execute({ userId, accountId: ppfId });
  check("skipped date no longer assumed", hist.ok && hist.value.rows.filter((row) => row.derived).length, 3);
  const manual = await sip.execute({ userId, accountId: ppfId, from: on("2026-12-01"), plan: { day: 10, amount: r("5000"), fromAccountId: bankId, mode: "MANUAL" } });
  checkTrue("switch SIP to Manual from a date", manual.ok);
  const histManual = await history.execute({ userId, accountId: ppfId });
  check("Manual months are not assumed; earlier Auto months stay", histManual.ok && histManual.value.rows.filter((row) => row.derived).map((row) => row.on.toISO()).join(","), "2026-09-10,2026-11-10");
  checkTrue("bad SIP mode refused", !(await sip.execute({ userId, accountId: ppfId, from: on("2026-12-01"), plan: { day: 10, amount: r("5000"), mode: "SOMETIMES" as never } })).ok);

  section("edit and delete are reversal + tombstone");
  const firstRow = hist.ok ? hist.value.rows.find((row) => row.on.equals(on("2026-05-03"))) : undefined;
  const edited = await add.execute({ userId, accountId: ppfId, requestKey: "e1", fromAccountId: bankId, replaceRowId: firstRow!.id!, drafts: [draft("2026-05-03", "45000")] });
  checkTrue("edit ok", edited.ok);
  check("bank reflects the edit (reversal + new)", await bal(bankId), "915000.00");
  const hist2 = await history.execute({ userId, accountId: ppfId });
  const editedRow = hist2.ok ? hist2.value.rows.find((row) => row.on.equals(on("2026-05-03"))) : undefined;
  check("one live row for that date", hist2.ok && hist2.value.rows.filter((row) => row.on.equals(on("2026-05-03"))).length, 1);
  checkTrue("delete ok", (await del.execute({ userId, accountId: ppfId, rowId: editedRow!.id! })).ok);
  check("bank restored", await bal(bankId), "960000.00");
  const kept = Number((await client.execute("SELECT COUNT(*) AS n FROM scheme_contributions WHERE deleted_at IS NOT NULL")).rows[0].n);
  checkTrue("rows tombstoned, never hard deleted", kept >= 2);

  section("atomic batch: an injected failure saves nothing");
  const beforeTx = await live("transactions");
  const beforeRows = await live("scheme_contributions");
  const failed = await add.execute({ userId, accountId: ppfId, requestKey: "dup", fromAccountId: bankId, drafts: [draft("2026-11-20", "1000"), draft("2026-11-21", "1000")] });
  checkTrue("first batch ok", failed.ok);
  // Inject: a stale row under the same key as row 2 of the next batch makes the insert fail mid-batch.
  await client.execute({ sql: "INSERT INTO scheme_contributions (id,user_id,account_id,kind,contributed_on,financial_year,idempotency_key) VALUES ('inj',?,?,'SIP_SKIP','2026-11-25','2026-27',?)", args: [userId.value, ppfId.value, `scheme:${ppfId.value}:CONTRIBUTION::2026-11-26:::inj:1`] });
  const midTx = await live("transactions");
  const injected = await add.execute({ userId, accountId: ppfId, requestKey: "inj", fromAccountId: bankId, drafts: [draft("2026-11-25", "1000"), draft("2026-11-26", "1000")] });
  checkTrue("batch refused", !injected.ok);
  check("no transactions from the failed batch", await live("transactions"), midTx);
  check("no rows from the failed batch (only the injected one)", await live("scheme_contributions"), beforeRows + 3);
  checkTrue("earlier state intact", midTx === beforeTx + 2);

  section("EPF monthly + passbook; employer share never touches the bank");
  const epf = await openDeposit.execute({ userId, name: "EPF", kind: "EPF", openedOn: on("2020-04-01") });
  if (!epf.ok) throw new Error("epf");
  const epfId = epf.value.accountId;
  const bankBefore = await bal(bankId);
  const monthly = await add.execute({ userId, accountId: epfId, requestKey: "m", fromAccountId: bankId, source: "BACKFILL", drafts: generateSchedule({ kind: "EPF", start: on("2025-04-01"), end: on("2025-06-30"), day: 1, amount: zero, employee: r("1800"), employer: r("550"), voluntary: r("200") }) });
  checkTrue("EPF backfill ok", monthly.ok);
  check("bank down by employee + VPF only", (Number(bankBefore) - Number(await bal(bankId))).toFixed(2), "6000.00");
  check("EPF account holds all shares", await bal(epfId), "7650.00");
  const passbook = await add.execute({ userId, accountId: epfId, requestKey: "pb", drafts: [{ ...epfDraft("2025-04-01", "21600", "6600"), kind: "PASSBOOK_YEAR", financialYear: "2025-26" }] });
  checkTrue("passbook year ok (warns)", passbook.ok && passbook.value.warnings.length === 0);
  const epfHist = await history.execute({ userId, accountId: epfId });
  const epfTotals = epfHist.ok ? yearTotals(effectiveRows(epfHist.value.rows)) : new Map();
  check("FY total is the passbook, months not added", epfTotals.get("2025-26")?.employee.toDecimalString(), "21600.00");

  section("NPS without units: value = cost, units pending");
  const nps = await openDeposit.execute({ userId, name: "NPS", kind: "NPS", openedOn: on("2020-04-01"), npsTier: "TIER_I" });
  if (!nps.ok) throw new Error("nps");
  checkTrue("NPS contribution without units", (await add.execute({ userId, accountId: nps.value.accountId, requestKey: "n1", fromAccountId: bankId, drafts: [draft("2026-06-01", "5000")] })).ok);
  const l2 = await list.execute({ userId, asOf: on("2026-12-21") });
  const npsPos = l2.ok ? l2.value.positions.find((p) => p.deposit.id.equals(nps.value.accountId)) : undefined;
  check("NPS listed at cost", npsPos?.value.toDecimalString(), "5000.00");
  check("units pending", npsPos?.scheme?.unitsPending, true);
  checkTrue("NPS with units", (await add.execute({ userId, accountId: nps.value.accountId, requestKey: "n2", fromAccountId: bankId, drafts: [draft("2026-07-01", "4000", { npsScheme: "E", units: Quantity.fromString("100"), nav: UnitPrice.of("40") })] })).ok);

  section("Add entry: a past-dated entry saves and shows in history, for each kind");
  const appears = async (accountId: typeof ppfId, date: string) => {
    const h = await history.execute({ userId, accountId });
    return h.ok && h.value.rows.some((row) => !row.derived && row.on.toISO() === date);
  };
  checkTrue("PPF past entry saved", (await add.execute({ userId, accountId: ppfId, requestKey: "past-ppf", fromAccountId: bankId, drafts: [draft("2018-03-15", "2000")] })).ok);
  checkTrue("PPF past entry in history", await appears(ppfId, "2018-03-15"));
  checkTrue("EPF past entry saved", (await add.execute({ userId, accountId: epfId, requestKey: "past-epf", fromAccountId: bankId, drafts: [epfDraft("2021-01-01", "1800", "550")] })).ok);
  checkTrue("EPF past entry in history", await appears(epfId, "2021-01-01"));
  checkTrue("NPS past entry saved", (await add.execute({ userId, accountId: nps.value.accountId, requestKey: "past-nps", fromAccountId: bankId, drafts: [draft("2021-02-01", "3000")] })).ok);
  checkTrue("NPS past entry in history", await appears(nps.value.accountId, "2021-02-01"));

  section("slice 3b: SIP and opening balance in the add form, one atomic save");
  const count = async (table: string) => Number((await client.execute(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n);
  const ppfSip = await openDeposit.execute({
    userId, name: "PPF SIP", kind: "PPF", openedOn: on("2026-04-01"),
    openingBalance: { amount: r("20000"), on: on("2026-04-01") },
    sip: { from: on("2026-09-05"), day: 5, amount: r("5000"), fromAccountId: bankId },
  });
  if (!ppfSip.ok) console.log("PPF+SIP error:", ppfSip.error.message);
  checkTrue("PPF created with SIP and opening balance", ppfSip.ok);
  const ppfSipHist = ppfSip.ok ? await history.execute({ userId, accountId: ppfSip.value.accountId }) : null;
  check("Auto SIP: due dates up to today assumed paid", ppfSipHist?.ok && ppfSipHist.value.rows.filter((row) => row.derived).map((row) => row.on.toISO()).join(","), "2026-09-05,2026-10-05,2026-11-05,2026-12-05");
  checkTrue("opening balance row saved with the deposit", !!ppfSipHist?.ok && ppfSipHist.value.rows.some((row) => row.kind === "OPENING_BALANCE" && row.amount.toDecimalString() === "20000.00"));
  check("opening balance in the ledger", ppfSip.ok ? await bal(ppfSip.value.accountId) : "", "20000.00");

  const npsManual = await openDeposit.execute({
    userId, name: "NPS Manual", kind: "NPS", openedOn: on("2025-04-01"), npsTier: "TIER_II",
    sip: { from: on("2025-05-10"), day: 10, amount: r("2000"), mode: "MANUAL", frequency: "MONTHLY" },
  });
  checkTrue("NPS created with a Manual SIP", npsManual.ok);
  const npsHist = npsManual.ok ? await history.execute({ userId, accountId: npsManual.value.accountId }) : null;
  check("Manual SIP: nothing assumed", npsHist?.ok && npsHist.value.rows.filter((row) => row.derived).length, 0);
  check("Manual SIP stored", npsHist?.ok && npsHist.value.sip?.segments[0].mode, "MANUAL");

  const epfSplit = await openDeposit.execute({
    userId, name: "EPF Split", kind: "EPF", openedOn: on("2026-10-01"),
    sip: { from: on("2026-10-01"), day: 1, amount: zero, employee: r("1800"), employer: r("550"), voluntary: r("200"), fromAccountId: bankId },
  });
  checkTrue("EPF created with split SIP", epfSplit.ok);
  const epfSplitHist = epfSplit.ok ? await history.execute({ userId, accountId: epfSplit.value.accountId }) : null;
  const seg = epfSplitHist?.ok ? epfSplitHist.value.sip?.segments[0] : undefined;
  check("EPF SIP split stored", seg ? [seg.employee, seg.employer, seg.voluntary, seg.amount].map((m) => m.toDecimalString()).join(",") : "", "1800.00,550.00,200.00,2550.00");
  check("EPF assumed months (Oct, Nov, Dec)", epfSplitHist?.ok && epfSplitHist.value.rows.filter((row) => row.derived).length, 3);

  const accountsBefore = await count("ledger_accounts");
  const termsBefore = await count("deposit_terms");
  const txBefore = await count("transactions");
  const early = await openDeposit.execute({
    userId, name: "PPF Early SIP", kind: "PPF", openedOn: on("2026-06-01"),
    openingBalance: { amount: r("1000"), on: on("2026-06-01") },
    sip: { from: on("2026-05-01"), day: 1, amount: r("1000") },
  });
  checkTrue("SIP before opening refused", !early.ok);
  checkTrue("refusal names the SIP start field", !early.ok && !!(early.error as { fieldErrors?: Record<string, string[]> }).fieldErrors?.from);
  check("nothing created: accounts", await count("ledger_accounts"), accountsBefore);
  check("nothing created: terms", await count("deposit_terms"), termsBefore);
  check("nothing created: transactions", await count("transactions"), txBefore);
  checkTrue("zero SIP amount refused", !(await openDeposit.execute({ userId, name: "PPF Zero", kind: "PPF", openedOn: on("2026-06-01"), sip: { from: on("2026-06-01"), day: 1, amount: zero } })).ok);
  checkTrue("SIP on an FD refused", !(await openDeposit.execute({ userId, name: "FD SIP", kind: "FIXED_DEPOSIT", openedOn: on("2026-06-01"), principal: r("1000"), maturesOn: on("2027-06-01"), rate: Rate.annual("7"), sip: { from: on("2026-06-01"), day: 1, amount: r("1") } })).ok);
  check("still nothing created", await count("ledger_accounts"), accountsBefore);

  // Forced failure inside the database transaction: the scheme row insert fails after
  // the account, terms and posting were written. All of it must roll back.
  class FailingJournal extends DrizzleTransactionRepository {
    override async saveBatch(u: UserId, txns: readonly Transaction[], at: Date, options?: SaveBatchOptions) {
      const rowsIn = options?.schemeContributions ?? [];
      return super.saveBatch(u, txns, at, { ...options, schemeContributions: [...rowsIn, ...rowsIn] });
    }
  }
  const failingJournal = new FailingJournal(db);
  const failingOpen = new OpenDeposit(new OpenAccount(accounts, failingJournal, clock), lending, new RecordTransaction(accounts, failingJournal));
  let threw = false;
  let failedResult: Awaited<ReturnType<typeof failingOpen.execute>> | null = null;
  try {
    failedResult = await failingOpen.execute({
      userId, name: "PPF Atomic", kind: "PPF", openedOn: on("2026-04-01"),
      openingBalance: { amount: r("3000"), on: on("2026-04-01") },
      sip: { from: on("2026-04-05"), day: 5, amount: r("500") },
    });
  } catch {
    threw = true;
  }
  checkTrue("forced failure refused", threw || (failedResult !== null && !failedResult.ok));
  check("rolled back: accounts", await count("ledger_accounts"), accountsBefore);
  check("rolled back: terms", await count("deposit_terms"), termsBefore);
  check("rolled back: transactions", await count("transactions"), txBefore);

  section("slice 3c: idempotent deposit open (same key = one deposit)");
  {
    const snap = async () => [await count("ledger_accounts"), await count("deposit_terms"), await count("transactions"), await count("scheme_contributions")].join(",");
    const fd = { userId, name: "FD Idem", kind: "FIXED_DEPOSIT" as const, openedOn: on("2026-06-01"), principal: r("50000"), maturesOn: on("2027-06-01"), rate: Rate.annual("7"), fundedFromAccountId: bankId, idempotencyKey: "11111111-1111-4111-8111-111111111111" };
    const fd1 = await openDeposit.execute(fd);
    const afterFd = await snap();
    const fd2 = await openDeposit.execute(fd);
    checkTrue("FD: first and repeat both succeed", fd1.ok && fd2.ok);
    check("FD: repeat returns the same account", fd2.ok && fd1.ok && fd2.value.accountId.value === fd1.value.accountId.value, true);
    check("FD: repeat writes nothing", await snap(), afterFd);
    check("FD: funded once", fd1.ok ? await bal(fd1.value.accountId) : "", "50000.00");

    const rd = { userId, name: "RD Idem", kind: "RECURRING_DEPOSIT" as const, openedOn: on("2026-06-01"), instalment: r("2000"), months: 12, rate: Rate.annual("6.5"), idempotencyKey: "22222222-2222-4222-8222-222222222222" };
    const rd1 = await openDeposit.execute(rd);
    const afterRd = await snap();
    const rd2 = await openDeposit.execute(rd);
    check("RD: repeat returns the same account", rd1.ok && rd2.ok && rd1.value.accountId.value === rd2.value.accountId.value, true);
    check("RD: repeat writes nothing", await snap(), afterRd);

    const ppf = { userId, name: "PPF Idem", kind: "PPF" as const, openedOn: on("2026-04-01"), openingBalance: { amount: r("10000"), on: on("2026-04-01") }, sip: { from: on("2026-09-05"), day: 5, amount: r("1000"), fromAccountId: bankId }, idempotencyKey: "33333333-3333-4333-8333-333333333333" };
    const p1 = await openDeposit.execute(ppf);
    const afterPpf = await snap();
    const p2 = await openDeposit.execute(ppf);
    check("PPF+SIP+opening: repeat returns the same account", p1.ok && p2.ok && p1.value.accountId.value === p2.value.accountId.value, true);
    check("PPF+SIP+opening: repeat writes nothing", await snap(), afterPpf);
    check("PPF: opening balance booked once", p1.ok ? await bal(p1.value.accountId) : "", "10000.00");

    const before = await snap();
    const a = await openDeposit.execute({ ...rd, name: "RD Two", idempotencyKey: "44444444-4444-4444-8444-444444444444" });
    const b = await openDeposit.execute({ ...rd, name: "RD Two", idempotencyKey: "55555555-5555-4555-8555-555555555555" });
    check("different keys: two deposits", a.ok && b.ok && a.value.accountId.value !== b.value.accountId.value, true);
    check("different keys: two accounts written", (await count("ledger_accounts")) - Number(before.split(",")[0]), 2);

    for (const [label, input] of [
      ["FD", { ...fd, name: "FD Race", idempotencyKey: "66666666-6666-4666-8666-666666666666" }],
      ["PPF", { ...ppf, name: "PPF Race", idempotencyKey: "77777777-7777-4777-8777-777777777777" }],
    ] as const) {
      const pre = await count("ledger_accounts");
      const raced = await Promise.all([openDeposit.execute(input), openDeposit.execute(input), openDeposit.execute(input)]);
      checkTrue(`${label} concurrent: all succeed`, raced.every((x) => x.ok));
      check(`${label} concurrent: one id`, new Set(raced.map((x) => (x.ok ? x.value.accountId.value : "err"))).size, 1);
      check(`${label} concurrent: one account`, (await count("ledger_accounts")) - pre, 1);
    }

    // Cross-process race: the pre-write lookup misses (the other writer has not
    // committed yet), so the primary key refuses the insert and it maps to the saved one.
    for (const [label, input] of [["FD", fd], ["PPF", ppf]] as const) {
      const racer = new OpenDeposit(openAccount, lending, record);
      const patched = racer as unknown as { replay: (...args: unknown[]) => Promise<unknown> };
      const real = patched.replay.bind(racer);
      let first = true;
      patched.replay = async (...args: unknown[]) => (first ? ((first = false), null) : real(...args));
      const pre = await snap();
      const late = await racer.execute(input);
      const original = label === "FD" ? fd1 : p1;
      check(`${label} PK conflict: returns the saved deposit`, late.ok && original.ok && late.value.accountId.value === original.value.accountId.value, true);
      check(`${label} PK conflict: writes nothing`, await snap(), pre);
    }

    const changed = await openDeposit.execute({ ...fd, name: "FD Renamed" });
    checkTrue("same key, different deposit: refused", !changed.ok && /already saved a different deposit/.test(changed.error.message));
    const kindChanged = await openDeposit.execute({ ...rd, kind: "FIXED_DEPOSIT", principal: r("1"), maturesOn: on("2027-06-01") });
    checkTrue("same key, different kind: refused", !kindChanged.ok);

    const other = UserId.from("user_scheme_other");
    await db.insert(users).values({ id: other.value, name: "O", email: "o@example.com", emailVerified: true, createdAt: now, updatedAt: now });
    await new SeedChartOfAccounts(accounts).execute({ userId: other });
    const theirs = await openDeposit.execute({ ...rd, userId: other });
    checkTrue("other user, same key: own deposit", theirs.ok && rd1.ok && theirs.value.accountId.value !== rd1.value.accountId.value);
    checkTrue("other user cannot see the first user's deposit", theirs.ok && (await accounts.findById(userId, theirs.value.accountId)) === null);
    checkTrue("derived id is a valid UUID v5", /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(depositIdFor(userId, "k").value));
    check("no key: old behaviour, a fresh deposit each time", (await openDeposit.execute({ ...rd, name: "RD NoKey", idempotencyKey: undefined })).ok && (await openDeposit.execute({ ...rd, name: "RD NoKey", idempotencyKey: undefined })).ok, true);
  }

  section("2026-12-22: Invested column + PPF close early");
  {
    const events = new DrizzleDepositEventRepository(db);
    const closeEarly = new ClosePpfEarly(accounts, lending, events, balances, record, clock);
    const old = await openDeposit.execute({ userId, name: "PPF Old", kind: "PPF", openedOn: on("2018-05-01"), rate: Rate.annual("7.1") });
    if (!old.ok) throw new Error("ppf old");
    const oldId = old.value.accountId;
    await add.execute({ userId, accountId: oldId, requestKey: "old1", drafts: [{ ...draft("2018-05-01", "100000"), kind: "OPENING_BALANCE" }] });
    await add.execute({ userId, accountId: oldId, requestKey: "old2", fromAccountId: bankId, drafts: [draft("2026-04-03", "20000")] });
    const before = await list.execute({ userId, asOf: on("2026-12-21") });
    const pos = before.ok ? before.value.positions.find((p) => p.deposit.id.equals(oldId)) : undefined;
    check("invested = every payment in, tracked or not", pos?.invested.toDecimalString(), "120000.00");
    checkTrue("value above invested (interest earned)", !!pos && pos.value.isGreaterThan(pos.invested));
    const tooEarly = await closeEarly.execute({ userId, accountId: oldId, closedOn: on("2023-01-10"), destinationAccountId: bankId });
    checkTrue("closing before 5 complete FYs is refused", !tooEarly.ok && /five complete financial years/.test(tooEarly.error.message));
    const bankBefore = await balances.balanceOf(userId, bankId, on("2026-12-21"));
    const expected = (pos!.deposit as PublicProvidentFund).prematureClosure(on("2026-12-21")).proceeds;
    const closed = await closeEarly.execute({ userId, accountId: oldId, closedOn: on("2026-12-21"), destinationAccountId: bankId });
    checkTrue("PPF closed early", closed.ok);
    check("proceeds = domain closure value", closed.ok ? closed.value.proceeds?.toDecimalString() : null, expected.toDecimalString());
    check("bank receives the proceeds", (await balances.balanceOf(userId, bankId, on("2026-12-21"))).minus(bankBefore).toDecimalString(), expected.toDecimalString());
    check("PPF account emptied", (await balances.balanceOf(userId, oldId, on("2026-12-21"))).toDecimalString(), "0.00");
    const again = await closeEarly.execute({ userId, accountId: oldId, closedOn: on("2026-12-21"), destinationAccountId: bankId });
    checkTrue("repeat close is a replay, nothing doubled", again.ok && again.value.replayed);
    const after = await list.execute({ userId, asOf: on("2026-12-21") });
    const closedPos = after.ok ? after.value.positions.find((p) => p.deposit.id.equals(oldId)) : undefined;
    check("status after close", closedPos?.status, "CLOSED");
  }

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
