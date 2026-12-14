import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { premiumsPaid, type PremiumLink } from "@/domain/insurance-premiums";
import { currentUserId, services } from "@/infra/container";
import { Button } from "@/components/ui/button";
import { InsuranceReadError, InsuranceScreen } from "./insurance-screen";
import { buildInsuranceView } from "./insurance-view";
import AddPolicyForm from "./add-policy-form";
import { createInsurancePolicyAction } from "./actions";

export const metadata: Metadata = { title: "Insurance" };

/**
 * Orchestration only: owner-scoped reads, one pure view model, one screen.
 *
 * The Wallet link is read-only: premiums Wallet sync already posted as expenses are
 * attributed to policies for display. Nothing is posted and nothing reaches net worth.
 * A failed ledger read leaves "paid so far" unknown; it never blocks the policies.
 */
export default async function Page() {
  await connection();
  const userId = await currentUserId();
  const { clock, repositories } = services();
  const today = CalendarDate.fromUtcInstant(clock.now());

  const [policies, declarations, accounts, walletAccounts] = await Promise.allSettled([
    repositories.insurance.list(userId),
    repositories.insurance.declarations(userId),
    repositories.insurance.expenseAccounts(userId),
    repositories.insurance.walletAccounts(userId),
  ]);
  const retry = <Button asChild variant="outline"><a href="/insurance">Retry</a></Button>;
  if (policies.status === "rejected") return <InsuranceReadError failed="Your policies" retry={retry} />;
  if (declarations.status === "rejected") return <InsuranceReadError failed="Your statements of cover you hold none" retry={retry} />;

  const links: PremiumLink[] = policies.value.flatMap((policy, order) => policy.premiumLink === null ? [] : [{
    policyId: policy.id, accountId: policy.premiumLink.accountId, keyword: policy.premiumLink.keyword, currency: policy.currency, order,
  }]);
  const linkIds = [...new Set(links.map((link) => link.accountId))];
  const legs = links.length === 0 ? null
    : await Promise.all([repositories.insurance.expenseLegs(userId, linkIds), repositories.insurance.walletLegs(userId, linkIds)])
      .then(([ledger, wallet]) => [...ledger, ...wallet]).catch(() => null);
  // Wallet insurance accounts are linked in Settings → Wallet sync → Manage connections; here they only name the link.
  const walletNames = walletAccounts.status === "fulfilled" ? walletAccounts.value.map((a) => ({ id: a.id, name: `Wallet · ${a.name}` })) : [];
  const categories = accounts.status === "fulfilled" ? accounts.value : [];
  const expenseAccounts = [...walletNames, ...categories];

  const view = buildInsuranceView(policies.value, declarations.value, today, {
    paid: links.length === 0 ? new Map() : legs === null ? undefined : premiumsPaid(links, legs),
    accountNames: new Map(expenseAccounts.map((account) => [account.id, account.name])),
  });
  return <InsuranceScreen view={view} addForm={
    <AddPolicyForm action={createInsurancePolicyAction} expenseAccounts={categories} accountsFailed={accounts.status === "rejected"} />
  } />;
}
