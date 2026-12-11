/**
 * Public market explorer use cases (plan: _architecture/requirements/public-stock-explorer.md).
 * Stubbed source, no network.
 */
import {
  getSymbolDetail, getSymbolHistory, isRange, isValidSymbol, mapSearch, normaliseQuery, normaliseSymbol,
  RANGES, RANGE_INTERVAL, searchSymbols, mapHistory, trimYears, getSymbolStats, mapFundamentals,
  getSymbolFundamentals, usdToInr,
} from "@/app/public-market.usecases";
import type { PublicMarketSourcePort } from "@/app/public-market.usecases";
import { check, checkDeep, checkTrue, done, section, throwsAsync } from "./harness";

section("symbol validation accepts real symbols");
for (const ok of ["RELIANCE.NS", "TCS.BO", "AAPL", "^NSEI", "^BSESN", "GC=F", "INR=X", "BRK-B", "M&M.NS", "NIFTYBEES.NS"]) {
  checkTrue(`valid ${ok}`, isValidSymbol(ok));
}
check("lower-case normalised", normaliseSymbol("  reliance.ns "), "RELIANCE.NS");
check("percent-encoded caret", normaliseSymbol("%5ENSEI"), "^NSEI");

section("symbol validation rejects junk");
for (const bad of ["", " ", "../etc/passwd", "A..B", "RELIANCE NS", "<script>", "AAPL;DROP", "A/B", "A?B=1", "A#", ".NS", "^", "^^NSEI", "ABCDEFGHIJKLMNOPQRSTU", "%E0%A4%A", "%2F", "a\u0000b"]) {
  check(`rejects ${JSON.stringify(bad)}`, normaliseSymbol(bad), null);
}
check("non-string", normaliseSymbol(42 as unknown), null);
checkTrue("lowercase not valid raw", !isValidSymbol("aapl"));

section("query validation");
check("trimmed", normaliseQuery("  reliance  ind "), "reliance ind");
check("empty", normaliseQuery("   "), null);
check("too long", normaliseQuery("a".repeat(41)), null);
check("angle brackets", normaliseQuery("<b>"), null);
check("unicode letters ok", normaliseQuery("टाटा"), "टाटा");

section("ranges");
checkDeep("ranges", [...RANGES], ["1d", "5d", "1mo", "3mo", "6mo", "ytd", "1y", "3y", "5y", "max"]);
checkTrue("all have intervals", RANGES.every((r) => typeof RANGE_INTERVAL[r] === "string"));
checkTrue("rejects 10y", !isRange("10y"));
check("3y weekly", RANGE_INTERVAL["3y"], "1wk");
check("max monthly", RANGE_INTERVAL.max, "1mo");
check("5y weekly", RANGE_INTERVAL["5y"], "1wk");
check("1d 5-minute", RANGE_INTERVAL["1d"], "5m");

