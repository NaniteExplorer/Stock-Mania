import Link from "next/link";
import type { Metadata } from "next";
import { connection } from "next/server";
import { currentUserId, services } from "@/infra/container";
import { Page, Masthead, Panel } from "@/components/ui/page-shell";
import AddPolicyForm from "../add-policy-form";
import { createInsurancePolicyAction } from "../actions";
import styles from "../insurance.module.css";

export const metadata: Metadata = { title: "Add a policy · Insurance" };

/** Adding a policy has its own page; the list keeps one raised action that leads here. */
export default async function NewPolicyPage() {
  await connection();
  const userId = await currentUserId();
  const accounts = await services().repositories.insurance.expenseAccounts(userId).then((value) => ({ ok: true as const, value }), () => ({ ok: false as const, value: [] }));
  return <Page>
    <p className={styles.crumb}><Link href="/insurance" className={styles.inlineLink}>&larr; Insurance</Link></p>
    <Masthead title="Add a policy" />
    <Panel title="Policy" description="Blank sum insured, premium or notice period stays unknown — never zero.">
      <div id="add-policy"><AddPolicyForm action={createInsurancePolicyAction} expenseAccounts={accounts.value} accountsFailed={!accounts.ok} /></div>
    </Panel>
  </Page>;
}
