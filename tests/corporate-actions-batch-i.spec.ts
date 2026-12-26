/**
 * Corporate actions (investments robustness review, batch I), against a real
 * libSQL file. Also the F35 sell guard (leased grams).
 *
 *   F29 a backdated split leaves lots bought on/after the ex-date untouched
 *   F30 a second application is refused before any lot changes; writes are one unit
 *   F31 a dividend / return of capital posts a ledger transaction
 *   F32 bonus shares are whole units; the price factor is the ratio's alone
 *   F35 a gram sale over the unleased grams is refused
 */

import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Quantity, UnitPrice } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { AccountCode, SystemAccountCodes } from "@/domain/accounts";
import { InstrumentId, type InstrumentKind } from "@/domain/instruments";
import { Bonus, DividendCash, ReturnOfCapital, Split, heldBeforeExDate, type CorporateActionContext, type CorporateActionRepository } from "@/domain/corporate";
import { TransactionId } from "@/domain/transactions";
import {
  DrizzleAccountRepository,
  DrizzleCorporateActionRepository,
  DrizzleInstitutionRepository,
  DrizzleInstrumentRepository,
  DrizzleLotRepository,
  DrizzleTransactionRepository,
} from "@/infra/repositories";
import { OpenAccount, SeedChartOfAccounts } from "@/app/ledger.usecases";
import {
  AddInstrument,
  ApplyCorporateAction,
  RecordBuy,
  RecordSell,
  type CorporateActionTransaction,
  type TradeTransaction,
} from "@/app/investing.usecases";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/corporate-actions-batch-i.db";
const rupees = (value: string) => Money.fromRupees(value);
const units = (value: string) => Quantity.fromString(value);
const on = (value: string) => CalendarDate.parse(value);

