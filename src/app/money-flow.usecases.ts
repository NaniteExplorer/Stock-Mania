/**
 * "Where it went" read model (earnings-money-flow.md step 5, D-MF2 exception).
 *
 * Gathers the owner's journal entries, the ledger principal aggregate and
 * Wallet-linked insurance premiums, then hands plain inputs to the pure
 * `moneyFlow`. Read-only. Wired only into the Earnings Overview; nothing in net
 * worth, ratings, standing or projections may import it (isolation spec).
 * The owner always comes from the authenticated context.
 */
import type { UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import { effectiveNet, type MoneyJournalRepository } from "@/domain/money-journal";
import { moneyFlow, type FlowJournalEntry, type FlowPremium, type MoneyFlow, type MoneyFlowLedgerReader } from "@/domain/money-flow";
import { premiumsPaid, type ExpenseLeg, type PremiumLink } from "@/domain/insurance-premiums";
import type { Currency } from "@/core/money";

/** The slice of the insurance repository the flow needs. */
export interface PremiumSource {
  list(userId: UserId): Promise<readonly { readonly id: string; readonly currency: Currency; readonly premiumLink: { readonly accountId: string; readonly keyword: string | null } | null }[]>;
  expenseLegs(userId: UserId, accountIds: readonly string[]): Promise<readonly ExpenseLeg[]>;
  walletLegs(userId: UserId, linkIds: readonly string[]): Promise<readonly ExpenseLeg[]>;
}

export type MoneyFlowResult =
  | { readonly ok: true; readonly flow: MoneyFlow; /** Premiums could not be read; the flow is shown without them, said aloud. */ readonly premiumsUnavailable: boolean }
  | { readonly ok: false; readonly reason: string };

export class MoneyFlowQuery {
  constructor(
    private readonly journal: Pick<MoneyJournalRepository, "list">,
    private readonly ledger: MoneyFlowLedgerReader,
    private readonly insurance: PremiumSource,
  ) {}

  async execute({ userId, asOf }: { userId: UserId; asOf: CalendarDate }): Promise<MoneyFlowResult> {
    let entries, ledger;
    try {
      [entries, ledger] = await Promise.all([this.journal.list(userId), this.ledger.flowRows(userId, asOf)]);
    } catch {
      return { ok: false, reason: "Your journal or ledger could not be read just now." };
    }
    let premiums: FlowPremium[] = [];
    let premiumsUnavailable = false;
    try {
      premiums = await this.premiums(userId);
    } catch {
      premiumsUnavailable = true;
    }
    const journal: FlowJournalEntry[] = entries.map((e) => ({
      id: e.id, occurredOn: e.occurredOn, direction: e.direction, category: e.category, title: e.title,
      amount: e.direction === "IN" ? effectiveNet(e) : e.gross, physicalAssetId: e.physicalAssetId,
    }));
    const flow = moneyFlow({ journal, ledger: ledger.rows, premiums, hasLedgerLoans: ledger.hasLoans, skippedOtherCurrency: ledger.skippedOtherCurrency }, asOf);
    return { ok: true, flow, premiumsUnavailable };
  }

  private async premiums(userId: UserId): Promise<FlowPremium[]> {
    const policies = await this.insurance.list(userId);
    const links: PremiumLink[] = policies.flatMap((p, order) => p.premiumLink === null ? [] : [{ policyId: p.id, accountId: p.premiumLink.accountId, keyword: p.premiumLink.keyword, currency: p.currency, order }]);
    if (links.length === 0) return [];
    const ids = [...new Set(links.map((l) => l.accountId))];
    const [ledgerLegs, walletLegs] = await Promise.all([this.insurance.expenseLegs(userId, ids), this.insurance.walletLegs(userId, ids)]);
    return [...premiumsPaid(links, [...ledgerLegs, ...walletLegs]).values()].flatMap((p) => p.payments.map((leg) => ({ on: leg.on, amount: leg.amount })));
  }
}
