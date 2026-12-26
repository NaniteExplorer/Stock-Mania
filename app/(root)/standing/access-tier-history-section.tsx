/**
 * Access tier history (access-tier-history.md step 6). Server component: headline
 * (current, peak, months at tier), the step chart with a table alternative, the
 * backfill review and the lifecycle event list/form. Display only — no score moves.
 * `?catalog=current` re-tiers the past with today's catalog (read-only);
 * `?mask=1` hides product names and shows the tier label only.
 */
import Link from "next/link";
import { Panel } from "../../../components/ui/page-shell";
import { ACCESS_TIERS } from "@/domain/scoring/access-tier";
import type { AccessTierHistoryView, ProposalView } from "@/app/access-tier-history.usecases";
import { AccessTierStepChart, KIND_LABEL } from "./access-tier-history-chart";
import { BackfillReview, LifecycleEventActions, LifecycleEventForm, type ProductChoice } from "./access-tier-history-forms";
import styles from "./access-tier-history.module.css";

export type AccessTierHistoryData =
  | { status: "ok"; view: AccessTierHistoryView; proposals: readonly ProposalView[]; choices: readonly ProductChoice[] }
  | { status: "error"; message: string };

const MONTH = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const fmt = (iso: string) => MONTH.format(new Date(`${iso}T00:00:00Z`));
const TIER_LABEL: Record<string, string> = { ENTRY: "Entry", MID: "Mid", PREMIUM: "Premium", SUPER_PREMIUM: "Super premium", INVITE_ONLY: "Invite only" };

function query(params: { catalog: boolean; mask: boolean }) {
  const q = new URLSearchParams();
  if (params.catalog) q.set("catalog", "current");
  if (params.mask) q.set("mask", "1");
  const s = q.toString();
  return `/standing${s ? `?${s}` : ""}#access-tier-history`;
}

export function AccessTierHistorySection({ data, masked, catalogCurrent, today }: { data: AccessTierHistoryData; masked: boolean; catalogCurrent: boolean; today: string }) {
  return <Panel title="Access tier history" description="How your credit access has moved over time. Display only.">
    <div className={styles.wrap} id="access-tier-history">
      {data.status === "error"
        ? <p className={styles.line} role="alert">{data.message}</p>
        : <HistoryBody {...data} masked={masked} catalogCurrent={catalogCurrent} today={today} />}
    </div>
  </Panel>;
}

