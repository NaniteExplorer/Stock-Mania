import { FormModal } from "@/components/ui/form-modal";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Page as PageShell, Masthead, Panel } from "@/components/ui/page-shell";
import { todayInIST } from "@/core/time/today";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { KIND_LABELS, RECORD_TYPE_LABELS, RELATION_LABELS } from "@/domain/family-held";
import { amount, editDefaults, notices, quantityText } from "../family-view";
import { KIND_OPTIONS, RELATION_OPTIONS } from "../options";
import { EditForm, RepostForm, VoidRestore } from "./record-actions";
import { RevealRef } from "./reveal-ref";
import styles from "../family.module.css";

export const metadata: Metadata = { title: "Family record" };

export default async function FamilyRecordPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ mask?: string }> }) {
  await connection();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const masked = sp.mask === "1";
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const svc = services().familyHeld;
  const detail = await svc.detail(userId, id);
  if (!detail) notFound();
  const { row: { item, estimate, priceUnavailable, paidFrom }, history, fundingAccountId } = detail;
  const accounts = await svc.payingAccounts(userId);
  const today = todayInIST().toISO();
  const qty = quantityText(item);
  // D-QA1: in masked mode no amount or document reference is sent to the client at all.
  const d = editDefaults(item, fundingAccountId, masked);

  return (
    <PageShell>
      <Masthead title={item.description} subtitle={`${RECORD_TYPE_LABELS[item.recordType]} · for ${item.beneficiaryName} (${RELATION_LABELS[item.relation]})${item.deleted ? " · removed" : ""}`} />
      <section className={styles.card} aria-label="Summary">
        <p className={styles.eyebrow}>Family record</p>
        <span className={styles.chip}>Not counted in your net worth</span>
        <p className={styles.hero}>Paid {amount(item.costMinor + item.chargesMinor, masked)}</p>
        <p className={styles.muted} aria-label="estimated, not counted">{estimate ? `≈ ${amount(estimate.minor, masked)} est. · as of ${estimate.asOf} · ${estimate.source === "MANUAL" ? "your estimate" : "metal price"}` : priceUnavailable ? "Estimate: price unavailable" : "No estimate"}</p>
        {item.recordType === "LIABILITY" && <p className={styles.meta}>The debt itself is real and is counted in your net worth through {paidFrom ?? "its card or loan account"}.</p>}
        {item.treatment === "LOAN" && <p className={styles.meta}>Lent: record repayments under Money Owed to Me.</p>}
        {notices(item).map((n) => <p key={n} className={styles.notice}>{n}</p>)}
        <div className={styles.actions}>
          <Link href="/family" className={styles.link}>Back to Family</Link>
          <Link href={`/family/${item.id}${masked ? "" : "?mask=1"}`} className={styles.link}>{masked ? "Show amounts" : "Hide amounts"}</Link>
        </div>
      </section>

      <Panel title="Details">
        <dl className={styles.dl}>
          <dt>Category</dt><dd>{KIND_LABELS[item.kind]}{qty ? ` · ${qty}` : ""}</dd>
          <dt>Date</dt><dd>{item.purchaseDate}</dd>
          <dt>Amount</dt><dd className={styles.figure}>{amount(item.costMinor, masked)}{item.chargesMinor > 0n ? ` + ${amount(item.chargesMinor, masked)} charges` : ""}</dd>
          <dt>{item.recordType === "LIABILITY" ? "Owed on" : "Paid from"}</dt><dd>{paidFrom ?? "—"}</dd>
          <dt>Booked as</dt><dd>{item.treatment === "LOAN" ? "Money owed to you" : item.expenseAccountCode === "Expenses:Gifts" ? "Gifts" : "Family"}</dd>
          <dt>Invoice / deed</dt><dd>{item.documentRef ? <RevealRef value={item.documentRef} masked={masked} /> : "—"}</dd>
          {item.note && <><dt>Note</dt><dd>{item.note}</dd></>}
        </dl>
        <details className={styles.drawer}>
          <summary>Audit details</summary>
          <ul className={styles.bars} aria-label="Funding transactions">
            {history.map((h) => <li key={h.id}><span>{h.date} · {h.description}</span><span className={styles.muted}>{h.reverses ? "reversal" : h.fingerprint ?? ""}{h.id === item.fundingTxnId ? " · current" : ""}</span></li>)}
          </ul>
        </details>
      </Panel>

      {!item.deleted && !d && <Panel title="Edit">
        <p className={styles.meta}><Link href={`/family/${item.id}`} className={styles.link}>Show amounts to edit</Link></p>
      </Panel>}
      {!item.deleted && d && <>
        <Panel title="Edit">
          <div className="flex flex-wrap gap-2">
            <FormModal label="Edit details" title="Edit details" description="Never changes your balances.">
              <EditForm d={d} relations={RELATION_OPTIONS} kinds={KIND_OPTIONS} today={today} />
            </FormModal>
            <FormModal label="Change payment" title="Change amount, date or account" description="The old payment is reversed and a corrected one recorded.">
              <RepostForm d={d} accounts={accounts} today={today} />
            </FormModal>
          </div>
        </Panel>
      </>}
      <Panel title={item.deleted ? "Restore" : "Remove"}>
        <VoidRestore id={item.id} removed={item.deleted} label={item.description} />
      </Panel>
    </PageShell>
  );
}
