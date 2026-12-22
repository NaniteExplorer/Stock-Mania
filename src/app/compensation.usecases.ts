/**
 * Career compensation use cases (CC-4). Validation failures and not-found are values;
 * the owner always comes from the session, never from input. Reference record only:
 * nothing here touches the ledger (D-CC1).
 */
import { AppError, Err, Ok, ValidationError, newUuid, type Result, type UseCase, type UserId } from "@/core/kernel";
import {
  CompensationRevision, Employment,
  type CompensationRepository, type CompensationRevisionFields, type CompensationWriter, type EmploymentFields,
} from "@/domain/compensation";

async function attempt<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return Ok(await work());
  } catch (error) {
    if (error instanceof AppError) return Err(error);
    if (error instanceof RangeError) return Err(new ValidationError(error.message));
    throw error;
  }
}

export interface CareerTimeline {
  readonly employments: readonly Employment[];
  readonly revisions: readonly CompensationRevision[];
  /** Pairs of overlapping employments: allowed, but shown as a warning (D-CC10). */
  readonly overlaps: readonly (readonly [string, string])[];
}

export class GetCareerTimeline implements UseCase<{ userId: UserId }, CareerTimeline> {
  constructor(private readonly repository: CompensationRepository) {}

  async execute(input: { userId: UserId }): Promise<Result<CareerTimeline>> {
    return attempt(async () => {
      const [employments, revisions] = await Promise.all([this.repository.employments(input.userId), this.repository.revisions(input.userId)]);
      const live = new Set(employments.map((e) => e.id));
      const overlaps: (readonly [string, string])[] = [];
      employments.forEach((a, i) => employments.slice(i + 1).forEach((b) => { if (a.overlaps(b)) overlaps.push([a.id, b.id] as const); }));
      return { employments, revisions: revisions.filter((r) => live.has(r.employmentId)), overlaps };
    });
  }
}

export class SaveEmployment implements UseCase<{ userId: UserId; id: string | null; fields: Omit<EmploymentFields, "id"> }, { id: string }> {
  constructor(private readonly writer: CompensationWriter) {}

  execute(input: { userId: UserId; id: string | null; fields: Omit<EmploymentFields, "id"> }): Promise<Result<{ id: string }>> {
    return attempt(async () => {
      const employment = new Employment({ ...input.fields, id: input.id ?? newUuid() });
      await (input.id === null ? this.writer.createEmployment(input.userId, employment) : this.writer.updateEmployment(input.userId, employment));
      return { id: employment.id };
    });
  }
}

export class SaveRevision implements UseCase<{ userId: UserId; id: string | null; fields: Omit<CompensationRevisionFields, "id"> }, { id: string }> {
  constructor(private readonly writer: CompensationWriter) {}

  execute(input: { userId: UserId; id: string | null; fields: Omit<CompensationRevisionFields, "id"> }): Promise<Result<{ id: string }>> {
    return attempt(async () => {
      const revision = new CompensationRevision({ ...input.fields, id: input.id ?? newUuid() });
      await (input.id === null ? this.writer.createRevision(input.userId, revision) : this.writer.updateRevision(input.userId, revision));
      return { id: revision.id };
    });
  }
}

export type CareerTarget = "employment" | "revision";

/** Tombstone or restore one employment or revision. */
export class ChangeCareerRecordState implements UseCase<{ userId: UserId; target: CareerTarget; id: string; restore: boolean }, { id: string }> {
  constructor(private readonly writer: CompensationWriter) {}

  execute(input: { userId: UserId; target: CareerTarget; id: string; restore: boolean }): Promise<Result<{ id: string }>> {
    const verbs = {
      employment: { remove: (u: UserId, id: string) => this.writer.tombstoneEmployment(u, id), restore: (u: UserId, id: string) => this.writer.restoreEmployment(u, id) },
      revision: { remove: (u: UserId, id: string) => this.writer.tombstoneRevision(u, id), restore: (u: UserId, id: string) => this.writer.restoreRevision(u, id) },
    }[input.target];
    return attempt(async () => {
      await (input.restore ? verbs.restore : verbs.remove)(input.userId, input.id);
      return { id: input.id };
    });
  }
}
