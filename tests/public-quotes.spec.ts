import {
  SPARK_MAX, changePercent, getPublicQuotes, toSpark, goldInrPer10g, perGramTimes, round2, silverInrPerKg,
} from "@/app/public-quotes.usecases";
import type { PublicQuoteSourcePort } from "@/app/public-quotes.usecases";
import { check, checkTrue, done, section } from "./harness";

const AS_OF = new Date("2026-12-12T09:30:00Z");

function fakeSource(opts: { fail?: Set<string>; ibja?: "ok" | "fail" | "hang"; prices?: Record<string, string>; spark?: Record<string, string[]> } = {}): PublicQuoteSourcePort & { calls: string[] } {
  const calls: string[] = [];
  const prices: Record<string, string> = { "INR=X": "84", "GC=F": "2650", "SI=F": "31", ...opts.prices };
  return {
    calls,
    async yahoo(symbol) {
      calls.push(symbol);
      if (opts.fail?.has(symbol) || opts.fail?.has("*")) throw new Error("synthetic upstream failure");
      const base = { last: prices[symbol] ?? "100", previousClose: "98", asOf: AS_OF };
      return opts.spark?.[symbol] ? { ...base, spark: opts.spark[symbol] } : base;
    },
    async ibjaPerGram() {
      if (opts.ibja === "fail") throw new Error("ibja down");
      if (opts.ibja === "hang") return new Promise(() => {});
      return { gold: "7812.5", silver: "95.4", asOf: new Date("2026-12-12T00:00:00Z") };
    },
  };
}

section("conversions (fixed-point, 2dp)");
// 2650 × 84 ÷ 31.1035 × 10 = 71567.51; 31 × 84 × 32.1507 = 83720.42
check("gold ₹/10g", goldInrPer10g("2650", "84"), Number(((2650 * 84) / 31.1035 * 10).toFixed(2)));
check("gold ₹/10g exact", goldInrPer10g("2650", "84"), 71567.51);
check("silver ₹/kg", silverInrPerKg("31", "84"), 83720.42);
check("silver ₹/kg non-integer inputs", silverInrPerKg("30.555", "84.1234"), Number((30.555 * 84.1234 * 32.1507).toFixed(2)));
check("IBJA gold per gram × 10", perGramTimes("7812.5", 10n), 78125);
check("IBJA silver per gram × 1000", perGramTimes("95.4", 1000n), 95400);
check("round2 half-up", round2("1.005"), 1.01);
check("changePct", changePercent("102", "100"), 2);
check("changePct negative", changePercent("97.5", "100"), -2.5);
check("changePct no previous", changePercent("97.5", null), null);

section("IBJA preferred for gold and silver ₹");
{
  const r = await getPublicQuotes({ source: fakeSource(), now: () => AS_OF.getTime() });
  const gold = r.commodities.find((c) => c.code === "GOLD")!;
  const silver = r.commodities.find((c) => c.code === "SILVER")!;
  check("gold basis", gold.inrBasis, "IBJA");
  check("gold inr", gold.inr, 78125);
  check("gold unit", gold.inrUnit, "10g");
  check("silver basis", silver.inrBasis, "IBJA");
  check("silver inr", silver.inr, 95400);
  check("silver unit", silver.inrUnit, "kg");
  check("gold usd price", gold.price, 2650);
  check("gold oz unit", gold.unit, "oz");
  const wti = r.commodities.find((c) => c.code === "WTI")!;
  check("WTI inr null", wti.inr, null);
  check("WTI inrUnit null", wti.inrUnit, null);
  check("WTI inrBasis null", wti.inrBasis, null);
  check("WTI unit", wti.unit, "bbl");
  check("fx", r.fx.usdInr, 84);
  check("fx not stale", r.fx.stale, false);
  check("indices count", r.indices.length, 5);
  check("IN stocks", r.stocks.IN.length, 6);
  check("US stocks", r.stocks.US.length, 6);
  check("sectors", r.sectors.length, 12);
  check("last sector", r.sectors[11].code, "FIN SVC");
  check("commodities", r.commodities.length, 6);
  check("sector code short", r.sectors[0].code, "IT");
  check("changePct from previous close", r.indices[0].changePct, 2.04);
  check("asOf ISO", r.indices[0].asOf, AS_OF.toISOString());
  check("currency", r.stocks.US[0].currency, "USD");
}

section("fallback to converted when IBJA fails or hangs");
for (const mode of ["fail", "hang"] as const) {
  const r = await getPublicQuotes({ source: fakeSource({ ibja: mode }), deadlineMs: 50 });
  const gold = r.commodities.find((c) => c.code === "GOLD")!;
  const silver = r.commodities.find((c) => c.code === "SILVER")!;
  check(`${mode}: gold converted`, gold.inrBasis, "converted");
  check(`${mode}: gold inr`, gold.inr, 71567.51);
  check(`${mode}: silver converted`, silver.inrBasis, "converted");
  check(`${mode}: silver inr`, silver.inr, 83720.42);
}

section("stale/null on provider failure, never zero, others unaffected");
{
  const src = fakeSource({ fail: new Set(["^NSEI", "AAPL", "GC=F"]) });
  const r = await getPublicQuotes({ source: src });
  check("failed index price null", r.indices[0].price, null);
  check("failed index stale", r.indices[0].stale, true);
  check("failed index changePct null", r.indices[0].changePct, null);
  check("failed index asOf null", r.indices[0].asOf, null);
  check("neighbour index fine", r.indices[1].stale, false);
  check("failed US stock null", r.stocks.US[0].price, null);
  const gold = r.commodities.find((c) => c.code === "GOLD")!;
  check("gold USD null", gold.price, null);
  check("gold ₹ still from IBJA", gold.inr, 78125);
  check("^NSEBANK fetched once", src.calls.filter((s) => s === "^NSEBANK").length, 1);
}
{
  const r = await getPublicQuotes({ source: fakeSource({ fail: new Set(["*"]), ibja: "fail" }) });
  const all = [...r.indices, ...r.stocks.IN, ...r.stocks.US, ...r.sectors, ...r.commodities];
  checkTrue("all failed → every price null", all.every((q) => q.price === null && q.stale));
  checkTrue("no zero anywhere", !JSON.stringify(r).includes(":0,") && !JSON.stringify(r).includes(":0}"));
  check("fx null", r.fx.usdInr, null);
  check("fx stale", r.fx.stale, true);
  checkTrue("gold inr null", r.commodities[0].inr === null && r.commodities[0].inrBasis === null);
}

section("sparklines: optional, capped, never zero-filled");
{
  check("toSpark undefined", toSpark(undefined), undefined);
  check("toSpark single point → none", toSpark(["100"]), undefined);
  check("toSpark drops bad/zero points", toSpark(["100", "0", "x", "-1", "101.005"]), [100, 101.01]);
  const many = Array.from({ length: 100 }, (_, i) => String(100 + i));
  const s = toSpark(many)!;
  check("capped", s.length, SPARK_MAX);
  check("keeps first", s[0], 100);
  check("keeps last", s[s.length - 1], 199);
  const r = await getPublicQuotes({ source: fakeSource({ spark: { "^NSEI": ["100", "101", "102"] } }) });
  check("index spark present", r.indices[0].spark, [100, 101, 102]);
  checkTrue("no spark key when feed has none", !("spark" in r.indices[1]));
  const failed = await getPublicQuotes({ source: fakeSource({ fail: new Set(["^NSEI"]), spark: { "^NSEI": ["1", "2"] } }) });
  checkTrue("failed quote has no spark", !("spark" in failed.indices[0]));
}

done();
