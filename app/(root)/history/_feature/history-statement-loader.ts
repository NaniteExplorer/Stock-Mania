import type { UserId } from "@/core/kernel";
import { DateRange } from "@/core/time";
import type { BalanceQuery } from "@/domain/transactions";
import type { HistoryPeriod } from "../_model/history-period-selection";
import { HistoryStatementBuilder, type HistoryStatementLedger } from "../_model/history-statement-builder";

/**
 * The one read path for a History window — the page, its comparison window and
 * the CSV export all load through here, so they cannot disagree. Read-only.
 *
 * Money flow only (H9), cash basis (H10): money in and out of the owner's own
 * accounts per calendar month of the window (`BalanceQuery.monthlyCashFlows`).
 * History shows no worth figure; Net and Total worth live on /worth.
 */
export class HistoryStatementLoader {
  constructor(
    private readonly balances: Pick<BalanceQuery, "monthlyCashFlows">,
    private readonly builder: HistoryStatementBuilder = new HistoryStatementBuilder(),
  ) {}

  async load(userId: UserId, period: HistoryPeriod): Promise<HistoryStatementLedger> {
    const flows = await this.balances.monthlyCashFlows(userId, DateRange.of(period.start, period.asOf));
    return this.builder.ledger(this.monthKeys(period), flows);
  }

  /** Every `YYYY-MM` from the window's first month to its last, oldest first. */
  monthKeys(period: HistoryPeriod): string[] {
    const first = period.start.startOfMonth();
    const keys: string[] = [];
    for (let index = 0; index < period.months; index += 1) {
      const key = first.plusMonths(index).toMonthKey();
      keys.push(key);
      if (key === period.toMonth) break;
    }
    return keys;
  }
}
