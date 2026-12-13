import { Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { InstrumentId } from "@/domain/instruments";
import { Lot, LotId, type Disposal } from "@/domain/lots";
import { heldAsOf, lotsAsOf } from "@/app/investing.usecases";
import { check, done, section } from "./harness";

const d = CalendarDate.parse;
const U: Record<string, string> = { a: "00000000-0000-4000-8000-00000000000a", b: "00000000-0000-4000-8000-00000000000b" };
const inst = InstrumentId.from("gold");
const lot = (id: string, on: string, qty: string, left: string) =>
  Lot.rehydrate({
    id: LotId.from(U[id]), instrumentId: inst, acquiredOn: d(on),
    originalQuantity: Quantity.fromString(qty), remainingQuantity: Quantity.fromString(left),
    cost: Money.fromRupees("1000"), buyCharges: Money.fromRupees("0"), openedByTransactionId: `t-${id}`,
  } as never);
const sale = (lotId: string, on: string, qty: string) =>
  ({ lotId: LotId.from(U[lotId]), instrumentId: inst, quantity: Quantity.fromString(qty), acquiredOn: d("2025-01-01"), disposedOn: d(on) }) as unknown as Disposal;

const lots = [lot("a", "2025-01-10", "10", "4"), lot("b", "2026-03-01", "5", "5")];
const sales = [sale("a", "2025-09-01", "6")];

section("before anything was bought, nothing is held (the ₹1 L-before-2025 bug)");
check("2024-12-31 has no lots", lotsAsOf(lots, sales, d("2024-12-31")).length, 0);

section("a lot bought later is excluded; units sold later are put back");
const mid2025 = lotsAsOf(lots, sales, d("2025-06-30"));
check("only lot a", mid2025.map((l) => l.id.value).join(), U.a);
check("lot a holds all 10 before the Sept sale", mid2025[0].remaining.toDecimalString(), Quantity.fromString("10").toDecimalString());

section("after the sale and the second buy, today's lots are unchanged");
const now = lotsAsOf(lots, [], d("2026-12-13"));
check("both lots", now.length, 2);
check("lot a back to 4", now[0].remaining.toDecimalString(), Quantity.fromString("4").toDecimalString());
section("a holding closed today still counts on dates before its last sale");
const open1 = { isClosed: false, id: { value: "open" } }, closed = { isClosed: true, id: { value: "gold" } }, gone = { isClosed: true, id: { value: "old" } };
check("past: open + sold-later closed", heldAsOf([open1, closed, gone], sales).map((i) => i.id.value).join(), "open,gold");
check("today: open only", heldAsOf([open1, closed, gone], []).map((i) => i.id.value).join(), "open");
done();
