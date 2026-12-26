/**
 * Returns and valuation robustness (batch H: F23–F28, F19 wiring, batch K divergence).
 *
 * Pure fakes, no database: every number is worked by hand in the comment beside
 * its assertion, so a regression shows as a golden-number mismatch.
 */
import { Ok, UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Quantity, UnitPrice } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import {
  DebtFund,
  Etf,
  InstrumentId,
  ListedEquity,
  SovereignGoldBond,
  type InstrumentProps,
  type MarketInstrument,
} from "@/domain/instruments";
import { Lot, LotId, type Disposal } from "@/domain/lots";
import { subPeriodsFrom, trueTwr, type Cashflow } from "@/domain/portfolio";
import {
  InvestmentWorkspace,
  PortfolioReturns,
  RealisedGains,
  ValuePortfolio,
  classifyDisposal,
  returnFigures,
  type ReportingCurrencyConverter,
} from "@/app/investing.usecases";
import { FinancialYear } from "@/core/time";
import { check, checkTrue, done, section, throws } from "./harness";

const on = (iso: string) => CalendarDate.parse(iso);
const inr = (v: string) => Money.fromRupees(v, Currency.INR);
const usd = (v: string) => Money.fromRupees(v, Currency.USD);
const userId = UserId.from("user-returns");
const holdingAccount = AccountId.create();
const usdBank = AccountId.create();
const inrBank = AccountId.create();

const props = (symbol: string, currency: Currency = Currency.INR, exchange: string | null = null): InstrumentProps => ({
  id: InstrumentId.from(`instrument-${symbol.toLowerCase()}`),
  userId,
  symbol,
  name: symbol,
  currency,
  exchange,
  assetAccountId: holdingAccount,
});

const disposal = (instrument: MarketInstrument, acquired: string, sold: string, gain = "1000"): Disposal => ({
  lotId: LotId.create(),
  instrumentId: instrument.id,
  quantity: Quantity.fromString("1"),
  acquiredOn: on(acquired),
  disposedOn: on(sold),
  proceeds: inr("2000"),
  costBasis: inr("1000"),
  buyCharges: inr("0"),
  sellCharges: inr("0"),
  gain: inr(gain),
  holdingDays: on(acquired).daysUntil(on(sold)) as Disposal["holdingDays"],
});

/* ═══ F23: the tax engine's own term, not 365 days ═════════════════════ */

section("F23: realised term follows category and calendar months");

const infy = new ListedEquity(props("INFY"));
const aaplTax = new ListedEquity(props("AAPL", Currency.USD, "NASDAQ"));
const debt = new DebtFund(props("DEBT"));
const goldEtf = new Etf(props("GOLDBEES"), "GOLD");

// 2023-03-01 → 2024-03-01 is 366 days but exactly 12 months: not "more than".
check("equity held exactly 12 months over a leap day is short-term", classifyDisposal(infy, disposal(infy, "2023-03-01", "2024-03-01")).term, "SHORT_TERM");
check("one day more is long-term", classifyDisposal(infy, disposal(infy, "2023-03-01", "2024-03-02")).term, "LONG_TERM");
check("foreign equity at 13 months is short-term (24-month line)", classifyDisposal(aaplTax, disposal(aaplTax, "2024-08-01", "2025-09-01")).term, "SHORT_TERM");
check("foreign equity past 24 months is long-term", classifyDisposal(aaplTax, disposal(aaplTax, "2023-01-10", "2025-09-01")).term, "LONG_TERM");
check("a post-2023 debt fund held 3 years is slab", classifyDisposal(debt, disposal(debt, "2023-06-01", "2026-07-01")).term, "SLAB");
check("gold ETF after Apr-2025 at 13 months is long-term (GOLD_LISTED)", classifyDisposal(goldEtf, disposal(goldEtf, "2024-06-01", "2025-07-02")).term, "LONG_TERM");
const fiftyAA = classifyDisposal(goldEtf, disposal(goldEtf, "2023-06-01", "2025-03-01"));
check("§50AA: gold ETF bought 2023-06 sold 2025-03 is slab", fiftyAA.term, "SLAB");
check("and is classed DEBT", fiftyAA.category, "DEBT");
check("§50AA window does not catch a pre-Apr-2023 lot", classifyDisposal(goldEtf, disposal(goldEtf, "2023-01-01", "2025-03-01")).category, "GOLD_LISTED");
check("a disposal before every regime is unclassified, not guessed", classifyDisposal(infy, disposal(infy, "2010-01-01", "2012-01-01")).term, "UNCLASSIFIED");
check("an unknown instrument is unclassified", classifyDisposal(undefined, disposal(infy, "2023-01-01", "2025-01-01")).term, "UNCLASSIFIED");

