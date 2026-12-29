/**
 * Deposits redesign, slice 2 — FD/RD lifecycle.
 *
 * Part 1 is the closure arithmetic with worked examples (figures computed by hand
 * as exact rationals, rounded half-up to the paisa). Part 2 runs the use cases
 * against a real migrated libSQL file and checks idempotency and that the ledger
 * balances: every exit leaves the deposit account at exactly zero and the money
 * where the user chose.
 */

import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Percentage, Rate } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { Months, Ordinal } from "@/core/units";
import { Account, AccountCode, AccountId, AccountType } from "@/domain/accounts";
import { FixedDeposit, RecurringDeposit, effectiveClosureRate, type FixedDepositTerms } from "@/domain/deposits";
import { availableDepositActions, depositEventKey, deriveDepositStatus, type DepositEvent } from "@/domain/deposit-events";
import type { SaveBatchOptions, Transaction } from "@/domain/transactions";
import {
  DrizzleAccountRepository,
  DrizzleBalanceQuery,
  DrizzleDepositEventRepository,
  DrizzleDepositRepository,
  DrizzleTransactionRepository,
} from "@/infra/repositories";
import { OpenAccount, RecordTransaction, ReverseTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import {
  CloseDepositEarly,
  ListDeposits,
  MarkDepositMatured,
  MarkRdInstalmentMissed,
  OpenDeposit,
  PayRdInstalment,
  RenewDeposit,
  isUniqueViolation,
  PayRdInstalments,
  RemoveRdInstalmentRecord,
  EditDeposit,
} from "@/app/lending.usecases";
import { closeEarlySchema, instalmentSchema, markMaturedSchema, parseWith, payInstalmentSchema, renewSchema } from "../app/(root)/deposits/lifecycle-schema";
import { closureTermsOf, previewClosure } from "@/domain/deposit-closure-preview";
import { check, checkTrue, done, section } from "./harness";

const rupees = (value: string) => Money.fromRupees(value);
const on = (value: string) => CalendarDate.parse(value);

/* ═══ Part 1: arithmetic ═════════════════════════════════════════════ */

const account = Account.open({
  userId: UserId.from("u1"),
  code: AccountCode.parse("Assets:Deposits:FD"),
  name: "FD",
  type: AccountType.ASSET,
  subtype: "DEPOSIT",
});

section("effective closure rate");
check("min(7.1, 6.5) − 1 = 5.5", effectiveClosureRate(Rate.annual("7.1"), Rate.annual("6.5"), Percentage.of("1")).toString(), Rate.annual("5.5").toString());
check("card rate above contracted is ignored", effectiveClosureRate(Rate.annual("7.1"), Rate.annual("7.5"), Percentage.of("1")).toString(), Rate.annual("6.1").toString());
check("floored at zero", effectiveClosureRate(Rate.annual("0.5"), undefined, Percentage.of("1")).isZero, true);
check("no penalty, no card rate = contracted", effectiveClosureRate(Rate.annual("7.1")).toString(), Rate.annual("7.1").toString());

section("worked example 1 — cumulative FD broken after 2 years");
// ₹1,00,000 at 7.1% quarterly for 5y; broken at 2y; card rate for 2y 6.5%; penalty 1%.
// Effective 5.5% ⇒ 1,00,000 × (1 + 0.055/4)^8 = 1,11,544.19.
// Contracted for 2y: 1,00,000 × (1.01775)^8 − 1,00,000 = 15,114.20.
const FD: FixedDepositTerms = {
  principal: rupees("100000"),
  rate: Rate.annual("7.1"),
  openedOn: on("2026-04-01"),
  maturesOn: on("2031-04-01"),
  interestType: "COMPOUND",
  compounding: "QUARTERLY",
  payout: "CUMULATIVE",
  prematureWithdrawalPenalty: Percentage.of("1"),
};
const fd = new FixedDeposit(account, FD);
const closure = fd.prematureClosure(on("2028-04-01"), { heldPeriodRate: Rate.annual("6.5") });
check("proceeds", closure.proceeds.toDecimalString(), "111544.19");
check("interest at contracted rate", closure.contractedInterest.toDecimalString(), "15114.20");
check("interest earned", closure.interestEarned.toDecimalString(), "11544.19");
check("penalty impact = reduced interest", closure.penaltyImpact.toDecimalString(), "3570.01");
check("no clawback on a cumulative FD", closure.clawback.isZero, true);
check(
  "without a card rate the default is the contracted rate (6.1% effective)",
  fd.prematureWithdrawalValue(on("2028-04-01")).toDecimalString(),
  new FixedDeposit(account, { ...FD, rate: Rate.annual("6.1") }).valueOn(on("2028-04-01")).toDecimalString(),
);
check("a penalty override replaces the stored one", fd.prematureClosure(on("2028-04-01"), { penalty: Percentage.of("0") }).proceeds.toDecimalString(), fd.valueOn(on("2028-04-01")).toDecimalString());

section("worked example 2 — quarterly payout FD, clawback");
// ₹1,00,000 at 8% paying out quarterly; broken after exactly 4 quarters; penalty 1%.
// Paid out: 4 × 2,000 = 8,000. Recomputed at 7%: 4 × 1,750 = 7,000.
// Clawback 1,000 ⇒ proceeds 99,000.
const payout = new FixedDeposit(account, { ...FD, rate: Rate.annual("8"), maturesOn: on("2029-04-01"), payout: "PERIODIC_PAYOUT" });
const p = payout.prematureClosure(on("2027-04-01"));
check("already paid out", p.alreadyPaidOut.toDecimalString(), "8000.00");
check("recomputed interest", p.interestEarned.toDecimalString(), "7000.00");
check("clawback", p.clawback.toDecimalString(), "1000.00");
check("proceeds = principal − clawback", p.proceeds.toDecimalString(), "99000.00");

section("worked example 3 — rate floored at zero");
const tiny = new FixedDeposit(account, { ...FD, rate: Rate.annual("0.5") });
check("proceeds are the principal", tiny.prematureClosure(on("2028-04-01")).proceeds.toDecimalString(), "100000.00");

section("worked example 4 — RD closed early with a missed instalment");
// ₹5,000/month, 12 months, 7% quarterly, opened 1 Apr 2026, instalment 3 missed,
// closed 1 Oct 2026 (instalments 1–7 due, 6 paid). Effective 6%. Hand-computed
// per-instalment value sum: 30,426.82.
const rd = new RecurringDeposit(account, {
  instalment: rupees("5000"),
  rate: Rate.annual("7"),
  openedOn: on("2026-04-01"),
  months: Months(12),
  compounding: "QUARTERLY",
  missedInstalments: [Ordinal(3)],
  prematureWithdrawalPenalty: Percentage.of("1"),
});
const rc = rd.prematureClosure(on("2026-10-01"));
check("deposited = 6 paid instalments", rc.principal.toDecimalString(), "30000.00");
check("proceeds", rc.proceeds.toDecimalString(), "30426.82");
checkTrue("less than holding at the contracted rate", rc.proceeds.isLessThan(rd.valueOn(on("2026-10-01"))));
check("penalty impact = contracted − effective value", rc.penaltyImpact.toDecimalString(), rd.valueOn(on("2026-10-01")).minus(rc.proceeds).toDecimalString());
check("instalments due by 1 Oct", rd.instalmentsDueBy(on("2026-10-01")).join(","), "1,2,3,4,5,6,7");

section("status and actions are derived");
const ev = (kind: DepositEvent["kind"], n: number | null = null): DepositEvent => ({
  id: "e", accountId: AccountId.from("00000000-0000-4000-8000-000000000001"), kind, effectiveOn: on("2027-01-01"), instalmentNo: n,
  amount: null, transactionId: null, interestTransactionId: null, renewedToAccountId: null, details: {}, idempotencyKey: "k",
});
check("no events, before maturity", deriveDepositStatus([], on("2031-04-01"), on("2027-01-01")), "ACTIVE");
check("no events, past maturity", deriveDepositStatus([], on("2026-04-01"), on("2027-01-01")), "MATURITY_DUE");
check("closed early", deriveDepositStatus([ev("CLOSED_EARLY")], on("2031-04-01"), on("2027-01-01")), "CLOSED");
check("renewed", deriveDepositStatus([ev("RENEWED")], on("2026-04-01"), on("2027-01-01")), "RENEWED");
const fdActive = availableDepositActions({ kind: "FIXED_DEPOSIT", status: "ACTIVE" });
check("active FD: close early only", [fdActive.closeEarly, fdActive.markMatured, fdActive.renew].join(), "true,false,false");
const fdDue = availableDepositActions({ kind: "FIXED_DEPOSIT", status: "MATURITY_DUE" });
check("due FD: mature or renew", [fdDue.closeEarly, fdDue.markMatured, fdDue.renew].join(), "false,true,true");
check("RD next instalment skips paid and missed", availableDepositActions({ kind: "RECURRING_DEPOSIT", status: "ACTIVE", dueInstalments: [1, 2, 3], events: [ev("INSTALMENT_PAID", 1), ev("INSTALMENT_MISSED", 2)] }).nextInstalment, 3);
check("closed: nothing", availableDepositActions({ kind: "FIXED_DEPOSIT", status: "CLOSED" }).closeEarly, false);

section("slice 2b: an unrecorded RD instalment is unpaid");
const rdTerms = { instalment: rupees("5000"), rate: Rate.annual("7"), openedOn: on("2026-04-01"), months: Months(12), compounding: "QUARTERLY" as const };
const nothingPaid = new RecurringDeposit(account, { ...rdTerms, paidInstalments: [] });
check("no recorded payment: value today 0", nothingPaid.valueOn(on("2026-10-01")).toDecimalString(), "0.00");
check("no recorded payment: deposited 0", nothingPaid.depositedBy(on("2026-10-01")).toDecimalString(), "0.00");
check("no recorded payment: maturity 0", nothingPaid.maturityValue().toDecimalString(), "0.00");
check("no recorded payment: early close pays 0", nothingPaid.prematureClosure(on("2026-10-01")).proceeds.toDecimalString(), "0.00");
const twoPaid = new RecurringDeposit(account, { ...rdTerms, paidInstalments: [Ordinal(1), Ordinal(2)] });
const onlyTwo = new RecurringDeposit(account, { ...rdTerms, missedInstalments: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => Ordinal(n)) });
check("two recorded: deposited 10,000", twoPaid.depositedBy(on("2026-10-01")).toDecimalString(), "10000.00");
check("two recorded: value = the two instalments only", twoPaid.valueOn(on("2026-10-01")).toDecimalString(), onlyTwo.valueOn(on("2026-10-01")).toDecimalString());
check("two recorded: maturity counts only them", twoPaid.maturityValue().toDecimalString(), onlyTwo.maturityValue().toDecimalString());
checkTrue("hypothetical RD (no paid list) keeps the full projection", rd.maturityValue().isGreaterThan(twoPaid.maturityValue()));
check("closure preview carries the paid list", closureTermsOf(twoPaid).kind === "RECURRING_DEPOSIT" ? JSON.stringify((closureTermsOf(twoPaid) as { paid: number[] | null }).paid) : "", "[1,2]");
const overdueActions = availableDepositActions({ kind: "RECURRING_DEPOSIT", status: "ACTIVE", dueInstalments: [1, 2, 3, 4], events: [ev("INSTALMENT_PAID", 2)] });
check("overdue = due with no record", overdueActions.overdue.join(), "1,3,4");
check("next instalment = oldest overdue", overdueActions.nextInstalment, 1);
check("R4 helper recognises a SQLite unique error", isUniqueViolation(new Error("x", { cause: new Error("SQLITE_CONSTRAINT_UNIQUE: UNIQUE constraint failed: deposit_events.idempotency_key") })), true);
check("R4 helper ignores other errors", isUniqueViolation(new Error("FOREIGN KEY constraint failed")), false);