section("search mapping");
const searchPayload = {
  quotes: [
    { symbol: "RELIANCE.NS", shortname: "RELIANCE INDS", longname: "Reliance Industries Limited", exchange: "NSI", exchDisp: "NSE", quoteType: "EQUITY" },
    { symbol: "RELIANCE.BO", shortname: "RELIANCE", exchange: "BSE", exchDisp: "Bombay", quoteType: "EQUITY" },
    { symbol: "AAPL", shortname: "Apple Inc.", exchange: "NMS", exchDisp: "NASDAQ", quoteType: "EQUITY" },
    { symbol: "^NSEI", shortname: "NIFTY 50", exchange: "NSI", exchDisp: "NSE", quoteType: "INDEX" },
    { symbol: "NIFTYBEES.NS", longname: "Nippon India ETF Nifty BeES", exchange: "NSI", quoteType: "ETF" },
    { symbol: "BTC-USD", shortname: "Bitcoin", exchange: "CCC", quoteType: "CRYPTOCURRENCY" },
    { symbol: "bad symbol!", quoteType: "EQUITY" },
    { symbol: "AAPL", shortname: "dup", quoteType: "EQUITY" },
    { symbol: "VOD.L", shortname: "Vodafone", exchange: "LSE", quoteType: "EQUITY" },
    null,
    "junk",
  ],
};
const mapped = mapSearch(searchPayload);
checkDeep("symbols", mapped.map((r) => r.symbol), ["RELIANCE.NS", "RELIANCE.BO", "AAPL", "^NSEI", "NIFTYBEES.NS", "VOD.L"]);
checkDeep("first", mapped[0], { symbol: "RELIANCE.NS", name: "Reliance Industries Limited", exchange: "NSE", type: "EQUITY", currency: "INR" });
check("BSE INR", mapped[1].currency, "INR");
check("US USD", mapped[2].currency, "USD");
check("Indian index INR", mapped[3].currency, "INR");
check("ETF name falls back to longname", mapped[4].name, "Nippon India ETF Nifty BeES");
check("unknown currency stays null", mapped[5].currency, null);
checkDeep("garbage payload", mapSearch({ nope: 1 }), []);
checkDeep("null payload", mapSearch(null), []);

const failing: PublicMarketSourcePort = {
  async search() { throw new Error("down"); },
  async chart() { throw new Error("down"); },
};
const unknown: PublicMarketSourcePort = {
  async search() { return {}; },
  async chart() { throw Object.assign(new Error("404"), { kind: "UNKNOWN_SYMBOL" }); },
};
const hanging: PublicMarketSourcePort = {
  search: () => new Promise(() => {}),
  chart: () => new Promise(() => {}),
};

checkDeep("search failure → [] + failed", await searchSymbols({ source: failing }, "reliance"), { results: [], failed: true });
checkDeep("search timeout → [] + failed", await searchSymbols({ source: hanging, deadlineMs: 20 }, "reliance"), { results: [], failed: true });
const okSearch = await searchSymbols({ source: { search: async () => searchPayload, chart: async () => ({}) } }, "reliance");
checkTrue("search success not failed", okSearch.failed === false && okSearch.results.length === 6);
await throwsAsync("invalid query throws before upstream", () => searchSymbols({ source: failing }, "<x>"), "invalid query");

section("detail mapping");
const calls: string[] = [];
const chartPayload = {
  chart: {
    result: [{
      meta: {
        currency: "INR", symbol: "RELIANCE.NS", longName: "Reliance Industries Limited", fullExchangeName: "NSE",
        regularMarketPrice: 2950.456, previousClose: 2900.1, chartPreviousClose: 2890, regularMarketDayHigh: 2960.5,
        regularMarketDayLow: 2895.25, fiftyTwoWeekHigh: 3217.9, fiftyTwoWeekLow: 2220.3, regularMarketVolume: 1234567,
        regularMarketTime: 1765440000,
      },
      timestamp: [1765430000, 1765430300, 1765430600, 1765430600],
      indicators: { quote: [{ volume: [100, 200, null, 400], close: [2905.1, null, 2950.456, 2951], low: [2900, 2899, 2905, 2908], high: [2906, 2902, 2955, 2952], open: [2901, 2901.555, 2910, 2915] }] },
    }],
    error: null,
  },
};
const good: PublicMarketSourcePort = {
  async search() { return searchPayload; },
  async chart(symbol, range, interval) { calls.push(`${symbol}|${range}|${interval}`); return chartPayload; },
};
const detail = await getSymbolDetail({ source: good }, "RELIANCE.NS");
checkTrue("detail present", detail !== null);
check("price 2dp", detail?.price, 2950.46);
check("prevClose prefers previousClose", detail?.prevClose, 2900.1);
check("change", detail?.change, 50.36);
check("changePct", detail?.changePct, 1.74);
check("open = first bar", detail?.open, 2901);
check("dayHigh", detail?.dayHigh, 2960.5);
check("week52Low", detail?.week52Low, 2220.3);
check("volume", detail?.volume, 1234567);
check("marketCap null", detail?.marketCap, null);
check("currency", detail?.currency, "INR");
check("exchange", detail?.exchange, "NSE");
check("asOf", detail?.asOf, new Date(1765440000 * 1000).toISOString());
check("not stale", detail?.stale, false);
check("detail uses 1d/5m", calls[0], "RELIANCE.NS|1d|5m");

