/**
 * Access tier — display-only (access-tier.md, MEMORY P8b). A five-step ladder with the
 * current step lit, the basis card and exclusions behind a disclosure. It never changes
 * any health score, and shows no income or percentile.
 */
import { Panel } from "../../../components/ui/page-shell";
import { ACCESS_TIERS, ACCESS_TIER_LABEL, ACCESS_TIER_NOTE, type AccessTier } from "@/domain/scoring/access-tier";
import styles from "./access-tier.module.css";

export function AccessTierSection({ access }: { access: AccessTier | null }) {
  return <Panel title="Access tier" description={ACCESS_TIER_NOTE}>
    <div className={styles.wrap} id="access-tier">
      <p className={styles.eyebrow}>Credit access · display only</p>
      {access === null
        ? <p className={styles.line}>Access tier could not be read.</p>
        : <>
          <p className={styles.figure}>{access.tier ? ACCESS_TIER_LABEL[access.tier] : "Not known"}</p>
          <ol className={styles.ladder} aria-label="Access tier ladder">
            {ACCESS_TIERS.map((level) => <li key={level} className={level === access.tier ? `${styles.step} ${styles.lit}` : styles.step} aria-current={level === access.tier ? "step" : undefined}>{ACCESS_TIER_LABEL[level]}</li>)}
          </ol>
          {access.tier
            ? access.reasons.map((reason) => <p key={reason} className={styles.line}>{reason}</p>)
            : <p className={styles.line}>{access.reason}. Link your cards to a catalog product on the Cards page to see a tier.</p>}
          {access.excluded.length > 0 && <details className={styles.details}>
            <summary>{access.excluded.length} card{access.excluded.length === 1 ? "" : "s"} not counted</summary>
            <ul className={styles.list}>{access.excluded.map((e) => <li key={e.accountId}><span>{e.name}</span><span>{e.reason}</span></li>)}</ul>
          </details>}
        </>}
      <p className={styles.note}>{ACCESS_TIER_NOTE}. Add-on status is not recorded, so add-on cards cannot be told apart yet.</p>
    </div>
  </Panel>;
}
