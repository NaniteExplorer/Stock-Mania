import type { Metadata } from "next";
import { connection } from "next/server";
import { currentUserId, services } from "@/infra/container";
import { getCurrentSession } from "@/infra/auth/session";
import { buildActivityView } from "./activity-model";
import { ActivityEmpty, ActivityScreen } from "./activity-view";
import { ActivityFeedFilter, ActivityFeedQueryParser } from "./_model/activity-feed-filter";
import RowActions from "./row-actions";

export const metadata: Metadata = { title: "Activity" };

/**
 * Every change in the 30-day window, one row per request, with Undo/Redo (DESIGN §9e).
 * Search params: `range=today|7d|30d` (default 30d) or `from`/`to` (YYYY-MM-DD, clamped
 * to the window), and `source=all|you|wallet|settings`.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const userId = await currentUserId();
  const session = await getCurrentSession();
  const { activity, clock } = services();
  const result = await activity.list.execute({ userId, sessionId: session?.session?.id ?? "" });
  if (result.rows.length === 0) return <ActivityEmpty />;

  const now = clock.now();
  const filter = new ActivityFeedFilter();
  const query = new ActivityFeedQueryParser().parse(await searchParams, now);
  const inRange = filter.within(result.rows, query);
  const visible = filter.bySource(inRange, query.source);
  const view = buildActivityView({ ...result, rows: visible }, now);
  const byId = new Map(visible.map((r) => [r.requestId, r]));
  return <ActivityScreen
    view={view}
    feed={{ query, counts: filter.counts(inRange), summary: filter.summary(inRange, now) }}
    actions={(id) => {
      const row = byId.get(id)!;
      return <RowActions requestId={id} undo={row.undo} redo={row.redo}
        sourceOwned={row.sourceOwned} settings={filter.sourceOf(row) === "settings"} />;
    }} />;
}