section("detail nulls on failure, null on unknown");
const failed = await getSymbolDetail({ source: failing }, "AAPL");
checkTrue("failed → stale object", failed !== null && failed.stale === true);
checkTrue("every number null, never 0", failed !== null && [failed.price, failed.change, failed.changePct, failed.prevClose, failed.open, failed.dayHigh, failed.dayLow, failed.week52High, failed.week52Low, failed.volume, failed.marketCap].every((v) => v === null));
check("timeout → stale", (await getSymbolDetail({ source: hanging, deadlineMs: 20 }, "AAPL"))?.stale, true);
check("UNKNOWN_SYMBOL → null", await getSymbolDetail({ source: unknown }, "ZZZZ.NS"), null);
const errorPayload: PublicMarketSourcePort = { ...good, async chart() { return { chart: { result: null, error: { code: "Not Found" } } }; } };
check("chart.error → null", await getSymbolDetail({ source: errorPayload }, "ZZZZ.NS"), null);
const sparse: PublicMarketSourcePort = { ...good, async chart() { return { chart: { result: [{ meta: { regularMarketPrice: 0, previousClose: -1 } }] } }; } };
const sp = await getSymbolDetail({ source: sparse }, "AAPL");
checkTrue("zero price → null + stale", sp?.price === null && sp?.stale === true && sp?.prevClose === null && sp?.change === null);
await throwsAsync("invalid symbol throws before upstream", () => getSymbolDetail({ source: good }, "../x"), "invalid symbol");

section("history ranges");
for (const range of RANGES) {
  calls.length = 0;
  const h = await getSymbolHistory({ source: good }, "RELIANCE.NS", range);
  check(`${range} interval passed`, calls[0], `RELIANCE.NS|${range === "3y" ? "5y" : range}|${RANGE_INTERVAL[range]}`);
  check(`${range} echoes range`, h.range, range);
}
const hist = await getSymbolHistory({ source: good }, "RELIANCE.NS", "1mo");
checkDeep("OHLCV bars: null close dropped, dedupe ts (last wins), ascending ms, read by key", hist.points, [
  { t: 1765430000000, o: 2901, h: 2906, l: 2900, c: 2905.1, v: 100 },
  { t: 1765430600000, o: 2915, h: 2952, l: 2908, c: 2951, v: 400 },
]);
checkDeep("bar with null open dropped; null volume kept as null", mapHistory({ chart: { result: [{
  timestamp: [1, 2, 3],
  indicators: { quote: [{ open: [null, 10, 10], high: [11, 11, 9], low: [9, 9, 8], close: [10, 10.5, 8.5], volume: [5, null, 7] }] },
}] } }), [
  { t: 2000, o: 10, h: 11, l: 9, c: 10.5, v: null },
  { t: 3000, o: 10, h: 10, l: 8, c: 8.5, v: 7 },
]);
const day = 86_400_000;
const yearsBars = [0, 1, 2, 3, 4].map((i) => ({ t: Date.UTC(2021 + i, 5, 1), o: 1, h: 1, l: 1, c: 1, v: null }));
checkDeep("trimYears(3) keeps last three years inclusive", trimYears(yearsBars, 3).map((b) => new Date(b.t).getUTCFullYear()), [2022, 2023, 2024, 2025]);
check("day const sane", day, 86400000);

