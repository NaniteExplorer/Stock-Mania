import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { currentUserId, services } from "@/infra/container";
import { buildOverviewView, parseOverviewQuery } from "./overview-model";
import { buildFlowView } from "./flow-model";
import { FlowCard, FlowEmpty, FlowUnavailable } from "./flow-view";
import { OverviewEmpty, OverviewScreen } from "./overview-view";

export const metadata: Metadata = { title: "Earnings" };

/** Earnings Overview: promised (career) vs received (journal). A reference record, never in net worth (D-EH2). */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const userId = await currentUserId();
  const { clock, compensation, moneyJournal } = services();
  const today = CalendarDate.parse(clock.today());
  const [career, journal, flow] = await Promise.all([
    compensation.timeline.execute({ userId }),
    moneyJournal.overview.execute({ userId, filter: {}, asOf: today, withHints: false }),
    moneyJournal.flow.execute({ userId, asOf: today }),
  ]);
  if (!career.ok) throw new Error(career.error.userMessage);
  const entries = journal.rows.map((r) => r.entry);
  if (career.value.employments.length === 0 && entries.length === 0) return <OverviewEmpty />;
  const flowView = flow.ok ? buildFlowView(flow.flow) : null;
  const flowSlot = !flow.ok ? <FlowUnavailable reason={flow.reason} /> : flowView ? <FlowCard view={flowView} premiumsUnavailable={flow.premiumsUnavailable} /> : <FlowEmpty />;
  return <OverviewScreen flow={flowSlot} view={buildOverviewView({ employments: career.value.employments, revisions: career.value.revisions, entries }, today, parseOverviewQuery(await searchParams))} />;
}
