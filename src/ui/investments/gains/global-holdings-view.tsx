import Link from "next/link";
import { Money } from "@/core/money";
import { Count } from "@/core/units";
import { InstitutionMark } from "@/ui/provider-picker";
import type { GlobalHoldingRow, GlobalHoldingsView as GlobalHoldingsModel } from "@/app/investment-gains.usecases";
import type { CurrencyReturnSplit } from "@/domain/currency-return-split";
import { GainsFigureFormatter } from "./gains-figure-formatter";
import styles from "./gains.module.css";

const fmt = new GainsFigureFormatter();

export type GlobalCurrencyLens = "INR" | "USD" | "BOTH";

/** Global investments (Global board): asset vs currency split, per holding and in total. */
export function GlobalHoldingsView({ view, lens }: { view: GlobalHoldingsModel; lens: GlobalCurrencyLens }) {
  const t = view.total;
  const rate = view.rateNow;
  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <div>
          <p className={styles.crumb}><Link href="/investments">Investments</Link> / Global</p>
          <h1 className={styles.title}>Global investments</h1>
        </div>
        <div className={styles.headActions}>
          <span className={`${styles.small} ${styles.num}`}>
            {rate ? <>₹ per $ {rate.rate.toDecimalString()}{rate.ratedOn ? ` · ${fmt.fullDay(rate.ratedOn)}` : ""}{rate.isStale ? " · stale" : ""}</> : "No current ₹/$ rate"}
          </span>
          <nav className={styles.segment} aria-label="Currency">
            {(["INR", "USD", "BOTH"] as const).map((l) => (
              <Link key={l} href={`/investments/global?ccy=${l}`} className={styles.segmentItem} aria-current={l === lens ? "page" : undefined}>
                {l === "INR" ? "₹" : l === "USD" ? "$" : "Both"}
              </Link>
            ))}
          </nav>
        </div>
      </header>

      {view.byPlatform.length > 0 && (
        <p className={styles.small}>
          Global on {view.byPlatform.map((p, i) => <span key={p.platform}>{i > 0 && " · "}{p.platform} {fmt.compact(p.valueReporting)}</span>)}
        </p>
      )}

      {view.excludedFromTotal.length > 0 && (
        <p className={styles.notice} role="note">
          Split unavailable for {view.excludedFromTotal.join(", ")} — left out of the totals below, not guessed.
        </p>
      )}

      {view.rows.length === 0 ? (
        <div className={styles.panel}><p className={styles.empty}>No holdings in a foreign currency yet.</p></div>
      ) : (
        <>
          <section className={styles.gridTop}>
            {t ? <Hero total={t} count={view.rows.length} lens={lens} /> : (
              <div className={styles.hero}><p className={styles.unavailable}>No holding has a complete split yet.</p></div>
            )}
            <div className={styles.panel}>
              <div className={styles.stat}>
                <div><p className={styles.eyebrow}>USD exposure</p><p className={styles.note}>Share of the investment portfolio</p></div>
                <span className={`${styles.statValue} ${styles.num}`}>{view.exposure ? fmt.ratio(view.exposure, 1).replace("+", "") : "—"}</span>
              </div>
              <div className={styles.stat}>
                <div><p className={styles.eyebrow}>If ₹/$ drops 5%</p><p className={styles.note}>Currency stress test</p></div>
                <span className={`${styles.statValue} ${styles.num} ${styles.down}`}>{view.stressMinus5 ? fmt.money(view.stressMinus5) : "—"}</span>
              </div>
              <div className={styles.stat}>
                <div><p className={styles.eyebrow}>XIRR in ₹</p><p className={styles.note}>{view.xirrBlockedBecause ?? `in $ ${fmt.xirr(view.xirrNative)}`}</p></div>
                <span className={`${styles.statValue} ${styles.num}`}>{fmt.xirr(view.xirrReporting)}</span>
              </div>
            </div>
          </section>

          <section className={styles.panelFlush} aria-label="Holdings">
            <div className={styles.panelHead}>
              <p className={styles.eyebrow}>Holdings</p>
              <span className={styles.small}>Every buy keeps the rate it was converted at</span>
            </div>
            <div className={styles.tableScroll}>
              <table className={styles.table}>
                <caption className="sr-only">Foreign holdings split into asset and currency return</caption>
                <thead>
                  <tr>
                    <th scope="col">Holding</th>
                    <th scope="col" className={styles.right}>Invested</th>
                    <th scope="col" className={styles.right}>Value</th>
                    <th scope="col" className={`${styles.right} ${styles.hideTablet}`}>Buy ₹/$</th>
                    <th scope="col" className={styles.right}>Asset $</th>
                    <th scope="col" className={styles.right}>Currency</th>
                    <th scope="col" className={styles.right}>Combined</th>
                    <th scope="col" className={styles.right}>Gain ₹</th>
                  </tr>
                </thead>
                <tbody>
                  {view.rows.map((r) => <HoldingRow key={r.instrumentId} row={r} lens={lens} />)}
                  {t && (
                    <tr className={styles.monthRow}>
                      <td>Total</td>
                      <td className={`${styles.right} ${styles.num}`}><Pair inr={t.costReporting} usd={t.costNative} lens={lens} /></td>
                      <td className={`${styles.right} ${styles.num}`}><Pair inr={t.valueReporting} usd={t.valueNative} lens={lens} /></td>
                      <td className={`${styles.right} ${styles.num} ${styles.hideTablet}`}>{t.buyRate.toFixed(Count(2))}</td>
                      <td className={`${styles.right} ${styles.num}`}>{fmt.ratio(t.assetReturn)}</td>
                      <td className={`${styles.right} ${styles.num}`}>{fmt.ratio(t.currencyReturn)}</td>
                      <td className={`${styles.right} ${styles.num}`}>{fmt.ratio(t.combinedReturn)}</td>
                      <td className={`${styles.right} ${styles.num} ${styles[fmt.tone(t.gainReporting)]}`}>{fmt.signed(t.gainReporting)}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <ul className={styles.mobileList}>
              {view.rows.map((r) => (
                <li key={r.instrumentId} className={styles.mobileItem}>
                  <span className={styles.holdingCell}><InstitutionMark institution={r.platform} size={20} /><span className={styles.strong}>{r.label}</span></span>
                  {r.split.ok
                    ? <span className={`${styles.num} ${styles[fmt.tone(r.split.split.gainReporting)]}`}>{fmt.signed(r.split.split.gainReporting)}</span>
                    : <span className={styles.unavailable}>Unavailable</span>}
                  <span className={styles.small}>{r.symbol}{r.platform ? ` · ${r.platform}` : ""}</span>
                  <span className={`${styles.small} ${styles.num}`}>
                    {r.split.ok ? `${fmt.ratio(r.split.split.assetReturn)} · ${fmt.ratio(r.split.split.currencyReturn)} = ${fmt.ratio(r.split.split.combinedReturn)}` : r.split.because}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          {t && <RateGap total={t} />}

          <section className={styles.gridTwo}>
            <div className={styles.panel}>
              <p className={styles.eyebrow}>LRS · {fmt.fy(view.remittance.financialYear.label)}</p>
              <p className={`${styles.splitValue} ${styles.num}`}>{fmt.money(view.remittance.usedUsd)} <span className={styles.small}>of {fmt.money(view.remittance.capUsd)}</span></p>
              <p className={styles.small}>
                TCS {view.remittance.estimatedTcs ? fmt.money(view.remittance.estimatedTcs) : "unavailable"}
                {view.remittance.estimatedTcs?.isZero ? ` (under ${fmt.compact(view.remittance.tcsThreshold)})` : ""}
                {view.remittance.unstampedBuys > 0 ? ` — ${view.remittance.unstampedBuys} buy${view.remittance.unstampedBuys === 1 ? "" : "s"} without a stored ₹ rate` : ""}
              </p>
              <p className={styles.note}>Conversion spread paid: unavailable — the broker&apos;s spread is not recorded.</p>
            </div>
            <div className={styles.panel}>
              <p className={styles.eyebrow}>Tax &amp; reporting</p>
              <ul className={styles.suggestions}>
                <li className={styles.small}>Gains in ₹ at the rates stored on each trade</li>
                <li className={styles.small}>Long term after 24 months · 12.5%; short term at your slab</li>
                <li className={styles.small}>US tax withheld on dividends: unavailable — not recorded</li>
                <li className={styles.small}><span className={styles.tagSell} role="note">Schedule FA due with your ITR</span> — list every foreign holding, even unsold</li>
              </ul>
              <p className={styles.note}>Rates are dated constants — verify against the current Finance Act. Not tax advice.</p>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function Hero({ total: t, count, lens }: { total: CurrencyReturnSplit; count: number; lens: GlobalCurrencyLens }) {
  const gain = t.gainReporting;
  const asset = t.assetGainReporting;
  const assetShare = gain.isPositive && asset.isPositive ? Math.min(100, (asset.toApproximateNumber() / gain.toApproximateNumber()) * 100) : null;
  return (
    <div className={styles.hero}>
      <p className={styles.eyebrow}>Global · {count} holding{count === 1 ? "" : "s"}</p>
      <p className={`${styles.heroFigure} ${styles.num}`}>
        {lens === "USD" ? fmt.money(t.valueNative, 2) : fmt.money(t.valueReporting)}
        {lens === "BOTH" && <span className={styles.small}> {fmt.money(t.valueNative, 2)}</span>}
      </p>
      <p className={`${styles.heroDetail} ${styles.num}`}>
        <span className={styles[fmt.tone(gain)]}>{fmt.signed(gain)} ({fmt.ratio(t.combinedReturn)})</span> on {fmt.money(t.costReporting)} invested at an average ₹{t.buyRate.toFixed(Count(2))} per $
      </p>
      <div className={`${styles.split} ${styles.splitThree}`}>
        <div className={styles.splitCell}>
          <span className={styles.eyebrow}>Asset growth · USD</span>
          <span className={`${styles.splitValue} ${styles.num}`}>{fmt.ratio(t.assetReturn)}</span>
          <span className={`${styles.small} ${styles.num}`}>{fmt.money(t.costNative)} → {fmt.money(t.valueNative)} · {fmt.money(asset)}</span>
        </div>
        <div className={styles.splitCell}>
          <span className={styles.eyebrow}>Currency · ₹ per $</span>
          <span className={`${styles.splitValue} ${styles.num}`}>{fmt.ratio(t.currencyReturn)}</span>
          <span className={`${styles.small} ${styles.num}`}>{t.buyRate.toFixed(Count(2))} → {t.rateNow.toFixed(Count(2))} · {fmt.money(t.currencyGainReporting)}</span>
        </div>
        <div className={styles.splitCell}>
          <span className={styles.eyebrow}>Combined · INR</span>
          <span className={`${styles.splitValue} ${styles.num} ${styles.accent}`}>{fmt.ratio(t.combinedReturn)}</span>
          <span className={`${styles.small} ${styles.num}`}>({t.assetFactor.toFixed(Count(4))} × {t.currencyFactor.toFixed(Count(4))}) − 1</span>
        </div>
      </div>
      {assetShare !== null && (
        <>
          <div className={styles.shareBar} aria-hidden>
            <span className={styles.shareAsset} style={{ width: `${assetShare}%` }} />
            <span className={styles.shareCurrency} style={{ width: `${100 - assetShare}%` }} />
          </div>
          <p className={styles.small}>{assetShare.toFixed(1)}% of the gain came from the assets · {(100 - assetShare).toFixed(1)}% from the rupee&apos;s move</p>
        </>
      )}
    </div>
  );
}

function HoldingRow({ row, lens }: { row: GlobalHoldingRow; lens: GlobalCurrencyLens }) {
  const head = (
    <td>
      <span className={styles.holdingCell}>
        <InstitutionMark institution={row.platform} size={24} />
        <span>
          <Link href={`/investments/${row.instrumentId}`} className={styles.holdingName}>{row.label}</Link>
          <br /><span className={styles.small}>{row.symbol}{row.platform ? ` · ${row.platform}` : ""}</span>
        </span>
      </span>
    </td>
  );
  if (!row.split.ok) {
    return (
      <tr>{head}<td colSpan={7} className={styles.unavailable}>Split unavailable — {row.split.because}</td></tr>
    );
  }
  const s = row.split.split;
  return (
    <tr>
      {head}
      <td className={`${styles.right} ${styles.num}`}><Pair inr={s.costReporting} usd={s.costNative} lens={lens} /></td>
      <td className={`${styles.right} ${styles.num}`}><Pair inr={s.valueReporting} usd={s.valueNative} lens={lens} /></td>
      <td className={`${styles.right} ${styles.num} ${styles.hideTablet}`}>{s.buyRate.toFixed(Count(2))}</td>
      <td className={`${styles.right} ${styles.num}`}>{fmt.ratio(s.assetReturn)}</td>
      <td className={`${styles.right} ${styles.num}`}>{fmt.ratio(s.currencyReturn)}</td>
      <td className={`${styles.right} ${styles.num} ${styles.strong}`}>{fmt.ratio(s.combinedReturn)}</td>
      <td className={`${styles.right} ${styles.num} ${styles[fmt.tone(s.gainReporting)]}`}>{fmt.signed(s.gainReporting)}</td>
    </tr>
  );
}

function Pair({ inr, usd, lens }: { inr: Money; usd: Money; lens: GlobalCurrencyLens }) {
  if (lens === "INR") return <>{fmt.money(inr)}</>;
  if (lens === "USD") return <>{fmt.money(usd, 2)}</>;
  return <>{fmt.money(inr)}<br /><span className={styles.small}>{fmt.money(usd, 2)}</span></>;
}

/** Value now vs value at the buy rate: the gap is the currency gain. */
function RateGap({ total: t }: { total: CurrencyReturnSplit }) {
  const atBuy = t.valueReporting.minus(t.currencyGainReporting);
  const max = Math.max(t.valueReporting.toApproximateNumber(), atBuy.toApproximateNumber(), 1);
  const w = (m: Money) => `${Math.max(0, (m.toApproximateNumber() / max) * 100)}%`;
  return (
    <section className={styles.panel} aria-label="Value now vs value at buy rate">
      <div className={styles.panelHead}>
        <p className={styles.eyebrow}>Value now vs value at buy rate</p>
        <span className={styles.small}>gap = currency gain</span>
      </div>
      <div className={styles.stat}>
        <span className={styles.small}>At today&apos;s rate</span>
        <span className={`${styles.num} ${styles.strong}`}>{fmt.money(t.valueReporting)}</span>
      </div>
      <div className={styles.meter}><span className={styles.shareCurrency} style={{ width: w(t.valueReporting) }} /></div>
      <div className={styles.stat}>
        <span className={styles.small}>At the rate you bought</span>
        <span className={`${styles.num} ${styles.strong}`}>{fmt.money(atBuy)}</span>
      </div>
      <div className={styles.meter}><span className={styles.shareAsset} style={{ width: w(atBuy) }} /></div>
    </section>
  );
}
