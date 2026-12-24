/**
 * Book ↔ Total reconciliation and the like-for-like rule (worth-basis-consistency.md step 3).
 * Worked example from the QA verification report: cash 100 SHORT, pension 50 LONG,
 * gold 80 market / 100 cost MID, debt 10 near → Net 170, Total 220, Book 240, gap −20.
 */
import { Currency, Money } from "@/core/money";
import { reconcile, worth, type WorthItem } from "@/domain/horizon";
import { check, checkTrue, done, section } from "./harness";

const INR = Currency.INR;
const rs = (n: number) => Money.fromMinor(BigInt(n) * 100n, INR);
const minor = (m: Money) => m.minor;

section("worked example: Net 170, Total 220, Book 240, valuation −20");
{
  const items: WorthItem[] = [
    { side: "ASSET", horizon: "SHORT", value: rs(100) },
    { side: "ASSET", horizon: "LONG", value: rs(50) },
    { side: "ASSET", horizon: "MID", value: rs(80) },
    { side: "LIABILITY", horizon: "SHORT", value: rs(10) },
  ];
  const b = worth(items, INR);
  const r = reconcile(b, { book: rs(240), holdingsAtBook: rs(100), holdingsAtMarket: rs(80) });
  check("Net", minor(b.net), 17000n);
  check("Total", minor(r.total), 22000n);
  check("Book", minor(r.book), 24000n);
  check("valuation gap", minor(r.valuation), -2000n);
  check("residual", minor(r.residual), 0n);
  check("Total − Book equals the valuation gap", minor(r.total.minus(r.book)), minor(r.valuation));
  // Like-for-like: Net vs Book would show a −70 "gap" that is not a valuation difference at all.
  checkTrue("Net − Book is not the valuation gap (never compare Net with book)", minor(b.net.minus(r.book)) !== minor(r.valuation));
}

section("unclassified asset: in book, out of Total, named — parts still sum exactly");
{
  const items: WorthItem[] = [
    { side: "ASSET", horizon: "SHORT", value: rs(100) },
    { side: "ASSET", horizon: null, value: rs(30) },
    { side: "ASSET", horizon: "MID", value: rs(120) },
  ];
  const b = worth(items, INR);
  const r = reconcile(b, { book: rs(230), holdingsAtBook: rs(100), holdingsAtMarket: rs(120), atCost: rs(0), atCostCount: 0 });
  check("Total", minor(r.total), 22000n);
  check("unclassified", minor(r.unclassified), 3000n);
  check("count", r.unclassifiedCount, 1);
  check("valuation", minor(r.valuation), 2000n);
  check("residual zero", minor(r.residual), 0n);
  check("identity", minor(r.book.plus(r.valuation).minus(r.unclassified).plus(r.residual)), minor(r.total));
}

section("an unexplained difference is stated as residual, never folded into a named part");
{
  const b = worth([{ side: "ASSET", horizon: "SHORT", value: rs(100) }], INR);
  const r = reconcile(b, { book: rs(105), holdingsAtBook: rs(0), holdingsAtMarket: rs(0) });
  check("residual −5", minor(r.residual), -500n);
  check("identity", minor(r.book.plus(r.valuation).minus(r.unclassified).plus(r.residual)), minor(r.total));
}

done();
