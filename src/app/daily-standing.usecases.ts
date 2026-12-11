import type { Clock, UserId } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import { Count } from "@/core/units";
import type { RecordDailyStandingTier } from "./standing-tier.usecases";

/** All owners, independent of whether they have market instruments. */
export interface StandingSnapshotOwners {
  listUserIds(): Promise<readonly UserId[]>;
}

export interface DailyStandingReport {
  readonly day: string;
  readonly recorded: Count;
  readonly alreadyRecorded: Count;
  readonly refused: Count;
  readonly failed: Count;
}

/** One reporting date for a whole run, with independent owner failures and safe totals. */
export class RunDailyStandingSnapshots {
  constructor(
    private readonly owners: StandingSnapshotOwners,
    private readonly recorder: (userId: UserId) => Pick<RecordDailyStandingTier, "execute">,
    private readonly clock: Clock,
  ) {}

  async execute(): Promise<DailyStandingReport> {
    const today = CalendarDate.parse(this.clock.today());
    const owners = await this.owners.listUserIds();
    let recorded = 0, alreadyRecorded = 0, refused = 0, failed = 0;
    for (const userId of owners) {
      try {
        const result = await this.recorder(userId).execute({ userId, today });
        if (!result.ok) failed += 1;
        else if (result.value.state === "recorded") recorded += 1;
        else if (result.value.state === "already-recorded") alreadyRecorded += 1;
        else refused += 1;
      } catch {
        // One owner's read/write outage must not prevent every other daily snapshot.
        failed += 1;
      }
    }
    return Object.freeze({ day: today.toISO(), recorded: Count(recorded), alreadyRecorded: Count(alreadyRecorded), refused: Count(refused), failed: Count(failed) });
  }
}
