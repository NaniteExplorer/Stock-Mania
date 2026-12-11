/**
 * Indicator + statistics maths for the public analysis chart, against
 * hand-computed fixtures (plan: public-stock-explorer.md, "Analysis chart").
 */
import { bollinger, ema, macd, rsi, sma, vwap, type Line } from "@/domain/market-indicators";
import { annualisedVolatility, averageVolume, maxDrawdown, periodReturns, rangePosition, returnSince } from "@/domain/market-stats";
import { chartSummary, convertBars } from "../components/landing/chart/chart-model";
import { check, checkDeep, checkTrue, done, section, throws } from "./harness";

const r = (line: Line, dp = 4) => line.map((v) => (v === null ? null : Number(v.toFixed(dp))));

section("SMA");
checkDeep("sma 3 of 1..5", sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
checkDeep("sma longer than data", sma([1, 2], 3), [null, null]);
throws("period 0 rejected", () => sma([1], 0), "period");

section("EMA (SMA-seeded)");
checkDeep("ema 3 of 1..5 (k=.5)", ema([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
// seed (2+4)/2=3; k=2/3: 6·⅔+3·⅓=5; 8·⅔+5·⅓=7; 12·⅔+7·⅓=10.3333
checkDeep("ema 2 hand-computed", r(ema([2, 4, 6, 8, 12], 2)), [null, 3, 5, 7, 10.3333]);

section("Bollinger (population sd)");
const bb = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2);
check("middle = mean 5", bb.middle[7], 5);
check("upper = 5 + 2·2", bb.upper[7], 9);
check("lower = 5 − 2·2", bb.lower[7], 1);
check("warm-up null", bb.upper[6], null);

section("RSI (Wilder)");
// changes +1,+1,−1 · seed gain 1 loss 0 → 100 · then gain .5 loss .5 → 50
checkDeep("rsi 2 hand-computed", rsi([1, 2, 3, 2], 2), [null, null, 100, 50]);
checkDeep("flat → 50", rsi([5, 5, 5, 5], 2), [null, null, 50, 50]);
checkDeep("all losses → 0", rsi([4, 3, 2, 1], 2), [null, null, 0, 0]);
checkTrue("rsi14 bounded", rsi(Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i) * 5), 14).every((v) => v === null || (v >= 0 && v <= 100)));

section("MACD");
// ema2: 1.5, 2.5, 3.5, 5.16667, 7.72222 · ema3: 2, 3, 4.5, 6.75
// macd: .5,.5,.66667,.97222 · signal(2): seed .5 @i3, .61111, .85185 · hist i5 .12037
const m = macd([1, 2, 3, 4, 6, 9], 2, 3, 2);
checkDeep("macd line", r(m.macd), [null, null, 0.5, 0.5, 0.6667, 0.9722]);
checkDeep("signal", r(m.signal), [null, null, null, 0.5, 0.6111, 0.8519]);
checkDeep("histogram", r(m.histogram), [null, null, null, 0, 0.0556, 0.1204]);
check("default 12,26,9 warm-up: first signal at index 33", macd(Array.from({ length: 40 }, (_, i) => i + 1)).signal.findIndex((v) => v !== null), 33);

section("VWAP (session reset in IST)");
const v = vwap([
  { t: Date.UTC(2026, 11, 10, 4, 0), h: 12, l: 8, c: 10, v: 100 },
  { t: Date.UTC(2026, 11, 10, 5, 0), h: 22, l: 18, c: 20, v: 300 },
  { t: Date.UTC(2026, 11, 11, 4, 0), h: 33, l: 27, c: 30, v: 10 },
  { t: Date.UTC(2026, 11, 11, 5, 0), h: 1, l: 1, c: 1, v: null },
]);
checkDeep("vwap", v, [10, 17.5, 30, 30]);
checkDeep("no volume → null", vwap([{ t: 0, h: 1, l: 1, c: 1, v: 0 }]), [null]);
// 18:00 UTC on 10 Dec is 23:30 IST (same session); 18:45 UTC is 00:15 IST on 11 Dec (new session)
checkDeep("IST day boundary", vwap([
  { t: Date.UTC(2026, 11, 10, 18, 0), h: 10, l: 10, c: 10, v: 1 },
  { t: Date.UTC(2026, 11, 10, 18, 45), h: 20, l: 20, c: 20, v: 1 },
]), [10, 20]);

section("Max drawdown");
const bars = [100, 120, 90, 130, 65].map((c, i) => ({ t: i, c, v: null }));
checkDeep("130 → 65 = −50%", maxDrawdown(bars), { pct: -50, peakT: 3, troughT: 4 });
checkDeep("rising series → 0", maxDrawdown([1, 2, 3].map((c, i) => ({ t: i, c, v: null }))), { pct: 0, peakT: 0, troughT: 0 });
check("too short → null", maxDrawdown([{ t: 0, c: 1, v: null }]), null);

section("Volatility");
// ln 1.1, ln .9 → sample sd .1418956 → ×√1 ×100
check("2 returns, 1 period/yr", annualisedVolatility([100, 110, 99], 1)?.toFixed(4), "14.1896");
check("×√252 scaling", annualisedVolatility([100, 110, 99], 252)?.toFixed(2), (14.18956095 * Math.sqrt(252)).toFixed(2));
check("one return → null", annualisedVolatility([1, 2]), null);

section("Returns / range / volume");
const series = [
  { t: Date.UTC(2025, 11, 1), c: 50, v: 10 },
  { t: Date.UTC(2025, 11, 31), c: 80, v: null },
  { t: Date.UTC(2026, 10, 12), c: 90, v: 30 },
  { t: Date.UTC(2026, 11, 5), c: 100, v: 20 },
  { t: Date.UTC(2026, 11, 12), c: 110, v: 0 },
];
check("returnSince 1W: 100 → 110 = 10%", returnSince(series, Date.UTC(2026, 11, 5)), 10);
check("before history → null", returnSince(series, Date.UTC(2020, 0, 1)), null);
check("history starting ≤7 days after anchor uses first bar", returnSince(series, Date.UTC(2025, 10, 28)), 120);
const pr = periodReturns(series);
check("1W", pr["1W"], 10);
check("1M (base 12 Nov = 90)", pr["1M"]?.toFixed(4), "22.2222");
check("YTD (base 31 Dec = 80)", pr.YTD, 37.5);
check("1Y (base 1 Dec 2025 = 50)", pr["1Y"], 120);
check("5Y unavailable", pr["5Y"], null);
check("range position mid", rangePosition(15, 10, 20), 0.5);
check("clamped", rangePosition(25, 10, 20), 1);
check("empty range → null", rangePosition(10, 10, 10), null);
check("missing → null", rangePosition(null, 1, 2), null);
check("avg volume ignores null/0", averageVolume(series), 20);
check("avg volume last n", averageVolume(series, 1), 20);
check("no volume → null", averageVolume([{ t: 0, c: 1, v: null }]), null);

section("chart model");
checkDeep("convert bars at 92.318", convertBars([{ t: 1, o: 1, h: 2, l: 0.5, c: 1.5, v: 9 }], 92.318), [
  { t: 1, o: 92.32, h: 184.64, l: 46.16, c: 138.48, v: 9 },
]);
checkDeep("no rate → []", convertBars([{ t: 1, o: 1, h: 1, l: 1, c: 1, v: null }], null), []);
const sum = chartSummary(
  [{ t: Date.UTC(2026, 0, 1), o: 100, h: 120, l: 90, c: 110, v: null }, { t: Date.UTC(2026, 0, 2), o: 110, h: 115, l: 80, c: 105, v: null }],
  "1Y", false, (x) => `₹${x}`,
);
checkTrue("summary names open/last/high/low/move", sum.includes("Opened ₹100") && sum.includes("last ₹105") && sum.includes("High ₹120") && sum.includes("low ₹80") && sum.includes("Up 5.00%"));
check("empty summary", chartSummary([], "1D", true, String), "No price history for 1D.");

done();
