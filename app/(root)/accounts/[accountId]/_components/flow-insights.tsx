import { Currency, Money } from "@/core/money";
import { rupee } from "@/core/format";
import type { AccountDetailInsightsView } from "@/app/account-detail-insights.usecases";
import styles from "@/ui/accounts/account-detail.module.css";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthShort = (key: string) => MONTHS[Number(key.slice(5, 7)) - 1] ?? key;
const monthLong = (key: string) => `${monthShort(key)} ${key.slice(0, 4)}`;

/** Bar height as a whole percentage of `max`; presentation scaling only. */
const pct = (value: string, max: bigint) => (max === 0n ? 0 : Number((BigInt(value) * 100n) / max));

/**
 * Six months of money in and out of this one account, beside where the money
 * went in the selected month. Every figure comes from the account's own data.
 */
export function FlowInsights({ insights, currency }: { insights: AccountDetailInsightsView; currency: Currency }) {
  const money = (minor: string) => rupee(Money.fromMinor(BigInt(minor), currency), 0);
  const max = insights.flows.reduce((m, f) => {
    const big = BigInt(f.in) > BigInt(f.out) ? BigInt(f.in) : BigInt(f.out);
    return big > m ? big : m;
  }, 0n);
  const quiet = max === 0n;

  return (
    <div className={styles.pair}>
      <section className={styles.panel} aria-labelledby="flows-h">
        <div className={styles.panelHead}>
          <h2 id="flows-h" className={styles.h2}>Money in and out</h2>
          <span className={styles.legend}>
            <span><span className={styles.swatch} style={{ background: "var(--pop-gain)" }} aria-hidden />In</span>
            <span><span className={styles.swatch} style={{ background: "var(--pop-loss)" }} aria-hidden />Out</span>
          </span>
        </div>
        {quiet ? (
          <p className={styles.empty}>No money moved in or out of this account in the last six months.</p>
        ) : (
          <ol className={styles.bars} aria-label="Money in and out by month">
            {insights.flows.map((f) => (
              <li
                key={f.month}
                className={`${styles.barCol} ${f.month === insights.month ? styles.barNow : ""}`}
                aria-label={`${monthLong(f.month)}: in ${money(f.in)}, out ${money(f.out)}`}
              >
                <span className={styles.barPair} aria-hidden>
                  <span className={styles.barIn} style={{ height: `${pct(f.in, max)}%` }} />
                  <span className={styles.barOut} style={{ height: `${pct(f.out, max)}%` }} />
                </span>
                <span className={styles.barLabel}>{monthShort(f.month)}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className={styles.panel} aria-labelledby="cats-h">
        <div className={styles.panelHead}>
          <h2 id="cats-h" className={styles.h2}>Where it went</h2>
          <span className={styles.muted} style={{ fontSize: 12 }}>{monthLong(insights.month)}</span>
        </div>
        {insights.categories.length === 0 ? (
          <p className={styles.empty}>Nothing was spent from this account in {monthLong(insights.month)}.</p>
        ) : (
          <ul className={styles.cats}>
            {insights.categories.map((c) => (
              <li key={c.code} className={styles.catRow}>
                <span className={styles.catName}>{c.name}</span>
                <span className={`${styles.catValue} ${styles.num}`}>
                  {money(c.amount)} <span className={styles.muted}>· {Math.round(c.share * 100)}%</span>
                </span>
                <span className={styles.catTrack} aria-hidden>
                  <span className={styles.catFill} style={{ display: "block", width: `${Math.round(c.share * 100)}%` }} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
