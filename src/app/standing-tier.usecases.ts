/**
 * Recording the tier shown (tier history, support for task 3.4 hysteresis).
 *
 * `RecordStandingTier` is the explicit repair/upsert path into tier history; the
 * scheduled `RecordDailyStandingTier` uses first-record-wins insertion. Each is an
 * explicit call: rendering `/standing` reads the previous tier but never records
 * one. It is server-action-free — it takes the owner id as input, so a system
 * caller (the cron route's per-user loop) can run it; the container builds it as
 * `services().standing.recordTier(userId)`.
 *
 * It scores exactly as the page does — `StandingMeasurements` (whose `previous`
 * is the latest record strictly before today) into `scoreCard` — so the tier it
 * remembers is the tier the screen shows that day. A refused composite records
 * nothing: a refusal is not a tier.
 *
 * The authenticated daily scheduler invokes `RecordDailyStandingTier`. See
 * `_architecture/requirements/standing-screen.md` § "Tier history".
 */

import { Ok, type AppError, type Result, type UseCase, type UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import { scoreCard } from "@/domain/scoring/score-card";
import { tierRecord, type DailyTierHistoryWriter, type TierHistoryReader, type TierHistoryWriter, type TierRecord } from "@/domain/scoring/tier-history";
import type { StandingMeasurements } from "./standing.usecases";

export interface RecordStandingTierInput {
  readonly userId: UserId;
  readonly today: CalendarDate;
}

export type RecordStandingTierOutput =
  | { readonly state: "recorded"; readonly record: TierRecord }
  | { readonly state: "not-recorded"; readonly reason: string };

export class RecordStandingTier implements UseCase<RecordStandingTierInput, RecordStandingTierOutput> {
  constructor(
    private readonly measurements: Pick<StandingMeasurements, "execute">,
    private readonly writer: TierHistoryWriter,
  ) {}

  async execute({ userId, today }: RecordStandingTierInput): Promise<Result<RecordStandingTierOutput, AppError>> {
    const result = await this.measurements.execute({ userId, today });
    if (!result.ok) return result;
    const { measurements, facts, previous } = result.value;
    const card = scoreCard(measurements, facts, previous);
    if (card.composite.state !== "scored" || card.tier === null) {
      return Ok(Object.freeze({ state: "not-recorded" as const, reason: "The composite is refused, so there is no tier to remember." }));
    }
    // A provisional tier is shown, never remembered: hysteresis works on firm tiers only.
    if (card.provisional.length > 0) return Ok(Object.freeze({ state: "not-recorded" as const, reason: "The tier is provisional, so it is not remembered." }));
    const record = tierRecord(today, card.tier, card.composite.score);
    await this.writer.record(userId, record);
    return Ok(Object.freeze({ state: "recorded" as const, record }));
  }
}

export type RecordDailyStandingTierOutput = RecordStandingTierOutput | { readonly state: "already-recorded" };

/** Scheduled first-record-wins path; the explicit repair/upsert use case stays separate. */
export class RecordDailyStandingTier implements UseCase<RecordStandingTierInput, RecordDailyStandingTierOutput> {
  constructor(
    private readonly measurements: Pick<StandingMeasurements, "execute">,
    private readonly writer: DailyTierHistoryWriter,
    private readonly history: TierHistoryReader,
  ) {}

  async execute({ userId, today }: RecordStandingTierInput): Promise<Result<RecordDailyStandingTierOutput, AppError>> {
    // Retries skip expensive measurement reads for owners already completed today.
    // The atomic unique insert still decides concurrent first attempts below.
    const latest = await this.history.latestBefore(userId, today.plusDays(1));
    if (latest?.on.equals(today)) return Ok(Object.freeze({ state: "already-recorded" as const }));
    const result = await this.measurements.execute({ userId, today });
    if (!result.ok) return result;
    const { measurements, facts, previous } = result.value;
    const card = scoreCard(measurements, facts, previous);
    if (card.composite.state !== "scored" || card.tier === null) {
      return Ok(Object.freeze({ state: "not-recorded" as const, reason: "The composite is refused, so there is no tier to remember." }));
    }
    // A provisional tier is shown, never remembered: hysteresis works on firm tiers only.
    if (card.provisional.length > 0) return Ok(Object.freeze({ state: "not-recorded" as const, reason: "The tier is provisional, so it is not remembered." }));
    const record = tierRecord(today, card.tier, card.composite.score);
    const inserted = await this.writer.recordIfAbsent(userId, record);
    return Ok(inserted ? Object.freeze({ state: "recorded" as const, record }) : Object.freeze({ state: "already-recorded" as const }));
  }
}