function HistoryBody({ view, proposals, choices, masked, catalogCurrent, today }: Extract<AccessTierHistoryData, { status: "ok" }> & { masked: boolean; catalogCurrent: boolean; today: string }) {
  const current = view.current;
  const currentMonths = current?.tier ? view.monthsAtTier[current.tier] : null;
  const live = view.events;
  const readOnly = catalogCurrent || masked;
  return <>
    <nav className={styles.toggles} aria-label="History view options">
      <Link href={query({ catalog: !catalogCurrent, mask: masked })} className={styles.toggle}>{catalogCurrent ? "Showing today's catalog" : "Show with today's catalog"}</Link>
      <Link href={query({ catalog: catalogCurrent, mask: !masked })} className={styles.toggle}>{masked ? "Show product names" : "Hide product names"}</Link>
    </nav>
    {masked && <p className={styles.banner} role="note">Names hidden. Editing is off while names are hidden.</p>}
    {catalogCurrent && <p className={styles.banner} role="note">Read-only view: every past interval is re-tiered with today&apos;s catalog ({view.latestCatalogVersion}). Nothing is saved.</p>}

    <div className={styles.stats}>
      <div><p className={styles.eyebrow}>Current tier</p><p className={styles.figure}>{current?.tierLabel ?? "Not known"}</p>
        {current && !masked && current.basisProductName && <p className={styles.meta}>Basis: {current.basisProductName}</p>}
        {current?.lowConfidence && <p className={styles.meta}>assumed</p>}</div>
      <div><p className={styles.eyebrow}>Peak</p><p className={styles.stat}>{view.peak ? `Peak: ${view.peak.tierLabel} since ${fmt(view.peak.since)}` : "No confirmed peak yet"}</p></div>
      <div><p className={styles.eyebrow}>Months at tier</p><p className={styles.stat}>{currentMonths === null ? "—" : `${currentMonths} month${currentMonths === 1 ? "" : "s"}`}</p></div>
    </div>

    {view.cards.length === 0
      ? <p className={styles.line}>No credit cards yet. Add a card account and its history starts here.</p>
      : <>
        {view.intervals.length === 0 || live.length === 0 && view.intervals.every((iv) => iv.tier === null)
          ? <p className={styles.line}>No card events yet. Record when a card was opened, or review the suggested dates below.</p>
          : <AccessTierStepChart intervals={view.intervals} events={live} asOf={view.asOf} masked={masked} />}
        {view.intervals.length > 0 && <details className={styles.details}>
          <summary>Table view</summary>
          <table className={styles.table}>
            <caption className={styles.srOnly}>Access tier intervals</caption>
            <thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col">Tier</th><th scope="col">Basis</th><th scope="col">Confidence</th><th scope="col">Catalog</th></tr></thead>
            <tbody>{view.intervals.map((iv) => <tr key={iv.from}>
              <td>{iv.from}</td><td>{iv.to ?? "now"}</td><td>{iv.tierLabel ?? "Not known"}</td>
              <td>{masked ? (iv.tierLabel ?? "—") : [iv.basisCardName, iv.basisProductName].filter(Boolean).join(" · ") || "—"}</td>
              <td>{iv.lowConfidence ? `assumed (${iv.confidence.toLowerCase()})` : iv.confidence.toLowerCase()}</td><td>{iv.catalogVersion}</td>
            </tr>)}</tbody>
          </table>
          <ul className={styles.monthsList} aria-label="Months at each tier">{ACCESS_TIERS.map((t) => <li key={t}><span>{TIER_LABEL[t]}</span><span>{view.monthsAtTier[t]} mo</span></li>)}</ul>
        </details>}

        {!readOnly && proposals.length > 0 && <section className={styles.sub} aria-labelledby="ath-review">
          <h3 id="ath-review" className={styles.subTitle}>Review suggested dates ({proposals.length})</h3>
          <p className={styles.meta}>Worked out from your entries. Accept them in one go; you can undo.</p>
          <BackfillReview proposals={proposals} choices={choices} today={today} />
        </section>}

        <section className={styles.sub} aria-labelledby="ath-events">
          <h3 id="ath-events" className={styles.subTitle}>Card events</h3>
          {live.length === 0
            ? <p className={styles.line}>No events recorded.</p>
            : <ul className={styles.events}>{live.map((e) => <li key={e.id} className={styles.event}>
              <div className={styles.eventHead}>
                <span className={styles.eventDate}>{e.precision === "MONTH" ? fmt(e.effectiveOn) : e.effectiveOn}</span>
                <span>{masked ? "" : `${e.accountName} · `}{KIND_LABEL[e.kind] ?? e.kind}{e.kind === "ADDON_SET" ? (e.isAddOn ? " (add-on)" : " (primary)") : ""}</span>
                <span className={styles.tag}>{e.precision.toLowerCase()}</span>
              </div>
              {e.note && !masked && <p className={styles.meta}>{e.note}</p>}
              {!readOnly && <LifecycleEventActions event={e} cards={view.cards} choices={choices} today={today} />}
            </li>)}</ul>}
          {!readOnly && <details className={styles.details}>
            <summary>Record a card event</summary>
            <LifecycleEventForm cards={view.cards} choices={choices} today={today} />
          </details>}
        </section>
      </>}
    <p className={styles.note}>{view.note}. Rules {view.rulesVersion}; catalog {view.latestCatalogVersion}.</p>
  </>;
}