/* ═══ F19: SGB redemption by RBI ═════════════════════════════════════ */

section("F19: SGB exemption is wired from the disposal");

const sgb = new SovereignGoldBond(props("SGBAUG29"), { issuedOn: on("2021-08-01"), maturesOn: on("2029-08-01") });
const sgbDisposal = disposal(sgb, "2021-08-01", "2029-08-01");
check("an exchange sale (the default) is taxed", classifyDisposal(sgb, sgbDisposal).term, "LONG_TERM");
const redeemed = classifyDisposal(sgb, sgbDisposal, { redeemedByRbi: true });
check("an RBI redemption held since issue is exempt", redeemed.term, "EXEMPT");
check("with the engine's reason", redeemed.exemptReason, "SGB_RBI_REDEMPTION");
check(
  "an RBI redemption after Apr-2026 bought on the exchange is not exempt",
  classifyDisposal(sgb, disposal(sgb, "2023-01-01", "2029-08-01"), { redeemedByRbi: true }).term,
  "LONG_TERM",
);

async function realisedGainsSpec() {
  section("F23/F19: RealisedGains buckets use the classification");
  const all = [
    disposal(infy, "2025-01-01", "2025-12-01", "100"), // 11 months: short
    disposal(infy, "2024-01-01", "2025-12-01", "200"), // long
    disposal(debt, "2023-06-01", "2025-12-01", "300"), // slab → short bucket
    disposal(sgb, "2021-08-01", "2025-11-01", "400"), // RBI early window → exempt
  ];
  const lots = { disposalsWithin: async () => all } as never;
  const instruments = { list: async () => [infy, debt, sgb] } as never;
  const gains = await new RealisedGains(lots, instruments).execute({
    userId,
    financialYear: FinancialYear.containing(on("2025-12-01")),
    rbiRedemption: (d) => d.instrumentId.equals(sgb.id),
  });
  if (!gains.ok) throw new Error("realised gains failed");
  check("short-term = 100 + 300 slab", gains.value.shortTerm.toDecimalString(), "400.00");
  check("long-term = 200", gains.value.longTerm.toDecimalString(), "200.00");
  check("exempt = 400", gains.value.exempt.toDecimalString(), "400.00");
  check("total = 1000", gains.value.total.toDecimalString(), "1000.00");
}

/* ═══ F24–F27, batch K: valuation and returns over fakes ═════════════ */

const RATES: Record<string, { rate: number; user: boolean }> = {
  "2024-01-10": { rate: 74, user: true }, // the SBI TTBR the user recorded
  "2025-06-01": { rate: 85, user: false },
  "2025-09-01": { rate: 84, user: false },
};
const converter: ReportingCurrencyConverter = {
  async convert(amount, into, asOf) {
    if (amount.currency.code !== "USD") {
      return { ok: false, error: new Error(`no ${amount.currency.code} rate`) } as never;
    }
    const date = Object.keys(RATES).sort().filter((d) => d <= asOf.toISO()).pop();
    if (!date) return { ok: false, error: new Error("no rate") } as never;
    const { rate, user } = RATES[date];
    const value = (Number(amount.toDecimalString()) * rate).toFixed(2);
    return Ok({
      amount: Money.fromRupees(value, into),
      resolution: { isStale: false, ratedOn: on(date), rate: Quantity.fromString(String(rate)), userAsserted: user, providerId: user ? null : "frankfurter" },
    });
  },
};

