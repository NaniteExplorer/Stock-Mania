import { UserId } from "@/core/kernel";
import type { StandingSnapshotOwners } from "@/app/daily-standing.usecases";
import type { Database } from "./db/client";
import { users } from "./db/schema";

/** No instrument join: an owner with only bank accounts still has standing history. */
export class DrizzleStandingSnapshotOwners implements StandingSnapshotOwners {
  constructor(private readonly db: Database) {}

  async listUserIds(): Promise<readonly UserId[]> {
    const rows = await this.db.select({ id: users.id }).from(users).orderBy(users.id);
    return rows.map((row) => UserId.from(row.id));
  }
}
