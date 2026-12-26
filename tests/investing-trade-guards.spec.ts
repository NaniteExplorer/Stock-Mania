/**
 * Trade write guards (investments robustness review, batch B), against a real
 * libSQL file.
 *
 *   F3  a buy/sell is one unit of work: a failure mid-write leaves nothing behind
 *   F2  a correction that the replacement refuses leaves the original intact
 *   F6  a trade dated after today (India date) is refused
 *   F7  funding/settlement must be an open bank, wallet or cash account
 *   A   lock-in and before-acquisition refusals come back as ValidationError
 */

import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sql } from "drizzle-orm";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId, ValidationError } from "@/core/kernel";
import { Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { AccountCode } from "@/domain/accounts";
import { InstrumentId, InstrumentKind } from "@/domain/instruments";
import type { LotRepository } from "@/domain/lots";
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
  CompareDisposalMethods,
  RecordBuy,
  RecordSell,
  type TradeTransaction,
} from "@/app/investing.usecases";
import { CorrectTrade, VoidTrade, type CorrectionTransaction } from "@/app/trade-corrections.usecases";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/investing-trade-guards.db";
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

  const userId = UserId.from("user_trade_guards_1");
  // 20:00 UTC on the 24th is already the 25th in India.
  const clock = new FixedClock(new Date("2026-12-24T20:00:00Z"));
  await db.insert(users).values({
    id: userId.value,
    name: "Test",
    email: "trade-guards@example.com",
    emailVerified: true,
    createdAt: clock.now(),
    updatedAt: clock.now(),
  });

  const accountRepo = new DrizzleAccountRepository(db);
  const txnRepo = new DrizzleTransactionRepository(db);
  const instrumentRepo = new DrizzleInstrumentRepository(db);
  const lotRepo = new DrizzleLotRepository(db);
  const openAccount = new OpenAccount(accountRepo, txnRepo, clock);
  await new SeedChartOfAccounts(accountRepo).execute({ userId });

  const bank = await openAccount.execute({
    userId,
    name: "HDFC Savings",
    type: "ASSET",
    subtype: "BANK",
    openingBalance: rupees("2000000"),
    openingBalanceOn: on("2024-04-01"),
  });
  if (!bank.ok) throw new Error("bank setup failed");
  const bankId = bank.value.accountId;

  // Same shape as the container's wiring, so the test exercises the real path.
  const transactionWith =
    (wrapLots: (lots: LotRepository) => LotRepository = (lots) => lots): TradeTransaction =>
    (work) =>
      db.transaction((tx) => {
        const scoped = tx as unknown as Database;
        return work({ journal: new DrizzleTransactionRepository(scoped), lots: wrapLots(new DrizzleLotRepository(scoped)) });
      });
  const options = { clock, transaction: transactionWith() };
  const recordBuy = new RecordBuy(accountRepo, instrumentRepo, txnRepo, lotRepo, options);
  const recordSell = new RecordSell(accountRepo, instrumentRepo, txnRepo, lotRepo, "FIFO", options);
  const correctionTransaction: CorrectionTransaction = (work) =>
    db.transaction((tx) => {
      const scoped = tx as unknown as Database;
      const j = new DrizzleTransactionRepository(scoped);
      const l = new DrizzleLotRepository(scoped);
      const a = new DrizzleAccountRepository(scoped);
      const i = new DrizzleInstrumentRepository(scoped);
      const inTx = { clock, transaction: ((inner) => inner({ journal: j, lots: l })) as TradeTransaction };
      return work({
        voidTrade: new VoidTrade(j, l, (u: UserId) => new DrizzleCorporateActionRepository(scoped, u), new ReverseTransaction(j, clock)),
        recordBuy: new RecordBuy(a, i, j, l, inTx),
        recordSell: new RecordSell(a, i, j, l, "FIFO", inTx),
      });
    });
  const voidTrade = new VoidTrade(txnRepo, lotRepo, (u: UserId) => new DrizzleCorporateActionRepository(db, u), new ReverseTransaction(txnRepo, clock));
  const correctTrade = new CorrectTrade(lotRepo, instrumentRepo, voidTrade, recordBuy, recordSell, correctionTransaction);

  const addInstrument = new AddInstrument(accountRepo, instrumentRepo, openAccount, new DrizzleInstitutionRepository(db));
  const register = async (symbol: string, kind: InstrumentKind = "LISTED_EQUITY") => {
    const added = await addInstrument.execute({ userId, symbol, name: symbol, kind });
    if (!added.ok) throw new Error(`register ${symbol} failed: ${added.error.message}`);
    return added.value.instrumentId;
  };
  const buyInput = (instrumentId: InstrumentId, quantity: string, tradedOn: string) => ({
    userId,
    instrumentId,
    fromAccountId: bankId,
    quantity: units(quantity),
    pricePerUnit: rupees("100"),
    tradedOn: on(tradedOn),
  });
  const sellInput = (instrumentId: InstrumentId, quantity: string, tradedOn: string) => ({
    userId,
    instrumentId,
    toAccountId: bankId,
    quantity: units(quantity),
    pricePerUnit: rupees("120"),
    tradedOn: on(tradedOn),
  });
  const count = async (table: typeof schema.transactions | typeof schema.trades | typeof schema.lots | typeof schema.postings) =>
    Number((await db.select({ n: sql<number>`count(*)` }).from(table))[0]!.n);
  const snapshot = async () => ({
    transactions: await count(schema.transactions),
    postings: await count(schema.postings),
    trades: await count(schema.trades),
    lots: await count(schema.lots),
  });
  const openUnits = async (instrumentId: InstrumentId) =>
    Quantity.sum((await lotRepo.openLots(userId, instrumentId)).map((lot) => lot.remaining)).toDecimalString();

  section("F3: a failure mid-record leaves no posting, trade or lot");
  {
    const infy = await register("INFY");
    const before = await snapshot();
    const failingSaveLots = new RecordBuy(accountRepo, instrumentRepo, txnRepo, lotRepo, {
      clock,
      transaction: transactionWith((lots) =>
        Object.assign(Object.create(Object.getPrototypeOf(lots)), lots, {
          saveLots: async () => {
            throw new Error("injected: disk full");
          },
        }),
      ),
    });
    let threw = false;
    try {
      await failingSaveLots.execute(buyInput(infy, "10", "2026-03-02"));
    } catch {
      threw = true;
    }
    checkTrue("the injected failure surfaces", threw);
    check("no transaction, posting, trade or lot was left behind", JSON.stringify(await snapshot()), JSON.stringify(before));

    const bought = await recordBuy.execute(buyInput(infy, "10", "2026-03-02"));
    checkTrue("the same buy succeeds through the real transaction", bought.ok);

    const beforeSell = await snapshot();
    const failingDisposals = new RecordSell(accountRepo, instrumentRepo, txnRepo, lotRepo, "FIFO", {
      clock,
      transaction: transactionWith((lots) =>
        Object.assign(Object.create(Object.getPrototypeOf(lots)), lots, {
          saveDisposals: async () => {
            throw new Error("injected: timeout");
          },
        }),
      ),
    });
    threw = false;
    try {
      await failingDisposals.execute(sellInput(infy, "4", "2026-06-01"));
    } catch {
      threw = true;
    }
    checkTrue("a sale failing at the matches surfaces", threw);
    check("the sale left no rows", JSON.stringify(await snapshot()), JSON.stringify(beforeSell));
    check("and the lot was not consumed", await openUnits(infy), "10");
  }

  section("F2: a correction to an oversell keeps the original");
  {
    const tcs = await register("TCS");
    await recordBuy.execute(buyInput(tcs, "10", "2026-02-02"));
    const sold = await recordSell.execute(sellInput(tcs, "10", "2026-05-04"));
    if (!sold.ok) throw new Error(sold.error.message);
    const before = await snapshot();

    const corrected = await correctTrade.execute({ userId, tradeId: sold.value.transactionId, changes: { quantity: units("12") } });
    checkTrue("the correction is refused", !corrected.ok);
    checkTrue("with a ValidationError", !corrected.ok && corrected.error instanceof ValidationError);
    checkTrue("naming the short sale", !corrected.ok && /Short selling|held/.test(corrected.error.message));
    check("nothing was written (no reversal, no restored lot)", JSON.stringify(await snapshot()), JSON.stringify(before));
    checkTrue("the original sale is still live", (await lotRepo.findTrade(userId, sold.value.transactionId)) !== null);
    check("the position is still fully sold", await openUnits(tcs), "0");

    const fixed = await correctTrade.execute({ userId, tradeId: sold.value.transactionId, changes: { quantity: units("8") } });
    checkTrue("a valid correction still goes through", fixed.ok);
    check("and leaves 2 units open", await openUnits(tcs), "2");
  }

  section("F6: a trade dated after today (India date) is refused");
  {
    const hdfc = await register("HDFCBANK");
    const today = await recordBuy.execute(buyInput(hdfc, "5", "2026-12-25"));
    checkTrue("today in India (still the 24th in UTC) is accepted", today.ok);
    const future = await recordBuy.execute(buyInput(hdfc, "5", "2026-12-26"));
    checkTrue("a buy tomorrow is refused", !future.ok && future.error instanceof ValidationError);
    checkTrue("on the tradedOn field", !future.ok && future.error instanceof ValidationError && "tradedOn" in (future.error.fieldErrors ?? {}));
    const futureSell = await recordSell.execute(sellInput(hdfc, "1", "2027-01-01"));
    checkTrue("a sale next year is refused", !futureSell.ok && futureSell.error instanceof ValidationError);
  }

  section("F7: the funding account must be an open bank, wallet or cash account");
  {
    const wipro = await register("WIPRO");
    const instrument = await instrumentRepo.findById(userId, wipro);
    const income = await accountRepo.findByCode(userId, AccountCode.parse("Income:Investing"));
    const before = await snapshot();
    const fromHolding = await recordBuy.execute({ ...buyInput(wipro, "1", "2026-04-01"), fromAccountId: instrument!.assetAccountId });
    checkTrue("the holding cannot fund itself", !fromHolding.ok && fromHolding.error instanceof ValidationError);
    const fromIncome = await recordBuy.execute({ ...buyInput(wipro, "1", "2026-04-01"), fromAccountId: income!.id });
    checkTrue("an income account cannot fund a buy", !fromIncome.ok && fromIncome.error instanceof ValidationError);
    await recordBuy.execute(buyInput(wipro, "3", "2026-04-01"));
    const toIncome = await recordSell.execute({ ...sellInput(wipro, "1", "2026-05-01"), toAccountId: income!.id });
    checkTrue("an income account cannot receive proceeds", !toIncome.ok && toIncome.error instanceof ValidationError);
    const counts = await snapshot();
    check("only the one valid buy was written", counts.trades - before.trades, 1);
  }

  section("Batch A: lock-in and backdated sales are readable ValidationErrors");
  {
    const elss = await register("AXISELSS", "ELSS_FUND");
    await recordBuy.execute(buyInput(elss, "100", "2026-01-10"));
    const locked = await recordSell.execute(sellInput(elss, "10", "2026-06-01"));
    checkTrue("a locked ELSS sale is refused", !locked.ok && locked.error instanceof ValidationError);
    checkTrue("in plain words", !locked.ok && /lock/i.test(locked.error.message));
    const compared = await new CompareDisposalMethods(instrumentRepo, lotRepo).execute({
      userId,
      instrumentId: elss,
      quantity: units("10"),
      pricePerUnit: rupees("120"),
      tradedOn: on("2026-06-01"),
    });
    checkTrue("the method comparison returns the same refusal, not a throw", !compared.ok && compared.error instanceof ValidationError);

    const itc = await register("ITC");
    await recordBuy.execute(buyInput(itc, "10", "2026-05-01"));
    let threw = false;
    let backdated: Awaited<ReturnType<RecordSell["execute"]>> | null = null;
    try {
      backdated = await recordSell.execute(sellInput(itc, "5", "2026-03-01"));
    } catch {
      threw = true;
    }
    checkTrue("a sale before the units were bought does not throw", !threw);
    checkTrue("it returns a ValidationError", backdated !== null && !backdated.ok && backdated.error instanceof ValidationError);
    check("and nothing was sold", await openUnits(itc), "10");
  }

  section("P10: nothing dated before the latest sale; price must be positive");
  {
    const lt = await register("LT");
    await recordBuy.execute(buyInput(lt, "10", "2026-02-02"));
    await recordSell.execute(sellInput(lt, "2", "2026-07-01"));
    const earlyBuy = await recordBuy.execute(buyInput(lt, "1", "2026-06-30"));
    checkTrue("a buy before the latest sale is refused", !earlyBuy.ok && earlyBuy.error instanceof ValidationError);
    checkTrue("naming the sale date", !earlyBuy.ok && earlyBuy.error.message.includes("latest sale on 2026-07-01"));
    const earlySell = await recordSell.execute(sellInput(lt, "1", "2026-06-15"));
    checkTrue("a sell before the latest sale is refused", !earlySell.ok && earlySell.error instanceof ValidationError);
    const sameDay = await recordBuy.execute(buyInput(lt, "1", "2026-07-01"));
    checkTrue("a trade on the latest sale date is allowed", sameDay.ok);
    const zeroBuy = await recordBuy.execute({ ...buyInput(lt, "1", "2026-08-01"), pricePerUnit: rupees("0") });
    checkTrue("a zero-price buy is refused", !zeroBuy.ok && zeroBuy.error instanceof ValidationError);
    const zeroSell = await recordSell.execute({ ...sellInput(lt, "1", "2026-08-01"), pricePerUnit: rupees("0") });
    checkTrue("a zero-price sell is refused", !zeroSell.ok && zeroSell.error instanceof ValidationError);
  }

  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
