/**
 * F36 (interim, until P10 item 4 lands): a schedule posts cash with no units, so it
 * must never point at an instrument holding account. A cash credit there with no lot
 * splits the ledger balance from the lot valuation. Pure, so it can be tested.
 */
export interface TargetAccount {
  readonly id: string;
  readonly name: string;
  readonly isSystem: boolean;
  readonly typeName: string;
}

// Batch J2: the refusal now lives with the use case that enforces it.
export { HOLDING_ACCOUNT_REFUSAL } from "@/app/investment-plans.usecases";

/** P10-4: the instruments a SIP can buy units of. */
export const SIP_FUND_KINDS: ReadonlySet<string> = new Set(["MUTUAL_FUND", "INDEX_FUND", "LIQUID_FUND", "ETF"]);

export function sipFundOptions(
  instruments: readonly { readonly id: string; readonly name: string; readonly kind: string }[],
): { id: string; name: string }[] {
  return instruments.filter((i) => SIP_FUND_KINDS.has(i.kind)).map((i) => ({ id: i.id, name: i.name }));
}

export function scheduleTargetAccounts(
  accounts: readonly TargetAccount[],
  holdingAccountIds: ReadonlySet<string>,
): { id: string; name: string }[] {
  return accounts
    .filter((a) => a.typeName === "ASSET" && !a.isSystem && !holdingAccountIds.has(a.id))
    .map((a) => ({ id: a.id, name: a.name }));
}

export function isHoldingAccount(accountId: string, holdingAccountIds: ReadonlySet<string>): boolean {
  return holdingAccountIds.has(accountId);
}
