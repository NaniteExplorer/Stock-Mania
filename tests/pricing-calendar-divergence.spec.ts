/**
 * F37 (cross-batch divergence) and F38 (trading-day staleness). Fakes only — no
 * real price API is called.
 */
import { Count, Minutes, Years } from "@/core/units";
import { Ok } from "@/core/kernel";
import { Currency } from "@/core/money";
import { Percentage } from "@/core/numeric";
import {
  InstrumentRef,
  PriceBook,
  Quote,
  QuoteProviderPort,
  findQuoteDivergences,
  isTradingDay,
  tradingSessionsBetween,
} from "@/domain/pricing";
import { MARKET_HOLIDAYS } from "@/domain/market-holidays.data";
import { InMemoryQuoteRepository, on, price, range } from "./doubles";
import { check, checkTrue, done, section } from "./harness";

const INR = Currency.reporting;
const USD = Currency.of("USD");

const infy: InstrumentRef = {
  instrumentId: "INFY", symbol: "INFY", assetClass: "EQUITY", currency: INR,
  identifierType: "TICKER", exchange: "NSE",
};
const aapl: InstrumentRef = {
  instrumentId: "AAPL", symbol: "AAPL", assetClass: "EQUITY", currency: USD,
  identifierType: "TICKER", exchange: "NASDAQ",
};

const quote = (asOf: string, value: string, providerId: string, ingestedAt?: string): Quote => ({
  instrumentId: "INFY", asOf: on(asOf), quoteType: "CLOSE", price: price(value), providerId,
  sourceType: "PROVIDER", ingestedAt: new Date(ingestedAt ?? `${asOf}T12:00:00Z`), supersededBy: null,
});

const fakeProvider = (id: string, quotes: readonly Quote[]): QuoteProviderPort => ({
  id,
  displayName: id,
  capabilities: () => ({
    assetClasses: ["EQUITY"], supportsIntraday: false, supportsHistorical: true,
    supportsCorporateActions: false, supportsInstrumentSearch: false, identifierTypes: ["TICKER"],
    maxHistoryYears: Years(5), quoteDelayMinutes: Minutes(0), quoteTypes: ["CLOSE"],
  }),
  health: () => ({ state: "HEALTHY", consecutiveFailures: Count(0), lastError: null, circuitOpenUntil: null }),
  rateLimit: () => ({ requests: Count(10), perMillis: 1000 as never, burst: Count(1) }),
  fetchQuotes: async () => Ok(quotes),
});

section("F38: trading calendar data");
{
  checkTrue("IN list is versioned", MARKET_HOLIDAYS.IN.version.length > 0);
  checkTrue("IN list carries source URLs", MARKET_HOLIDAYS.IN.sources.every((s) => s.startsWith("https://")));
  check("Saturday is not a session", isTradingDay(on("2026-08-22"), "IN"), false);
  check("Diwali 2026-11-10 is not an NSE session", isTradingDay(on("2026-11-10"), "IN"), false);
  check("...but is a NYSE session", isTradingDay(on("2026-11-10"), "US"), true);
  check("Thanksgiving is not a NYSE session", isTradingDay(on("2026-11-26"), "US"), false);
  check("Fri → Mon is one session", tradingSessionsBetween(on("2026-08-21"), on("2026-08-24"), "IN"), 1);
}

section("F38: staleness in trading sessions, not calendar days");
{
  const repo = new InMemoryQuoteRepository();
  await repo.append([quote("2026-08-21", "1500", "p1"), quote("2026-11-06", "1600", "p1")]);
  const book = new PriceBook([], repo);

  const monday = await book.priceOn(infy, on("2026-08-24"));
  check("Friday close read on Monday: not stale", monday.isStale, false);
  check("...one session missed", monday.tradingSessionsMissed, 1);
  check("...calendar age still reported", monday.ageDays, 3);

  const wednesday = await book.priceOn(infy, on("2026-08-26"));
  check("3-trading-day gap: stale", wednesday.isStale, true);
  check("...three sessions missed", wednesday.tradingSessionsMissed, 3);
  checkTrue("...reason names sessions", (wednesday.reason ?? "").includes("missed trading sessions"));

  // Fri 11-06 → Wed 11-11 over Diwali (Tue 11-10): sessions Mon 9, Wed 11 = 2.
  const diwali = await book.priceOn(infy, on("2026-11-11"));
  check("holiday is not counted: not stale", diwali.isStale, false);
  check("...two sessions missed", diwali.tradingSessionsMissed, 2);

  const usRepo = new InMemoryQuoteRepository();
  await usRepo.append([{ ...quote("2026-11-25", "200", "p1"), instrumentId: "AAPL", price: price("200", USD) }]);
  const usBook = new PriceBook([], usRepo);
  // Wed 11-25 → Mon 11-30: Thu holiday, Fri 27, Mon 30 = 2.
  check("NYSE Thanksgiving skipped", (await usBook.priceOn(aapl, on("2026-11-30"))).tradingSessionsMissed, 2);
}

section("F37: divergence against previously stored quotes");
{
  const repo = new InMemoryQuoteRepository();
  // Monday: provider A stored ₹100.
  await repo.append([quote("2026-08-24", "100", "A", "2026-08-24T12:00:00Z")]);
  const before = repo.rows.map((row) => ({ ...row }));

  // Tuesday: provider B alone ingests ₹100.80 for the same date (0.8% apart).
  const book = new PriceBook(
    [fakeProvider("A", []), fakeProvider("B", [quote("2026-08-24", "100.80", "B", "2026-08-25T12:00:00Z")])],
    repo,
  );
  const report = await book.refresh({ instruments: [infy], range: range("2026-08-24", "2026-08-24"), quoteType: "CLOSE" });

  check("cross-batch divergence > 0.5% flagged", report.divergences.length, 1);
  check("...and persisted via recordDivergence", repo.divergences.length, 1);
  check("...between A and B", [repo.divergences[0]?.providerA, repo.divergences[0]?.providerB].sort().join(","), "A,B");

  check("prices never overwritten: row count grew", repo.rows.length, before.length + 1);
  check("...the stored A row is untouched", repo.rows[0].price.toDecimalString(), before[0].price.toDecimalString());
  check("...and not superseded", repo.rows[0].supersededBy ?? null, null);

  const resolution = await book.priceOn(infy, on("2026-08-24"));
  check("read: diverged surfaced on PriceResolution", resolution.diverged, true);
  check("read: higher-priority provider still wins", resolution.providerId, "A");
  check("read: divergencesOn for the UI", (await book.divergencesOn(infy, on("2026-08-24"))).length, 1);

  // Re-running a refresh that brings nothing new does not re-record the old pair.
  const quiet = new PriceBook([fakeProvider("A", [])], repo);
  await quiet.refresh({ instruments: [infy], range: range("2026-08-24", "2026-08-24"), quoteType: "CLOSE" });
  check("an old disagreement is not re-recorded", repo.divergences.length, 1);
}

section("F37: within tolerance is not flagged");
{
  const found = findQuoteDivergences(
    [quote("2026-08-24", "100", "A"), quote("2026-08-24", "100.40", "B")],
    Percentage.of("0.5"),
  );
  check("0.4% apart is not a divergence", found.length, 0);
}

done();
