import "server-only";
import { CalendarDate } from "@/core/time";
import { premiumsPaid, type PremiumLink } from "@/domain/insurance-premiums";
import { currentUserId, services } from "@/infra/container";
import type { InsurancePolicy } from "@/domain/insurance";
import { buildInsuranceView, type InsuranceView } from "./insurance-view";

export type InsuranceLoad =
  | { readonly ok: false; readonly failed: string }
  | { readonly ok: true; readonly view: InsuranceView; readonly policies: readonly InsurancePolicy[]; readonly categories: readonly { id: string; name: string }[]; readonly accountsFailed: boolean };

/**
 * Owner-scoped reads shared by the list and the policy page.
 *
 * The Wallet link is read-only: premiums Wallet sync already posted as expenses are
 * attributed to policies for display. Nothing is posted and nothing reaches net worth.
 * A failed ledger read leaves "paid so far" unknown; it never blocks the policies.
 */
export async function loadInsurance(): Promise<InsuranceLoad> {
  const userId = await currentUserId();
  const { clock, repositories } = services();
  const today = CalendarDate.fromUtcInstant(clock.now());

  const [policies, declarations, accounts, walletAccounts] = await Promise.allSettled([
    repositories.insurance.list(userId),
    repositories.insurance.declarations(userId),
    repositories.insurance.expenseAccounts(userId),
    repositories.insurance.walletAccounts(userId),
  ]);
  if (policies.status === "rejected") return { ok: false, failed: "Your policies" };
  if (declarations.status === "rejected") return { ok: false, failed: "Your statements of cover you hold none" };

  const links: PremiumLink[] = policies.value.flatMap((policy, order) => policy.premiumLink === null ? [] : [{
    policyId: policy.id, accountId: policy.premiumLink.accountId, keyword: policy.premiumLink.keyword, currency: policy.currency, order,
  }]);
  const linkIds = [...new Set(links.map((link) => link.accountId))];
  const legs = links.length === 0 ? null
    : await Promise.all([repositories.insurance.expenseLegs(userId, linkIds), repositories.insurance.walletLegs(userId, linkIds)])
      .then(([ledger, wallet]) => [...ledger, ...wallet]).catch(() => null);
  // Wallet insurance accounts are linked in Settings → Wallet sync; here they only name the link.
  const walletNames = walletAccounts.status === "fulfilled" ? walletAccounts.value.map((a) => ({ id: a.id, name: `Wallet · ${a.name}` })) : [];
  const categories = accounts.status === "fulfilled" ? accounts.value : [];
  const expenseAccounts = [...walletNames, ...categories];

  const view = buildInsuranceView(policies.value, declarations.value, today, {
    paid: links.length === 0 ? new Map() : legs === null ? undefined : premiumsPaid(links, legs),
    accountNames: new Map(expenseAccounts.map((account) => [account.id, account.name])),
  });
  return { ok: true, view, policies: policies.value, categories, accountsFailed: accounts.status === "rejected" };
}
