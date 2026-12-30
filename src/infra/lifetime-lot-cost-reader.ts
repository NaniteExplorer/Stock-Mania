/**
 * Lifetime cost-in: every lot ever acquired, open or closed (investments-v3, AC2).
 *
 * Reuses the lot mapper, so a legacy row without `cost_minor` is rebuilt exactly as the
 * lot repository rebuilds it. Voided buys are tombstoned (`deleted_at`) and left out.
 * Owner-scoped. Reads only.
 */
import { and, asc, eq, isNull, lte } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import type { LifetimeLotCostReader, LotCostIn } from "@/app/investment-returns.usecases";
import type { Database } from "./db/client";
import { lots } from "./db/schema";
import { LotMapper } from "./repositories";

export class DrizzleLifetimeLotCostReader implements LifetimeLotCostReader {
  constructor(private readonly db: Database) {}

  async costInByInstrument(userId: UserId, through: CalendarDate): Promise<ReadonlyMap<string, readonly LotCostIn[]>> {
    const rows = await this.db
      .select()
      .from(lots)
      .where(and(eq(lots.userId, userId.value), isNull(lots.deletedAt), lte(lots.acquiredOn, through.toISO())))
      .orderBy(asc(lots.acquiredOn));
    const byInstrument = new Map<string, LotCostIn[]>();
    for (const row of rows) {
      const lot = LotMapper.toDomain(row);
      const entry: LotCostIn = Object.freeze({
        lotId: lot.id.value,
        instrumentId: row.instrumentId,
        acquiredOn: lot.acquiredOn,
        costIn: lot.props.cost.plus(lot.props.buyCharges),
        openCost: lot.remainingCost.plus(lot.remainingCharges),
      });
      const list = byInstrument.get(row.instrumentId) ?? [];
      list.push(entry);
      byInstrument.set(row.instrumentId, list);
    }
    return byInstrument;
  }
}
