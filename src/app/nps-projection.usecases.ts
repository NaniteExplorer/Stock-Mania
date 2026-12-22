/**
 * NPS plan and corpus estimate use cases (nps-projection.md, step 4).
 *
 * Kept out of ListDeposits on purpose (least invasive): the deposits page calls
 * `GetNpsProjections` alongside `listDeposits`. Positions come through
 * `NpsPositionSource`, which the container adapts from ListDeposits so the current
 * value and SIP are exactly what the page already shows.
 *
 * Owner scoping: every read and write takes the session `userId`; the store only
 * touches `deposit_terms` rows of that user with kind NPS, so another user's
 * account id reads as "not found".
 *
 * Date of birth is NOT stored here: it already lives in `owner_profiles.born_on`
 * (task 4.1; `SetDateOfBirth`, settings page). This reads it via OwnerProfileStore.
 */
import { Err, NotFoundError, Ok, ValidationError, type Result, type UseCase, type UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { AccountId } from "@/domain/accounts";
import { NationalPensionSystem } from "@/domain/deposits";
import type { SipConfig } from "@/domain/scheme-contribution";
import {
  monthlyEquivalent,
  projectNps,
  validateNpsPlan,
  type NpsPlan,
  type NpsProjection,
  type NpsProjectionTier,
} from "@/domain/nps-projection";
import type { OwnerProfileStore } from "@/app/projection.usecases";
import type { ListDeposits } from "@/app/lending.usecases";

export interface NpsPlanStore {
  /** The tier of a live NPS deposit owned by `userId`, or null (not found / not NPS / other user). */
  npsTier(userId: UserId, accountId: string): Promise<NpsProjectionTier | null>;
  /** Saved plans by account id (rows with a choice only). */
  loadPlans(userId: UserId): Promise<ReadonlyMap<string, NpsPlan>>;
  /** Null clears the plan (all five columns). */
  savePlan(userId: UserId, accountId: string, plan: NpsPlan | null): Promise<void>;
}

export interface NpsPositionView {
  readonly accountId: string;
  readonly name: string;
  readonly tier: NpsProjectionTier;
  /** As ListDeposits values it (cost until NAVs; never an estimate). */
  readonly currentValue: Money;
  readonly sip: SipConfig | null;
}

export interface NpsPositionSource {
  npsPositions(userId: UserId, asOf: CalendarDate): Promise<readonly NpsPositionView[]>;
}

/** Adapter: NPS positions out of the existing ListDeposits output. */
export function npsPositionsFrom(list: ListDeposits): NpsPositionSource {
  return {
    async npsPositions(userId, asOf) {
      const result = await list.execute({ userId, asOf });
      if (!result.ok) return [];
      return result.value.positions
        .filter((p) => p.deposit instanceof NationalPensionSystem)
        .map((p) => ({
          accountId: p.deposit.id.value,
          name: p.deposit.displayName,
          tier: (p.deposit as NationalPensionSystem).terms.tier as NpsProjectionTier,
          currentValue: p.value,
          sip: p.scheme?.sip ?? null,
        }));
    },
  };
}

/** The SIP segment in force on `asOf` (started, not ended), as a monthly amount; zero when none. */
export function monthlySipOn(sip: SipConfig | null, asOf: CalendarDate, currency: Money["currency"]): Money {
  if (!sip) return Money.zero(currency);
  const live = sip.segments.filter((s) => s.startOn.isOnOrBefore(asOf) && (s.endOn === null || s.endOn.isOnOrAfter(asOf)));
  const seg = live[live.length - 1];
  return seg ? monthlyEquivalent(seg.amount, seg.frequency ?? "MONTHLY") : Money.zero(currency);
}

/* ═══ SetNpsPlan ═══════════════════════════════════════════════════════ */

export interface SetNpsPlanInput {
  userId: UserId;
  accountId: AccountId;
  /** Null clears the plan (no projection). */
  plan: NpsPlan | null;
}

export class SetNpsPlan implements UseCase<SetNpsPlanInput, { plan: NpsPlan | null }> {
  constructor(private readonly store: NpsPlanStore) {}

  async execute(input: SetNpsPlanInput): Promise<Result<{ plan: NpsPlan | null }>> {
    const tier = await this.store.npsTier(input.userId, input.accountId.value);
    if (!tier) return Err(new NotFoundError("NPS account", input.accountId.value));
    if (input.plan) {
      const errors = validateNpsPlan(input.plan, tier);
      if (input.plan.targetDate && tier === "TIER_I") errors.targetDate = ["Tier I is locked to age 60; a target date applies to Tier II only."];
      if (Object.keys(errors).length > 0) return Err(new ValidationError("Check the NPS plan.", errors));
    }
    await this.store.savePlan(input.userId, input.accountId.value, input.plan);
    return Ok({ plan: input.plan });
  }
}

/* ═══ GetNpsProjections ════════════════════════════════════════════════ */

export interface NpsProjectionItem {
  readonly accountId: string;
  readonly name: string;
  readonly tier: NpsProjectionTier;
  readonly plan: NpsPlan | null;
  readonly currentValue: Money;
  readonly monthlySip: Money;
  /** `no-plan` when the account has no investment choice saved. */
  readonly projection: NpsProjection | { readonly status: "no-plan" };
}

export interface GetNpsProjectionsOutput {
  readonly bornOn: CalendarDate | null;
  readonly items: readonly NpsProjectionItem[];
}

export class GetNpsProjections implements UseCase<{ userId: UserId; asOf: CalendarDate }, GetNpsProjectionsOutput> {
  constructor(
    private readonly positions: NpsPositionSource,
    private readonly store: NpsPlanStore,
    private readonly profiles: OwnerProfileStore,
  ) {}

  async execute(input: { userId: UserId; asOf: CalendarDate }): Promise<Result<GetNpsProjectionsOutput>> {
    const [positions, plans, bornOn] = await Promise.all([
      this.positions.npsPositions(input.userId, input.asOf),
      this.store.loadPlans(input.userId),
      this.profiles.bornOn(input.userId),
    ]);
    const items = positions.map((p): NpsProjectionItem => {
      const plan = plans.get(p.accountId) ?? null;
      const monthlySip = monthlySipOn(p.sip, input.asOf, p.currentValue.currency);
      return {
        accountId: p.accountId,
        name: p.name,
        tier: p.tier,
        plan,
        currentValue: p.currentValue,
        monthlySip,
        projection: plan
          ? projectNps({ tier: p.tier, currentValue: p.currentValue, monthlySip, bornOn, asOf: input.asOf, plan })
          : { status: "no-plan" },
      };
    });
    return Ok({ bornOn, items });
  }
}
