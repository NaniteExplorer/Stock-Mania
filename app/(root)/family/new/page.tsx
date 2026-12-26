import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Page as PageShell, Masthead, Panel } from "@/components/ui/page-shell";
import { todayInIST } from "@/core/time/today";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import RecordForm from "../record-form";
import { KIND_OPTIONS, RELATION_OPTIONS } from "../options";
import styles from "../family.module.css";

export const metadata: Metadata = { title: "Record a family payment" };

export default async function NewFamilyRecordPage() {
  await connection();
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const svc = services().familyHeld;
  const [view, accounts] = await Promise.all([svc.list(userId), svc.payingAccounts(userId)]);
  return (
    <PageShell>
      <Masthead title="Record a family payment" subtitle="Posts the payment to your ledger and files it under Family. Nothing here is added to your net worth except a real debt you owe." />
      <Panel title="Details">
        <p className={styles.meta}><Link href="/family" className={styles.link}>Back to Family</Link></p>
        <RecordForm today={todayInIST().toISO()} relations={RELATION_OPTIONS} kinds={KIND_OPTIONS} names={view.names} accounts={accounts} />
      </Panel>
    </PageShell>
  );
}