section("stats use case");
const statsCalls: string[] = [];
const statsSrc: PublicMarketSourcePort = { ...good, async chart(sym, r, i) { statsCalls.push(`${r}|${i}`); return chartPayload; } };
const stats = await getSymbolStats({ source: statsSrc }, "RELIANCE.NS");
check("stats reads 5y daily", statsCalls[0], "5y|1d");
check("stats not stale", stats.stale, false);
check("avg volume of bars", stats.avgVolume, 250);
const statsFail = await getSymbolStats({ source: failing }, "AAPL");
checkTrue("stats failure → stale, nulls", statsFail.stale && statsFail.avgVolume === null && statsFail.volatility === null && statsFail.maxDrawdown === null && statsFail.returns["1Y"] === null);

section("fundamentals");
const qs = { quoteSummary: { result: [{
  summaryDetail: { trailingPE: { raw: 21.1712, fmt: "21.17" }, dividendYield: { raw: 0.0047 }, marketCap: { raw: 1 } },
  defaultKeyStatistics: { trailingEps: { raw: 60.684 } },
  assetProfile: { sector: "Energy", industry: "Oil & Gas Refining & Marketing", longBusinessSummary: "Reliance Industries Limited engages in hydrocarbon exploration." },
  price: { marketCap: { raw: 17385166733312 }, currency: "INR" },
}], error: null } };
checkDeep("mapFundamentals normalises units", mapFundamentals(qs), {
  currency: "INR", marketCap: 17385166733312, pe: 21.17, eps: 60.68, dividendYieldPct: 0.47,
  sector: "Energy", industry: "Oil & Gas Refining & Marketing", summary: "Reliance Industries Limited engages in hydrocarbon exploration.",
});
check("plain numbers accepted", mapFundamentals({ quoteSummary: { result: [{ summaryDetail: { trailingPE: 30 } }] } })?.pe, 30);
check("empty result → null", mapFundamentals({ quoteSummary: { result: [], error: null } }), null);
check("nothing usable → null", mapFundamentals({ quoteSummary: { result: [{ price: { currency: "USD" } }] } }), null);
check("garbage → null", mapFundamentals("x"), null);
const longText = "A".repeat(400) + ". " + "B".repeat(400);
check("long summary cut at sentence", mapFundamentals({ quoteSummary: { result: [{ assetProfile: { longBusinessSummary: longText } }] } })?.summary, "A".repeat(400) + ".");
checkDeep("fundamentals success", await getSymbolFundamentals({ source: { ...good, quoteSummary: async () => qs } }, "RELIANCE.NS"), { fundamentals: mapFundamentals(qs), available: true });
checkDeep("fundamentals failure → unavailable", await getSymbolFundamentals({ source: { ...good, quoteSummary: async () => { throw new Error("401"); } } }, "AAPL"), { fundamentals: null, available: false });
checkDeep("fundamentals timeout → unavailable", await getSymbolFundamentals({ source: { ...good, quoteSummary: () => new Promise(() => {}) }, deadlineMs: 20 }, "AAPL"), { fundamentals: null, available: false });
checkDeep("no quoteSummary port → unavailable", await getSymbolFundamentals({ source: good }, "AAPL"), { fundamentals: null, available: false });

section("usdToInr");
check("1.5 × 92.318 = 138.48 (half-up paise)", usdToInr(1.5, 92.318), 138.48);
check("market cap exact", usdToInr(4_940_000_000_000, 92.318), 456050920000000);
check("0.005 × 1 rounds half-up", usdToInr(0.005, 1), 0.01);
check("negative change", usdToInr(-2.5, 92.32), -230.8);
check("null value", usdToInr(null, 92), null);
check("null rate", usdToInr(10, null), null);
check("zero rate", usdToInr(10, 0), null);
const hf = await getSymbolHistory({ source: failing }, "AAPL", "1y");
checkTrue("failure → empty + stale", hf.points.length === 0 && hf.stale);
await throwsAsync("bad range throws", () => getSymbolHistory({ source: good }, "AAPL", "10y" as never), "invalid range");

done();
