/** Dashboard one-series change and the History Book → Total line (worth-basis-consistency.md steps 5–6). */
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { reconcile, worth } from "@/domain/horizon";
import { worthChange } from "../app/(root)/dashboard/_model/net-worth-summary-builder";
import { reconciliationNotes, reconciliationRows } from "../app/(root)/history/reconciliation-model";
import { check, checkTrue, done, section } from "./harness";

const INR = Currency.INR;
const rs = (n: number) => Money.fromMinor(BigInt(n) * 100n, INR);
const p = (iso: string, net: number) => ({ asOf: CalendarDate.parse(iso), net: rs(net) });

section("dashboard change = last − previous of the Net series");
{
  const c = worthChange([p("2026-10-31", 100), p("2026-11-30", 150), p("2026-12-24", 220)]);
  check("change", c.change?.minor, 7000n);
  check("since", c.since, "Nov 2026");
  check("one point: no change", worthChange([p("2026-12-24", 1)]).change, null);
}

section("history reconciliation rows: worked example");
{
  const b = worth([
    { side: "ASSET", horizon: "SHORT", value: rs(100) }, { side: "ASSET", horizon: "LONG", value: rs(50) },
    { side: "ASSET", horizon: "MID", value: rs(80) }, { side: "LIABILITY", horizon: "SHORT", value: rs(10) },
  ], INR);
  const rows = reconciliationRows(reconcile(b, { book: rs(240), holdingsAtBook: rs(100), holdingsAtMarket: rs(80) }));
  check("starts at book", rows[0]?.label, "Book net worth today");
  check("ends at Total", rows[rows.length - 1]?.label, "Total worth today");
  checkTrue("valuation row is signed negative", rows[1]?.value.startsWith("−") ?? false);
  check("no residual row when zero", rows.length, 3);
  const notes = reconciliationNotes(reconcile(b, { book: rs(240), holdingsAtBook: rs(100), holdingsAtMarket: rs(80), atBook: rs(500), atBookCount: 1 }));
  checkTrue("physical asset at book stated", notes[0]?.includes("valued at book") ?? false);
}
done();
