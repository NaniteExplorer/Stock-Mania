import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { moneyJournalServices } from "@/infra/money-journal-wiring";
import { buildCycleDetail } from "../cycles-model";
import { CycleDetailScreen } from "../cycles-view";

export const metadata: Metadata = { title: "Salary cycle" };

/** One cycle by its opening salary date. Unknown or another owner's key → not found (P12-AC13). */
export default async function Page({ params, searchParams }: {
  params: Promise<{ start: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const [{ start }, search] = await Promise.all([params, searchParams]);
  const { userId, clock, cycles } = await moneyJournalServices();
  const detail = await cycles.detail({ userId, asOf: CalendarDate.parse(clock.today()), key: start });
  if (!detail) notFound();
  return <CycleDetailScreen view={buildCycleDetail(detail, search.mask === "1")} />;
}
