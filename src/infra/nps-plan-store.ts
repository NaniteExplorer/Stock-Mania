/**
 * NPS plan columns on deposit_terms (0043, nps-projection.md step 2). Owner-scoped:
 * every query filters by user_id, kind = NPS and live rows.
 */
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import type { NpsPlanStore } from "@/app/nps-projection.usecases";
import { classBpsFromJson, classBpsToJson, NPS_CHOICES, type NpsPlan, type NpsProjectionTier } from "@/domain/nps-projection";
import type { Database } from "./db/client";
import { depositTerms } from "./db/schema";

export class DrizzleNpsPlanStore implements NpsPlanStore {
  constructor(private readonly db: Database) {}

  private scope(userId: UserId) {
    return and(eq(depositTerms.userId, userId.value), eq(depositTerms.kind, "NPS"), isNull(depositTerms.deletedAt));
  }

  async npsTier(userId: UserId, accountId: string): Promise<NpsProjectionTier | null> {
    const [row] = await this.db
      .select({ tier: depositTerms.npsTier })
      .from(depositTerms)
      .where(and(this.scope(userId), eq(depositTerms.accountId, accountId)))
      .limit(1);
    if (!row) return null;
    return row.tier ?? "TIER_I";
  }

  async loadPlans(userId: UserId): Promise<ReadonlyMap<string, NpsPlan>> {
    const rows = await this.db
      .select({
        accountId: depositTerms.accountId,
        choice: depositTerms.npsChoice,
        allocation: depositTerms.npsAllocationJson,
        returns: depositTerms.npsReturnJson,
        targetDate: depositTerms.npsTargetDate,
        subscriber: depositTerms.npsSubscriber,
      })
      .from(depositTerms)
      .where(and(this.scope(userId), isNotNull(depositTerms.npsChoice)));
    const out = new Map<string, NpsPlan>();
    for (const row of rows) {
      if (!row.choice || !NPS_CHOICES.includes(row.choice)) continue;
      out.set(row.accountId, {
        choice: row.choice,
        allocation: row.choice === "ACTIVE" ? classBpsFromJson(row.allocation) : null,
        returns: classBpsFromJson(row.returns),
        targetDate: row.targetDate ? CalendarDate.parse(row.targetDate) : null,
        subscriber: row.subscriber === "GOVT" ? "GOVT" : "NON_GOVT",
      });
    }
    return out;
  }

  async savePlan(userId: UserId, accountId: string, plan: NpsPlan | null): Promise<void> {
    await this.db
      .update(depositTerms)
      .set({
        npsChoice: plan?.choice ?? null,
        npsAllocationJson: plan && plan.choice === "ACTIVE" ? classBpsToJson(plan.allocation) : null,
        npsReturnJson: plan ? classBpsToJson(plan.returns) : null,
        npsTargetDate: plan?.targetDate ? plan.targetDate.toString() : null,
        npsSubscriber: plan?.subscriber ?? null,
        updatedAt: new Date(),
      })
      .where(and(this.scope(userId), eq(depositTerms.accountId, accountId)));
  }
}
