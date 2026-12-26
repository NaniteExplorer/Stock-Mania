/**
 * Exchange trading holidays — versioned data, not logic (F38).
 *
 * Bump `version` whenever a list changes, and add the next year before it
 * starts. A year missing here falls back to weekdays-only for that year, which
 * errs toward calling a price stale a day early, never toward hiding staleness.
 *
 * Status `OWNER_TO_CONFIRM`: these lists were compiled without fetching the
 * exchange pages in this session. Check them against the sources below and flip
 * the status to `CONFIRMED` with the date you checked.
 */
export interface HolidayCalendarData {
  readonly version: string;
  readonly status: "OWNER_TO_CONFIRM" | "CONFIRMED";
  readonly sources: readonly string[];
  /** ISO dates on which the market is closed on a weekday. */
  readonly holidays: readonly string[];
}

export type TradingCalendarId = "IN" | "US";

export const MARKET_HOLIDAYS: Readonly<Record<TradingCalendarId, HolidayCalendarData>> = {
  /** NSE/BSE equity segment. AMFI NAVs follow the same business days. */
  IN: {
    version: "2026.1",
    status: "OWNER_TO_CONFIRM",
    sources: [
      "https://www.nseindia.com/resources/exchange-communication-holidays",
      "https://www.bseindia.com/static/markets/marketinfo/listholi.aspx",
    ],
    holidays: [
      "2026-01-26", "2026-03-03", "2026-03-26", "2026-03-31", "2026-04-03",
      "2026-04-14", "2026-05-01", "2026-05-28", "2026-06-26", "2026-09-14",
      "2026-10-02", "2026-10-20", "2026-11-10", "2026-11-24", "2026-12-25",
    ],
  },
  /** NYSE (NASDAQ observes the same full-day closures). */
  US: {
    version: "2026.1",
    status: "OWNER_TO_CONFIRM",
    sources: ["https://www.nyse.com/markets/hours-calendars"],
    holidays: [
      "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
      "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
    ],
  },
};
