/**
 * Nifty mirror replay (buy, partial sell, missing close days) and Real XIRR
 * (active XIRR minus latest CPI year-on-year). Made-up figures only.
 */
import { Ok, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { BenchmarkMirrorReplayer, type BenchmarkClose } from "@/domain/benchmark-mirror";
import type { CpiPoint } from "@/domain/cpi-series";
import { CpiYearOnYearReader, RealXirrCalculator } from "@/domain/real-xirr";
import { CLOSING_VALUE_NOTE, ViewBenchmarkMirror } from "@/app/investment-benchmark-mirror.usecases";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const d = (iso: string) => CalendarDate.parse(iso);
const r = (v: string) => Money.fromRupees(v);
const closes: BenchmarkClose[] = [
  { on: d("2024-01-01"), close: "100" },
  { on: d("2024-01-02"), close: "110" },
  // 2024-01-03 has no close (holiday).
  { on: d("2024-01-04"), close: "120" },
  { on: d("2024-02-29"), close: "150" },
];
const asOf = d("2024-03-01");
const replayer = new BenchmarkMirrorReplayer();

section("buy then partial sell on a day with no close");
const result = replayer.replay({
  symbol: "^NSEI",
  flows: [
    { on: d("2024-01-03"), amount: r("550") }, // sale: uses the 2024-01-02 close of 110 → 5 units
    { on: d("2024-01-01"), amount: r("-1000") }, // buy at 100 → 10 units (input order does not matter)
  ],
  closes,
  yourValue: r("800"),
  asOf,
});
checkTrue("replay ok", result.ok);
if (result.ok) {
  const m = result.value;
  check("mirror value = 5 units × 150", m.mirrorValue.minor, r("750").minor);
  check("alpha = 800 − 750", m.alpha.minor, r("50").minor);
  checkDeep("sample dates: first flow, month ends, asOf", m.points.map((p) => p.on.toISO()), ["2024-01-01", "2024-01-31", "2024-02-29", "2024-03-01"]);
  check("Jan month-end uses last close on/before (120)", m.points[1]!.mirrorValue.minor, r("600").minor);
  check("first point: 10 units × 100", m.points[0]!.mirrorValue.minor, r("1000").minor);
  check("net invested after the sale", m.points[3]!.netInvested.minor, r("450").minor);
  check("no shortfall", m.shortfalls, 0);
  checkTrue("both XIRRs defined", m.yourXirr.ok && m.mirrorXirr.ok);
  checkTrue("you beat the mirror per year", (m.alphaPerYear ?? 0) > 0);
}

section("sale larger than the mirror's holding is clamped and reported");
const over = replayer.replay({ symbol: "^NSEI", flows: [{ on: d("2024-01-01"), amount: r("-100") }, { on: d("2024-01-04"), amount: r("500") }], closes, yourValue: r("0"), asOf });
checkTrue("clamped ok", over.ok && over.value.mirrorValue.isZero && over.value.shortfalls === 1);

section("fractional units stay exact to the paisa");
const odd = replayer.replay({ symbol: "^NSEI", flows: [{ on: d("2024-01-02"), amount: r("-1000") }], closes, yourValue: r("1300"), asOf });
// 1000 / 110 × 150 = 1363.636… → ₹1,363.64
check("rounded half-up", odd.ok ? odd.value.mirrorValue.toDecimalString() : "err", "1363.64");

section("history must cover the first cash flow");
const early = replayer.replay({ symbol: "^NSEI", flows: [{ on: d("2023-12-01"), amount: r("-100") }], closes, yourValue: r("100"), asOf });
check("error code", early.ok ? "ok" : early.error.code, "MIRROR_HISTORY_TOO_SHORT");
const none = replayer.replay({ symbol: "^NSEI", flows: [], closes, yourValue: r("0"), asOf });
check("no flows", none.ok ? "ok" : none.error.code, "MIRROR_NO_FLOWS");

section("use case drops the synthetic closing value and reports missing prices");
const user = UserId.from("u1");
const cashflows = {
  execute: async () => Ok({
    flows: [{ on: d("2024-01-01"), amount: r("-1000") }, { on: asOf, amount: r("800"), note: CLOSING_VALUE_NOTE }],
    currentValue: r("800"),
    unconvertedFlows: [],
  }),
};
async function run() {
  const viewed = await new ViewBenchmarkMirror(cashflows, { closes: async () => closes }).execute({ userId: user, asOf, yourValue: r("800") });
  check("closing value not replayed as a sale", viewed.ok ? viewed.value.mirrorValue.toDecimalString() : "err", "1500.00");
  check("one flow replayed", viewed.ok ? viewed.value.flowCount : -1, 1);
  const offline = await new ViewBenchmarkMirror(cashflows, { closes: async () => { throw new Error("offline"); } }).execute({ userId: user, asOf, yourValue: r("800") });
  check("offline source → reason", offline.ok ? "ok" : offline.error.code, "MIRROR_NO_CLOSES");

  section("Real XIRR = active XIRR − latest CPI year-on-year");
  const cpi = (month: string, base: "2012" | "2024", index: bigint): CpiPoint => ({ month, base, indexScaled: index, source: "test" });
  const series = [cpi("2024-11", "2024", 1_000_000n), cpi("2025-06", "2024", 1_020_000n), cpi("2025-11", "2024", 1_053_000n)];
  const real = new RealXirrCalculator().compute({ ok: true, value: 0.161 }, series);
  checkTrue("reading ok", real.ok);
  if (real.ok) {
    check("inflation 5.3%", real.inflation.toFixed(4), "0.0530");
    check("real 10.8%", real.real.toFixed(4), "0.1080");
    check("CPI month", real.cpiMonth, "2025-11");
  }
  const mixed = new CpiYearOnYearReader().latest([cpi("2025-01", "2012", 1_900_000n), cpi("2026-01", "2024", 1_000_000n)]);
  checkTrue("bases never divided", "reason" in mixed && mixed.reason.includes("base"));
  const gap = new RealXirrCalculator().compute({ ok: true, value: 0.1 }, [cpi("2025-11", "2024", 1_000_000n)]);
  checkTrue("missing year-ago month → reason", !gap.ok && gap.reason.includes("2024-11"));
  const noXirr = new RealXirrCalculator().compute({ ok: false, reason: "Flows do not change sign." }, series);
  check("undefined XIRR passes its reason", noXirr.ok ? "ok" : noXirr.reason, "Flows do not change sign.");
  done();
}
void run();
