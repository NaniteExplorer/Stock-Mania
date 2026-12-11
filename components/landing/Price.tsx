"use client";

import s from "./landing.module.css";
import { changeLabel, direction, formatChange, formatPrice, asOfLabel, type Quote } from "./quotes";
import { usePriceFlash } from "./useQuotes";

/** ▲/▼ change with colour and a spoken label. "unavailable" when missing. */
export function Change({ pct, className = "" }: { pct: number | null; className?: string }) {
  const dir = direction(pct);
  const cls = dir === "up" ? s.up : dir === "down" ? s.dn : dir === "none" ? s.unavail : s.muted;
  return (
    <span className={`${s.num} ${cls} ${className}`}>
      <span aria-hidden="true">{formatChange(pct)}</span>
      <span className={s.srOnly}>{changeLabel(pct)}</span>
    </span>
  );
}

/** Price with a short flash on real change (disabled by reduced motion in CSS). */
export function FlashPrice({ value, currency, className }: { value: number | null; currency: Quote["currency"]; className: string }) {
  const flash = usePriceFlash(value);
  const missing = value == null;
  const f = flash === "up" ? s.flu : flash === "down" ? s.fld : "";
  return <span className={`${className} ${s.num} ${missing ? s.unavail : ""} ${f}`}>{formatPrice(value, currency)}</span>;
}

/** "Yahoo · as of 14:05 IST · stale" */
export function Meta({ source, asOf, stale }: { source: string; asOf: string | null; stale: boolean }) {
  return (
    <span className={s.meta}>
      {source || "source unavailable"} · {asOfLabel(asOf)}
      {stale && <span className={s.staleTag}>· stale</span>}
    </span>
  );
}

export function Skeleton({ width = "60%", height = "1em" }: { width?: string; height?: string }) {
  return <span className={s.skel} style={{ width, height }} aria-hidden="true" />;
}
