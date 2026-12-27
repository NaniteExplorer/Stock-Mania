import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { moneyJournalServices } from "@/infra/money-journal-wiring";
import { buildCyclesList, parseSpendRange, rangeBounds } from "./cycles-model";
import { CyclesScreen } from "./cycles-view";

export const metadata: Metadata = { title: "Salary cycles" };

/** Salary-to-salary cycles (P12). Journal figures beside read-only book net worth; never summed. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const params = await searchParams;
  const masked = params.mask === "1";
  const { userId, clock, cycles } = await moneyJournalServices();
  const range = parseSpendRange(params);
  const view = await cycles.execute({ userId, asOf: CalendarDate.parse(clock.today()), range: rangeBounds(range) });
  return <CyclesScreen view={buildCyclesList(view, masked, range)} />;
}
