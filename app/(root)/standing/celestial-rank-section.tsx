/**
 * Celestial rank card (celestial-tiers.md, MEMORY P12). A display of the health
 * composite on a 0–2100 scale with nine named ranks; it changes no score. A drop is
 * stated plainly, and only Singularity shimmers (off under reduced motion).
 */
import { Panel } from "../../../components/ui/page-shell";
import { RANKS, RANK_CUTS_SOURCE, RATING_SCALE, yearsMonths, type Growth, type Rank, type RankResult } from "@/domain/scoring/celestial-rank";
import styles from "./celestial-rank.module.css";

const Icon = ({ rank, size }: { rank: Rank; size: number }) =>
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="square" aria-hidden="true"><path d={rank.icon} /></svg>;

const n = (v: number) => v.toLocaleString("en-IN");
const shortDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function CelestialRankSection({ rank, growth }: { rank: RankResult; growth: Growth | null }) {
  const r = rank.rank;
  const next = rank.next;
  const nextFloor = next ? Math.round(next.floor * RATING_SCALE) : null;
  const ownFloor = Math.round(r.floor * RATING_SCALE);
  const pointsPct = nextFloor === null ? 100 : Math.min(100, Math.max(0, ((rank.rating - ownFloor) / Math.max(1, nextFloor - ownFloor)) * 100));
  const recordPct = rank.recordNeededDays ? Math.min(100, (rank.recordDays / rank.recordNeededDays) * 100) : null;
  return <Panel title="Rank" description="Your standing score shown as a rating and a named rank">
    <div className={styles.card} style={{ boxShadow: `3px 3px 0 0 ${r.band === "UPPER" ? r.color : "var(--border)"}` }}>
      <div className={styles.head}>
        <div className={`${styles.badge} ${r.id === "SINGULARITY" ? styles.shine : ""}`} style={{ color: r.color }}><Icon rank={r} size={40} /></div>
        <div className={styles.who}>
          <p className={styles.name}>{r.name}</p>
          <p className={styles.eyebrow}>Rank {String(rank.index + 1).padStart(2, "0")} / 09 · {rank.bandName} band{rank.provisional ? " · Provisional" : ""}</p>
        </div>
        <div className={styles.score}>
          <p className={styles.eyebrow}>Rating</p>
          <p className={styles.rating}>{n(rank.rating)}</p>
        </div>
      </div>

      <div className={styles.bars}>
        {next === null
          ? <p className={styles.line}>This is the top rank.</p>
          : rank.blocked
            ? <p className={styles.line}>Next: {next.name}. {rank.blocked}</p>
            : <>
              <div className={styles.row}><span>Next: <span style={{ color: next.color }}>{next.name}</span></span><span>{rank.pointsToNext === 0 ? "Rating reached" : <><b>{n(rank.pointsToNext ?? 0)} pts</b> to {n(nextFloor ?? 0)}</>}</span></div>
              <div className={styles.track} role="meter" aria-label={`Progress to ${next.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pointsPct)}><div className={styles.fill} style={{ width: `${pointsPct}%`, background: r.color }} /></div>
              {recordPct !== null && <>
                <div className={styles.row}><span>Time at Celestial</span><span><b>{yearsMonths(rank.recordDays)}</b> · needs {next.recordYears} yr</span></div>
                <div className={styles.track} role="meter" aria-label={`Time toward ${next.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(recordPct)}><div className={styles.fill} style={{ width: `${recordPct}%`, background: r.color }} /></div>
              </>}
            </>}
        {rank.heldByRecord && <p className={styles.line}>Your score is in the Celestial band; the higher ranks open with time held there.</p>}
      </div>

      {growth && <p className={styles.line}>
        {growth.state === "measured"
          ? <>Growth: Total worth <b>{growth.pct >= 0 ? "▲ +" : "▼ −"}{Math.abs(growth.pct).toFixed(1)}%</b> since {shortDate(growth.since.toISO())}. Shown beside the rank, not part of it.</>
          : <>Growth: {growth.reason}</>}
      </p>}

      <ol className={styles.ladder} aria-label="Rank ladder">
        {[...RANKS].reverse().map((step) => {
          const i = RANKS.indexOf(step);
          return <li key={step.id} className={`${styles.step} ${i === rank.index ? styles.now : ""} ${i > rank.index ? styles.locked : ""}`} aria-current={i === rank.index ? "step" : undefined}>
            <span className={styles.mini} style={{ color: step.color }}><Icon rank={step} size={16} /></span>
            <span className={styles.stepName}>{step.name}</span>
            <span className={styles.stepMeta}>{n(Math.round(step.floor * RATING_SCALE))}</span>
            <span className={styles.stepMeta}>{step.recordYears ? `${step.recordYears} yr` : "Any"}</span>
          </li>;
        })}
      </ol>
      <p className={styles.note}>Rating = standing score × {n(RATING_SCALE)}. Bands are the three levels (40 and 80 of 100). {RANK_CUTS_SOURCE.value}: your own setting, not a published benchmark.</p>
    </div>
  </Panel>;
}
