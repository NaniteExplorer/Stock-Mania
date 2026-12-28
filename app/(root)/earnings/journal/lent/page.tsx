import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { moneyJournalServices } from "@/infra/money-journal-wiring";
import { buildLentView } from "./lent-model";
import { LentScreen } from "./lent-view";

export const metadata: Metadata = { title: "Lent money" };

/** Lent money (lent-money-and-gadgets.md): journal `lent` entries grouped by person. Journal only. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const params = await searchParams;
  const { userId, clock, lent } = await moneyJournalServices();
  const book = await lent.execute({ userId });
  return <LentScreen view={buildLentView(book, CalendarDate.parse(clock.today()), params.mask === "1")} />;
}
