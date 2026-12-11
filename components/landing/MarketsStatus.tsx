"use client";

import s from "./landing.module.css";
import { asOfLabel } from "./quotes";
import { useQuotesContext } from "./useQuotes";

/** "Live · as of 14:05 IST", or a muted state when the feed is stale or down. */
export default function MarketsStatus({ suffix, announce = true }: { suffix?: string; announce?: boolean } = {}) {
  const { data, status, refreshFailed } = useQuotesContext();
  const stale = !data || refreshFailed || data.fx.stale;
  const text =
    status === "loading" && !data
      ? "Loading"
      : !data
        ? "Prices unavailable"
        : `${refreshFailed ? "Delayed" : "Live"} · ${suffix ?? asOfLabel(data.asOf)}`;
  return (
    <span
      className={`${s.live} ${stale ? s.liveStale : ""}`}
      {...(announce ? { role: "status", "aria-live": "polite" as const } : {})}
    >
      {text}
    </span>
  );
}
