/**
 * Independent QA spec for avg-buy-price-incl-excl-tax.md (written by the QA agent,
 * not the implementer). Covers:
 *  - the AC14 worked example re-derived by hand in paise (Gross 1,000.00 / Net 961.78 /
 *    taxable 982.78) through the real use cases and the domain helpers;
 *  - AC17 ETF on the same path, AC13 SGB subscription with no charges (averages equal);
 *  - user isolation of taxCreditsWithin / lotFxRates when BOTH users hold data.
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
import { Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { LotId } from "@/domain/lots";
import { chargeBreakdown, totalCharges, deductible, nonDeductible } from "@/domain/trade-charges";
import { realisedViews } from "@/domain/cost-views";
import { OpenAccount, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { AddInstrument, RecordBuy, RecordSell } from "@/app/investing.usecases";
import {
  DrizzleAccountRepository, DrizzleInstitutionRepository, DrizzleInstrumentRepository,
  DrizzleLotRepository, DrizzleTransactionRepository,
} from "@/infra/repositories";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/avg-buy-price-qa.db";
const INR = Currency.INR;
const r = (v: string) => Money.fromRupees(v, INR);
const q = (v: string) => Quantity.fromString(v);
const on = (v: string) => CalendarDate.parse(v);

async function main() {
  section("hand arithmetic in paise (independent of the implementation)");
  const buyP = [1000n, 150n, 31n, 1n, 6n]; // STT, stamp, txn, SEBI, GST
  const buyTotal = buyP.reduce((a, b) => a + b, 0n);
  const sellTotal = 1100n + 1534n;
  const gross = (1100n - 1000n) * 10n * 100n;
  check("hand: buy charges 1188 paise", buyTotal, 1188n);
  check("hand: Net = 96178 paise", gross - sellTotal - buyTotal, 96178n);
  check("hand: taxable = 98278 paise", gross - (sellTotal - 1100n) - (buyTotal - 1000n), 98278n);
  const b = chargeBreakdown(INR, { stt: r("10"), stampDuty: r("1.50"), exchangeTxn: r("0.31"), sebiFee: r("0.01"), gst: r("0.06") });
  check("domain total", totalCharges(b).minor, 1188n);
  check("domain deductible", deductible(b).minor, 188n);
  check("domain nonDeductible = STT", nonDeductible(b).minor, 1000n);

  for (const s of ["", "-shm", "-wal"]) { try { rmSync(DB_FILE + s); } catch { /* none */ } }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const st of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (st.trim()) await client.execute(st.trim());
    }
  }
  const now = new Date("2026-08-30T10:00:00Z");
  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const instruments = new DrizzleInstrumentRepository(db);
  const lots = new DrizzleLotRepository(db);
  const platforms = new DrizzleInstitutionRepository(db);
  const openAccount = new OpenAccount(accounts, journal, clock);
  const add = new AddInstrument(accounts, instruments, openAccount, platforms);
  const buy = new RecordBuy(accounts, instruments, journal, lots, { clock });
  const sell = new RecordSell(accounts, instruments, journal, lots, "FIFO", { clock });

  async function setupUser(id: string) {
    const userId = UserId.from(id);
    await db.insert(users).values({ id, name: "Q", email: `${id}@example.com`, emailVerified: true, createdAt: now, updatedAt: now });
    await new SeedChartOfAccounts(accounts).execute({ userId });
    const bank = await openAccount.execute({ userId, name: "Savings", type: "ASSET", subtype: "SAVINGS", openingBalance: r("900000"), openingBalanceOn: on("2025-01-01") });
    if (!bank.ok) throw new Error(bank.error.message);
    const usdBank = await openAccount.execute({ userId, name: "Brokerage USD", type: "ASSET", subtype: "SAVINGS", currency: Currency.USD });
    if (!usdBank.ok) throw new Error(usdBank.error.message);
    return { userId, bankId: bank.value.accountId, usdId: usdBank.value.accountId };
  }
  const a = await setupUser("qa_user_a");
  const z = await setupUser("qa_user_b");

  section("AC17 ETF, same path as AC14");
  const etf = await add.execute({ userId: a.userId, symbol: "NIFTYBEES", name: "Nifty ETF", kind: "ETF", exchange: "NSE" });
  if (!etf.ok) throw new Error(etf.error.message);
  const bought = await buy.execute({ userId: a.userId, instrumentId: etf.value.instrumentId, fromAccountId: a.bankId, quantity: q("10"), pricePerUnit: r("1000"), tradedOn: on("2025-04-01"), chargeBreakdown: b });
  if (!bought.ok) throw new Error(bought.error.message);
  check("ETF cost all-in", bought.value.costBasis.toDecimalString(), "10011.88");
  const sold = await sell.execute({ userId: a.userId, instrumentId: etf.value.instrumentId, toAccountId: a.bankId, quantity: q("10"), pricePerUnit: r("1100"), tradedOn: on("2026-05-01"), chargeBreakdown: chargeBreakdown(INR, { stt: r("11"), dp: r("15.34") }) });
  if (!sold.ok) throw new Error(sold.error.message);
  check("ETF taxable 982.78", sold.value.realisedGain.toDecimalString(), "982.78");
  const disp = await lots.disposalsWithin(a.userId, on("2026-04-01"), on("2027-03-31"));
  const v = realisedViews(disp[0], disp[0].chargesBreakdownUnknown ?? false);
  check("ETF Net 961.78", v.net.toDecimalString(), "961.78");
  check("ETF Gross 1000.00", v.gross.toDecimalString(), "1000.00");

  section("AC13 SGB subscription, no charges");
  const sgb = await add.execute({ userId: a.userId, symbol: "SGBQA", name: "SGB QA", kind: "SOVEREIGN_GOLD_BOND" });
  if (!sgb.ok) throw new Error(sgb.error.message);
  const sub = await buy.execute({ userId: a.userId, instrumentId: sgb.value.instrumentId, fromAccountId: a.bankId, quantity: q("2"), pricePerUnit: r("6000"), tradedOn: on("2025-06-01"), chargeBreakdown: chargeBreakdown(INR, {}) });
  if (!sub.ok) throw new Error(sub.error.message);
  const subRow = (await client.execute({ sql: "SELECT breakdown_status s, stt_minor t FROM trades WHERE id=?", args: [sub.value.transactionId] })).rows[0];
  check("SGB ENTERED, no STT auto-filled", `${subRow.s} ${subRow.t}`, "ENTERED 0");
  check("SGB all-in = price-only", sub.value.costBasis.toDecimalString(), "12000.00");

  section("user isolation with data on both sides");
  const fx = (u: typeof a, sym: string) => add.execute({ userId: u.userId, symbol: sym, name: sym, kind: "LISTED_EQUITY", exchange: "NASDAQ", currency: Currency.USD });
  const fa = await fx(a, "QAA"); const fz = await fx(z, "QAB");
  if (!fa.ok || !fz.ok) throw new Error("foreign add failed");
  const usd = (v: string) => Money.fromRupees(v, Currency.USD);
  const ba = await buy.execute({ userId: a.userId, instrumentId: fa.value.instrumentId, fromAccountId: a.usdId, quantity: q("1"), pricePerUnit: usd("100"), tradedOn: on("2026-06-01"), chargeBreakdown: chargeBreakdown(Currency.USD, {}), taxCredit: { amount: r("400"), kind: "TCS_LRS" } });
  const bz = await buy.execute({ userId: z.userId, instrumentId: fz.value.instrumentId, fromAccountId: z.usdId, quantity: q("1"), pricePerUnit: usd("100"), tradedOn: on("2026-06-01"), chargeBreakdown: chargeBreakdown(Currency.USD, {}), taxCredit: { amount: r("7000"), kind: "TCS_LRS" } });
  if (!ba.ok || !bz.ok) throw new Error(`foreign buy failed: ${!ba.ok ? ba.error.message : ""} ${!bz.ok ? bz.error.message : ""}`);
  const lotOf = async (tid: string) => String((await client.execute({ sql: "SELECT id FROM lots WHERE buy_trade_id=?", args: [tid] })).rows[0].id);
  const la = await lotOf(ba.value.transactionId); const lz = await lotOf(bz.value.transactionId);
  await lots.stampLotFx(a.userId, LotId.from(la), { inrCost: r("8300"), rate: q("83"), source: "USER_RATE" });
  await lots.stampLotFx(z.userId, LotId.from(lz), { inrCost: r("8500"), rate: q("85"), source: "USER_RATE" });
  // cross-user stamp attempt must not land
  await lots.stampLotFx(a.userId, LotId.from(lz), { inrCost: r("1"), rate: q("1"), source: "USER_RATE" });
  const ratesA = await lots.lotFxRates(a.userId, fa.value.instrumentId);
  const ratesZ = await lots.lotFxRates(z.userId, fz.value.instrumentId);
  check("A sees own rate", ratesA.get(la)?.toString(), q("83").toString());
  check("B rate untouched by A's cross-user stamp", ratesZ.get(lz)?.toString(), q("85").toString());
  check("A reading B's instrument sees nothing", (await lots.lotFxRates(a.userId, fz.value.instrumentId)).size, 0);
  const fyA = await lots.taxCreditsWithin(a.userId, on("2026-04-01"), on("2027-03-31"));
  const fyZ = await lots.taxCreditsWithin(z.userId, on("2026-04-01"), on("2027-03-31"));
  check("A credits only own 400", fyA.toDecimalString(), "400.00");
  check("B credits only own 7000", fyZ.toDecimalString(), "7000.00");
  checkTrue("TCS not in A's cost", ba.value.costBasis.currency.code === "USD" && ba.value.costBasis.toDecimalString() === "100.00");
  done();
}
void main();