section("action validation");
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b2";
const okClose = parseWith(closeEarlySchema, { accountId: A, closedOn: "2028-04-01", destinationAccountId: B, heldPeriodRate: "", penalty: "1" });
checkTrue("close: blank card rate is accepted (defaults to contracted)", okClose.ok && okClose.value.heldPeriodRate === undefined);
const badClose = parseWith(closeEarlySchema, { accountId: A, closedOn: "", destinationAccountId: "nope", heldPeriodRate: "6.5%" });
checkTrue("close: missing date, bad account and bad rate are field errors", !badClose.ok && !!badClose.fieldErrors.closedOn && !!badClose.fieldErrors.destinationAccountId && !!badClose.fieldErrors.heldPeriodRate);
checkTrue("matured: blank date ok", parseWith(markMaturedSchema, { accountId: A, destinationAccountId: B, maturedOn: "" }).ok);
const renewNoAcct = parseWith(renewSchema, { accountId: A, rollover: "PRINCIPAL", rate: "7", newMaturesOn: "2029-01-01", interestAccountId: "" });
checkTrue("renew principal-only needs an interest account", !renewNoAcct.ok && !!renewNoAcct.fieldErrors.interestAccountId);
checkTrue("renew principal+interest does not", parseWith(renewSchema, { accountId: A, rollover: "PRINCIPAL_AND_INTEREST", rate: "7", newMaturesOn: "2029-01-01" }).ok);
checkTrue("instalment 0 refused", !parseWith(instalmentSchema, { accountId: A, instalmentNo: "0" }).ok);
checkTrue("pay needs a source", !parseWith(payInstalmentSchema, { accountId: A, instalmentNo: "2", fromAccountId: "" }).ok);

