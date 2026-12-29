/**
 * Cash basis for History (Amendment H10, owner decision 2026-12-29).
 *
 * Every rupee entering the owner's own money accounts is income; every rupee
 * leaving them is expense. A transaction is judged by the net of its postings
 * on own-money accounts: positive → money in, negative → money out, zero → a
 * move between the owner's own accounts (card bill, gold buy, bank → cash).
 *
 * "Own money" = ASSET and LIABILITY accounts the owner holds. Outside the
 * boundary: every INCOME, EXPENSE and EQUITY account (opening balances
 * included), and `Assets:Transfers in Transit` (handled per month, H11).
 *
 * Amendment H12 (owner decision 2026-12-29): `Assets:Receivables` and its
 * children (TDS included) sit INSIDE the boundary for History, although they
 * stay out of net worth. Lending and its repayment are moves of the owner's
 * own money, so they count as neither income nor expense.
 */
import { Currency, Money } from "@/core/money";
import { countsTowardNetWorth, SystemAccountCodes, type AccountTypeName } from "./accounts";

const RECEIVABLES = "Assets:Receivables";

export type PostingSide = "DEBIT" | "CREDIT";

export class CashBoundaryPolicy {
  /** Whether an account is inside the owner's money boundary. */
  isOwnMoney(code: string, type: AccountTypeName): boolean {
    if (type !== "ASSET" && type !== "LIABILITY") return false;
    if (this.isReceivable(code)) return true;
    return countsTowardNetWorth(code);
  }

  /** Money owed to the owner: inside the History cash boundary (H12). */
  isReceivable(code: string): boolean {
    return code === RECEIVABLES || code.startsWith(`${RECEIVABLES}:`);
  }

  /**
   * The effect of one posting on the owner's money: a debit adds (more asset,
   * less debt), a credit subtracts. Zero for accounts outside the boundary.
   */
  effectOf(code: string, type: AccountTypeName, side: PostingSide, amount: Money): Money {
    if (!this.isOwnMoney(code, type)) return Money.zero(amount.currency);
    return side === "DEBIT" ? amount : amount.negated();
  }

  /** Splits one transaction's net effect into money in and money out. */
  classify(net: Money): { income: Money; expense: Money } {
    const zero = Money.zero(net.currency);
    if (net.isPositive) return { income: net, expense: zero };
    if (net.isNegative) return { income: zero, expense: net.negated() };
    return { income: zero, expense: zero };
  }

  /**
   * Whether a posting on this account marks its transaction as one half of a
   * transfer routed through `Assets:Transfers in Transit` (Amendment H11).
   */
  isTransitLeg(code: string): boolean {
    const transit = SystemAccountCodes.transfersInTransit;
    return code === transit || code.startsWith(`${transit}:`);
  }
}

/**
 * Monthly cash-flow totals (Amendment H11, owner decision 2026-12-29).
 *
 * Ordinary transactions are classified one by one. Transactions with a leg on
 * `Assets:Transfers in Transit` are pooled into one bucket per month, and only
 * the bucket's net is classified at month end — so the out-half and in-half of
 * a move between the owner's own accounts cancel, while an unmatched half
 * (money from or to an untracked account) still counts. Known limitation: a
 * pair whose halves fall in different months nets only across those months.
 */
export class MonthlyCashFlowAccumulator {
  private readonly totals = new Map<string, { income: Money; expense: Money }>();
  private readonly transit = new Map<string, Money>();

  constructor(
    private readonly currency: Currency,
    private readonly policy: CashBoundaryPolicy = new CashBoundaryPolicy(),
  ) {}

  /** Adds one transaction's own-money net, in reporting currency. */
  add(month: string, net: Money, touchesTransit: boolean): void {
    if (touchesTransit) {
      this.transit.set(month, (this.transit.get(month) ?? Money.zero(this.currency)).plus(net));
      return;
    }
    this.addClassified(month, net);
  }

  /** Month totals with each month's transit bucket classified once. */
  result(): Map<string, { income: Money; expense: Money }> {
    const out = new Map<string, { income: Money; expense: Money }>();
    for (const [month, t] of this.totals) out.set(month, { ...t });
    for (const [month, net] of this.transit) {
      const split = this.policy.classify(net);
      const t = out.get(month) ?? { income: Money.zero(this.currency), expense: Money.zero(this.currency) };
      out.set(month, { income: t.income.plus(split.income), expense: t.expense.plus(split.expense) });
    }
    return out;
  }

  private addClassified(month: string, net: Money): void {
    const split = this.policy.classify(net);
    const t = this.totals.get(month) ?? { income: Money.zero(this.currency), expense: Money.zero(this.currency) };
    this.totals.set(month, { income: t.income.plus(split.income), expense: t.expense.plus(split.expense) });
  }
}
