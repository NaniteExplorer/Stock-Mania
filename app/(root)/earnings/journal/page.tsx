import { FormModal } from "@/components/ui/form-modal";
import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { moneyJournalServices } from "@/infra/money-journal-wiring";
import { BENEFICIARY_RELATIONS, relationLabel } from "@/domain/money-journal";
import { buildJournalView, parseFilter, type JournalSearch } from "./journal-model";
import { JournalEmpty, JournalScreen, type RowEditor } from "./journal-view";
import QuickAddForm from "./quick-add-form";

export const metadata: Metadata = { title: "Money journal" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The lifetime money journal. Never part of net worth (D-MJ1, D-MJ2). */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const params = await searchParams;
  const search: JournalSearch = { dir: one(params.dir), cat: one(params.cat), fy: one(params.fy), tag: one(params.tag), q: one(params.q) };
  const filter = parseFilter(search);
  const { userId, clock, overview, beneficiaries } = await moneyJournalServices();
  const today = CalendarDate.parse(clock.today());
  const [data, names] = await Promise.all([overview.execute({ userId, filter, asOf: today }), beneficiaries.execute({ userId })]);
  const view = buildJournalView(data, filter);
  const relations = BENEFICIARY_RELATIONS.map((value) => ({ value, label: relationLabel(value) }));
  const suggestions = names.map((s) => ({ name: s.name, relation: s.relation, label: `${s.name} · ${relationLabel(s.relation)}` }));
  const form = <FormModal label="Add entry" add variant="default" id="add-entry" title="Add an entry" description="Date, direction, category and amount are enough."><QuickAddForm today={today.toISO()} inCategories={view.filterOptions.inCategories} outCategories={view.filterOptions.outCategories} relations={relations} suggestions={suggestions} /></FormModal>;
  const editor: RowEditor = (r) => <FormModal label="Edit" variant="ghost" size="xs" triggerLabel={`Edit ${r.title}`} title="Edit entry" description="Change any field. Links to your accounts are kept.">
    <QuickAddForm today={today.toISO()} inCategories={view.filterOptions.inCategories} outCategories={view.filterOptions.outCategories} relations={relations} suggestions={suggestions} draft={r.draft} />
  </FormModal>;
  if (!view.hasEntries) return <JournalEmpty form={form} removed={view.removed} />;
  return <JournalScreen view={view} search={search} form={form} editor={editor} />;
}
