/**
 * investments-v3 T-holding — ledger presenter (holding.md AC1, AC2).
 *
 * HDFC worked example (same as the phase 1 spec):
 *   buys 20 @ 1,580 (15 Mar 23) · 15 @ 1,505 (10 Nov 23) · 15 @ 1,620 (08 Jun 24)
 *   sell 20 @ 1,890 on 12 Sep 25, charges 42 → FIFO eats Lot 1; realised 37,800 − 31,600 − 42 = 6,158
 *   avg before the sell = 78,475 ÷ 50 = 1,569.50; after = 46,875 ÷ 30 = 1,562.50
 *   held 30 × 1,742.30 = 52,269 → Lot 2 unrealised 15 × 1,742.30 − 22,575 = 3,559.50
 */
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { Days } from "@/core/units";
import { InstrumentId } from "@/domain/instruments";
import { Fifo, Lot, LotBook, type Disposal, type StoredLotMatch, type TradeRecord } from "@/domain/lots";
import { realisedViews } from "@/domain/cost-views";
import { HoldingLedgerPresenter } from "@/ui/investments/holding/holding-ledger-presenter";
import { HoldingLongTermPolicy } from "@/ui/investments/holding/holding-long-term-policy";
import { check, checkTrue, done, section } from "./harness";

const on = (iso: string) => CalendarDate.parse(iso);
const inr = (v: string) => Money.fromRupees(v, Currency.INR);
const q = (v: string) => Quantity.fromString(v);
const instrumentId = InstrumentId.from("instrument-hdfcbank");

function trade(id: string, side: "BUY" | "SELL", date: string, qty: string, price: string, charges = "0"): TradeRecord {
  return { id, instrumentId, side, tradedOn: on(date), quantity: q(qty), pricePerUnit: inr(price), charges: inr(charges), transactionId: id, settlementAccountId: null } as TradeRecord;
}

function build() {
  const buys = [trade("b1", "BUY", "2023-03-15", "20", "1580"), trade("b2", "BUY", "2023-11-10", "15", "1505"), trade("b3", "BUY", "2024-06-08", "15", "1620")];
  let lots: Lot[] = buys.map((buy) => Lot.open({ instrumentId, acquiredOn: buy.tradedOn, originalQuantity: buy.quantity, cost: buy.quantity.valueAt(buy.pricePerUnit), buyCharges: inr("0"), openedByTransactionId: buy.id }));
  const lot1 = lots[0]!;
  const sell = trade("s1", "SELL", "2025-09-12", "20", "1890", "42");
  const result = new LotBook(new Fifo(), Currency.INR).apply(lots, { instrumentId, quantity: q("20"), disposedOn: sell.tradedOn, proceeds: inr("37800"), sellCharges: inr("42") });
  lots = [...result.lots];
  const disposals: Disposal[] = [...result.disposals];
  const matches: StoredLotMatch[] = [{ id: "m1", sellTradeId: "s1", lotId: lot1.id, quantity: q("20") }];
  return { lots, trades: [...buys, sell], disposals, matchesBySell: new Map([["s1", matches]]) };
}

const equityPolicy = new HoldingLongTermPolicy(Days(365), false);

section("ledger rows: lot status, sell matches, tax class, dividends inline");
{
  const { lots, trades, disposals, matchesBySell } = build();
  const view = new HoldingLedgerPresenter(equityPolicy).present({
    currency: Currency.INR, lots, trades, matchesBySell, disposals,
    dividends: [{ id: "d1", on: on("2025-07-19"), amount: inr("660") }],
    marketValue: inr("52269"), asOf: on("2026-12-30"),
  });
  check("five rows (3 lots, 1 sell, 1 dividend)", view.rows.length, 5);
  check("rows are date ordered; dividend before the Sep sell", view.rows.map((row) => row.kind).join(","), "BUY,BUY,BUY,DIVIDEND,SELL");
  const [l1, l2, l3, , sell] = view.rows;
  check("Lot 1 closed", l1!.kind === "BUY" && l1!.status, "CLOSED");
  check("Lot 1 closed on the sell date", l1!.kind === "BUY" && l1!.closedOn?.toISO(), "2025-09-12");
  check("Lot 2 open", l2!.kind === "BUY" && l2!.status, "OPEN");
  check("Lot 2 unrealised = 26,134.50 − 22,575", l2!.kind === "BUY" && l2!.unrealisedGain?.toDecimalString(), "3559.50");
  check("Lot 3 long term on 2026-12-30", l3!.kind === "BUY" && l3!.isLongTerm, true);
  check("Lot 3 LT from 09 Jun 25", l3!.kind === "BUY" && l3!.longTermFrom?.toISO(), "2025-06-09");
  checkTrue("sell is a SELL row", sell!.kind === "SELL");
  if (sell!.kind === "SELL") {
    check("sell matched to Lot 1", sell.matches.map((m) => `${m.lotLabel}:${m.quantity.toDecimalString()}`).join(), "Lot 1:20");
    check("sell realised = stored disposal gain 6,158", sell.realisedGain?.toDecimalString(), "6158.00");
    check("sell charges 42", sell.charges.toDecimalString(), "42.00");
    check("sell tax class LTCG", sell.taxClass, "LTCG");
    check("sell FY", sell.financialYear, "2025-26");
  }
  check("avg after = 1,562.50", view.averageBuyPrice?.toDecimalString(), "1562.50");
  check("avg before latest sell = 1,569.50", view.averageBeforeLatestSell?.toDecimalString(), "1569.50");
  check("2 open lots", view.openLots, 2);
  check("20 sold", view.soldQuantity.toDecimalString(), "20");
}

