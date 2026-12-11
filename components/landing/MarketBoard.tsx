"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import x from "./explorer.module.css";
import s from "./landing.module.css";
import { asOfLabel, commodityInrLine, hrefForCode, sourcesOf, type CommodityQuote, type Quote } from "./quotes";
import { Change, FlashPrice, Skeleton } from "./Price";
import { useQuotesContext } from "./useQuotes";
import Sparkline from "./Sparkline";

const TABS = [
  { id: "IN", label: "India" },
  { id: "US", label: "United States" },
  { id: "COM", label: "Commodities" },
] as const;
type TabId = (typeof TABS)[number]["id"];

function Row({ q }: { q: Quote | CommodityQuote }) {
  const com = "unit" in q ? (q as CommodityQuote) : null;
  const inr = com ? commodityInrLine(com) : null;
  const router = useRouter();
  const href = hrefForCode(q.code);
  return (
    <tr className={href ? x.rowLink : undefined} onClick={href ? () => router.push(href) : undefined}>
      <td>
        {href ? (
          <Link href={href}>
            <b>{q.code}</b>
          </Link>
        ) : (
          <b>{q.code}</b>
        )}
        <small>
          {q.name}
          {com ? ` · ${com.unit.includes("/") ? com.unit : `${com.currency}/${com.unit}`}` : ""}
        </small>
      </td>
      <td>
        <FlashPrice value={q.price} currency={q.currency} className={s.priceCell} />
        {inr && <span className={`${s.inrLine} ${s.num}`}>{inr}</span>}
        {q.stale && <span className={`${s.inrLine} ${s.staleTag}`}>stale</span>}
      </td>
      <td>
        <Change pct={q.changePct} />
      </td>
      <td>
        <Sparkline points={q.spark} changePct={q.changePct} small />
      </td>
    </tr>
  );
}

/** Most-active board with India / United States / Commodities tabs (WAI-ARIA tabs, arrow keys). */
export default function MarketBoard() {
  const { data, status } = useQuotesContext();
  const [tab, setTab] = useState<TabId>("IN");
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const base = useId();

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = TABS.findIndex((t) => t.id === tab);
    let next = i;
    if (e.key === "ArrowRight") next = (i + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    else return;
    e.preventDefault();
    setTab(TABS[next].id);
    refs.current[next]?.focus();
  };

  const rows: Array<Quote | CommodityQuote> = !data
    ? []
    : tab === "IN"
      ? data.stocks.IN
      : tab === "US"
        ? data.stocks.US
        : data.commodities;

  return (
    <div className={s.panel}>
      <div className={s.ph}>
        <div role="tablist" aria-label="Market" className={s.tabs} onKeyDown={onKey}>
          {TABS.map((t, i) => (
            <button
              key={t.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${base}-tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls={`${base}-panel`}
              tabIndex={tab === t.id ? 0 : -1}
              className={tab === t.id ? s.tabOn : s.tab}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <span className={s.ebMuted}>Most active</span>
      </div>
      <div
        role="tabpanel"
        id={`${base}-panel`}
        aria-labelledby={`${base}-tab-${tab}`}
        className={s.scroll}
        tabIndex={0}
        aria-busy={status === "loading"}
      >
        {!data && status === "loading" ? (
          <div className={s.emptyRow}>
            <Skeleton width="100%" height="18px" />
            <br />
            <Skeleton width="80%" height="18px" />
            <br />
            <Skeleton width="90%" height="18px" />
          </div>
        ) : !data || rows.length === 0 ? (
          <p className={s.emptyRow}>Prices unavailable right now. Try again in a minute.</p>
        ) : (
          <table className={s.table}>
            <caption className={s.srOnly}>
              Most active, {TABS.find((t) => t.id === tab)?.label}
            </caption>
            <thead>
              <tr>
                <th scope="col">Symbol</th>
                <th scope="col">Last</th>
                <th scope="col">Change</th>
                <th scope="col">Today</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((q) => (
                <Row key={q.code} q={q} />
              ))}
            </tbody>
          </table>
        )}
      </div>
      {data && rows.length > 0 && (
        <p className={s.panelFoot}>
          Source: {sourcesOf(rows)} · {asOfLabel(data.asOf)}
          {tab === "COM" && " · World prices in US dollars; ₹ figures are IBJA rates or converted at the dollar rate, not MCX."}
        </p>
      )}
    </div>
  );
}
