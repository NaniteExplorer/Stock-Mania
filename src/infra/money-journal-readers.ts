/**
 * Read-only adapters for the salary-cycle view (lifetime-money-journal.md P12-AC7..AC9).
 *
 * - Net worth: the composition root passes the ledger's balance query (the SQL path of
 *   `BalanceCalculator.netWorthAsOf`, book value: assets − liabilities). This file only
 *   adds the first-activity date, so a cycle before any account transaction reads unknown.
 * - Family register: adapted in the composition root (`container.ts`) from the register's own
 *   repository, because the register is an import-graph island; never added to journal totals (D-MJ10).
 *
 * Nothing in this file inserts, updates or deletes anything.
 */
import { and, eq, isNull, min } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import type { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { CycleNetWorthReader } from "@/app/money-journal.usecases";
import type { Database } from "./db/client";
import { transactions } from "./db/schema";

/** The ledger's book-net-worth read, structurally typed so this module imports no ledger code. */
export interface BookNetWorthSource {
  totals(userId: UserId, asOf: CalendarDate): Promise<{ netWorth: Money }>;
}

export class DrizzleCycleNetWorthReader implements CycleNetWorthReader {
  constructor(private readonly db: Database, private readonly source: BookNetWorthSource) {}

  async firstActivityOn(userId: UserId): Promise<CalendarDate | null> {
    const [row] = await this.db
      .select({ first: min(transactions.txnDate) })
      .from(transactions)
      .where(and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt), eq(transactions.isForecast, false)));
    return row?.first ? CalendarDate.parse(row.first) : null;
  }

  async netWorthAsOf(userId: UserId, asOf: CalendarDate): Promise<Money> {
    return (await this.source.totals(userId, asOf)).netWorth;
  }
}
