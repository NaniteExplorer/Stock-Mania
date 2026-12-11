"use client";

import Link from "next/link";
import s from "./landing.module.css";
import x from "./explorer.module.css";
import { asOfLabel, changeLabel, direction, heatAlpha, hrefForCode, sourcesOf } from "./quotes";
import { Skeleton } from "./Price";
import { useQuotesContext } from "./useQuotes";

/** Nifty sector tiles shaded by today's % change; sign is also written (+/−). */
export default function SectorHeatmap() {
  const { data, status } = useQuotesContext();
  const sectors = data?.sectors ?? [];

  return (
    <div className={s.panel}>
      <div className={s.ph}>
        <span className={s.ebMuted}>Nifty sectors</span>
        <span className={s.muted} style={{ fontSize: 12 }}>
          % today
        </span>
      </div>
      {!data && status === "loading" ? (
        <ul className={s.heat} aria-busy="true">
          {Array.from({ length: 12 }, (_, i) => (
            <li key={i} className={s.heatTile}>
              <Skeleton width="50%" />
            </li>
          ))}
        </ul>
      ) : sectors.length === 0 ? (
        <p className={s.emptyRow}>Sector data unavailable right now.</p>
      ) : (
        <>
          <ul className={s.heat}>
            {sectors.map((q) => {
              const dir = direction(q.changePct);
              const a = heatAlpha(q.changePct);
              const bg =
                dir === "up" ? `rgba(6,194,112,${a})` : dir === "down" ? `rgba(238,77,55,${a})` : undefined;
              const text =
                dir === "none"
                  ? "unavailable"
                  : `${(q.changePct as number) >= 0 ? "+" : "−"}${Math.abs(q.changePct as number).toFixed(2)}%`;
              return (
                <li key={q.code} className={s.heatTile} style={bg ? { background: bg } : undefined}>
                  <Link href={hrefForCode(q.code) ?? "/#markets"} className={x.tileLink}>
                    <b>{(q.name || q.code).replace(/^Nifty /i, "")}</b>
                    <span className={`${s.num} ${dir === "none" ? s.unavail : ""}`} aria-label={changeLabel(q.changePct)}>
                      {text}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <p className={s.panelFoot}>
            Source: {sourcesOf(sectors)} · {asOfLabel(data?.asOf)}
          </p>
        </>
      )}
    </div>
  );
}
