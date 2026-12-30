/**
 * T-platform readers (investments-v3/platform.md, AC-P1–P8). In-memory fakes for the
 * returns, valuation, lot and platform ports; no database.
 *
 * World (all INR, asOf 2026-12-30):
 *   Zerodha: HDFC 30 @ open cost 46,875 → value 52,269 (realised 6,158, income 1,635)
 *            LIQUID (debt fund) 100 → cost 5,000, value 5,200
 *            INFY fully sold: realised 2,000, income 300, nothing held
 *   Groww:   TCS 10 → cost 30,000, value 34,000, stale price
 *   Total held = 52,269 + 5,200 + 34,000 = 91,469
 */
import { Ok, UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage, Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import { groupOf } from "@/domain/asset-groups";
import { InstitutionId } from "@/domain/institutions";
import { DebtFund, InstrumentId, ListedEquity, type InstrumentProps, type MarketInstrument } from "@/domain/instruments";
import {
  AssetGroupAttributionKey,
  InvestmentReturnStatement,
  PlatformAttributionKey,
  ReturnAttributionAggregator,
} from "@/domain/investment-returns";
import { Lot, type Disposal } from "@/domain/lots";
import type { InstrumentReturn, InvestmentReturnsView } from "@/app/investment-returns.usecases";
import type { ValuedPosition, ValuePortfolioOutput } from "@/app/investing.usecases";
import { InvestmentsPlatformWiring } from "@/infra/wiring/investments-platform";
import { UNASSIGNED_PLATFORM, type PlatformRecord } from "@/ui/investments/platform/platform-ports";
import type { PlatformIncomeReceipt } from "@/ui/investments/platform/platform-year-returns";
import { check, checkTrue, done, section } from "./harness";

const on = (iso: string) => CalendarDate.parse(iso);
const inr = (v: string) => Money.fromRupees(v, Currency.INR);
const units = (v: string) => Quantity.fromString(v);
const userId = UserId.from("user-platform-readers");
const ASOF = on("2026-12-30");
const zerodha = InstitutionId.from("platform-zerodha");
const groww = InstitutionId.from("platform-groww");

const props = (symbol: string, platform: InstitutionId | null): InstrumentProps => ({
  id: InstrumentId.from(`instrument-${symbol.toLowerCase()}`),
  userId,
  symbol,
  name: symbol,
  currency: Currency.INR,
  exchange: null,
  assetAccountId: AccountId.create(),
  institutionId: platform ?? undefined,
});

const hdfc = new ListedEquity(props("HDFC", zerodha));
const liquid = new DebtFund(props("LIQUID", zerodha));
const infy = new ListedEquity(props("INFY", zerodha));
const tcs = new ListedEquity(props("TCS", groww));
const loose = new ListedEquity(props("LOOSE", null));

interface Holding { readonly instrument: MarketInstrument; readonly qty: string; readonly cost: string; readonly value: string | null; readonly stale?: boolean }

function position(h: Holding): ValuedPosition {
  const value = h.value === null ? null : inr(h.value);
  return {
    instrument: h.instrument,
    instrumentId: h.instrument.id,
    label: h.instrument.symbol,
    quantity: units(h.qty),
    costBasis: inr(h.cost),
    marketValue: value,
    averageCostPerUnit: units(h.qty).perUnit(inr(h.cost)),
    reportingCostBasis: inr(h.cost),
    reportingMarketValue: value,
    isStale: h.stale ?? false,
    pricedOn: value ? ASOF : null,
    unpricedReason: value ? null : "No price",
  } as unknown as ValuedPosition;
}

function statement(held: string, open: string, realised: string, income: string, costIn: string) {
  const result = InvestmentReturnStatement.of({ heldMarketValue: inr(held), openCost: inr(open), realisedGain: inr(realised), income: inr(income), lifetimeCostIn: inr(costIn) });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function instrumentReturn(instrument: MarketInstrument, s: InvestmentReturnStatement, isHeld: boolean): InstrumentReturn {
  return {
    instrumentId: instrument.id.value,
    label: instrument.symbol,
    platformId: instrument.institutionId?.value ?? null,
    assetGroup: groupOf(instrument),
    statement: Ok(s),
    isHeld,
    activeXirr: { ok: false, reason: "TOO_FEW_FLOWS", because: "test" },
  };
}

function world(holdings: Holding[], extra: InstrumentReturn[] = [], sales: Disposal[] = [], receipts: PlatformIncomeReceipt[] = []) {
  const valued = holdings.map(position);
  const byInstrument = [
    ...holdings.map((h) => instrumentReturn(h.instrument, statement(h.value ?? "0", h.cost, h.instrument === hdfc ? "6158" : "0", h.instrument === hdfc ? "1635" : "0", h.instrument === hdfc ? "78475" : h.cost), true)),
    ...extra,
  ];
  const aggregator = new ReturnAttributionAggregator();
  const names = new Map([[zerodha.value, "Zerodha"], [groww.value, "Groww"]]);
  const view = {
    asOf: ASOF,
    statement: aggregator.total(byInstrument),
    income: null,
    activeXirr: { ok: false, reason: "TOO_FEW_FLOWS", because: "test" },
    lifetimeXirr: { ok: false, reason: "TOO_FEW_FLOWS", because: "test" },
    byPlatform: aggregator.aggregate(byInstrument, new PlatformAttributionKey(names)),
    byAssetGroup: aggregator.aggregate(byInstrument, new AssetGroupAttributionKey()),
    byInstrument,
    pastHoldings: [],
    dataQuality: { unlinkedIncome: [], unconvertedIncome: [] },
  } as unknown as InvestmentReturnsView;
  const lots = new Map<string, Lot[]>([
    [hdfc.id.value, [
      Lot.open({ instrumentId: hdfc.id, acquiredOn: on("2025-05-12"), originalQuantity: units("15"), cost: inr("22575"), buyCharges: inr("0"), openedByTransactionId: "b1" }),
      Lot.open({ instrumentId: hdfc.id, acquiredOn: on("2025-09-15"), originalQuantity: units("15"), cost: inr("24300"), buyCharges: inr("0"), openedByTransactionId: "b2" }),
    ]],
  ]);
  const disposals: Disposal[] = [...sales];
  const platforms: PlatformRecord[] = [
    { id: zerodha, name: "Zerodha", kind: "BROKER", isArchived: false, sellSpread: Percentage.of(0) },
    { id: groww, name: "Groww", kind: "BROKER", isArchived: false, sellSpread: Percentage.of(0) },
    { id: InstitutionId.from("platform-upstox"), name: "Upstox", kind: "BROKER", isArchived: false, sellSpread: Percentage.of(0) },
    { id: InstitutionId.from("platform-paytm"), name: "Paytm Money", kind: "BROKER", isArchived: true, sellSpread: Percentage.of(0) },
  ];
  return new InvestmentsPlatformWiring({
    investmentReturns: { execute: async () => Ok(view) },
    valuePortfolio: { execute: async () => Ok({ valued } as unknown as ValuePortfolioOutput) },
    lots: {
      allLots: async (_u, id) => lots.get(id.value) ?? [],
      disposalsWithin: async () => disposals,
    },
    platforms: { list: async () => platforms },
    incomes: { listLinked: async () => receipts },
  }).build();
}

const BASE: Holding[] = [
  { instrument: hdfc, qty: "30", cost: "46875", value: "52269" },
  { instrument: liquid, qty: "100", cost: "5000", value: "5200" },
  { instrument: tcs, qty: "10", cost: "30000", value: "34000", stale: true },
];
const INFY_CLOSED = instrumentReturn(infy, statement("0", "0", "2000", "300", "10000"), false);
const money = (value: { ok: boolean; value?: Money }) => (value.ok && value.value ? value.value.toDecimalString() : "n/a");

async function platformDetail() {
  section("Domain › Platform");
  const services = world(BASE, [INFY_CLOSED]);
  const all = await services.holdings.execute({ userId, asOf: ASOF, platformId: zerodha.value, group: null, sort: "value" });
  if (!all.ok) throw new Error(all.error.message);
  const v = all.value;
  check("held value = open units only (52,269 + 5,200)", money(v.heldValue), "57469.00");
  check("realised includes the fully sold INFY, net (6,158 + 2,000)", money(v.realised), "8158.00");
  check("income is a return (1,635 + 300)", money(v.income), "1935.00");
  // unrealised 5,394 + 200 = 5,594; total = 5,594 + 8,158 + 1,935 = 15,687
  check("total returns = unrealised + realised + income", money(v.totalReturn), "15687.00");
  check("two held rows, INFY not among them", v.holdings.map((r) => r.symbol).join(","), "HDFC,LIQUID");
  check("HDFC weight 52,269 ÷ 57,469", v.holdings[0]?.weight, 90.95);
  check("HDFC ladder has its two lots", v.holdings[0]?.ladder.rows.length, 2);
  checkTrue("no per-platform XIRR: unavailable with a reason", !v.xirr.ok && v.xirr.reason.length > 0);
  checkTrue("rating is unavailable, never invented", v.holdings.every((r) => !r.rating.ok));
  check("two classes on Zerodha", v.groups.map((g) => g.group).join(","), "EQUITY,FUNDS");

  const equity = await services.holdings.execute({ userId, asOf: ASOF, platformId: zerodha.value, group: "EQUITY", sort: "value" });
  if (!equity.ok) throw new Error(equity.error.message);
  check("?group=EQUITY drops the debt fund", equity.value.holdings.map((r) => r.symbol).join(","), "HDFC");
  check("switcher lists every platform holding equity, largest first", equity.value.switcher.map((o) => `${o.name}:${money(o.heldValue)}${o.current ? "*" : ""}`).join(","), "Zerodha:52269.00*,Groww:34000.00");
  check("domain total across platforms", money(equity.value.domainValue), "86269.00");

  const byName = await services.holdings.execute({ userId, asOf: ASOF, platformId: zerodha.value, group: null, sort: "name" });
  check("sort by name", byName.ok ? byName.value.holdings.map((r) => r.symbol).join(",") : "", "HDFC,LIQUID");

  const missing = await services.holdings.execute({ userId, asOf: ASOF, platformId: "nope", group: null, sort: "value" });
  check("an unknown platform is NOT_FOUND", missing.ok ? "ok" : missing.error.code, "NOT_FOUND");

  const withLoose = world([...BASE, { instrument: loose, qty: "1", cost: "100", value: "110" }]);
  const bucket = await withLoose.holdings.execute({ userId, asOf: ASOF, platformId: UNASSIGNED_PLATFORM, group: null, sort: "value" });
  check("the unassigned bucket is a platform page", bucket.ok ? `${bucket.value.platformName}:${bucket.value.holdings.length}` : "fail", "Unassigned:1");
}

async function connections() {
  section("Platforms as connections");
  const services = world(BASE, [INFY_CLOSED]);
  const result = await services.connections.execute({ userId, asOf: ASOF, kind: null });
  if (!result.ok) throw new Error(result.error.message);
  const v = result.value;
  check("total value = held units only", money(v.totalValue), "91469.00");
  check("cards sorted by value", v.cards.map((c) => c.name).join(","), "Zerodha,Groww");
  check("Zerodha share 57,469 ÷ 91,469", v.cards[0]?.sharePercent, 62.82);
  check("largest above 60% is high custody risk", v.custodyRisk.ok ? v.custodyRisk.value : "n/a", "High");
  check("Zerodha earned you unrealised + realised + income", money(v.cards[0]?.totalReturn ?? { ok: false }), "15687.00");
  check("stale Groww is flagged", v.cards[1]?.status, "STALE");
  check("status counts", `${v.statusCounts.CURRENT}/${v.statusCounts.STALE}/${v.statusCounts.UNPRICED}`, "1/1/0");
  // fresh = 57,469 ÷ 91,469 = 62.83% → 63
  check("value-weighted freshness", v.freshPercent.ok ? v.freshPercent.value : -1, 63);
  check("Upstox is registered but empty", v.idle.map((p) => p.name).join(","), "Upstox");
  check("Paytm Money is archived", v.archived.map((p) => p.name).join(","), "Paytm Money");
  check("no foreign holdings", v.foreignSharePercent.ok ? v.foreignSharePercent.value : -1, 0);
  checkTrue("Zerodha grade resolves from data held", v.cards[0]?.grade.ok === true);
  checkTrue("Groww has no lots on record, so its cost factor and grade are unavailable", v.cards[1]?.grade.ok === false);

  const banks = await services.connections.execute({ userId, asOf: ASOF, kind: "BANK" });
  check("kind filter", banks.ok ? banks.value.cards.length : -1, 0);

  const unpriced = world([...BASE, { instrument: new ListedEquity(props("NOPRICE", groww)), qty: "1", cost: "100", value: null }]);
  const gap = await unpriced.connections.execute({ userId, asOf: ASOF, kind: null });
  if (!gap.ok) throw new Error(gap.error.message);
  checkTrue("an unpriced holding blanks the total, never a light sum", !gap.value.totalValue.ok);
  check("and its platform reads UNPRICED", gap.value.cards.find((c) => c.name === "Groww")?.status, "UNPRICED");
}

function sale(on_: string, gain: string, stt = "0"): Disposal {
  return {
    lotId: null, instrumentId: hdfc.id, quantity: units("1"), acquiredOn: on("2025-05-12"), disposedOn: on(on_),
    proceeds: inr("2000"), costBasis: inr("1505"), buyCharges: inr("0"), sellCharges: inr("0"),
    nonDeductibleSellCharges: inr(stt), gain: inr(gain),
  } as unknown as Disposal;
}

async function financialYear() {
  section("Domain › Platform · FY figures (Indian FY 1 Apr – 31 Mar)");
  const sales = [sale("2026-03-31", "1000"), sale("2026-04-01", "500", "20")];
  const receipts: PlatformIncomeReceipt[] = [
    { instrumentId: hdfc.id.value, kind: "DIVIDEND", on: on("2026-03-31"), amount: inr("100") },
    { instrumentId: hdfc.id.value, kind: "DIVIDEND", on: on("2026-04-01"), amount: inr("250") },
    { instrumentId: hdfc.id.value, kind: "INTEREST", on: on("2026-05-01"), amount: inr("50") },
    { instrumentId: tcs.id.value, kind: "DIVIDEND", on: on("2026-06-01"), amount: inr("70") },
  ];
  const services = world(BASE, [], sales, receipts);
  const r = await services.holdings.execute({ userId, asOf: ASOF, platformId: zerodha.value, group: null, sort: "value" });
  if (!r.ok) throw new Error(r.error.message);
  check("FY label", r.value.yearLabel, "2026-27");
  check("Realised FY: 1 Apr sale in (500 − 20 STT), 31 Mar sale out", money(r.value.realisedInYear), "480.00");
  check("Dividends FY: 1 Apr in, 31 Mar out, interest and Groww's dividend excluded", money(r.value.dividendsInYear), "250.00");
  check("Last sync stands on the latest trade on record", r.value.lastTradeOn?.toISO(), "2026-04-01");
  checkTrue("sector split is an honest gap, never invented", !r.value.sectors.ok && r.value.sectors.reason.length > 0);
  checkTrue("held value unchanged by realised/dividends (P16)", money(r.value.heldValue) === "57469.00");

  const onMarch31 = await services.holdings.execute({ userId, asOf: on("2026-03-31"), platformId: zerodha.value, group: null, sort: "value" });
  if (!onMarch31.ok) throw new Error(onMarch31.error.message);
  check("as of 31 Mar the FY is 2025-26", onMarch31.value.yearLabel, "2025-26");
  check("and its realised counts the 31 Mar sale, not the 1 Apr one", money(onMarch31.value.realisedInYear), "1000.00");
  check("and its dividends the 31 Mar receipt", money(onMarch31.value.dividendsInYear), "100.00");

  const byRating = await services.holdings.execute({ userId, asOf: ASOF, platformId: zerodha.value, group: null, sort: "rating" });
  check("Sort · Rating with no ratings falls back to value order", byRating.ok ? byRating.value.holdings.map((h) => h.symbol).join(",") : "", "HDFC,LIQUID");

  const c = await services.connections.execute({ userId, asOf: ASOF, kind: null });
  if (!c.ok) throw new Error(c.error.message);
  check("Overseas group is always offered, here empty", c.value.kinds.find((k) => k.kind === "OVERSEAS")?.count, 0);
  checkTrue("each card carries its Charges paid FY", c.value.cards.every((card) => card.chargesInYear.ok));
  const overseas = await services.connections.execute({ userId, asOf: ASOF, kind: "OVERSEAS" });
  check("?kind=OVERSEAS lists only non-INR platforms", overseas.ok ? overseas.value.cards.length : -1, 0);
}

async function main() {
  await platformDetail();
  await financialYear();
  await connections();
  done();
}

void main();
