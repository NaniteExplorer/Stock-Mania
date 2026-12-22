import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { moneyJournalServices } from "@/infra/money-journal-wiring";
import { buildJournalView, parseFilter, type JournalSearch } from "./journal-model";
import { JournalEmpty, JournalScreen } from "./journal-view";
import QuickAddForm from "./quick-add-form";

export const metadata: Metadata = { title: "Money journal" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The lifetime money journal. Never part of net worth (D-MJ1, D-MJ2). */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const params = await searchParams;
  const search: JournalSearch = { dir: one(params.dir), cat: one(params.cat), fy: one(params.fy), tag: one(params.tag), q: one(params.q) };
  const filter = parseFilter(search);
  const { userId, clock, overview } = await moneyJournalServices();
  const today = CalendarDate.parse(clock.today());
  const view = buildJournalView(await overview.execute({ userId, filter, asOf: today }), filter);
  const form = <QuickAddForm today={today.toISO()} inCategories={view.filterOptions.inCategories} outCategories={view.filterOptions.outCategories} />;
  if (!view.hasEntries) return <JournalEmpty form={form} removed={view.removed} />;
  return <JournalScreen view={view} search={search} form={form} />;
}
