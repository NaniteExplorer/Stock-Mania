/** mockup-parity P-B — fund vs benchmark same-cash-flow series, plan reader, benchmark adapter. */
import { CalendarDate } from "@/core/time";
import { FundBenchmarkComparison } from "@/ui/investments/holding/fund-benchmark-comparison";
import { FundPlanReader } from "@/ui/investments/holding/fund-plan-reader";
import { PublicMarketBenchmarkHistory } from "@/ui/investments/holding/public-market-benchmark-history";
import { check, checkTrue, done, section } from "./harness";

section("same cash flows into the benchmark");
{
  const r = new FundBenchmarkComparison().build({
    navs: [{ on: "2026-01-01", closeMinor: 1000 }, { on: "2026-02-01", closeMinor: 1100 }, { on: "2026-03-01", closeMinor: 1200 }],
    flows: [
      { on: "2026-01-01", side: "BUY", units: 100, amountMinor: 100_000 },
      { on: "2026-02-01", side: "SELL", units: 50, amountMinor: 55_000 },
    ],
    benchmark: [{ on: "2025-12-31", close: 100 }, { on: "2026-02-01", close: 110 }, { on: "2026-03-01", close: 120 }],
    benchmarkLabel: "Nifty 50",
  });
  checkTrue("ok", r.ok);
  if (r.ok) {
    check("you = 50 units × 12.00", r.value.latest.youMinor, 60_000);
    check("invested halves on 50% redemption", r.value.latest.investedMinor, 50_000);
    check("benchmark: 1000 bench units, half sold, × 120", r.value.latest.benchmarkMinor, 60_000);
    check("no reason", r.value.benchmarkReason, null);
  }
}

section("benchmark missing → series without benchmark, with reason");
{
  const r = new FundBenchmarkComparison().build({
    navs: [{ on: "2026-01-01", closeMinor: 1000 }, { on: "2026-02-01", closeMinor: 1100 }],
    flows: [{ on: "2026-01-01", side: "BUY", units: 10, amountMinor: 10_000 }],
    benchmark: null, benchmarkLabel: "Nifty 50", benchmarkUnavailable: "Nifty 50 history could not be fetched",
  });
  checkTrue("ok", r.ok);
  if (r.ok) { check("bench null", r.value.latest.benchmarkMinor, null); check("reason", r.value.benchmarkReason, "Nifty 50 history could not be fetched"); }
  const none = new FundBenchmarkComparison().build({ navs: [], flows: [], benchmark: null, benchmarkLabel: "x" });
  checkTrue("no flows → Err", !none.ok);
}

section("plan reader");
{
  const reader = new FundPlanReader();
  check("direct growth", reader.read("Parag Parikh Flexi Cap Fund - Direct Plan - Growth"), { direct: true, growth: true });
  check("regular idcw", reader.read("HDFC Flexi Cap Regular IDCW"), { direct: false, growth: false });
  check("nothing", reader.read("Some Fund"), null);
}

section("benchmark adapter");
{
  const payload = { chart: { result: [{ timestamp: [1767225600, 1767312000], indicators: { quote: [{ open: [1, 2], high: [1, 2], low: [1, 2], close: [1, 2], volume: [0, 0] }] } }] } };
  let calls = 0;
  const adapter = new PublicMarketBenchmarkHistory({ search: async () => null, chart: async () => { calls++; return payload; } });
  const a = await adapter.closes(CalendarDate.parse("2025-01-01"), CalendarDate.parse("2027-01-01"));
  await adapter.closes(CalendarDate.parse("2025-01-01"), CalendarDate.parse("2027-01-01"));
  check("two closes", a.ok ? a.value.length : -1, 2);
  check("memoised", calls, 1);
  const failing = new PublicMarketBenchmarkHistory({ search: async () => null, chart: async () => { throw new Error("down"); } });
  const f = await failing.closes(CalendarDate.parse("2025-01-01"), CalendarDate.parse("2027-01-01"));
  checkTrue("failure is Err, not throw", !f.ok);
}

done();