async function main() {
  for (const suffix of ["", "-shm", "-wal", "-journal"]) {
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

  const userId = UserId.from("user_corporate_batch_i");
  const clock = new FixedClock(new Date("2026-12-24T20:00:00Z"));
  await db.insert(users).values({
    id: userId.value,
    name: "Test",
    email: "corporate-batch-i@example.com",
    emailVerified: true,
    createdAt: clock.now(),
    updatedAt: clock.now(),
  });

  const accountRepo = new DrizzleAccountRepository(db);
  const txnRepo = new DrizzleTransactionRepository(db);
  const instrumentRepo = new DrizzleInstrumentRepository(db);
  const lotRepo = new DrizzleLotRepository(db);
  const actionRepo = new DrizzleCorporateActionRepository(db, userId);
  const openAccount = new OpenAccount(accountRepo, txnRepo, clock);
  await new SeedChartOfAccounts(accountRepo).execute({ userId });

  const bank = await openAccount.execute({
    userId,
    name: "HDFC Savings",
    type: "ASSET",
    subtype: "BANK",
    openingBalance: rupees("1000000"),
    openingBalanceOn: on("2023-04-01"),
  });
  if (!bank.ok) throw new Error("bank setup failed");
  const bankId = bank.value.accountId;

  const tradeTx: TradeTransaction = (work) =>
    db.transaction((tx) => {
      const scoped = tx as unknown as Database;
      return work({ journal: new DrizzleTransactionRepository(scoped), lots: new DrizzleLotRepository(scoped) });
    });
  const recordBuy = new RecordBuy(accountRepo, instrumentRepo, txnRepo, lotRepo, { clock, transaction: tradeTx });
  const recordSell = new RecordSell(accountRepo, instrumentRepo, txnRepo, lotRepo, "FIFO", { clock, transaction: tradeTx });

  /** Same shape as the container wiring; `failOnSave` injects a crash after the lots are written. */
  const actionTx =
    (failOnSave = false): CorporateActionTransaction =>
    (work) =>
      db.transaction((tx) => {
        const scoped = tx as unknown as Database;
        const real = new DrizzleCorporateActionRepository(scoped, userId);
        const actions: CorporateActionRepository = failOnSave
          ? {
              listFor: (id, o) => real.listFor(id, o),
              markApplied: (id, t, at) => real.markApplied(id, t, at),
              save: async () => {
                throw new Error("injected failure");
              },
            }
          : real;
        return work({ journal: new DrizzleTransactionRepository(scoped), lots: new DrizzleLotRepository(scoped), actions });
      });
  const apply = new ApplyCorporateAction(accountRepo, instrumentRepo, lotRepo, actionRepo, clock, {
    journal: txnRepo,
    transaction: actionTx(),
  });

  const addInstrument = new AddInstrument(accountRepo, instrumentRepo, openAccount, new DrizzleInstitutionRepository(db));
  const register = async (symbol: string, kind: InstrumentKind = "LISTED_EQUITY") => {
    const added = await addInstrument.execute({ userId, symbol, name: symbol, kind });
    if (!added.ok) throw new Error(`register ${symbol} failed: ${added.error.message}`);
    return added.value.instrumentId;
  };
  const buy = async (instrumentId: InstrumentId, quantity: string, price: string, tradedOn: string) => {
    const r = await recordBuy.execute({ userId, instrumentId, fromAccountId: bankId, quantity: units(quantity), pricePerUnit: rupees(price), tradedOn: on(tradedOn) });
    if (!r.ok) throw new Error(`buy failed: ${r.error.message}`);
  };
  const contextFor = async (instrumentId: InstrumentId, exDate: string): Promise<CorporateActionContext> => ({
    instrumentId,
    exDate: on(exDate),
    heldQuantity: heldBeforeExDate(await lotRepo.openLots(userId, instrumentId), on(exDate)),
    currency: Money.zero().currency,
    source: "Test fixture",
  });
  const snapshot = async (instrumentId: InstrumentId) =>
    JSON.stringify(
      (await lotRepo.openLots(userId, instrumentId)).map((lot) => [lot.acquiredOn.toISO(), lot.remaining.toDecimalString(), lot.totalInvested.toDecimalString()]),
    );

  /* ══ F29 ═══════════════════════════════════════════════════════════ */
  section("F29: a 1:5 split logged late leaves the post-ex-date buy alone");

  const alpha = await register("ALPHA");
  await buy(alpha, "100", "1500", "2024-01-10");
  await buy(alpha, "10", "300", "2024-08-05");
  const splitCtx = await contextFor(alpha, "2024-06-01");
  check("held on exDate − 1 is the pre-split lot only", splitCtx.heldQuantity.toDecimalString(), "100");
  const split = await apply.execute({ userId, action: new Split(splitCtx, { from: units("1"), to: units("5") }) });
  checkTrue("the split applies", split.ok);
  check("510 units, not 550", split.ok && split.value.quantityAfter.toDecimalString(), "510");
  const alphaLots = await lotRepo.openLots(userId, alpha);
  const jan = alphaLots.find((lot) => lot.acquiredOn.toISO() === "2024-01-10")!;
  const aug = alphaLots.find((lot) => lot.acquiredOn.toISO() === "2024-08-05")!;
  check("January lot is 500", jan.remaining.toDecimalString(), "500");
  check("January cost unchanged", jan.totalInvested.toDecimalString(), "150000.00");
  check("August lot is still 10", aug.remaining.toDecimalString(), "10");
  check("August cost unchanged", aug.totalInvested.toDecimalString(), "3000.00");

  section("F29: a holding that does not match exDate − 1 is refused");
  const wrongHeld = await apply.execute({
    userId,
    action: new Split({ ...(await contextFor(alpha, "2024-09-01")), heldQuantity: units("999") }, { from: units("1"), to: units("2") }),
  });
  check("refused", wrongHeld.ok, false);

  section("F29: an action dated before a later sale is refused");
  const beta = await register("BETA");
  await buy(beta, "50", "200", "2024-02-01");
  const sold = await recordSell.execute({ userId, instrumentId: beta, toAccountId: bankId, quantity: units("20"), pricePerUnit: rupees("250"), tradedOn: on("2024-07-01") });
  checkTrue("sale recorded", sold.ok);
  const betaBefore = await snapshot(beta);
  const afterSale = await apply.execute({ userId, action: new Split(await contextFor(beta, "2024-06-01"), { from: units("1"), to: units("2") }) });
  check("refused", afterSale.ok, false);
  checkTrue("names the sale", !afterSale.ok && afterSale.error.message.includes("2024-07-01"));
  check("lots byte-identical", await snapshot(beta), betaBefore);

  section("F29: a future ex-date is refused");
  const future = await apply.execute({ userId, action: new Split(await contextFor(alpha, "2027-01-05"), { from: units("1"), to: units("2") }) });
  check("refused", future.ok, false);

  /* ══ F30 ═══════════════════════════════════════════════════════════ */
  section("F30: applying the same split twice is refused before any write");
  const alphaBefore = await snapshot(alpha);
  const again = await apply.execute({ userId, action: new Split(splitCtx, { from: units("1"), to: units("5") }) });
  check("refused", again.ok, false);
  checkTrue("says it is already recorded", !again.ok && again.error.message.includes("already recorded"));
  check("lots byte-identical", await snapshot(alpha), alphaBefore);
  check("one action row", (await actionRepo.listFor(alpha)).length, 1);

  section("F30: a failure after the lots are written rolls the lots back");
  const gamma = await register("GAMMA");
  await buy(gamma, "40", "100", "2024-03-01");
  const gammaBefore = await snapshot(gamma);
  const failing = new ApplyCorporateAction(accountRepo, instrumentRepo, lotRepo, actionRepo, clock, {
    journal: txnRepo,
    transaction: actionTx(true),
  });
  let threw = false;
  try {
    await failing.execute({ userId, action: new Split(await contextFor(gamma, "2024-05-01"), { from: units("1"), to: units("2") }) });
  } catch {
    threw = true;
  }
  checkTrue("the failure surfaces", threw);
  check("lots byte-identical", await snapshot(gamma), gammaBefore);
  check("no action row", (await actionRepo.listFor(gamma)).length, 0);

  /* ══ F31 ═══════════════════════════════════════════════════════════ */
  section("F31: a cash dividend posts gross, TDS and net");
  const delta = await register("DELTA");
  await buy(delta, "120", "500", "2024-01-15");
  const divCtx = await contextFor(delta, "2024-07-10");
  const noAccount = await apply.execute({ userId, action: new DividendCash(divCtx, UnitPrice.of("12.5")) });
  check("refused without a cash account", noAccount.ok, false);
  const div = await apply.execute({ userId, action: new DividendCash(divCtx, UnitPrice.of("12.5"), rupees("150")), cashAccountId: bankId });
  checkTrue("dividend recorded", div.ok);
  check("cash moved is the net ₹1,350.00", div.ok && div.value.cashMoved.toDecimalString(), "1350.00");
  check("one transaction", div.ok && div.value.transactionIds.length, 1);
  const posted = div.ok ? await txnRepo.findById(userId, TransactionId.from(div.value.transactionIds[0]!)) : null;
  checkTrue("the posting is in the ledger", posted !== null);
  check("as a dividend", posted?.kind, "DIVIDEND");
  const [incomeAcct, tdsAcct] = await Promise.all([
    accountRepo.findByCode(userId, AccountCode.parse(SystemAccountCodes.dividends)),
    accountRepo.findByCode(userId, AccountCode.parse(SystemAccountCodes.taxDeductedAtSource)),
  ]);
  const leg = (accountId: string | undefined, direction: string) =>
    posted?.postings().find((p) => p.accountId.value === accountId && p.direction === direction)?.amount.toDecimalString();
  check("bank debited ₹1,350.00", leg(bankId.value, "DEBIT"), "1350.00");
  check("TDS debited ₹150.00", leg(tdsAcct?.id.value, "DEBIT"), "150.00");
  check("income credited gross ₹1,500.00", leg(incomeAcct?.id.value, "CREDIT"), "1500.00");
  const stored = (await actionRepo.listFor(delta))[0];
  check("action row links the posting", stored?.transactionId, div.ok ? div.value.transactionIds[0] : "");
  check("lots untouched", (await lotRepo.openLots(userId, delta))[0]!.totalInvested.toDecimalString(), "60000.00");

  section("F31 (round 2): a return of capital posts its cash and reduces the basis");
  const deltaBefore = await snapshot(delta);
  const tooMuch = await apply.execute({
    userId,
    action: new ReturnOfCapital(await contextFor(delta, "2024-09-09"), rupees("60000.01"), rupees("60000")),
    cashAccountId: bankId,
  });
  check("a return above the cost basis is refused", tooMuch.ok, false);
  check("basis unchanged after the refusal", await snapshot(delta), deltaBefore);
  const roc = await apply.execute({
    userId,
    action: new ReturnOfCapital(await contextFor(delta, "2024-09-10"), rupees("2400"), rupees("60000")),
    cashAccountId: bankId,
  });
  check("accepted", roc.ok, true);
  check("basis reduced by ₹2,400", (await lotRepo.openLots(userId, delta))[0]!.totalInvested.toDecimalString(), "57600.00");
  check("one ledger posting", roc.ok ? roc.value.transactionIds.length : -1, 1);

  /* ══ F32 ═══════════════════════════════════════════════════════════ */
  section("F32: a 1:3 bonus on 10 shares issues 3 whole shares");
  const eps = await register("EPS");
  await buy(eps, "10", "900", "2024-01-20");
  const bonusCtx = await contextFor(eps, "2024-10-01");
  const bonus = new Bonus(bonusCtx, { held: units("3"), received: units("1") });
  check("issued 3", bonus.issuedQuantity.toDecimalString(), "3");
  check("cash in lieu for 0.33333333", bonus.fractionalEntitlement.toDecimalString(), "0.33333333");
  const applied = await apply.execute({ userId, action: bonus });
  check("position 13", applied.ok && applied.value.quantityAfter.toDecimalString(), "13");
  check("price factor 0.75", bonus.priceAdjustment().factor.toDecimalString(), "0.75");
  const zeroHeld = new Bonus({ ...bonusCtx, heldQuantity: Quantity.ZERO }, { held: units("3"), received: units("1") });
  check("price factor 0.75 even when nothing was held", zeroHeld.priceAdjustment().factor.toDecimalString(), "0.75");
  check("and nothing is issued", zeroHeld.issuedQuantity.toDecimalString(), "0");

  /* ══ F35 ═══════════════════════════════════════════════════════════ */
  section("F35: grams on an active lease cannot be sold");
  const gold = await register("DGOLD", "DIGITAL_GOLD");
  await buy(gold, "10", "6000", "2024-03-01");
  const guarded = new RecordSell(accountRepo, instrumentRepo, txnRepo, lotRepo, "FIFO", {
    clock,
    transaction: tradeTx,
    leasedGrams: { leasedGrams: async () => units("6") },
  });
  const sellGold = (grams: string) =>
    guarded.execute({ userId, instrumentId: gold, toAccountId: bankId, quantity: units(grams), pricePerUnit: rupees("7000"), tradedOn: on("2024-12-01") });
  const goldBefore = await snapshot(gold);
  const over = await sellGold("4.5");
  check("4.5 g refused", over.ok, false);
  checkTrue("names the 4 g available", !over.ok && over.error.message.includes("Only 4 g"));
  checkTrue("on the quantity field", !over.ok && "fieldErrors" in over.error && Boolean((over.error as { fieldErrors?: Record<string, unknown> }).fieldErrors?.quantity));
  check("lots byte-identical", await snapshot(gold), goldBefore);
  const within = await sellGold("4");
  checkTrue("4 g accepted", within.ok);
  const shares = new RecordSell(accountRepo, instrumentRepo, txnRepo, lotRepo, "FIFO", {
    clock,
    transaction: tradeTx,
    leasedGrams: { leasedGrams: async () => units("1000") },
  });
  const shareSale = await shares.execute({ userId, instrumentId: eps, toAccountId: bankId, quantity: units("1"), pricePerUnit: rupees("950"), tradedOn: on("2024-12-01") });
  checkTrue("a share sale ignores the lease port", shareSale.ok);

  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
