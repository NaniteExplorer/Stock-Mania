import { FormModal } from "@/components/ui/form-modal";
import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Button } from "@/components/ui/button";
import AddPolicyForm from "../add-policy-form";
import DeletePolicyForm from "../delete-policy-form";
import { deleteInsurancePolicyAction, updateInsurancePolicyAction } from "../actions";
import { InsuranceReadError, PolicyDetailScreen } from "../insurance-screen";
import { loadInsurance } from "../load-insurance";
import { initialOf } from "../policy-initial";

export const metadata: Metadata = { title: "Policy · Insurance" };

type Props = { params: Promise<{ policyId: string }> };

/** One policy: overview, payments, plan details and manage. Owner scope comes from the shared loader. */
export default async function PolicyPage({ params }: Props) {
  await connection();
  const { policyId } = await params;
  const load = await loadInsurance();
  if (!load.ok) return <InsuranceReadError failed={load.failed} retry={<Button asChild variant="outline"><Link href={`/insurance/${encodeURIComponent(policyId)}`}>Retry</Link></Button>} />;
  const policy = load.policies.find((p) => p.id === policyId);
  const row = load.view.policies.find((p) => p.id === policyId);
  if (!policy || !row) notFound();
  return <PolicyDetailScreen row={row} manage={<>
    <FormModal label="Edit policy" title="Edit policy"><AddPolicyForm action={updateInsurancePolicyAction} initial={initialOf(policy)} /></FormModal>
    <DeletePolicyForm action={deleteInsurancePolicyAction} policyId={policy.id} name={policy.insurer} />
  </>} />;
}
