/**
 * investments-v3 Phase 1 — the returns model (AC1–AC7).
 *
 * Pure fakes, no database. Every expected figure is worked by hand beside its assertion.
 *
 * HDFC worked example (AC7, the mockup's lots):
 *   buys   20 @ 1,580 = 31,600 · 15 @ 1,505 = 22,575 · 15 @ 1,620 = 24,300 → cost-in 78,475
 *   avg before the sell = 78,475 ÷ 50 = 1,569.50
 *   sell 20 @ 1,890 = 37,800, charges 42; FIFO takes the 20 @ 1,580 lot (31,600)
 *   realised = 37,800 − 31,600 − 42 = 6,158
 *   open = 22,575 + 24,300 = 46,875 for 30 → avg 1,562.50
 *   held = 30 × 1,742.30 = 52,269 → unrealised 5,394.00
 *   income = 975 + 660 = 1,635 → total 5,394 + 6,158 + 1,635 = 13,187
 */
import { UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Quantity, UnitPrice } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import { InstitutionId } from "@/domain/institutions";
import { DebtFund, InstrumentId, ListedEquity, type InstrumentProps, type MarketInstrument } from "@/domain/instruments";
import { Fifo, Lot, LotBook, type Disposal } from "@/domain/lots";
import {
  ActiveXirrFlowBuilder,
  AssetGroupAttributionKey,
  BracketedXirrCalculator,
  InvestmentReturnStatement,
  PastHoldingSummariser,
  PlatformAttributionKey,
  ReturnAttributionAggregator,
} from "@/domain/investment-returns";
import { InvestmentWorkspace, PortfolioReturns, ValuePortfolio } from "@/app/investing.usecases";
import {
  ViewInvestmentReturns,
  type InvestmentIncomeReader,
  type LifetimeLotCostReader,
  type LinkedIncome,
  type LotCostIn,
  type UnlinkedIncome,
} from "@/app/investment-returns.usecases";
import { ViewWorth } from "@/app/investment-plans.usecases";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock } from "@/core/kernel";
import { AccountCode, SystemAccountCodes } from "@/domain/accounts";
import { DividendCash, heldBeforeExDate } from "@/domain/corporate";
import { Dividend, accountRef } from "@/domain/transactions";
import { OpenAccount, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { AddInstrument, ApplyCorporateAction, RecordBuy, RecordSell, type CorporateActionTransaction, type TradeTransaction } from "@/app/investing.usecases";
import {
  DrizzleAccountRepository,
  DrizzleCorporateActionRepository,
  DrizzleInstitutionRepository,
  DrizzleInstrumentRepository,
  DrizzleLotRepository,
  DrizzleTransactionRepository,
} from "@/infra/repositories";
import { DrizzleInvestmentIncomeReader } from "@/infra/investment-income-reader";
import { DrizzleLifetimeLotCostReader } from "@/infra/lifetime-lot-cost-reader";
import { check, checkTrue, done, section } from "./harness";

const on = (iso: string) => CalendarDate.parse(iso);
const inr = (v: string) => Money.fromRupees(v, Currency.INR);
const units = (v: string) => Quantity.fromString(v);
const userId = UserId.from("user-investment-returns");
const ASOF = on("2026-12-30");
const bank = AccountId.create();
const zerodha = InstitutionId.from("platform-zerodha");
const groww = InstitutionId.from("platform-groww");

const props = (symbol: string, platform: InstitutionId): InstrumentProps => ({
  id: InstrumentId.from(`instrument-${symbol.toLowerCase()}`),
  userId,
  symbol,
  name: symbol,
  currency: Currency.INR,
  exchange: null,
  assetAccountId: AccountId.create(),
  institutionId: platform,
});

const hdfc = new ListedEquity(props("HDFCBANK", zerodha));
const tcs = new ListedEquity(props("TCS", groww));
const liquid = new DebtFund(props("LIQUID", groww));
const unpriced = new ListedEquity(props("NOPRICE", zerodha));

interface Trade { readonly instrument: MarketInstrument; readonly on: string; readonly qty: string; readonly price: string; readonly charges?: string }
interface Receipt { readonly instrument: MarketInstrument | null; readonly on: string; readonly amount: string; readonly id: string }

const HDFC_BUYS: Trade[] = [
  { instrument: hdfc, on: "2025-02-10", qty: "20", price: "1580" },
  { instrument: hdfc, on: "2025-05-12", qty: "15", price: "1505" },
  { instrument: hdfc, on: "2025-09-15", qty: "15", price: "1620" },
];
const HDFC_PARTIAL_SELL: Trade = { instrument: hdfc, on: "2026-03-20", qty: "20", price: "1890", charges: "42" };
const HDFC_DIVIDENDS: Receipt[] = [
  { instrument: hdfc, on: "2025-07-01", amount: "975", id: "div-hdfc-1" },
  { instrument: hdfc, on: "2026-07-01", amount: "660", id: "div-hdfc-2" },
];

const PRICES: Record<string, string | null> = {
  [hdfc.id.value]: "1742.30",
  [tcs.id.value]: "3400",
  [liquid.id.value]: "52",
  [unpriced.id.value]: null,
};

/** Builds a whole in-memory world: lots through LotBook (real FIFO), ledger flows, income. */
function world(options: { instruments: MarketInstrument[]; buys: Trade[]; sells: Trade[]; linked?: Receipt[]; unlinked?: Receipt[] }) {
  const lotsBy = new Map<string, Lot[]>();
  const disposals: Disposal[] = [];
  const txns: { txnDate: CalendarDate; description: string; postings: () => { accountId: AccountId; isDebit: boolean; amount: Money }[] }[] = [];
  const posting = (accountId: AccountId, isDebit: boolean, amount: Money) => ({ accountId, isDebit, amount });

  const events = [
    ...options.buys.map((trade) => ({ trade, side: "BUY" as const })),
    ...options.sells.map((trade) => ({ trade, side: "SELL" as const })),
  ].sort((a, b) => a.trade.on.localeCompare(b.trade.on));
  for (const { trade, side } of events) {
    const id = trade.instrument.id.value;
    const gross = units(trade.qty).valueAt(inr(trade.price), "HALF_EVEN");
    const charges = inr(trade.charges ?? "0");
    if (side === "BUY") {
      const lot = Lot.open({
        instrumentId: trade.instrument.id,
        acquiredOn: on(trade.on),
        originalQuantity: units(trade.qty),
        cost: gross,
        buyCharges: charges,
        openedByTransactionId: `buy-${id}-${trade.on}`,
      });
      lotsBy.set(id, [...(lotsBy.get(id) ?? []), lot]);
      const paid = gross.plus(charges);
      txns.push({ txnDate: on(trade.on), description: `Buy ${trade.instrument.symbol}`, postings: () => [posting(bank, false, paid), posting(trade.instrument.assetAccountId, true, paid)] });
    } else {
      const result = new LotBook(new Fifo(), Currency.INR).apply(lotsBy.get(id) ?? [], {
        instrumentId: trade.instrument.id,
        quantity: units(trade.qty),
        disposedOn: on(trade.on),
        proceeds: gross,
        sellCharges: charges,
      });
      lotsBy.set(id, [...result.lots]);
      disposals.push(...result.disposals);
      const net = gross.minus(charges);
      txns.push({ txnDate: on(trade.on), description: `Sell ${trade.instrument.symbol}`, postings: () => [posting(bank, true, net), posting(trade.instrument.assetAccountId, false, net)] });
    }
  }

  const listed = options.instruments;
  const instruments = {
    list: async () => listed,
    findById: async (_u: UserId, id: InstrumentId) => listed.find((i) => i.id.equals(id)) ?? null,
  } as never;
  const lots = {
    allLots: async (_u: UserId, id: InstrumentId) => lotsBy.get(id.value) ?? [],
    tradesFor: async () => [],
    disposalsWithin: async (_u: UserId, from: CalendarDate, to: CalendarDate) =>
      disposals.filter((d) => d.disposedOn.isOnOrAfter(from) && d.disposedOn.isOnOrBefore(to)),
  } as never;
  const prices = {
    priceOn: async (ref: { instrumentId: string }) => {
      const price = PRICES[ref.instrumentId];
      if (!price) return { price: null, pricedOn: null, isStale: true, rung: "none" };
      return { price: UnitPrice.of(price, Currency.INR), pricedOn: ASOF, isStale: false, rung: "primary", diverged: false };
    },
  } as never;
  const journal = {
    find: async (_u: UserId, query: { accountIds: AccountId[] }) => ({
      transactions: txns.filter((txn) => txn.postings().some((p) => query.accountIds.some((id) => id.equals(p.accountId)))),
    }),
  } as never;
  const accounts = {
    list: async () => [bank, ...options.instruments.map((i) => i.assetAccountId)].map((id) => ({ id, type: { isBalanceSheet: true } })),
  } as never;
  const incomes: InvestmentIncomeReader = {
    listLinked: async (): Promise<LinkedIncome[]> => (options.linked ?? []).map((r) => ({
      sourceTransactionId: r.id, instrumentId: r.instrument!.id.value, kind: "DIVIDEND", on: on(r.on), amount: inr(r.amount),
    })),
    listUnlinked: async (): Promise<UnlinkedIncome[]> => (options.unlinked ?? []).map((r) => ({
      sourceTransactionId: r.id, kind: "DIVIDEND", on: on(r.on), amount: inr(r.amount), description: "Dividend credit",
    })),
  };
  const lotCosts: LifetimeLotCostReader = {
    costInByInstrument: async () => new Map([...lotsBy.entries()].map(([id, list]) => [id, list.map((lot): LotCostIn => ({
      lotId: lot.id.value, instrumentId: id, acquiredOn: lot.acquiredOn,
      costIn: lot.props.cost.plus(lot.props.buyCharges), openCost: lot.remainingCost.plus(lot.remainingCharges),
    }))])),
  };
  const institutions = {
    list: async () => [{ id: zerodha, name: "Zerodha" }, { id: groww, name: "Groww" }],
  } as never;

  const valuePortfolio = new ValuePortfolio(instruments, lots, prices);
  const portfolioReturns = new PortfolioReturns(accounts, instruments, journal, valuePortfolio);
  const view = new ViewInvestmentReturns(
    valuePortfolio, portfolioReturns, incomes, lotCosts, institutions, instruments, lots,
    new ReturnAttributionAggregator(), new ActiveXirrFlowBuilder(), new PastHoldingSummariser(), new BracketedXirrCalculator(),
  );
  const worth = new ViewWorth(
    { balanceSheet: async () => [] } as never,
    valuePortfolio,
    { accountHorizons: async () => new Map(), holdingHorizons: async () => new Map() },
    instruments,
  );
  const workspace = new InvestmentWorkspace(valuePortfolio, portfolioReturns, institutions, view);
  return { view, worth, workspace, lotsBy };
}

async function investmentWorthLine(w: ReturnType<typeof world>): Promise<Money> {
  const result = await w.worth.execute({ userId, asOf: ASOF });
  if (!result.ok) throw new Error(result.error.message);
  return Money.total(result.value.lines.filter((line) => line.group === "INVESTMENT").map((line) => line.value), Currency.INR);
}

async function returnsOf(w: ReturnType<typeof world>) {
  const result = await w.view.execute({ userId, asOf: ASOF });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

/* ═══ AC7 ═════════════════════════════════════════════════════════════ */

async function workedExample() {
  section("AC7: HDFC Bank worked example, to the paisa");
  const before = world({ instruments: [hdfc], buys: HDFC_BUYS, sells: [] });
  const avgBefore = LotBook.openPosition(before.lotsBy.get(hdfc.id.value)!, Currency.INR).averageCostPerUnit;
  check("average buy price before the sell = 78,475 ÷ 50", avgBefore?.toDecimalString(), "1569.50");

  const after = world({ instruments: [hdfc], buys: HDFC_BUYS, sells: [HDFC_PARTIAL_SELL], linked: HDFC_DIVIDENDS });
  const open = after.lotsBy.get(hdfc.id.value)!.filter((lot) => !lot.isExhausted);
  check("average buy price after the FIFO sell = 46,875 ÷ 30", LotBook.openPosition(open, Currency.INR).averageCostPerUnit?.toDecimalString(), "1562.50");

  const view = await returnsOf(after);
  checkTrue("portfolio statement is available", view.statement.ok);
  if (!view.statement.ok) return;
  const s = view.statement.value;
  check("held market value = 30 × 1,742.30", s.heldMarketValue.toDecimalString(), "52269.00");
  check("open cost (FIFO)", s.openCost.toDecimalString(), "46875.00");
  check("realised = 37,800 − 31,600 − 42", s.realisedGain.toDecimalString(), "6158.00");
  check("unrealised", s.unrealisedGain.toDecimalString(), "5394.00");
  check("income = 975 + 660", s.income.toDecimalString(), "1635.00");
  check("total returns", s.totalReturn.toDecimalString(), "13187.00");
  check("lifetime cost-in", s.lifetimeCostIn.toDecimalString(), "78475.00");
  check("total return rate = 13,187 ÷ 78,475", s.totalReturnRate?.toFixed(2), "16.80");
  check("absolute return stays F27 (5,394 ÷ 46,875 = 11.507%)", s.absoluteReturn?.toFixed(2), "11.51");
  check("worth contribution is the held value only", s.worthContribution.toDecimalString(), "52269.00");
  checkTrue("every figure names its rule", s.rules().some((r) => r.figure === "realisedGain" && r.rule === "fifo-disposals-net-of-charges"));
  checkTrue("active XIRR is computed", view.activeXirr.ok);
  checkTrue("lifetime XIRR is computed", view.lifetimeXirr.ok);
  if (view.activeXirr.ok && view.lifetimeXirr.ok) {
    checkTrue("active and lifetime XIRR are different measures", !view.activeXirr.rate.percent.equals(view.lifetimeXirr.rate.percent));
  }
  check("income is reported for the workspace", view.income?.toDecimalString(), "1635.00");
}

/* ═══ AC1 ═════════════════════════════════════════════════════════════ */

async function worthIsHeldValueOnly() {
  section("AC1: worth moves only by the market value of the units removed");
  const held = await investmentWorthLine(world({ instruments: [hdfc], buys: HDFC_BUYS, sells: [] }));
  check("before any sell: 50 × 1,742.30", held.toDecimalString(), "87115.00");

  const partial = await investmentWorthLine(world({ instruments: [hdfc], buys: HDFC_BUYS, sells: [HDFC_PARTIAL_SELL], linked: HDFC_DIVIDENDS }));
  check("after a partial sell and two dividends: 30 × 1,742.30", partial.toDecimalString(), "52269.00");
  check("the drop is exactly 20 × 1,742.30 — not proceeds (37,758), not dividends", held.minus(partial).toDecimalString(), "34846.00");

  const noDividends = await investmentWorthLine(world({ instruments: [hdfc], buys: HDFC_BUYS, sells: [HDFC_PARTIAL_SELL] }));
  checkTrue("dividends never change the investment worth line", noDividends.equals(partial));

  const full = world({ instruments: [hdfc], buys: HDFC_BUYS, sells: [HDFC_PARTIAL_SELL, { instrument: hdfc, on: "2026-10-01", qty: "30", price: "1700" }], linked: HDFC_DIVIDENDS });
  check("after a full sell the investment worth line is zero", (await investmentWorthLine(full)).toDecimalString(), "0.00");
  const fullView = await returnsOf(full);
  check("…while the profit is still tracked: realised 6,158 + 30×1,700 − 46,875", fullView.statement.ok ? fullView.statement.value.realisedGain.toDecimalString() : "unavailable", "10283.00");
  check("…and its worth contribution is zero", fullView.statement.ok ? fullView.statement.value.worthContribution.toDecimalString() : "unavailable", "0.00");
}

/* ═══ AC4 / AC5 ═══════════════════════════════════════════════════════ */

const MIXED = {
  instruments: [hdfc, tcs, liquid],
  buys: [...HDFC_BUYS, { instrument: tcs, on: "2025-01-10", qty: "10", price: "3000" }, { instrument: liquid, on: "2025-04-01", qty: "100", price: "50", charges: "1.25" }],
  sells: [HDFC_PARTIAL_SELL, { instrument: tcs, on: "2025-06-10", qty: "10", price: "3300", charges: "11.11" }],
  linked: [...HDFC_DIVIDENDS, { instrument: tcs, on: "2025-03-01", amount: "100", id: "div-tcs" }],
  unlinked: [{ instrument: null, on: "2026-02-02", amount: "500", id: "div-orphan" }],
};

async function attributionSumsExactly() {
  section("AC4: breakdown rows sum exactly to the portfolio statement (minor units)");
  const view = await returnsOf(world(MIXED));
  if (!view.statement.ok) { checkTrue("portfolio statement available", false); return; }
  const total = view.statement.value;
  for (const [name, rows] of [["platform", view.byPlatform], ["asset group", view.byAssetGroup], ["instrument", view.byInstrument]] as const) {
    const parts = rows.map((row) => row.statement).filter((s) => s.ok).map((s) => (s.ok ? s.value : InvestmentReturnStatement.zero()));
    checkTrue(`every ${name} row is available`, parts.length === rows.length);
    const sum = parts.reduce((acc, s) => acc.plus(s), InvestmentReturnStatement.zero());
    for (const field of ["heldMarketValue", "openCost", "realisedGain", "income", "lifetimeCostIn"] as const) {
      check(`by ${name}: ${field} sums exactly`, sum[field].minor, total[field].minor);
    }
    check(`by ${name}: total returns sum exactly`, sum.totalReturn.minor, total.totalReturn.minor);
  }
  const groww = view.byPlatform.find((row) => row.label === "Groww");
  // TCS realised 33,000 − 30,000 − 11.11 = 2,988.89 + 100 income; LIQUID 100×52 − 5,001.25 = 198.75 unrealised.
  check("Groww total = 2,988.89 + 100 + 198.75", groww?.statement.ok ? groww.statement.value.totalReturn.toDecimalString() : "unavailable", "3287.64");
  check("asset group key labels", new AssetGroupAttributionKey().labelOf("EQUITY").length > 0, true);
  check("platform key names an unlinked platform honestly", new PlatformAttributionKey(new Map()).labelOf(null), "No platform");

  section("AC5: a fully sold instrument is a past holding and adds 0 to worth");
  check("one past holding", view.pastHoldings.length, 1);
  const past = view.pastHoldings[0];
  check("it is TCS", past?.label, "TCS");
  check("realised net of charges", past?.realisedGain.toDecimalString(), "2988.89");
  check("income", past?.income.toDecimalString(), "100.00");
  check("first buy", past?.firstBuyOn?.toISO(), "2025-01-10");
  check("last sell", past?.lastSellOn?.toISO(), "2025-06-10");
  checkTrue("lifetime XIRR computed from its own flows", past?.lifetimeXirr.ok ?? false);
  check("worth contribution 0", past?.worthContribution.toDecimalString(), "0.00");
  checkTrue("TCS is not an open holding", view.byInstrument.find((p) => p.label === "TCS")?.isHeld === false);

  section("AC6: unlinked income is listed, not added");
  check("income excludes the unlinked ₹500: 975 + 660 + 100", view.income?.toDecimalString(), "1735.00");
  check("the unlinked row is listed", view.dataQuality.unlinkedIncome.map((r) => r.sourceTransactionId).join(","), "div-orphan");

  const ws = await world(MIXED).workspace.execute({ userId, asOf: ASOF });
  if (!ws.ok) { checkTrue("workspace ok", false); return; }
  check("workspace income is AVAILABLE", ws.value.metrics.income.status, "AVAILABLE");
  check("workspace income value", ws.value.metrics.income.status === "AVAILABLE" ? ws.value.metrics.income.value : "", "1735.00");
  check("workspace total gain is AVAILABLE", ws.value.metrics.totalInvestmentGain.status, "AVAILABLE");
  check("workspace total gain equals the statement", ws.value.metrics.totalInvestmentGain.status === "AVAILABLE" ? ws.value.metrics.totalInvestmentGain.value : "", total.totalReturn.toDecimalString());
  check("workspace lists the unlinked dividend", ws.value.dataQuality.unlinkedIncome.map((r) => r.transactionId).join(","), "div-orphan");
}

/* ═══ Unpriced and invariants ═════════════════════════════════════════ */

async function unpricedIsNeverPartial() {
  section("An unpriced position makes held value and total UNAVAILABLE, never partial");
  const view = await returnsOf(world({
    instruments: [hdfc, unpriced],
    buys: [...HDFC_BUYS, { instrument: unpriced, on: "2025-03-03", qty: "5", price: "100" }],
    sells: [],
  }));
  check("portfolio statement is unavailable", view.statement.ok ? "available" : view.statement.error.code, "INCOMPLETE_VALUATION");
  const row = view.byInstrument.find((p) => p.label === "NOPRICE");
  check("the unpriced instrument says why", !row ? "missing" : row.statement.ok ? "available" : row.statement.error.code, "INCOMPLETE_VALUATION");
  const zerodhaRow = view.byPlatform.find((r) => r.label === "Zerodha");
  checkTrue("its platform row is unavailable too", zerodhaRow ? !zerodhaRow.statement.ok : false);
  check("active XIRR shows its reason, never 0", view.activeXirr.ok ? "computed" : view.activeXirr.reason, "INCOMPLETE_VALUATION");
  check("lifetime XIRR shows its reason, never 0", view.lifetimeXirr.ok ? "computed" : view.lifetimeXirr.reason, "INCOMPLETE_VALUATION");
  checkTrue("HDFC alone is still available", view.byInstrument.find((p) => p.label === "HDFCBANK")?.statement.ok ?? false);

  const ws = await world({ instruments: [hdfc, unpriced], buys: [...HDFC_BUYS, { instrument: unpriced, on: "2025-03-03", qty: "5", price: "100" }], sells: [] }).workspace.execute({ userId, asOf: ASOF });
  check("workspace total gain is UNAVAILABLE", ws.ok ? ws.value.metrics.totalInvestmentGain.status : "error", "UNAVAILABLE");
}

function statementInvariants() {
  section("Statement invariants are enforced at construction");
  const zero = inr("0");
  const mismatch = InvestmentReturnStatement.of({
    heldMarketValue: inr("100"), openCost: Money.fromRupees("50", Currency.USD), realisedGain: zero, income: zero, lifetimeCostIn: inr("100"),
  });
  check("a currency mismatch returns Err", mismatch.ok ? "ok" : mismatch.error.code, "CURRENCY_MISMATCH");
  const below = InvestmentReturnStatement.of({
    heldMarketValue: inr("100"), openCost: inr("80"), realisedGain: zero, income: zero, lifetimeCostIn: inr("79.99"),
  });
  check("lifetime cost-in below open cost returns Err", below.ok ? "ok" : below.error.code, "COST_BELOW_OPEN");
  const good = InvestmentReturnStatement.of({
    heldMarketValue: inr("120"), openCost: inr("100"), realisedGain: inr("-5"), income: inr("3"), lifetimeCostIn: inr("150"),
  });
  check("total = unrealised + realised + income", good.ok ? good.value.totalReturn.toDecimalString() : "err", "18.00");
  check("a statement with no cost-in has no rate (not 0%)", InvestmentReturnStatement.zero().totalReturnRate, null);

  section("Active XIRR flows: open lots at cost, closing value at asOf");
  const flows = new ActiveXirrFlowBuilder().build(
    [{ acquiredOn: on("2025-01-01"), openCost: inr("1000") }, { acquiredOn: on("2025-06-01"), openCost: inr("0") }],
    inr("1100"),
    on("2026-01-01"),
  );
  check("zero-cost lots are skipped; one outflow and one inflow", flows.map((f) => f.amount.toDecimalString()).join(","), "-1000.00,1100.00");
}

/* ═══ Drizzle adapters over a migrated SQLite ═════════════════════════ */

async function drizzleReaders() {
  section("Drizzle readers: income linked through the applied corporate action; lifetime cost-in");
  const DB_FILE = "./tmp/investment-returns.db";
  for (const suffix of ["", "-shm", "-wal", "-journal"]) {
    try { rmSync(DB_FILE + suffix); } catch { /* not there */ }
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
  const dbUser = UserId.from("user_investment_returns_db");
  const clock = new FixedClock(new Date("2026-12-30T10:00:00Z"));
  await db.insert(schema.users).values({ id: dbUser.value, name: "Test", email: "investment-returns@example.com", emailVerified: true, createdAt: clock.now(), updatedAt: clock.now() });

  const accountRepo = new DrizzleAccountRepository(db);
  const txnRepo = new DrizzleTransactionRepository(db);
  const instrumentRepo = new DrizzleInstrumentRepository(db);
  const lotRepo = new DrizzleLotRepository(db);
  const openAccount = new OpenAccount(accountRepo, txnRepo, clock);
  await new SeedChartOfAccounts(accountRepo).execute({ userId: dbUser });
  const bankResult = await openAccount.execute({ userId: dbUser, name: "Savings", type: "ASSET", subtype: "BANK", openingBalance: inr("1000000"), openingBalanceOn: on("2024-04-01") });
  if (!bankResult.ok) throw new Error("bank setup failed");
  const bankId = bankResult.value.accountId;
  const tradeTx: TradeTransaction = (work) => db.transaction((tx) => {
    const scoped = tx as unknown as Database;
    return work({ journal: new DrizzleTransactionRepository(scoped), lots: new DrizzleLotRepository(scoped) });
  });
  const actionTx: CorporateActionTransaction = (work) => db.transaction((tx) => {
    const scoped = tx as unknown as Database;
    return work({ journal: new DrizzleTransactionRepository(scoped), lots: new DrizzleLotRepository(scoped), actions: new DrizzleCorporateActionRepository(scoped, dbUser) });
  });
  const added = await new AddInstrument(accountRepo, instrumentRepo, openAccount, new DrizzleInstitutionRepository(db)).execute({ userId: dbUser, symbol: "HDFCBANK", name: "HDFC Bank", kind: "LISTED_EQUITY" });
  if (!added.ok) throw new Error(added.error.message);
  const instrumentId = added.value.instrumentId;
  const recordBuy = new RecordBuy(accountRepo, instrumentRepo, txnRepo, lotRepo, { clock, transaction: tradeTx });
  for (const trade of HDFC_BUYS) {
    const r = await recordBuy.execute({ userId: dbUser, instrumentId, fromAccountId: bankId, quantity: units(trade.qty), pricePerUnit: inr(trade.price), tradedOn: on(trade.on) });
    if (!r.ok) throw new Error(r.error.message);
  }
  const sold = await new RecordSell(accountRepo, instrumentRepo, txnRepo, lotRepo, "FIFO", { clock, transaction: tradeTx })
    .execute({ userId: dbUser, instrumentId, toAccountId: bankId, quantity: units("20"), pricePerUnit: inr("1890"), tradedOn: on("2026-03-20") });
  checkTrue("the partial sell is recorded", sold.ok);

  const apply = new ApplyCorporateAction(accountRepo, instrumentRepo, lotRepo, new DrizzleCorporateActionRepository(db, dbUser), clock, { journal: txnRepo, transaction: actionTx });
  const exDate = on("2026-07-01");
  const dividend = await apply.execute({
    userId: dbUser,
    cashAccountId: bankId,
    action: new DividendCash(
      { instrumentId, exDate, heldQuantity: heldBeforeExDate(await lotRepo.openLots(dbUser, instrumentId), exDate), currency: Currency.INR, source: "Test fixture" },
      UnitPrice.of("22"),
      inr("66"),
    ),
  });
  checkTrue("the dividend is applied", dividend.ok);

  // A dividend booked straight into the ledger, with no corporate action: nothing links it.
  const income = await accountRepo.findByCode(dbUser, AccountCode.parse(SystemAccountCodes.dividends));
  const bankAccount = await accountRepo.findById(dbUser, bankId);
  await txnRepo.save(Dividend.record(
    { userId: dbUser, txnDate: on("2026-08-01"), description: "Dividend credit (unknown company)", source: accountRef(income!), destination: accountRef(bankAccount!) },
    { gross: inr("500"), instrumentId: null, taxCategory: hdfc.taxProfile().category },
  ));

  const reader = new DrizzleInvestmentIncomeReader(db);
  const linked = await reader.listLinked(dbUser, ASOF);
  check("one linked receipt", linked.length, 1);
  check("linked to the instrument", linked[0]?.instrumentId, instrumentId.value);
  check("gross of TDS: 30 × 22 = 660", linked[0]?.amount.toDecimalString(), "660.00");
  check("dated at the ex-date", linked[0]?.on.toISO(), "2026-07-01");
  check("not yet received before the ex-date", (await reader.listLinked(dbUser, on("2026-06-30"))).length, 0);
  const unlinked = await reader.listUnlinked(dbUser, ASOF);
  check("the unlinked dividend is listed", unlinked.map((row) => row.amount.toDecimalString()).join(","), "500.00");
  checkTrue("and the linked one is not", !unlinked.some((row) => row.sourceTransactionId === linked[0]?.sourceTransactionId));

  const costs = await new DrizzleLifetimeLotCostReader(db).costInByInstrument(dbUser, ASOF);
  const lotsOf = costs.get(instrumentId.value) ?? [];
  check("three lots, the sold one included", lotsOf.length, 3);
  check("lifetime cost-in 78,475 survives the sell", Money.total(lotsOf.map((lot) => lot.costIn), Currency.INR).toDecimalString(), "78475.00");
  check("open cost 46,875", Money.total(lotsOf.map((lot) => lot.openCost), Currency.INR).toDecimalString(), "46875.00");
  check("a lot bought after `through` is left out", ((await new DrizzleLifetimeLotCostReader(db).costInByInstrument(dbUser, on("2025-06-01"))).get(instrumentId.value) ?? []).length, 2);
  client.close();
}

async function main() {
  statementInvariants();
  await workedExample();
  await worthIsHeldValueOnly();
  await attributionSumsExactly();
  await unpricedIsNeverPartial();
  await drizzleReaders();
  done();
}

void main();
