"use client";

import Link from "next/link";
import s from "./landing.module.css";
import { formatPrice, asOfLabel, hrefForCode, type Quote } from "./quotes";
import { Change } from "./Price";
import { useQuotesContext } from "./useQuotes";

function Items({ list, hidden = false }: { list: Quote[]; hidden?: boolean }) {
  return (
    <>
      {list.map((q) => {
        const body = (
          <>
            <b>{q.code}</b>
            <span className={q.price == null ? s.unavail : undefined}>{formatPrice(q.price, q.currency)}</span>{" "}
            <Change pct={q.changePct} />
          </>
        );
        const href = hrefForCode(q.code);
        return href ? (
          <Link key={q.code} href={href} className={s.tapeItem} tabIndex={hidden ? -1 : undefined}>
            {body}
          </Link>
        ) : (
          <span key={q.code} className={s.tapeItem}>
            {body}
          </span>
        );
      })}
    </>
  );
}

/** Scrolling tape of indices, commodities and leaders. Paused on hover/focus; static under reduced motion. */
export default function MarketTicker() {
  const { data, status } = useQuotesContext();

  if (!data) {
    return (
      <div className={s.tape} role="region" aria-label="Market ticker">
        <p className={`${s.tapeStatic} ${s.num}`} aria-live="polite">
          {status === "error" ? "Market prices unavailable right now." : "Loading market prices…"}
        </p>
      </div>
    );
  }

  const list = [
    ...data.indices,
    ...data.commodities.slice(0, 4),
    ...data.stocks.IN.slice(0, 4),
    ...data.stocks.US.slice(0, 4),
  ];

  return (
    <div className={s.tape} role="region" aria-label={`Market ticker, ${asOfLabel(data.asOf)}`}>
      <div className={`${s.tapeRow} ${s.num}`}>
        <Items list={list} />
        <span aria-hidden="true" style={{ display: "contents" }}>
          <Items list={list} hidden />
        </span>
      </div>
    </div>
  );
}
