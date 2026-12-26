/**
 * avg-buy-price-incl-excl-tax.md — end to end through the use cases and the real
 * Drizzle repositories on a throwaway migrated DB (T4 integration):
 *  - AC14: a buy and a sell with a full contract-note breakdown land column by column,
 *    the lot keeps its STT apart, the match stores the STT split, the taxable gain
 *    excludes STT, and ValuePortfolio reports Net vs Gross;
 *  - AC11: digital gold with GST on its own line → gold analytics shows "GST paid";
 *  - AC5: a tax credit is stored on the trade, never in cost, cash or P/L;
 *  - D3: a fused total is FUSED and fully deductible; an explicit zero is ENTERED;
 *  - user scoping: another user reads nothing.
 * Made-up figures.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Quantity, UnitPrice } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import type { PriceLookup } from "@/domain/instruments";
import { chargeBreakdown } from "@/domain/trade-charges";
import { realisedViews } from "@/domain/cost-views";
import { OpenAccount, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { AddInstrument, RecordBuy, RecordOpeningPosition, RecordSell, ValuePortfolio } from "@/app/investing.usecases";
import { GoldHoldingAnalytics } from "@/app/gold-analytics.usecases";
import {
  DrizzleAccountRepository,
  DrizzleGoldLeaseRepository,
  DrizzleInstitutionRepository,
  DrizzleInstrumentRepository,
  DrizzleLotRepository,
  DrizzleQuoteRepository,
  DrizzleTransactionRepository,
} from "@/infra/repositories";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/avg-buy-price-integration.db";
const INR = Currency.INR;
const r = (v: string) => Money.fromRupees(v, INR);
const q = (v: string) => Quantity.fromString(v);
const on = (v: string) => CalendarDate.parse(v);

async function main() {
  for (const suffix of ["", "-shm", "-wal"]) {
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
  const now = new Date("2026-08-30T10:00:00Z");
  const userId = UserId.from("user_avg_cost_1");
  const other = UserId.from("user_avg_cost_2");
  for (const u of [userId, other]) {
    await db.insert(users).values({ id: u.value, name: "T", email: `${u.value}@example.com`, emailVerified: true, createdAt: now, updatedAt: now });
  }
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const instruments = new DrizzleInstrumentRepository(db);
  const lots = new DrizzleLotRepository(db);
  const platforms = new DrizzleInstitutionRepository(db);
  const clock = new FixedClock(now);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  const openAccount = new OpenAccount(accounts, journal, clock);
  const bank = await openAccount.execute({ userId, name: "Savings", type: "ASSET", subtype: "SAVINGS", openingBalance: r("500000"), openingBalanceOn: on("2025-01-01") });
  if (!bank.ok) throw new Error(bank.error.message);
  const add = new AddInstrument(accounts, instruments, openAccount, platforms);
  const buy = new RecordBuy(accounts, instruments, journal, lots, { clock });
  const sell = new RecordSell(accounts, instruments, journal, lots, "FIFO", { clock });

  section("AC14 Indian stock buy with a contract-note breakdown");
  const stock = await add.execute({ userId, symbol: "ACME", name: "Acme Ltd", kind: "LISTED_EQUITY", exchange: "NSE" });
  if (!stock.ok) throw new Error(stock.error.message);
  const stockId = stock.value.instrumentId;
  const bought = await buy.execute({
    userId, instrumentId: stockId, fromAccountId: bank.value.accountId, quantity: q("10"), pricePerUnit: r("1000"), tradedOn: on("2025-04-01"),
    chargeBreakdown: chargeBreakdown(INR, { stt: r("10"), stampDuty: r("1.50"), exchangeTxn: r("0.31"), sebiFee: r("0.01"), gst: r("0.06") }),
  });
  if (!bought.ok) throw new Error(bought.error.message);
  check("cash paid = price + charges (no credit inside)", bought.value.cashPaid.toDecimalString(), "10011.88");
  const row = (await client.execute({ sql: "SELECT * FROM trades WHERE id=?", args: [bought.value.transactionId] })).rows[0];
  check("STT column", Number(row.stt_minor), 1000);
  check("stamp column", Number(row.stamp_duty_minor), 150);
  check("exchange column", Number(row.exchange_txn_charge_minor), 31);
  check("SEBI column", Number(row.sebi_turnover_fee_minor), 1);
  check("GST column", Number(row.gst_minor), 6);
  check("nothing fused into other", Number(row.other_charges_minor), 0);
  check("status ENTERED", String(row.breakdown_status), "ENTERED");
  const lotRow = (await client.execute({ sql: "SELECT * FROM lots WHERE buy_trade_id=?", args: [bought.value.transactionId] })).rows[0];
  check("lot buy charges 11.88", Number(lotRow.buy_charges_minor), 1188);
  check("lot STT split 10.00", Number(lotRow.non_deductible_buy_charges_minor), 1000);

  const prices: PriceLookup = { async priceOn() { return { price: UnitPrice.of("1050", INR), pricedOn: on("2025-06-01"), isStale: false, rung: "EXACT" }; } };
  const valued = await new ValuePortfolio(instruments, lots, prices).execute({ userId, asOf: on("2025-06-01") });
  if (!valued.ok) throw new Error(valued.error.message);
  const pos = valued.value.valued.find((p) => p.instrumentId.equals(stockId))!;
  check("Net cost (all-in) unchanged meaning", pos.costBasis.toDecimalString(), "10011.88");
  check("Gross cost (price only)", pos.costGross.toDecimalString(), "10000.00");
  check("portfolio unrealised Gross = 500", valued.value.unrealisedGross?.toDecimalString(), "500.00");
  check("portfolio unrealised Net = 488.12", valued.value.unrealisedGain?.toDecimalString(), "488.12");
  check("no unknown lots", valued.value.chargesCoverage?.unknownLots, 0);

  section("AC14 sell 10 @ 1100 with STT 11 and DP 15.34 — deductible defaults to all but STT");
  const sold = await sell.execute({
    userId, instrumentId: stockId, toAccountId: bank.value.accountId, quantity: q("10"), pricePerUnit: r("1100"), tradedOn: on("2026-05-01"),
    chargeBreakdown: chargeBreakdown(INR, { stt: r("11"), dp: r("15.34") }),
  });
  if (!sold.ok) throw new Error(sold.error.message);
  check("taxable gain excludes both STTs = 982.78", sold.value.realisedGain.toDecimalString(), "982.78");
  const match = (await client.execute({ sql: "SELECT * FROM lot_matches WHERE sell_trade_id=?", args: [sold.value.transactionId] })).rows[0];
  check("match deductible sell charges 15.34", Number(match.sell_charges_minor), 1534);
  check("match sell STT 11", Number(match.non_deductible_sell_charges_minor), 1100);
  check("match buy STT 10", Number(match.non_deductible_buy_charges_minor), 1000);
  const sellRow = (await client.execute({ sql: "SELECT deductible_charges_minor d FROM trades WHERE id=?", args: [sold.value.transactionId] })).rows[0];
  check("trade stores deductible 15.34", Number(sellRow.d), 1534);
  const disposals = await lots.disposalsWithin(userId, on("2026-04-01"), on("2027-03-31"));
  const views = realisedViews(disposals[0], disposals[0].chargesBreakdownUnknown ?? false);
  check("read back: realised Net 961.78", views.net.toDecimalString(), "961.78");
  check("read back: realised Gross 1,000", views.gross.toDecimalString(), "1000.00");
  check("read back: breakdown known", views.breakdownUnknown, false);
  const after = await new ValuePortfolio(instruments, lots, prices).execute({ userId, asOf: on("2026-06-01") });
  if (!after.ok) throw new Error(after.error.message);
  check("portfolio realised Net", after.value.realisedNet?.toDecimalString(), "961.78");
  check("portfolio realised Gross", after.value.realisedGross?.toDecimalString(), "1000.00");
  check("portfolio realised (taxable) unchanged meaning", after.value.realisedGain?.toDecimalString(), "982.78");

  section("D3 fused total and explicit zero; AC5 tax credit");
  const fused = await buy.execute({ userId, instrumentId: stockId, fromAccountId: bank.value.accountId, quantity: q("5"), pricePerUnit: r("1000"), tradedOn: on("2026-06-02"), charges: r("25") });
  if (!fused.ok) throw new Error(fused.error.message);
  const fusedRow = (await client.execute({ sql: "SELECT breakdown_status s, other_charges_minor o FROM trades WHERE id=?", args: [fused.value.transactionId] })).rows[0];
  check("a lone total is FUSED in other", `${fusedRow.s} ${fusedRow.o}`, "FUSED 2500");
  const zero = await buy.execute({ userId, instrumentId: stockId, fromAccountId: bank.value.accountId, quantity: q("1"), pricePerUnit: r("1000"), tradedOn: on("2026-06-03"), chargeBreakdown: chargeBreakdown(INR, {}), taxCredit: { amount: r("50"), kind: "TDS" } });
  if (!zero.ok) throw new Error(zero.error.message);
  const zeroRow = (await client.execute({ sql: "SELECT breakdown_status s, tax_credit_minor c, tax_credit_kind k FROM trades WHERE id=?", args: [zero.value.transactionId] })).rows[0];
  check("explicit zero is ENTERED; credit stored apart", `${zeroRow.s} ${zeroRow.c} ${zeroRow.k}`, "ENTERED 5000 TDS");
  check("AC5 the credit is not in the cash paid", zero.value.cashPaid.toDecimalString(), "1000.00");
  check("AC5 the credit is not in the cost", zero.value.costBasis.toDecimalString(), "1000.00");
  const tcs = await buy.execute({ userId, instrumentId: stockId, fromAccountId: bank.value.accountId, quantity: q("1"), pricePerUnit: r("1000"), tradedOn: on("2026-06-03"), taxCredit: { amount: r("50"), kind: "TCS_LRS" } });
  checkTrue("TCS under LRS refused on an Indian instrument", !tcs.ok);
  const credits = await lots.taxCreditsWithin(userId, on("2026-04-01"), on("2027-03-31"));
  check("FY tax credits", credits.toDecimalString(), "50.00");
  const statusTrades = await lots.tradesFor(userId, stockId);
  checkTrue("TradeRecord reads the breakdown back", statusTrades.some((t) => t.chargeBreakdown?.stt.minor === 1000n));
  const coverage = await new ValuePortfolio(instruments, lots, prices).execute({ userId, asOf: on("2026-06-05") });
  if (!coverage.ok) throw new Error(coverage.error.message);
  check("AC4 one fused open lot counted", coverage.value.chargesCoverage?.fusedLots, 1);

  section("AC11 digital gold, GST on its own line");
  const gold = await add.execute({ userId, symbol: "SGOLD", name: "SafeGold 24k", kind: "DIGITAL_GOLD" });
  if (!gold.ok) throw new Error(gold.error.message);
  const opening = await new RecordOpeningPosition(accounts, instruments, journal, lots, { clock }).execute({
    userId, instrumentId: gold.value.instrumentId, quantity: q("1"), invested: r("10300"), tradedOn: on("2025-05-01"),
    chargeBreakdown: chargeBreakdown(INR, { gst: r("300") }),
  });
  if (!opening.ok) throw new Error(opening.error.message);
  const goldRow = (await client.execute({ sql: "SELECT gst_minor g, breakdown_status s, price_per_unit_minor p FROM trades WHERE id=?", args: [opening.value.transactionId] })).rows[0];
  check("gst_minor = 30000", Number(goldRow.g), 30000);
  check("price per gram = 10,000 (price only)", Number(goldRow.p), 1000000);
  const analytics = new GoldHoldingAnalytics(instruments, lots, new DrizzleGoldLeaseRepository(db), new DrizzleQuoteRepository(db), platforms);
  const ga = await analytics.execute({ userId, instrumentId: gold.value.instrumentId, asOf: on("2026-08-30") });
  if (!ga.ok) throw new Error(ga.error.message);
  check("gold returns panel: GST paid ₹300 (no longer null)", ga.value.gstPaid?.toDecimalString(), "300.00");

  section("user scoping");
  check("another user sees no trades", (await lots.tradesFor(other, stockId)).length, 0);
  check("another user sees no lot rates", (await lots.lotFxRates(other, stockId)).size, 0);
  check("another user sees no credits", (await lots.taxCreditsWithin(other, on("2026-04-01"), on("2027-03-31"))).toDecimalString(), "0.00");
  check("another user sees no disposals", (await lots.disposalsWithin(other, on("2026-04-01"), on("2027-03-31"))).length, 0);

  done();
}
void main();