section("the sheet preview uses the same arithmetic");
const terms = closureTermsOf(fd);
const pv = previewClosure(terms, { closedOn: "2028-04-01", heldPeriodRate: "6.5", penalty: "" });
check("preview proceeds = domain proceeds", pv?.proceeds.toDecimalString(), "111544.19");
check("preview refuses a date at maturity", previewClosure(terms, { closedOn: "2031-04-01", heldPeriodRate: "", penalty: "" }), null);
check("preview refuses a malformed rate", previewClosure(terms, { closedOn: "2028-04-01", heldPeriodRate: "abc", penalty: "" }), null);
check("RD terms round-trip with the missed instalment", previewClosure(closureTermsOf(rd), { closedOn: "2026-10-01", heldPeriodRate: "", penalty: "" })?.proceeds.toDecimalString(), "30426.82");

/* ═══ Part 2: use cases on a real database ═══════════════════════════ */

const DB_FILE = "./tmp/deposit-lifecycle.db";

async function main() {
  for (const suffix of ["", "-shm", "-wal"]) {
    try {
      rmSync(DB_FILE + suffix);
    } catch {
      /* not there */
    }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      const trimmed = statement.trim();
      if (trimmed) await client.execute(trimmed);
    }
  }
  const userId = UserId.from("user_deposit_lifecycle");
  const now = new Date("2028-04-01T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "T", email: "dl@example.com", emailVerified: true, createdAt: now, updatedAt: now });

  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  const lending = new DrizzleDepositRepository(db);
  const events = new DrizzleDepositEventRepository(db);
  const record = new RecordTransaction(accounts, journal);
  const openAccount = new OpenAccount(accounts, journal, clock);
  const openDeposit = new OpenDeposit(openAccount, lending, record);
  const deps = [accounts, lending, events, balances, record, clock] as const;
  const close = new CloseDepositEarly(...deps);
  const mature = new MarkDepositMatured(...deps);
  const renew = new RenewDeposit(...deps, openDeposit);
  const pay = new PayRdInstalment(...deps);
  const miss = new MarkRdInstalmentMissed(...deps);
  const list = new ListDeposits(accounts, lending, balances, events);

  await new SeedChartOfAccounts(accounts).execute({ userId });
  const bank = await openAccount.execute({ userId, name: "Bank", type: "ASSET", subtype: "BANK", openingBalance: rupees("1000000"), openingBalanceOn: on("2026-03-31") });
  if (!bank.ok) throw new Error("bank");
  const bankId = bank.value.accountId;
  const bal = (id: AccountId, date: string) => balances.balanceOf(userId, id, on(date)).then((m) => m.toDecimalString());

  section("CloseDepositEarly books proceeds, interest and leaves the FD at zero");
  const fdOpen = await openDeposit.execute({
    userId, name: "FD A", kind: "FIXED_DEPOSIT", openedOn: on("2026-04-01"), principal: rupees("100000"), maturesOn: on("2031-04-01"),
    rate: Rate.annual("7.1"), compounding: "QUARTERLY", payout: "CUMULATIVE", prematurePenalty: Percentage.of("1"), fundedFromAccountId: bankId,
  });
  if (!fdOpen.ok) throw new Error("fd");
  const fdId = fdOpen.value.accountId;
  const closed = await close.execute({ userId, accountId: fdId, closedOn: on("2028-04-01"), destinationAccountId: bankId, heldPeriodRate: Rate.annual("6.5") });
  checkTrue("closed", closed.ok);
  if (closed.ok) {
    check("proceeds", closed.value.proceeds?.toDecimalString(), "111544.19");
    check("interest booked", closed.value.interest?.toDecimalString(), "11544.19");
    check("two legs: interest + transfer out", closed.value.transactionIds.length, 2);
  }
  check("FD balance is zero", await bal(fdId, "2028-04-01"), "0.00");
  check("bank = 10,00,000 − 1,00,000 + 1,11,544.19", await bal(bankId, "2028-04-01"), "1011544.19");

  section("idempotency");
  const again = await close.execute({ userId, accountId: fdId, closedOn: on("2028-04-01"), destinationAccountId: bankId });
  checkTrue("a repeat replays", again.ok && again.value.replayed);
  check("and posts nothing", await bal(bankId, "2028-04-01"), "1011544.19");
  const wrongKind = await mature.execute({ userId, accountId: fdId, destinationAccountId: bankId });
  checkTrue("matured after closed is refused", !wrongKind.ok);

  section("validation");
  const fdB = await openDeposit.execute({ userId, name: "FD B", kind: "FIXED_DEPOSIT", openedOn: on("2026-04-01"), principal: rupees("50000"), maturesOn: on("2027-04-01"), rate: Rate.annual("7"), fundedFromAccountId: bankId });
  if (!fdB.ok) throw new Error("fdB");
  checkTrue("close on/after maturity is refused", !(await close.execute({ userId, accountId: fdB.value.accountId, closedOn: on("2027-04-01"), destinationAccountId: bankId })).ok);
  checkTrue("destination = deposit is refused", !(await close.execute({ userId, accountId: fdB.value.accountId, closedOn: on("2026-10-01"), destinationAccountId: fdB.value.accountId })).ok);
  checkTrue("mark matured before maturity is refused", !(await mature.execute({ userId, accountId: fdB.value.accountId, destinationAccountId: bankId, maturedOn: on("2027-03-01") })).ok);

  section("RenewDeposit: principal rolls over, interest paid out");
  const bankBefore = await bal(bankId, "2027-04-01");
  const renewed = await renew.execute({ userId, accountId: fdB.value.accountId, rollover: "PRINCIPAL", interestAccountId: bankId, rate: Rate.annual("7.25"), newMaturesOn: on("2028-04-01") });
  checkTrue("renewed", renewed.ok);
  if (renewed.ok && renewed.value.renewedToAccountId) {
    const maturity = new FixedDeposit(account, { ...FD, principal: rupees("50000"), rate: Rate.annual("7"), maturesOn: on("2027-04-01"), prematureWithdrawalPenalty: undefined }).maturityValue();
    check("old FD at zero", await bal(fdB.value.accountId, "2027-04-01"), "0.00");
    check("new FD holds the principal", await bal(renewed.value.renewedToAccountId, "2027-04-01"), "50000.00");
    check("bank received only the interest", (await balances.balanceOf(userId, bankId, on("2027-04-01"))).minus(rupees(bankBefore)).toDecimalString(), maturity.minus(rupees("50000")).toDecimalString());
  }
  checkTrue("renew twice replays", (await renew.execute({ userId, accountId: fdB.value.accountId, rollover: "PRINCIPAL", interestAccountId: bankId, rate: Rate.annual("7.25"), newMaturesOn: on("2028-04-01") })).ok);

  section("RD instalments, missed instalments and early closure");
  const rdOpen = await openDeposit.execute({ userId, name: "RD", kind: "RECURRING_DEPOSIT", openedOn: on("2026-04-01"), instalment: rupees("5000"), months: 12, rate: Rate.annual("7"), compounding: "QUARTERLY", prematurePenalty: Percentage.of("1") });
  if (!rdOpen.ok) throw new Error("rd");
  const rdId = rdOpen.value.accountId;
  for (const n of [1, 2, 4, 5, 6, 7]) {
    const paid = await pay.execute({ userId, accountId: rdId, instalmentNo: n, fromAccountId: bankId });
    checkTrue(`instalment ${n} paid`, paid.ok);
  }
  checkTrue("missed 3", (await miss.execute({ userId, accountId: rdId, instalmentNo: 3 })).ok);
  checkTrue("paying a missed instalment is refused", !(await pay.execute({ userId, accountId: rdId, instalmentNo: 3, fromAccountId: bankId })).ok);
  checkTrue("missing a paid instalment is refused", !(await miss.execute({ userId, accountId: rdId, instalmentNo: 1 })).ok);
  const repeatPay = await pay.execute({ userId, accountId: rdId, instalmentNo: 1, fromAccountId: bankId });
  checkTrue("paying twice replays", repeatPay.ok && repeatPay.value.replayed);
  check("RD booked = 6 × 5,000", await bal(rdId, "2026-10-01"), "30000.00");
  checkTrue("out-of-range instalment refused", !(await pay.execute({ userId, accountId: rdId, instalmentNo: 13, fromAccountId: bankId })).ok);

  const listed = await list.execute({ userId, asOf: on("2026-10-15") });
  const rdPos = listed.ok ? listed.value.positions.find((pos) => pos.deposit.id.equals(rdId)) : undefined;
  check("missed instalment persists through the loader", rdPos?.deposit instanceof RecurringDeposit ? rdPos.deposit.terms.missedInstalments?.join() : "", "3");
  check("status active", rdPos?.status, "ACTIVE");

  const rdClosed = await close.execute({ userId, accountId: rdId, closedOn: on("2026-10-01"), destinationAccountId: bankId });
  checkTrue("RD closed", rdClosed.ok);
  if (rdClosed.ok) check("RD proceeds (worked example 4)", rdClosed.value.proceeds?.toDecimalString(), "30426.82");
  check("RD at zero", await bal(rdId, "2026-10-01"), "0.00");
  checkTrue("paying after closure refused", !(await pay.execute({ userId, accountId: rdId, instalmentNo: 8, fromAccountId: bankId })).ok);

  const after = await list.execute({ userId, asOf: on("2028-04-02") });
  if (after.ok) {
    const a = after.value.positions.find((pos) => pos.deposit.id.equals(fdId));
    check("closed FD shows CLOSED", a?.status, "CLOSED");
    check("and is valued at what the ledger holds (zero)", a?.value.toDecimalString(), "0.00");
    check("RD shows CLOSED", after.value.positions.find((pos) => pos.deposit.id.equals(rdId))?.status, "CLOSED");
  }

  section("D1: an event-write failure commits nothing, and a retry succeeds");
  /** Throws inside saveBatch's SQL transaction, after the legs are inserted. */
  class FailingEventJournal extends DrizzleTransactionRepository {
    failNext = false;
    override async saveBatch(u: UserId, txns: readonly Transaction[], at: Date, options?: SaveBatchOptions) {
      if (this.failNext && options?.depositEvent) {
        this.failNext = false;
        const event = options.depositEvent;
        options = {
          ...options,
          depositEvent: new Proxy(event, {
            get(target, prop, receiver) {
              if (prop === "details") throw new Error("injected event-write failure");
              return Reflect.get(target, prop, receiver);
            },
          }),
        };
      }
      return super.saveBatch(u, txns, at, options);
    }
  }
  const flaky = new FailingEventJournal(db);
  const flakyDeps = [accounts, lending, events, balances, new RecordTransaction(accounts, flaky), clock] as const;
  const closeFlaky = new CloseDepositEarly(...flakyDeps);
  const renewFlaky = new RenewDeposit(...flakyDeps, openDeposit);
  const payFlaky = new PayRdInstalment(...flakyDeps);
  const postingCount = async () => Number((await client.execute("SELECT COUNT(*) AS n FROM postings WHERE deleted_at IS NULL")).rows[0].n);
  const rejects = (p: Promise<unknown>) => p.then(() => false, () => true);

  const fdC = await openDeposit.execute({ userId, name: "FD C", kind: "FIXED_DEPOSIT", openedOn: on("2026-04-01"), principal: rupees("40000"), maturesOn: on("2030-04-01"), rate: Rate.annual("7"), fundedFromAccountId: bankId });
  if (!fdC.ok) throw new Error("fdC");
  const fdCId = fdC.value.accountId;
  const bankC = await bal(bankId, "2028-04-01");
  const postingsC = await postingCount();
  flaky.failNext = true;
  checkTrue("close with a failing event write throws", await rejects(closeFlaky.execute({ userId, accountId: fdCId, closedOn: on("2028-04-01"), destinationAccountId: bankId })));
  check("no legs committed (posting count unchanged)", await postingCount(), postingsC);
  check("FD balance unchanged", await bal(fdCId, "2028-04-01"), "40000.00");
  check("bank unchanged", await bal(bankId, "2028-04-01"), bankC);
  check("no event written", (await events.listEvents(userId, fdCId)).length, 0);
  const retryC = await closeFlaky.execute({ userId, accountId: fdCId, closedOn: on("2028-04-01"), destinationAccountId: bankId });
  checkTrue("retry succeeds", retryC.ok && !retryC.value.replayed);
  check("FD at zero after retry", await bal(fdCId, "2028-04-01"), "0.00");
  check("exactly one live event", (await events.listEvents(userId, fdCId)).length, 1);

  section("D1: undoing the batch also removes the event");
  const txnIdC = retryC.ok ? retryC.value.transactionIds[0] : "";
  const req = await client.execute({ sql: "SELECT request_id FROM audit_events WHERE entity_id = ? LIMIT 1", args: [txnIdC] });
  const requestId = String(req.rows[0]?.request_id ?? "");
  checkTrue("batch request id found", requestId.length > 0);
  await journal.invertBatch(userId, requestId, now);
  check("undo restores the FD balance", await bal(fdCId, "2028-04-01"), "40000.00");
  check("the event no longer counts", (await events.listEvents(userId, fdCId)).length, 0);
  checkTrue("idempotency lookup no longer finds it", (await events.findByIdempotencyKey(userId, depositEventKey.terminal(fdCId))) === null);
  const listedC = await list.execute({ userId, asOf: on("2028-04-01") });
  check("status is ACTIVE again", listedC.ok ? listedC.value.positions.find((pos) => pos.deposit.id.equals(fdCId))?.status : "", "ACTIVE");
  const againC = await close.execute({ userId, accountId: fdCId, closedOn: on("2028-04-01"), destinationAccountId: bankId });
  checkTrue("closing again after undo succeeds", againC.ok && !againC.value.replayed);
  check("FD at zero again", await bal(fdCId, "2028-04-01"), "0.00");

  section("D1: one refused leg saves nothing (all or nothing)");
  const fdD = await openDeposit.execute({ userId, name: "FD D", kind: "FIXED_DEPOSIT", openedOn: on("2026-04-01"), principal: rupees("30000"), maturesOn: on("2030-04-01"), rate: Rate.annual("7"), fundedFromAccountId: bankId });
  if (!fdD.ok) throw new Error("fdD");
  const fdDId = fdD.value.accountId;
  // Occupy the OUT leg's fingerprint so only that leg is refused; the interest leg alone is valid.
  const blocker = await record.execute({ userId, fromAccountId: bankId, toAccountId: fdDId, amount: rupees("1"), postedOn: on("2026-05-01"), narration: "blocker", fingerprint: `${depositEventKey.terminal(fdDId)}:out:0` });
  checkTrue("blocker recorded", blocker.ok);
  const postingsD = await postingCount();
  const refusedD = await close.execute({ userId, accountId: fdDId, closedOn: on("2028-04-01"), destinationAccountId: bankId });
  checkTrue("close is refused", !refusedD.ok);
  check("no leg saved", await postingCount(), postingsD);
  check("FD D balance unchanged", await bal(fdDId, "2028-04-01"), "30001.00");
  check("no event", (await events.listEvents(userId, fdDId)).length, 0);

  section("D1: a failed RD instalment write commits nothing, retry succeeds");
  const rdE = await openDeposit.execute({ userId, name: "RD E", kind: "RECURRING_DEPOSIT", openedOn: on("2028-01-01"), instalment: rupees("2000"), months: 12, rate: Rate.annual("7") });
  if (!rdE.ok) throw new Error("rdE");
  flaky.failNext = true;
  checkTrue("pay with failing event write throws", await rejects(payFlaky.execute({ userId, accountId: rdE.value.accountId, instalmentNo: 1, fromAccountId: bankId })));
  check("RD E balance unchanged", await bal(rdE.value.accountId, "2028-04-01"), "0.00");
  checkTrue("retry pays", (await payFlaky.execute({ userId, accountId: rdE.value.accountId, instalmentNo: 1, fromAccountId: bankId })).ok);
  check("RD E holds one instalment", await bal(rdE.value.accountId, "2028-04-01"), "2000.00");
  const notDue = await miss.execute({ userId, accountId: rdE.value.accountId, instalmentNo: 6 });
  checkTrue("marking a not-yet-due instalment missed is refused", !notDue.ok && !!(notDue.error as { fieldErrors?: Record<string, string[]> }).fieldErrors?.instalmentNo);
  checkTrue("marking a due instalment missed works", (await miss.execute({ userId, accountId: rdE.value.accountId, instalmentNo: 2 })).ok);

  section("D1: a renew failure leaves no partial money movement; retry reuses the new account");
  const fdF = await openDeposit.execute({ userId, name: "FD F", kind: "FIXED_DEPOSIT", openedOn: on("2026-04-01"), principal: rupees("20000"), maturesOn: on("2027-04-01"), rate: Rate.annual("7"), fundedFromAccountId: bankId });
  if (!fdF.ok) throw new Error("fdF");
  const fdFId = fdF.value.accountId;
  const bankF = await bal(bankId, "2028-04-01");
  const postingsF = await postingCount();
  const renewInput = { userId, accountId: fdFId, rollover: "PRINCIPAL" as const, interestAccountId: bankId, rate: Rate.annual("7.25"), newMaturesOn: on("2028-04-01"), name: "FD F renewed" };
  flaky.failNext = true;
  checkTrue("renew with a failing event write throws", await rejects(renewFlaky.execute(renewInput)));
  check("no legs committed", await postingCount(), postingsF);
  check("old FD still holds the principal", await bal(fdFId, "2027-04-01"), "20000.00");
  check("bank unchanged (no interest paid out)", await bal(bankId, "2028-04-01"), bankF);
  check("no RENEWED event", (await events.listEvents(userId, fdFId)).filter((e) => e.kind === "RENEWED").length, 0);
  check("R1: a RENEWAL_PENDING marker names the opened account", (await events.listEvents(userId, fdFId)).filter((e) => e.kind === "RENEWAL_PENDING").length, 1);
  const orphan = (await accounts.list(userId, { includeClosed: true })).filter((a) => a.displayName === "FD F renewed");
  check("the new account exists once, empty", orphan.length, 1);
  const renewedF = await renewFlaky.execute(renewInput);
  checkTrue("retry renews", renewedF.ok && !renewedF.value.replayed);
  checkTrue("and reuses the account the failed attempt opened", renewedF.ok && renewedF.value.renewedToAccountId?.value === orphan[0]?.id.value);
  check("still only one renewed account", (await accounts.list(userId, { includeClosed: true })).filter((a) => a.displayName === "FD F renewed").length, 1);
  check("old FD at zero", await bal(fdFId, "2027-04-01"), "0.00");
  if (renewedF.ok && renewedF.value.renewedToAccountId) check("new FD holds the principal", await bal(renewedF.value.renewedToAccountId, "2027-04-01"), "20000.00");

  section("overdue RD instalments stay payable after maturity");
  checkTrue("MATURITY_DUE RD still offers the next unpaid instalment", availableDepositActions({ kind: "RECURRING_DEPOSIT", status: "MATURITY_DUE", dueInstalments: [1, 2, 3], events: [] }).nextInstalment === 1);

  section("slice 2b: a stored RD with nothing recorded is worth nothing");
  const rdU = await openDeposit.execute({ userId, name: "RD unpaid", kind: "RECURRING_DEPOSIT", openedOn: on("2027-12-01"), instalment: rupees("2500"), months: 24, rate: Rate.annual("7"), autoDebit: false });
  if (!rdU.ok) throw new Error("rdU");
  const listedU = await list.execute({ userId, asOf: on("2028-04-01") });
  const posU = listedU.ok ? listedU.value.positions.find((pos) => pos.deposit.id.equals(rdU.value.accountId)) : undefined;
  check("value today 0", posU?.value.toDecimalString(), "0.00");
  check("accrued 0", posU?.unbooked.toDecimalString(), "0.00");
  check("5 instalments overdue (Dec–Apr)", posU?.actions.overdue.length, 5);
  checkTrue("pay instalment 1", (await pay.execute({ userId, accountId: rdU.value.accountId, instalmentNo: 1, fromAccountId: bankId })).ok);
  const listedU2 = await list.execute({ userId, asOf: on("2028-04-01") });
  const posU2 = listedU2.ok ? listedU2.value.positions.find((pos) => pos.deposit.id.equals(rdU.value.accountId)) : undefined;
  check("now 4 overdue", posU2?.actions.overdue.join(), "2,3,4,5");
  checkTrue("value reflects only the paid instalment", !!posU2 && posU2.value.isPositive && posU2.value.isLessThan(rupees("2600")));

  section("R1: renewal never reuses an unrelated empty FD with the same name");
  const decoy = await openAccount.execute({ userId, name: "FD G renewed", type: "ASSET", subtype: "DEPOSIT", openingBalance: null, openingBalanceOn: on("2026-04-01") });
  if (!decoy.ok) throw new Error("decoy");
  const fdG = await openDeposit.execute({ userId, name: "FD G", kind: "FIXED_DEPOSIT", openedOn: on("2026-04-01"), principal: rupees("10000"), maturesOn: on("2027-04-01"), rate: Rate.annual("7"), fundedFromAccountId: bankId });
  if (!fdG.ok) throw new Error("fdG");
  const renewG = { userId, accountId: fdG.value.accountId, rollover: "PRINCIPAL_AND_INTEREST" as const, rate: Rate.annual("7"), newMaturesOn: on("2028-04-01"), name: "FD G renewed" };
  flaky.failNext = true;
  checkTrue("first attempt fails", await rejects(renewFlaky.execute(renewG)));
  const renewedG = await renewFlaky.execute(renewG);
  checkTrue("retry renews", renewedG.ok);
  checkTrue("the decoy is not picked", renewedG.ok && !renewedG.value.renewedToAccountId?.equals(decoy.value.accountId));
  check("decoy still empty", await bal(decoy.value.accountId, "2028-04-01"), "0.00");
  check("exactly two accounts share the name (decoy + the one renewal opened)", (await accounts.list(userId, { includeClosed: true })).filter((a) => a.displayName === "FD G renewed").length, 2);

  section("R4: losing a double-submit race returns 'already recorded', not a raw error");
  /** Commits the batch, then reports the unique-index error a concurrent twin would have hit. */
  class RacingJournal extends DrizzleTransactionRepository {
    override async saveBatch(u: UserId, txns: readonly Transaction[], at: Date, options?: SaveBatchOptions): Promise<{ requestId: string }> {
      await super.saveBatch(u, txns, at, options);
      throw new Error("Failed query", { cause: new Error("SQLITE_CONSTRAINT_UNIQUE: UNIQUE constraint failed: transactions.fingerprint") });
    }
  }
  const racing = [accounts, lending, events, balances, new RecordTransaction(accounts, new RacingJournal(db)), clock] as const;
  const raced = await new PayRdInstalment(...racing).execute({ userId, accountId: rdU.value.accountId, instalmentNo: 2, fromAccountId: bankId });
  checkTrue("returns Ok, replayed", raced.ok && raced.value.replayed);
  check("money moved once", await bal(rdU.value.accountId, "2028-04-01"), "5000.00");

  section("B1/B2: an auto-debit RD counts every due instalment, nothing overdue");
  const rdA = await openDeposit.execute({ userId, name: "RD auto", kind: "RECURRING_DEPOSIT", openedOn: on("2027-12-01"), instalment: rupees("2500"), months: 24, rate: Rate.annual("7") });
  if (!rdA.ok) throw new Error("rdA");
  const posA = (await list.execute({ userId, asOf: on("2028-04-01") }));
  const a1 = posA.ok ? posA.value.positions.find((p) => p.deposit.id.equals(rdA.value.accountId)) : undefined;
  check("no overdue", a1?.actions.overdue.length, 0);
  checkTrue("value includes 5 auto instalments", !!a1 && a1.value.isGreaterThan(rupees("12500")));
  check("recorded (ledger) is 0", a1?.booked.toDecimalString(), "0.00");
  checkTrue("accrued is interest only (< 200)", !!a1 && a1.unbooked.isPositive && a1.unbooked.isLessThan(rupees("200")));
  checkTrue("mark instalment 2 missed", (await miss.execute({ userId, accountId: rdA.value.accountId, instalmentNo: 2 })).ok);
  const a2 = await list.execute({ userId, asOf: on("2028-04-01") });
  const a2p = a2.ok ? a2.value.positions.find((p) => p.deposit.id.equals(rdA.value.accountId)) : undefined;
  checkTrue("a missed mark lowers the value", !!a1 && !!a2p && a2p.value.isLessThan(a1.value));

  section("B3: remove one instalment record");
  const reverseTx = new ReverseTransaction(journal, clock);
  const removeRec = new RemoveRdInstalmentRecord(...deps, reverseTx);
  checkTrue("remove the missed mark", (await removeRec.execute({ userId, accountId: rdA.value.accountId, instalmentNo: 2 })).ok);
  const a3 = await list.execute({ userId, asOf: on("2028-04-01") });
  check("value back to all-paid", a3.ok ? a3.value.positions.find((p) => p.deposit.id.equals(rdA.value.accountId))?.value.toDecimalString() : "", a1?.value.toDecimalString());
  // rdU (auto-debit off) has instalments 1 and 2 recorded at this point.
  const removedPaid = await removeRec.execute({ userId, accountId: rdU.value.accountId, instalmentNo: 1 });
  checkTrue("remove a recorded payment", removedPaid.ok && removedPaid.value.removed === "INSTALMENT_PAID");
  check("its transfer is reversed (RD holds one instalment)", await bal(rdU.value.accountId, "2028-04-01"), "2500.00");
  checkTrue("no record left to remove", !(await removeRec.execute({ userId, accountId: rdU.value.accountId, instalmentNo: 1 })).ok);
  checkTrue("it can be paid again (new fingerprint generation)", (await pay.execute({ userId, accountId: rdU.value.accountId, instalmentNo: 1, fromAccountId: bankId })).ok);
  check("RD holds two instalments again", await bal(rdU.value.accountId, "2028-04-01"), "5000.00");

  section("bulk: many instalments in one atomic batch");
  const bulk = new PayRdInstalments(...deps);
  const postingsBefore = await postingCount();
  const refusedBulk = await bulk.execute({ userId, accountId: rdU.value.accountId, fromAccountId: bankId, instalments: [{ instalmentNo: 3 }, { instalmentNo: 4 }, { instalmentNo: 9, paidOn: on("2099-01-01") }] });
  checkTrue("a future payment date refuses the whole batch (early ordinals paid today are allowed)", !refusedBulk.ok);
  checkTrue("a payment dated before opening refuses the whole batch", !(await bulk.execute({ userId, accountId: rdU.value.accountId, fromAccountId: bankId, instalments: [{ instalmentNo: 3, paidOn: on("2000-01-01") }] })).ok);
  check("nothing posted", await postingCount(), postingsBefore);
  const bulkOk = await bulk.execute({ userId, accountId: rdU.value.accountId, fromAccountId: bankId, instalments: [{ instalmentNo: 2 }, { instalmentNo: 3, paidOn: on("2028-02-05") }, { instalmentNo: 4 }, { instalmentNo: 5 }] });
  checkTrue("bulk records 3, skips the already-paid 2", bulkOk.ok && bulkOk.value.paid === 3 && bulkOk.value.skipped === 1);
  check("RD holds 5 instalments", await bal(rdU.value.accountId, "2028-04-01"), "12500.00");
  check("one PAID event per instalment", (await events.listEvents(userId, rdU.value.accountId)).filter((e) => e.kind === "INSTALMENT_PAID").length, 5);
  check("instalment 3 kept its own date", (await events.findByIdempotencyKey(userId, depositEventKey.instalment(rdU.value.accountId, 3)))?.effectiveOn.toISO(), "2028-02-05");
  const listedBulk = await list.execute({ userId, asOf: on("2028-04-01") });
  check("nothing overdue now", listedBulk.ok ? listedBulk.value.positions.find((p) => p.deposit.id.equals(rdU.value.accountId))?.actions.overdue.length : -1, 0);
  const replayBulk = await bulk.execute({ userId, accountId: rdU.value.accountId, fromAccountId: bankId, instalments: [{ instalmentNo: 3 }] });
  checkTrue("repeat is a no-op", replayBulk.ok && replayBulk.value.paid === 0);

  section("Add entry on an auto-debit RD: a past-dated recorded instalment");
  const rdAuto = await openDeposit.execute({ userId, name: "RD auto", kind: "RECURRING_DEPOSIT", openedOn: on("2027-12-01"), instalment: rupees("1000"), months: 24, rate: Rate.annual("7") });
  if (!rdAuto.ok) throw new Error("rdAuto");
  const rdAutoutoLoaded = await lending.loadDeposit(userId, (await accounts.findById(userId, rdAuto.value.accountId))!);
  checkTrue("new RD defaults to auto-debit ON", rdAutoutoLoaded instanceof RecurringDeposit && rdAutoutoLoaded.terms.autoDebit === true);
  const listedA = await list.execute({ userId, asOf: on("2028-04-01") });
  check("auto-debit RD shows nothing overdue", listedA.ok ? listedA.value.positions.find((p) => p.deposit.id.equals(rdAuto.value.accountId))?.actions.overdue.length : -1, 0);
  checkTrue("record instalment 1 on a past date", (await bulk.execute({ userId, accountId: rdAuto.value.accountId, fromAccountId: bankId, instalments: [{ instalmentNo: 1, paidOn: on("2027-12-03") }] })).ok);
  check("its event keeps the past date", (await events.findByIdempotencyKey(userId, depositEventKey.instalment(rdAuto.value.accountId, 1)))?.effectiveOn.toISO(), "2027-12-03");
  const rdAutoPos = listedA.ok ? (await list.execute({ userId, asOf: on("2028-04-01") })) : null;
  checkTrue("auto-debit RD value still counts all due instalments", !!rdAutoPos && rdAutoPos.ok && Number(rdAutoPos.value.positions.find((p) => p.deposit.id.equals(rdAuto.value.accountId))?.value.toDecimalString() ?? "0") >= 5000);
  const rdM = await openDeposit.execute({ userId, name: "RD manual", kind: "RECURRING_DEPOSIT", openedOn: on("2027-12-01"), instalment: rupees("1000"), months: 24, rate: Rate.annual("7"), autoDebit: false });
  if (!rdM.ok) throw new Error("rdM");
  const listedM = await list.execute({ userId, asOf: on("2028-04-01") });
  check("auto-debit OFF RD shows due instalments as overdue", listedM.ok ? listedM.value.positions.find((p) => p.deposit.id.equals(rdM.value.accountId))?.actions.overdue.length : -1, 5);

  section("B4: edit a deposit");
  const edit = new EditDeposit(accounts, lending, events);
  const edited = await edit.execute({ userId, accountId: rdU.value.accountId, name: "RD renamed", institution: "Some Bank", rate: Rate.annual("7.5"), months: 36, autoDebit: true });
  checkTrue("edit ok", edited.ok);
  const reloaded = await lending.loadDeposit(userId, (await accounts.findById(userId, rdU.value.accountId))!);
  checkTrue("terms updated", reloaded instanceof RecurringDeposit && reloaded.terms.months === 36 && reloaded.terms.autoDebit === true && reloaded.terms.rate.percent.toFixed(2) === "7.50");
  check("renamed", (await accounts.findById(userId, rdU.value.accountId))?.name, "RD renamed");
  checkTrue("tenure below recorded instalments refused", !(await edit.execute({ userId, accountId: rdU.value.accountId, months: 3 })).ok);
  checkTrue("FD maturity on an RD refused", !(await edit.execute({ userId, accountId: rdU.value.accountId, maturesOn: on("2030-01-01") })).ok);
  checkTrue("terms of a closed deposit refused", !(await edit.execute({ userId, accountId: fdId, rate: Rate.annual("9") })).ok);
  checkTrue("but it can still be renamed", (await edit.execute({ userId, accountId: fdId, name: "Closed FD" })).ok);

  section("Wallet lock: an instalment paid by a Wallet transfer cannot be removed");
  const rdW = await openDeposit.execute({ userId, name: "RD wallet", kind: "RECURRING_DEPOSIT", openedOn: on("2027-12-01"), instalment: rupees("1000"), months: 12, rate: Rate.annual("7"), autoDebit: false });
  if (!rdW.ok) throw new Error("rdW");
  checkTrue("pay instalment 1", (await pay.execute({ userId, accountId: rdW.value.accountId, instalmentNo: 1, fromAccountId: bankId })).ok);
  const walletEvent = await events.findByIdempotencyKey(userId, depositEventKey.instalment(rdW.value.accountId, 1));
  if (!walletEvent?.transactionId) throw new Error("walletEvent");
  // Stand-in for the Wallet sync having written this transfer.
  await client.execute({ sql: "UPDATE transactions SET external_id = ? WHERE id = ?", args: ["wallet:rd-instalment-1", walletEvent.transactionId] });
  const postingsBeforeWallet = await postingCount();
  const removedWallet = await removeRec.execute({ userId, accountId: rdW.value.accountId, instalmentNo: 1 });
  checkTrue("refused as source-owned", !removedWallet.ok && removedWallet.error.code === "LEDGER_SOURCE_OWNED");
  checkTrue("the message names the instalment and Wallet", !removedWallet.ok && removedWallet.error.message.startsWith("Instalment 1 was paid by a transfer synced from Wallet."));
  checkTrue("the instalment record stays", (await events.findByIdempotencyKey(userId, depositEventKey.instalment(rdW.value.accountId, 1))) !== null);
  check("the RD still holds the transfer", await bal(rdW.value.accountId, "2028-04-01"), "1000.00");
  check("nothing was reversed or posted", await postingCount(), postingsBeforeWallet);
  const walletRow = await client.execute({ sql: "SELECT external_id, deleted_at FROM transactions WHERE id = ?", args: [walletEvent.transactionId] });
  checkTrue("the Wallet row is untouched", walletRow.rows[0].external_id === "wallet:rd-instalment-1" && walletRow.rows[0].deleted_at === null);

  section("the ledger balances");
  const trial = await client.execute("SELECT SUM(CASE WHEN direction='DEBIT' THEN amount_minor ELSE -amount_minor END) AS s FROM postings WHERE deleted_at IS NULL");
  check("debits = credits across every posting", Number(trial.rows[0].s), 0);

  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
