/**
 * Investments robustness, round 2 (batch C and follow-ups), against a real libSQL file.
 *
 *   0050  idempotency key dedupe, RBI flag, F9 method/deductible persisted, per-lot FX stamp
 *   F1    openLots(asOf) date filter
 *   guards read through the transaction's repositories
 *   RecordOpeningPosition: one unit of work, before-latest-sale guard, idempotent
 *   bonus ₹0 BUY cannot be voided on its own
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { eq, sql } from "drizzle-orm";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, Ok, UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { InstrumentId } from "@/domain/instruments";
import type { LotRepository } from "@/domain/lots";
import { Bonus, heldBeforeExDate } from "@/domain/corporate";
import {
  DrizzleAccountRepository,
  DrizzleCorporateActionRepository,
  DrizzleInstitutionRepository,
  DrizzleInstrumentRepository,
  DrizzleLotRepository,
  DrizzleTransactionRepository,
} from "@/infra/repositories";
import { OpenAccount, ReverseTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import {
  AddInstrument,
  ApplyCorporateAction,
  RecordBuy,
  RecordOpeningPosition,
  RecordSell,
  type ReportingCurrencyConverter,
  RealisedGains,
  type TradeTransaction,
} from "@/app/investing.usecases";
import { TaxReport } from "@/app/reports.usecases";
import { Percentage } from "@/core/numeric";
import { FinancialYear } from "@/core/time";
import { CorrectTrade, VoidTrade, type CorrectionTransaction } from "@/app/trade-corrections.usecases";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/investments-round2-batch-c.db";
const rupees = (v: string) => Money.fromRupees(v);
const units = (v: string) => Quantity.fromString(v);
const on = (v: string) => CalendarDate.parse(v);

async function main() {
  for (const suffix of ["", "-shm", "-wal", "-journal"]) {
    try { rmSync(DB_FILE + suffix); } catch { /* not there */ }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await client.execute(statement.trim());
    }
  }

  section("0050: columns and unique index exist");
  const tradeCols = (await client.execute("PRAGMA table_info(trades)")).rows.map((r) => String(r.name));
  const lotCols = (await client.execute("PRAGMA table_info(lots)")).rows.map((r) => String(r.name));
  for (const c of ["idempotency_key", "is_rbi_redemption", "lot_method", "capitalisation", "deductible_charges_minor"]) checkTrue(`trades.${c}`, tradeCols.includes(c));
  for (const c of ["inr_cost_minor", "fx_rate", "fx_source"]) checkTrue(`lots.${c}`, lotCols.includes(c));
  const idx = (await client.execute("SELECT name FROM sqlite_master WHERE type='index' AND name='trades_user_idempotency_uq'")).rows.length;
  check("unique index present", idx, 1);

  const userId = UserId.from("user_round2_c");
  const clock = new FixedClock(new Date("2026-12-24T20:00:00Z"));
  await db.insert(users).values({ id: userId.value, name: "T", email: "r2c@example.com", emailVerified: true, createdAt: clock.now(), updatedAt: clock.now() });
  const accountRepo = new DrizzleAccountRepository(db);
  const txnRepo = new DrizzleTransactionRepository(db);
  const instrumentRepo = new DrizzleInstrumentRepository(db);
  const lotRepo = new DrizzleLotRepository(db);
  const openAccount = new OpenAccount(accountRepo, txnRepo, clock);
  await new SeedChartOfAccounts(accountRepo).execute({ userId });
  const bank = await openAccount.execute({ userId, name: "Bank", type: "ASSET", subtype: "BANK", openingBalance: rupees("5000000"), openingBalanceOn: on("2024-04-01") });
  if (!bank.ok) throw new Error("bank");
  const bankId = bank.value.accountId;

  const txWith = (wrap: (l: LotRepository) => LotRepository = (l) => l): TradeTransaction => (work) =>
    db.transaction((tx) => {
      const scoped = tx as unknown as Database;
      return work({ journal: new DrizzleTransactionRepository(scoped), lots: wrap(new DrizzleLotRepository(scoped)), accounts: new DrizzleAccountRepository(scoped) });
    });
  const options = { clock, transaction: txWith() };
  const recordBuy = new RecordBuy(accountRepo, instrumentRepo, txnRepo, lotRepo, options);
  const recordSell = new RecordSell(accountRepo, instrumentRepo, txnRepo, lotRepo, "FIFO", options);
  const actionsFor = (u: UserId) => new DrizzleCorporateActionRepository(db, u);
  const voidTrade = new VoidTrade(txnRepo, lotRepo, actionsFor, new ReverseTransaction(txnRepo, clock));
  const correctionTx: CorrectionTransaction = (work) =>
    db.transaction((tx) => {
      const s = tx as unknown as Database;
      const j = new DrizzleTransactionRepository(s), l = new DrizzleLotRepository(s);
      const a = new DrizzleAccountRepository(s), i = new DrizzleInstrumentRepository(s);
      const inTx = { clock, transaction: ((inner) => inner({ journal: j, lots: l, accounts: a })) as TradeTransaction };
      return work({
        voidTrade: new VoidTrade(j, l, (u: UserId) => new DrizzleCorporateActionRepository(s, u), new ReverseTransaction(j, clock)),
        recordBuy: new RecordBuy(a, i, j, l, inTx),
        recordSell: new RecordSell(a, i, j, l, "FIFO", inTx),
      });
    });
  const correctTrade = new CorrectTrade(lotRepo, instrumentRepo, voidTrade, recordBuy, recordSell, correctionTx);
  const addInstrument = new AddInstrument(accountRepo, instrumentRepo, openAccount, new DrizzleInstitutionRepository(db));
  const register = async (symbol: string, kind: "LISTED_EQUITY" | "DIGITAL_GOLD" = "LISTED_EQUITY", currency?: Currency) => {
    const added = await addInstrument.execute({ userId, symbol, name: symbol, kind, currency });
    if (!added.ok) throw new Error(`register ${symbol}: ${added.error.message}`);
    return added.value.instrumentId;
  };
  const buyIn = (id: InstrumentId, q: string, d: string, price = "100") => ({ userId, instrumentId: id, fromAccountId: bankId, quantity: units(q), pricePerUnit: rupees(price), tradedOn: on(d) });
  const sellIn = (id: InstrumentId, q: string, d: string) => ({ userId, instrumentId: id, toAccountId: bankId, quantity: units(q), pricePerUnit: rupees("150"), tradedOn: on(d) });
  const tradeCount = async (id: InstrumentId) => Number((await db.select({ n: sql<number>`count(*)` }).from(schema.trades).where(eq(schema.trades.instrumentId, id.value)))[0]!.n);

  section("F4: a repeated buy key returns the stored trade");
  const infy = await register("INFY");
  const first = await recordBuy.execute({ ...buyIn(infy, "10", "2026-01-05"), idempotencyKey: "k-buy-1" });
  const again = await recordBuy.execute({ ...buyIn(infy, "10", "2026-01-05"), idempotencyKey: "k-buy-1" });
  checkTrue("both ok", first.ok && again.ok);
  check("same transaction", again.ok && again.value.transactionId, first.ok && first.value.transactionId);
  check("replayed flag", again.ok && again.value.replayed, true);
  check("one trade row", await tradeCount(infy), 1);
  check("replay cost basis matches", again.ok && again.value.costBasis.toDecimalString(), "1000.00");
  // A lost race: the in-transaction lookup misses (the other submit had not committed),
  // so the insert hits the unique index and the use case returns the winner's trade.
  const blind = new RecordBuy(accountRepo, instrumentRepo, txnRepo, lotRepo, {
    clock,
    transaction: txWith((l) => Object.assign(Object.create(Object.getPrototypeOf(l)), l, { findTradeByIdempotencyKey: async () => null })),
  });
  const winner = await recordBuy.execute({ ...buyIn(infy, "5", "2026-01-06"), idempotencyKey: "k-race" });
  const loser = await blind.execute({ ...buyIn(infy, "5", "2026-01-06"), idempotencyKey: "k-race" });
  check("the losing submit returns the winner's trade", loser.ok && loser.value.transactionId, winner.ok && winner.value.transactionId);
  check("…and nothing extra is written", await tradeCount(infy), 2);
  const bad = await recordBuy.execute({ ...buyIn(infy, "1", "2026-01-06"), idempotencyKey: "x".repeat(65) });
  check("an over-long key is refused", bad.ok, false);

  section("F4: a repeated sell key; F9 method and deductible persisted");
  const sold = await recordSell.execute({ ...sellIn(infy, "3", "2026-02-01"), method: "LIFO", charges: rupees("20"), deductibleCharges: rupees("15"), idempotencyKey: "k-sell-1" });
  const soldAgain = await recordSell.execute({ ...sellIn(infy, "3", "2026-02-01"), method: "LIFO", charges: rupees("20"), deductibleCharges: rupees("15"), idempotencyKey: "k-sell-1" });
  checkTrue("both ok", sold.ok && soldAgain.ok);
  check("replayed sell", soldAgain.ok && soldAgain.value.replayed, true);
  check("replayed gain equals original", soldAgain.ok && soldAgain.value.realisedGain.toDecimalString(), sold.ok && sold.value.realisedGain.toDecimalString());
  check("three trade rows", await tradeCount(infy), 3);
  const stored = sold.ok ? await lotRepo.findTrade(userId, sold.value.transactionId) : null;
  check("lot method stored", stored?.lotMethod, "LIFO");
  check("deductible stored", stored?.deductibleCharges?.toDecimalString(), "15.00");
  check("not an RBI redemption", stored?.isRbiRedemption, false);
  const corrected = sold.ok ? await correctTrade.execute({ userId, tradeId: sold.value.transactionId, changes: { pricePerUnit: rupees("160") } }) : null;
  checkTrue("correction ok", !!corrected?.ok);
  check("no method/deductible caveat — carried over", corrected?.ok ? corrected.value.caveats.length : -1, 0);

  section("F4: retrying a key whose trade was voided is refused");
  const voidable = await recordBuy.execute({ ...buyIn(infy, "1", "2026-03-01"), idempotencyKey: "k-void" });
  if (voidable.ok) await voidTrade.execute({ userId, tradeId: voidable.value.transactionId, mode: "REVERSE", reason: "t" });
  const retry = await recordBuy.execute({ ...buyIn(infy, "1", "2026-03-01"), idempotencyKey: "k-void" });
  check("refused", retry.ok, false);

  section("F19: RBI redemption only for an SGB");
  const rbi = await recordSell.execute({ ...sellIn(infy, "1", "2026-04-01"), isRbiRedemption: true });
  check("refused for a listed equity", rbi.ok, false);

  section("F1: openLots(asOf) filters by acquisition date");
  const tcs = await register("TCS");
  await recordBuy.execute(buyIn(tcs, "5", "2026-01-10"));
  await recordBuy.execute(buyIn(tcs, "5", "2026-06-10"));
  check("all open lots", (await lotRepo.openLots(userId, tcs)).length, 2);
  check("held on 2026-03-01", (await lotRepo.openLots(userId, tcs, on("2026-03-01"))).length, 1);
  const early = await recordSell.execute(sellIn(tcs, "8", "2026-03-01"));
  check("a sale needing later units is refused", early.ok, false);
  check("with the 'bought later' reason", early.ok ? "" : early.error.message.includes("bought later"), true);

  section("Guards read through the transaction's repositories");
  const poisoned = Object.assign(Object.create(Object.getPrototypeOf(lotRepo)), lotRepo, {
    tradesFor: async () => { throw new Error("outer read"); },
    openLots: async () => { throw new Error("outer read"); },
  }) as LotRepository;
  const inTxBuy = new RecordBuy(accountRepo, instrumentRepo, txnRepo, poisoned, options);
  const inTxSell = new RecordSell(accountRepo, instrumentRepo, txnRepo, poisoned, "FIFO", options);
  check("buy guards do not touch the outer repo", (await inTxBuy.execute(buyIn(tcs, "1", "2026-07-01"))).ok, true);
  check("sell guards do not touch the outer repo", (await inTxSell.execute(sellIn(tcs, "1", "2026-07-02"))).ok, true);
  const backdated = await inTxBuy.execute(buyIn(tcs, "1", "2026-07-01"));
  check("before-latest-sale still refused inside the transaction", backdated.ok, false);

  section("RecordOpeningPosition: atomic, guarded, idempotent");
  const gold = await register("GOLDX", "DIGITAL_GOLD");
  const failing = new RecordOpeningPosition(accountRepo, instrumentRepo, txnRepo, lotRepo, {
    clock,
    transaction: txWith((l) => Object.assign(Object.create(Object.getPrototypeOf(l)), l, { saveLots: async () => { throw new Error("injected"); } })),
  });
  let threw = false;
  try { await failing.execute({ userId, instrumentId: gold, quantity: units("2"), invested: rupees("14000"), tradedOn: on("2026-01-01") }); } catch { threw = true; }
  checkTrue("failure surfaces", threw);
  check("nothing left behind", await tradeCount(gold), 0);
  const opening = new RecordOpeningPosition(accountRepo, instrumentRepo, txnRepo, lotRepo, options);
  const o1 = await opening.execute({ userId, instrumentId: gold, quantity: units("2"), invested: rupees("14000"), charges: rupees("400"), tradedOn: on("2026-01-01"), idempotencyKey: "k-open" });
  const o2 = await opening.execute({ userId, instrumentId: gold, quantity: units("2"), invested: rupees("14000"), charges: rupees("400"), tradedOn: on("2026-01-01"), idempotencyKey: "k-open" });
  checkTrue("ok twice", o1.ok && o2.ok);
  check("one trade", await tradeCount(gold), 1);
  check("lot cost excludes charges", (await lotRepo.openLots(userId, gold))[0]!.props.cost.toDecimalString(), "13600.00");
  await recordSell.execute(sellIn(gold, "1", "2026-05-01"));
  const beforeSale = await opening.execute({ userId, instrumentId: gold, quantity: units("1"), invested: rupees("7000"), tradedOn: on("2026-04-01") });
  check("an opening dated before the latest sale is refused", beforeSale.ok, false);

  section("Bonus ₹0 BUY cannot be voided on its own");
  const bon = await register("BONUSCO");
  await recordBuy.execute(buyIn(bon, "10", "2026-01-15"));
  const apply = new ApplyCorporateAction(accountRepo, instrumentRepo, lotRepo, actionsFor(userId), clock, { journal: txnRepo });
  const ctx = { instrumentId: bon, exDate: on("2026-02-01"), heldQuantity: heldBeforeExDate(await lotRepo.openLots(userId, bon), on("2026-02-01")), currency: Currency.INR, source: "test" };
  const applied = await apply.execute({ userId, action: new Bonus(ctx, { held: units("1"), received: units("1") }) });
  checkTrue("bonus applied", applied.ok);
  const bonusTrade = (await lotRepo.tradesFor(userId, bon)).find((t) => t.pricePerUnit.isZero);
  const v = bonusTrade ? await voidTrade.execute({ userId, tradeId: bonusTrade.id, mode: "REVERSE", reason: "t" }) : null;
  check("void refused", v?.ok, false);
  check("with a corporate-action reason", v && !v.ok ? v.error.message.includes("corporate action") : false, true);

  section("F26: a foreign lot gets its trade-date INR cost stamped");
  const usdBank = await openAccount.execute({ userId, name: "USD bank", type: "ASSET", subtype: "BANK", currency: Currency.USD });
  if (!usdBank.ok) throw new Error("usd bank: " + usdBank.error.message);
  const aapl = await register("AAPL", "LISTED_EQUITY", Currency.USD);
  const fx: ReportingCurrencyConverter = {
    convert: async (amount) => Ok({ amount: Money.fromMinor(amount.minor * 85n, Currency.INR), resolution: { isStale: false, ratedOn: on("2026-01-20"), rate: units("85"), userAsserted: true } }),
  };
  // Round 3: a failed foreign trade leaves no account behind (created inside the transaction).
  const usdFailing = new RecordBuy(accountRepo, instrumentRepo, txnRepo, lotRepo, {
    clock,
    transaction: txWith((l) => Object.assign(Object.create(Object.getPrototypeOf(l)), l, { saveLots: async () => { throw new Error("boom"); } })),
  });
  let usdThrew = false;
  try {
    const r = await usdFailing.execute({ userId, instrumentId: aapl, fromAccountId: usdBank.value.accountId, quantity: units("1"), pricePerUnit: Money.fromRupees("100", Currency.USD), charges: Money.fromRupees("1", Currency.USD), chargeTreatment: "EXPENSE", tradedOn: on("2026-01-19") });
    usdThrew = !r.ok;
  } catch { usdThrew = true; }
  checkTrue("failing USD buy failed", usdThrew);
  check("…and rolled back its USD charges account", (await db.select().from(schema.ledgerAccounts).where(eq(schema.ledgerAccounts.code, "Expenses:Investing:Charges:USD"))).length, 0);
  // Round 3: no workaround — the charges go to a per-currency child created in the trade's transaction.
  const fxBuy = new RecordBuy(accountRepo, instrumentRepo, txnRepo, lotRepo, { ...options, fx });
  const bought = await fxBuy.execute({ userId, instrumentId: aapl, fromAccountId: usdBank.value.accountId, quantity: units("2"), pricePerUnit: Money.fromRupees("150", Currency.USD), charges: Money.fromRupees("1", Currency.USD), chargeTreatment: "EXPENSE", tradedOn: on("2026-01-20") });
  checkTrue("usd buy ok", bought.ok);
  if (!bought.ok) console.error(bought.error);
  const lotRow = bought.ok ? (await db.select().from(schema.lots).where(eq(schema.lots.id, bought.value.lotId)))[0] : undefined;
  check("inr cost (300 USD × 85)", lotRow?.inrCostMinor, 2550000);
  check("fx rate scaled 1e8", lotRow?.fxRate, 8500000000);
  check("fx source", lotRow?.fxSource, "USER_RATE");

  section("Round 3: USD buy and sell with charges post to per-currency system accounts");
  const accountByCode = async (code: string) => (await db.select().from(schema.ledgerAccounts).where(eq(schema.ledgerAccounts.code, code))).filter((r) => r.userId === userId.value);
  const usdCharges = await accountByCode("Expenses:Investing:Charges:USD");
  check("one USD charges account", usdCharges.length, 1);
  check("…in USD", usdCharges[0]?.currency, "USD");
  check("…an expense", usdCharges[0]?.type, "EXPENSE");
  check("…system-owned", usdCharges[0]?.isSystem, true);
  const inrCharges = (await accountByCode("Expenses:Investing:Charges"))[0];
  check("…under the seeded charges account", usdCharges[0]?.parentId, inrCharges?.id);
  const legsOf = async (txnId: string) => db.select().from(schema.postings).where(eq(schema.postings.transactionId, txnId));
  const balanced = (legs: { direction: string; amountMinor: number | bigint }[]) => {
    let d = 0n, c = 0n;
    for (const l of legs) { if (l.direction === "DEBIT") d += BigInt(l.amountMinor); else c += BigInt(l.amountMinor); }
    return d === c && d > 0n;
  };
  const buyLegs = bought.ok ? await legsOf(bought.value.transactionId) : [];
  checkTrue("buy legs all USD", buyLegs.length > 0 && buyLegs.every((l) => l.currency === "USD"));
  checkTrue("buy balanced", balanced(buyLegs));
  check("charge leg on the USD charges account", buyLegs.find((l) => l.accountId === usdCharges[0]?.id)?.amountMinor, 100);
  // Idempotent: a second USD buy reuses the account.
  const bought2 = await fxBuy.execute({ userId, instrumentId: aapl, fromAccountId: usdBank.value.accountId, quantity: units("1"), pricePerUnit: Money.fromRupees("160", Currency.USD), charges: Money.fromRupees("1", Currency.USD), chargeTreatment: "EXPENSE", tradedOn: on("2026-01-21") });
  checkTrue("second usd buy ok", bought2.ok);
  check("still one USD charges account", (await accountByCode("Expenses:Investing:Charges:USD")).length, 1);
  const fxSell = new RecordSell(accountRepo, instrumentRepo, txnRepo, lotRepo, "FIFO", options);
  const soldUsd = await fxSell.execute({ userId, instrumentId: aapl, toAccountId: usdBank.value.accountId, quantity: units("2"), pricePerUnit: Money.fromRupees("200", Currency.USD), charges: Money.fromRupees("2", Currency.USD), tradedOn: on("2026-02-10") });
  checkTrue("usd sell ok", soldUsd.ok);
  if (!soldUsd.ok) console.error(soldUsd.error);
  const usdGain = await accountByCode("Income:Investing:USD");
  check("USD gain account created", usdGain[0]?.currency, "USD");
  const sellLegs = soldUsd.ok ? await legsOf(soldUsd.value.transactionId) : [];
  checkTrue("sell legs all USD", sellLegs.length > 0 && sellLegs.every((l) => l.currency === "USD"));
  checkTrue("sell balanced", balanced(sellLegs));
  check("sell charge leg on USD charges", sellLegs.find((l) => l.accountId === usdCharges[0]?.id)?.amountMinor, 200);
  checkTrue("gain leg on USD income", sellLegs.some((l) => l.accountId === usdGain[0]?.id));
  // INR trades still use the seeded accounts — no INR child appears.
  check("no INR child", (await accountByCode("Expenses:Investing:Charges:INR")).length, 0);

  section("Round 3: stored RBI-redemption flag drives both RealisedGains and TaxReport");
  const sgb = await register("SGBTEST", "SOVEREIGN_GOLD_BOND" as never);
  await recordBuy.execute({ ...buyIn(sgb, "10", "2018-08-01", "3000") });
  const redeemed = await recordSell.execute({ ...sellIn(sgb, "6", "2026-02-01"), isRbiRedemption: true });
  checkTrue("rbi redemption sell ok", redeemed.ok);
  const exchange = await recordSell.execute({ ...sellIn(sgb, "4", "2026-02-02") });
  checkTrue("exchange sell ok", exchange.ok);
  const fy = FinancialYear.startingIn(2025);
  // The same FY also holds the USD AAPL sale (2026-02-10): converted at the lot's 85 for cost, the sale-date 86 for proceeds.
  const fx86: ReportingCurrencyConverter = {
    convert: async (amount) => Ok({ amount: Money.fromMinor(amount.minor * 86n, Currency.INR), resolution: { isStale: false, ratedOn: on("2026-02-10"), rate: units("86"), userAsserted: true } }),
  };
  const taxSettings = { slabRate: Percentage.of("30"), totalIncome: rupees("1500000"), residentStatus: "RESIDENT" as const };
  const gainsOut = await new RealisedGains(lotRepo, instrumentRepo, undefined, fx86).execute({ userId, financialYear: fy });
  const taxOut = await new TaxReport(lotRepo, instrumentRepo, undefined, undefined, fx86).execute({ userId, financialYear: fy, settings: taxSettings });
  checkTrue("both ok", gainsOut.ok && taxOut.ok);
  const sgbGains = gainsOut.ok ? gainsOut.value.classified.filter((c) => c.disposal.instrumentId.equals(sgb)) : [];
  check("realised gains: two SGB disposals", sgbGains.length, 2);
  check("realised gains: RBI redemption exempt", sgbGains.find((c) => c.disposal.disposedOn.toISO() === "2026-02-01")?.term, "EXEMPT");
  checkTrue("realised gains: exchange sale not exempt", sgbGains.find((c) => c.disposal.disposedOn.toISO() === "2026-02-02")?.term !== "EXEMPT");
  const sgbTax = taxOut.ok ? taxOut.value.events.filter((e) => e.instrumentId === sgb.value) : [];
  check("tax report: two SGB events", sgbTax.length, 2);
  check("tax report: RBI redemption exempt", sgbTax.find((e) => e.onDate.toISO() === "2026-02-01")?.exemptReason, "SGB_RBI_REDEMPTION");
  check("tax report: exchange sale not exempt", sgbTax.find((e) => e.onDate.toISO() === "2026-02-02")?.exemptReason ?? null, null);

  section("Round 3: a mixed INR + USD year totals in INR without throwing");
  const usdGains = gainsOut.ok ? gainsOut.value.classified.filter((c) => c.disposal.instrumentId.equals(aapl)) : [];
  check("realised gains: USD disposal converted", usdGains.length, 1);
  check("…to INR", usdGains[0]?.disposal.gain.currency.code, "INR");
  // $400 × 86 − $300 × 85 − $2 × 86 = 34400 − 25500 − 172.
  check("…gain 8728.00", usdGains[0]?.disposal.gain.toDecimalString(), "8728.00");
  check("realised gains: nothing unconverted", gainsOut.ok ? gainsOut.value.unconverted.length : -1, 0);
  check("realised gains total in INR", gainsOut.ok ? gainsOut.value.total.currency.code : null, "INR");
  const usdTax = taxOut.ok ? taxOut.value.events.filter((e) => e.instrumentId === aapl.value) : [];
  check("tax report: USD event in INR", usdTax[0]?.gain.toDecimalString(), "8728.00");
  check("tax report: nothing unconverted", taxOut.ok ? taxOut.value.unconverted.length : -1, 0);
  // No FX book: flagged and left out, never thrown or guessed.
  const gainsNoFx = await new RealisedGains(lotRepo, instrumentRepo).execute({ userId, financialYear: fy });
  const taxNoFx = await new TaxReport(lotRepo, instrumentRepo).execute({ userId, financialYear: fy, settings: taxSettings });
  checkTrue("both ok without FX", gainsNoFx.ok && taxNoFx.ok);
  check("realised gains flags the USD disposal", gainsNoFx.ok ? gainsNoFx.value.unconverted.length : -1, 1);
  check("…and leaves it out", gainsNoFx.ok ? gainsNoFx.value.classified.some((c) => c.disposal.instrumentId.equals(aapl)) : true, false);
  check("tax report flags it", taxNoFx.ok ? taxNoFx.value.unconverted.length : -1, 1);
  check("…and leaves it out", taxNoFx.ok ? taxNoFx.value.events.some((e) => e.instrumentId === aapl.value) : true, false);

  done();
}

main().catch((e) => { console.error(e); process.exit(1); });