const aapl = new ListedEquity(props("AAPL", Currency.USD, "NASDAQ"));
const tcs = new ListedEquity(props("TCS"));
const aaplLot = Lot.rehydrate({
  id: LotId.create(),
  instrumentId: aapl.id,
  acquiredOn: on("2024-01-10"),
  originalQuantity: Quantity.fromString("10"),
  remainingQuantity: Quantity.fromString("5"),
  cost: usd("1000"),
  buyCharges: usd("0"),
  openedByTransactionId: "buy-aapl",
});
const aaplSale: Disposal = {
  lotId: aaplLot.id,
  instrumentId: aapl.id,
  quantity: Quantity.fromString("5"),
  acquiredOn: on("2024-01-10"),
  disposedOn: on("2025-06-01"),
  proceeds: usd("600"),
  costBasis: usd("500"),
  buyCharges: usd("0"),
  sellCharges: usd("0"),
  gain: usd("100"),
  holdingDays: 508 as Disposal["holdingDays"],
};
const tcsLot = Lot.rehydrate({
  id: LotId.create(),
  instrumentId: tcs.id,
  acquiredOn: on("2025-02-01"),
  originalQuantity: Quantity.fromString("10"),
  remainingQuantity: Quantity.fromString("10"),
  cost: inr("30000"),
  buyCharges: inr("0"),
  openedByTransactionId: "buy-tcs",
});

function fixture(options: { withTcs: boolean; tcsPriced: boolean; diverged?: boolean; eurFlow?: boolean }) {
  const held: MarketInstrument[] = options.withTcs ? [aapl, tcs] : [aapl];
  const instruments = {
    list: async () => held,
    findById: async (_u: UserId, id: InstrumentId) => held.find((i) => i.id.equals(id)) ?? null,
  } as never;
  const lots = {
    allLots: async (_u: UserId, id: InstrumentId) => (id.equals(aapl.id) ? [aaplLot] : [tcsLot]),
    disposalsWithin: async (_u: UserId, from: CalendarDate, to: CalendarDate) =>
      [aaplSale].filter((d) => d.disposedOn.isOnOrAfter(from) && d.disposedOn.isOnOrBefore(to)),
  } as never;
  const prices = {
    priceOn: async (ref: { instrumentId: string; currency: Currency }) => {
      if (ref.instrumentId === tcs.id.value && !options.tcsPriced) {
        return { price: null, pricedOn: null, isStale: true, rung: "none" };
      }
      const price = ref.instrumentId === aapl.id.value ? UnitPrice.of("100", Currency.USD) : UnitPrice.of("3300", Currency.INR);
      return { price, pricedOn: on("2025-09-01"), isStale: false, rung: "primary", diverged: options.diverged ?? false };
    },
  } as never;
  const posting = (accountId: AccountId, isDebit: boolean, amount: Money) => ({ accountId, isDebit, amount });
  const txn = (date: string, description: string, postings: ReturnType<typeof posting>[]) => ({
    txnDate: on(date),
    description,
    postings: () => postings,
  });
  const transactions = [
    txn("2024-01-10", "Buy AAPL", [posting(usdBank, false, usd("1000")), posting(holdingAccount, true, usd("1000"))]),
    txn("2025-06-01", "Sell AAPL", [posting(usdBank, true, usd("600")), posting(holdingAccount, false, usd("500"))]),
    ...(options.withTcs
      ? [txn("2025-02-01", "Buy TCS", [posting(inrBank, false, inr("30000")), posting(holdingAccount, true, inr("30000"))])]
      : []),
    ...(options.eurFlow
      ? [txn("2025-03-01", "EUR fee", [posting(usdBank, false, Money.fromRupees("10", new (Currency as unknown as new (...args: unknown[]) => Currency)("EUR", 2, "€", "de-DE")))])]
      : []),
  ];
  const journal = { find: async () => ({ transactions }) } as never;
  const balanceSheet = { isBalanceSheet: true };
  const accounts = {
    list: async () => [
      { id: usdBank, type: balanceSheet },
      { id: inrBank, type: balanceSheet },
      { id: holdingAccount, type: balanceSheet },
    ],
  } as never;
  const valuePortfolio = new ValuePortfolio(instruments, lots, prices, converter);
  const returns = new PortfolioReturns(accounts, instruments, journal, valuePortfolio);
  const workspace = new InvestmentWorkspace(valuePortfolio, returns, { list: async () => [] } as never);
  return { valuePortfolio, returns, workspace };
}

