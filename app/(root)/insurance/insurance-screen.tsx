import type { ReactNode } from "react";
import type { FigureValue } from "../../../src/core/format";
import { Page, Masthead, MastFigure, KpiStrip, Kpi, Section, Panel } from "../../../components/ui/page-shell";
import { UnknownFigure } from "../../../components/ui/data-cell";
import { ProviderMark } from "@/ui/provider-picker";
import { findFinancialProvider } from "@/ui/providers";
import { Banner } from "../../../components/ui/banner";
import { Bone as Skeleton } from "@/ui/states/Skeleton";
import shell from "../../../components/ui/page-shell.module.css";
import styles from "./insurance.module.css";
import type { InsuranceView, PolicyRow, PresenceCell, SpendRow } from "./insurance-view";

/** A figure or a reasoned em-dash, never a raw zero. */
function Value({ value }: { value: FigureValue | string }) {
  return typeof value === "string" ? <>{value}</> : <UnknownFigure value={value} />;
}

/**
 * Presence is a word, not a figure, so the library `Kpi` (FigureValue only) cannot
 * carry "Covered" / "None held". Same markup and classes as `Kpi`; no new styling.
 * Neutral ink for every state: none of the three may read as a verdict.
 */
function PresenceKpi({ cell }: { cell: PresenceCell }) {
  if (cell.state === "unknown") return <Kpi label={cell.label} value={cell.value} detail={cell.detail} />;
  return <div className={shell.kpi} data-presence={cell.state}>
    <dt className={shell.kpiLabel}>{cell.label}</dt>
    <dd className={shell.kpiValue}>{cell.state === "covered" ? "Covered" : "None held"}</dd>
    <dd className={shell.kpiDetail}>{cell.detail}</dd>
  </div>;
}

function SpendLine({ row }: { row: SpendRow }) {
  return <tr><th scope="row">{row.label}</th>
    <td className={styles.figure}><Value value={row.thisYear} /></td>
    <td className={styles.figure}><Value value={row.financialYear} /></td>
    <td className={styles.figure}><Value value={row.allTime} /></td></tr>;
}

/** A count in the masthead side slot; `MastFigure` accepts only formatted figures. */
function CountFigure({ label, count }: { label: string; count: number }) {
  return <div className={shell.mastFigure}><span className={shell.kpiLabel}>{label}</span><span className={shell.mastFigureValue}>{count}</span></div>;
}

/** Edit and delete controls for one policy, keyed by policy id; supplied by the page. */
export type PolicyManage = ReadonlyMap<string, ReactNode>;

export function InsuranceScreen({ view, addForm, manage = new Map() }: { view: InsuranceView; addForm: ReactNode; manage?: PolicyManage }) {
  return <Page>
    <Masthead title="Insurance" hero={view.outgo} side={<>
      <MastFigure label={view.nextRenewal.label} value={view.nextRenewal.value} />
      <CountFigure label="Policies in force" count={view.inForceCount} />
    </>} />
    <p className={styles.note}>Premiums are spending. Cover is never counted in your net worth.</p>

    <KpiStrip>{view.presence.map((cell) => <PresenceKpi key={cell.kind} cell={cell} />)}</KpiStrip>

    {view.isEmpty ? <Banner title="No policies yet. Add one, or record that you hold none.">
      <p><a href="#add-policy">Add a policy</a></p>
      <p>Recording that you hold none is not available yet; until then each kind stays unknown, never &ldquo;not covered&rdquo;.</p>
    </Banner> : <>
      <Section heading="Policies" />
      <Panel title="Policies" description="In force first, then ended. Sum insured is recorded, never scored.">
        <ul className={styles.policies} aria-label="Insurance policies">{view.policies.map((row) => <PolicyItem key={row.id} row={row} manage={manage.get(row.id)} />)}</ul>
      </Panel>

      {view.spend !== null && <Panel title="Spent on premiums" description="From the Wallet expenses you linked, net of refunds, up to today. Spending only — never part of net worth.">
        <table className={styles.spend}>
          <thead><tr><th scope="col">Cover</th><th scope="col">{view.spend.yearLabel}</th><th scope="col">{view.spend.fyLabel}</th><th scope="col">All time</th></tr></thead>
          <tbody>{view.spend.rows.map((row) => <SpendLine key={row.label} row={row} />)}</tbody>
          <tfoot><SpendLine row={view.spend.total} /></tfoot>
        </table>
      </Panel>}

      <Panel title="Renewals — the next 60 days" description="Soonest first. A price change is shown as a fact, old and new.">
        {view.renewals.length === 0 ? <p className={styles.muted}>Nothing renews in the next 60 days.</p> :
          <ul className={styles.list}>{view.renewals.map((renewal) => (
            <li key={renewal.policyId} className={styles.listItem}>
              <span>{renewal.label}</span>
              <span>{renewal.dueOn}</span>
              <span className={styles.figure}>{renewal.previous !== null && <><Value value={renewal.previous} /> &rarr; </>}<Value value={renewal.premium} /></span>
              <span className={styles.muted}>Cancel by <Value value={renewal.cancelBy} /></span>
            </li>
          ))}</ul>}
      </Panel>

      <details>
        <summary>Cover erosion — information</summary>
        <p className={styles.muted}>Not shown yet: no medical-inflation rate with a cited source has been set, and this screen does not invent one.</p>
      </details>
    </>}

    <Panel title="Add a policy" description="Blank sum insured, premium or notice period stays unknown — never zero.">
      <div id="add-policy">{addForm}</div>
    </Panel>
  </Page>;
}