section("unpriced: no unrealised invented; no sell → no before-average");
{
  const lot = Lot.open({ instrumentId, acquiredOn: on("2026-01-01"), originalQuantity: q("10"), cost: inr("1000"), buyCharges: inr("10"), openedByTransactionId: "b" });
  const view = new HoldingLedgerPresenter(equityPolicy).present({
    currency: Currency.INR, lots: [lot], trades: [trade("b", "BUY", "2026-01-01", "10", "100", "10")], matchesBySell: new Map(), disposals: [], dividends: [], marketValue: null, asOf: on("2026-12-30"),
  });
  const row = view.rows[0]!;
  check("unrealised null when unpriced", row.kind === "BUY" && row.unrealisedGain, null);
  check("short term (bought 2026-01-01)", row.kind === "BUY" && row.isLongTerm, false);
  check("avg includes charges = 101", view.averageBuyPrice?.toDecimalString(), "101.00");
  check("no before-sell average", view.averageBeforeLatestSell, null);
}

section("slab-taxed fund: never long term");
{
  const slab = new HoldingLongTermPolicy(null, true);
  check("never LT", slab.isLongTerm(on("2020-01-01"), on("2026-12-30")), false);
  check("no LT date", slab.longTermFrom(on("2020-01-01")), null);
}

section("D1: equity with STT — sell rows are net of every charge and sum to the statement's realised");
{
  /*
   * Buy 10 @ 100, charges 20 (STT 10 non-deductible). Two sells of 5 @ 150, charges 15 each (STT 7.50 each).
   * Each sell net  = 750 − 500 − 10 (buy charges share) − 15 = 225.00 → total 450.00
   * Each taxable   = 750 − 500 − 5 − 7.50 = 237.50 (STT excluded both sides)
   * Statement realised (phase 1 rule) = Σ realisedViews(d).net = 450.00
   */
  const buy = trade("b", "BUY", "2025-01-02", "10", "100", "20");
  let lots: Lot[] = [Lot.open({ instrumentId, acquiredOn: buy.tradedOn, originalQuantity: q("10"), cost: inr("1000"), buyCharges: inr("20"), nonDeductibleBuyCharges: inr("10"), openedByTransactionId: "b" })];
  const lotId = lots[0]!.id;
  const disposals: Disposal[] = [];
  const sells = [trade("s1", "SELL", "2026-02-02", "5", "150", "15"), trade("s2", "SELL", "2026-03-02", "5", "150", "15")];
  for (const sell of sells) {
    const result = new LotBook(new Fifo(), Currency.INR).apply(lots, { instrumentId, quantity: q("5"), disposedOn: sell.tradedOn, proceeds: inr("750"), sellCharges: inr("15"), deductibleSellCharges: inr("7.50") });
    lots = [...result.lots];
    disposals.push(...result.disposals);
  }
  const view = new HoldingLedgerPresenter(equityPolicy).present({
    currency: Currency.INR, lots, trades: [buy, ...sells], disposals, dividends: [], marketValue: null, asOf: on("2026-12-30"),
    matchesBySell: new Map(sells.map((sell) => [sell.id, [{ id: `m-${sell.id}`, sellTradeId: sell.id, lotId, quantity: q("5") }]])),
  });
  const sellRows = view.rows.filter((row) => row.kind === "SELL");
  const rowNet = Money.total(sellRows.map((row) => (row.kind === "SELL" ? row.realisedGain! : inr("0"))), Currency.INR);
  const statementRealised = Money.total(disposals.map((d) => realisedViews(d).net), Currency.INR);
  check("each sell net 225.00", sellRows.map((row) => row.kind === "SELL" && row.realisedGain?.toDecimalString()).join(), "225.00,225.00");
  check("each sell taxable 237.50", sellRows.map((row) => row.kind === "SELL" && row.taxableGain?.toDecimalString()).join(), "237.50,237.50");
  check("rows sum to 450.00 by hand", rowNet.toDecimalString(), "450.00");
  check("rows sum to the statement's realised to the paisa", rowNet.toMinorNumber(), statementRealised.toMinorNumber());
}

done();