async function foreignSpec() {
  const asOf = on("2025-09-01");
  section("F26: foreign cost at the trade-date rate, currency effect apart");
  const { valuePortfolio, returns, workspace } = fixture({ withTcs: false, tcsPriced: true });
  const valued = await valuePortfolio.execute({ userId, asOf });
  if (!valued.ok) throw new Error("valuation failed");
  const p = valued.value.valued[0];
  // 5 units × $100 cost at ₹74 = ₹37,000 (not today's ₹84 → ₹42,000).
  check("INR cost basis uses the 2024-01-10 rate", p.reportingCostBasis?.toDecimalString(), "37000.00");
  check("the rate is the user's own (TTBR)", p.fxCostBasis, "USER_RATE");
  // 5 × $100 × 84 = 42,000.
  check("market value at today's rate", p.reportingMarketValue?.toDecimalString(), "42000.00");
  // $500 × 84 − 37,000.
  check("currency effect shown separately", p.reportingCurrencyEffect?.toDecimalString(), "5000.00");
  // $600 × 85 − $500 × 74 = 51,000 − 37,000.
  check("realised INR gain: sale-date proceeds − trade-date cost", p.reportingRealisedGain?.toDecimalString(), "14000.00");
  check("portfolio realised matches", valued.value.realisedGain?.toDecimalString(), "14000.00");

  section("F25: USD cash postings convert on their own date");
  const r = await returns.execute({ userId, asOf });
  if (!r.ok) throw new Error("returns failed");
  check("gross invested = $1000 × 74", r.value.invested.toDecimalString(), "74000.00");
  check("withdrawn = $600 × 85", r.value.withdrawn.toDecimalString(), "51000.00");
  checkTrue("XIRR computes", r.value.xirr.ok);

  section("F27: one invested, one absolute return on every surface");
  const figures = returnFigures({ costOfHoldings: inr("37000"), marketValue: inr("42000") });
  // 5,000 / 37,000 = 13.5135135…% (Percentage.ratio keeps 6 places, truncated).
  check("golden absolute return", figures.absoluteReturn?.toFixed(6), "13.513513");
  check("valuation uses it", valued.value.absoluteReturn?.toFixed(6), "13.513513");
  check("returns uses it", r.value.absoluteReturn?.toFixed(6), "13.513513");
  check("returns' cost of holdings = valuation's invested", r.value.costOfHoldings?.toDecimalString(), valued.value.totalCost?.toDecimalString());
  const w = await workspace.execute({ userId, asOf });
  if (!w.ok) throw new Error("workspace failed");
  const metric = (m: { status: string; value?: string }) => (m.status === "AVAILABLE" ? m.value : m.status);
  check("workspace invested = cost of holdings", metric(w.value.metrics.investedAmount), "37000.00");
  check("workspace absolute return matches", metric(w.value.metrics.absoluteReturn), "13.513513");
  check("gross invested is its own figure", metric(w.value.grossInvested), "74000.00");
  check("data quality complete", w.value.dataQuality.status, "COMPLETE");
}

