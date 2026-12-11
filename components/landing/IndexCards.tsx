"use client";

import Link from "next/link";
import s from "./landing.module.css";
import x from "./explorer.module.css";
import { hrefForCode, pickIndices } from "./quotes";
import { Change, FlashPrice, Meta, Skeleton } from "./Price";
import { useQuotesContext } from "./useQuotes";
import Sparkline from "./Sparkline";

const EXCHANGE: Record<string, string> = {
  "NIFTY 50": "NSE",
  SENSEX: "BSE",
  "BANK NIFTY": "NSE",
  "NASDAQ 100": "NASDAQ",
};

/** Four index cards: Nifty 50, Sensex, Bank Nifty, Nasdaq 100. */
export default function IndexCards() {
  const { data, status } = useQuotesContext();
  const cards = data ? pickIndices(data.indices) : null;

  return (
    <ul className={s.idx} style={{ listStyle: "none", margin: 0, padding: 0 }} aria-busy={status === "loading"}>
      {(cards ?? pickIndices([])).map((q) => (
        <li key={q.code} className={s.idxCard}>
          <div className={s.idxName}>
            <span>{q.code}</span>
            <span>{EXCHANGE[q.code]}</span>
          </div>
          {!cards && status === "loading" ? (
            <>
              <div className={s.idxPrice}>
                <Skeleton width="70%" height="34px" />
              </div>
              <Skeleton width="40%" />
            </>
          ) : "missing" in q ? (
            <>
              <div className={`${s.idxPrice} ${s.unavail}`}>unavailable</div>
              <span className={s.meta}>No price from the feed</span>
            </>
          ) : (
            <Link href={hrefForCode(q.code) ?? "/#markets"} className={x.cardLink} aria-label={`${q.code}, open detail`}>
              <div>
                <FlashPrice value={q.price} currency={q.currency} className={s.idxPrice} />
              </div>
              <div className={s.idxChange}>
                <Change pct={q.changePct} />
              </div>
              <Sparkline points={q.spark} changePct={q.changePct} />
              <Meta source={q.source} asOf={q.asOf} stale={q.stale} />
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}