/** A typed-in insurer gets its initials on the same square frame as a mark — never a guessed logo. */
function InsurerMark({ row }: { row: PolicyRow }) {
  const provider = row.insurerId ? findFinancialProvider(row.insurerId) : undefined;
  if (provider) return <ProviderMark provider={provider} size={36} />;
  const initials = row.insurer.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  return <span className={styles.initials} aria-hidden>{initials || "?"}</span>;
}

/** One policy: flat row, mark, identity on the left, money on the right, details on demand. */
function PolicyItem({ row, manage }: { row: PolicyRow; manage?: ReactNode }) {
  return <li className={styles.policy} data-ended={row.ended || undefined}>
    <div className={styles.policyMain}>
      <InsurerMark row={row} />
      <div className={styles.identity}>
        <p className={styles.policyName}>{row.insurer} <span className={styles.tag}>{row.category}</span>{row.ended && <span className={styles.tag}>Ended</span>}</p>
        <p className={styles.policyMeta}>{[row.headline, row.insured].filter(Boolean).join(" · ")}</p>
      </div>
      <dl className={styles.money}>
        <div><dt>{row.sumLabel}</dt><dd className={styles.figure}><Value value={row.sumInsured} /></dd></div>
        <div><dt>Premium · {row.cadence}</dt><dd className={styles.figure}><Value value={row.premium} /></dd></div>
        <div><dt>{row.ended ? "Status" : "Next due"}</dt><dd>{row.nextDue}</dd></div>
      </dl>
    </div>
    <div className={styles.policyFoot}>
      {row.paid === null
        ? <span className={styles.muted}>Not linked to Wallet payments · <a href="/settings" className={styles.inlineLink}>Link in Wallet settings</a></span>
        : <span className={styles.paid}><span className={styles.eyebrowInline}>Paid so far</span> <span className={styles.figure}><Value value={row.paid.total} /></span> <span className={styles.muted}>{row.paid.detail}</span></span>}
      <span className={styles.muted}>Cancel by <Value value={row.cancelBy} /></span>
    </div>
    {row.payments.length > 0 && <details className={styles.more}>
      <summary>Payments ({row.payments.length})</summary>
      <table className={styles.payments}>
        <caption className={styles.srOnly}>Wallet payments for {row.insurer}</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">Note</th><th scope="col">Amount</th></tr></thead>
        <tbody>{row.payments.map((p) => <tr key={p.id}>
          <td>{p.on}</td>
          <td>{p.note}{p.refund && <span className={styles.tag}>Refund</span>}</td>
          <td className={styles.figure}>{p.refund ? "− " : ""}<Value value={p.amount} /></td>
        </tr>)}</tbody>
      </table>
    </details>}
    {row.details.length > 0 && <details className={styles.more}>
      <summary>Plan details</summary>
      <dl className={styles.detailGrid}>{row.details.map((d) => <div key={d.label}><dt>{d.label}</dt><dd>{d.value}</dd></div>)}</dl>
    </details>}
    {manage && <details className={styles.more}>
      <summary>Edit or delete</summary>
      <div className={styles.manage}>{manage}</div>
    </details>}
  </li>;
}

/** Loading — skeleton strip and three skeleton rows (DESIGN §9d). */
export function InsuranceLoading() {
  return <Page><div role="status" aria-busy="true" aria-label="Loading insurance">
    <Skeleton className={shell.hero} />
    <Skeleton /><Skeleton /><Skeleton />
    {[0, 1, 2].map((index) => <Skeleton key={index} className={styles.skeletonRow} />)}
  </div></Page>;
}

/** Error — names the read that failed and offers Retry. */
export function InsuranceReadError({ failed, retry }: { failed: string; retry: ReactNode }) {
  return <Page>
    <Masthead title="Insurance" />
    <Banner tone="error" title={`${failed} could not be read`}><p>Nothing was changed.</p>{retry}</Banner>
  </Page>;
}