async function incompleteSpec() {
  const asOf = on("2025-09-01");
  section("F24: XIRR is unavailable when a position is unpriced");
  const { returns, workspace } = fixture({ withTcs: true, tcsPriced: false });
  const r = await returns.execute({ userId, asOf });
  if (!r.ok) throw new Error("returns failed");
  check("XIRR refused", r.value.xirr.ok, false);
  check("with the reason", r.value.xirr.ok ? "" : r.value.xirr.reason, "INCOMPLETE_VALUATION");
  const scoped = await returns.execute({ userId, asOf, instrumentId: tcs.id });
  check("and per holding", scoped.ok && !scoped.value.xirr.ok ? scoped.value.xirr.reason : "computed", "INCOMPLETE_VALUATION");
  const w = await workspace.execute({ userId, asOf });
  if (!w.ok) throw new Error("workspace failed");
  check("workspace XIRR UNAVAILABLE", w.value.metrics.xirr.status, "UNAVAILABLE");
  check("workspace XIRR reason", w.value.metrics.xirr.status === "UNAVAILABLE" ? w.value.metrics.xirr.reason : "", "INCOMPLETE_VALUATION");

  section("F25: an unconvertible posting does not throw");
  const eur = fixture({ withTcs: false, tcsPriced: true, eurFlow: true });
  const er = await eur.returns.execute({ userId, asOf });
  checkTrue("returns resolve", er.ok);
  if (er.ok) {
    check("XIRR refused for an unconverted flow", er.value.xirr.ok ? "computed" : er.value.xirr.reason, "UNCONVERTED_CURRENCY");
    check("the flow is named", er.value.unconvertedFlows.length, 1);
  }

  section("batch K: a diverged price makes the valuation PARTIAL");
  const div = fixture({ withTcs: false, tcsPriced: true, diverged: true });
  const dv = await div.valuePortfolio.execute({ userId, asOf });
  check("diverged holding named", dv.ok ? dv.value.divergedPositions.join(",") : "", "AAPL");
  const dw = await div.workspace.execute({ userId, asOf });
  check("workspace PARTIAL", dw.ok ? dw.value.dataQuality.status : "", "PARTIAL");
}

/* ═══ F28: TWR sub-periods ═══════════════════════════════════════════ */

section("F28: TWR sub-periods");
const rupee = (d: string, v: string) => ({ on: on(d), value: inr(v) });
const flow = (d: string, v: string): Cashflow => ({ on: on(d), amount: inr(v) });
const series = [rupee("2025-04-01", "100000"), rupee("2025-07-01", "110000"), rupee("2025-10-01", "130000")];
const twoSameDay = subPeriodsFrom(series, [flow("2025-07-01", "-10000"), flow("2025-07-01", "-10000")]);
check("two deposits on one date make one break", twoSameDay.length, 2);
check("netted into the next opening", twoSameDay[1].openingValue.toDecimalString(), "130000.00");
check("the break's flow is money in", twoSameDay[0].flow.toDecimalString(), "20000.00");
// (110/100) × (130/130) − 1 = 10%: the deposits are not performance.
check("golden TWR", trueTwr(twoSameDay)?.toFixed(2), "10.00");
const firstDay = subPeriodsFrom(series, [flow("2025-04-01", "-50000")]);
check("a flow on the first date opens the first period", firstDay[0].openingValue.toDecimalString(), "150000.00");
const middle = subPeriodsFrom(
  [rupee("2025-01-01", "100"), rupee("2025-02-01", "110"), rupee("2025-03-01", "121"), rupee("2025-04-01", "133.10")],
  [flow("2025-02-01", "-10"), flow("2025-03-01", "-10")],
);
check("three periods for two middle flows", middle.length, 3);
check("the middle period opens after its flow", middle[1].openingValue.toDecimalString(), "120.00");
throws(
  "a weekend flow without a valuation is refused",
  () => subPeriodsFrom(series, [flow("2025-07-05", "-10000")]),
  "has no valuation",
);
check("a withdrawal reduces the next opening", subPeriodsFrom(series, [flow("2025-07-01", "5000")])[1].openingValue.toDecimalString(), "105000.00");

async function main() {
  await realisedGainsSpec();
  await foreignSpec();
  await incompleteSpec();
  done();
}
void main();
