import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { currentUserId, services } from "@/infra/container";
import { buildCareerView, parseQuery } from "./career-model";
import { CareerEmpty, CareerScreen } from "./career-view";

export const metadata: Metadata = { title: "Career" };

/** Career compensation growth: a reference record, never part of net worth (D-CC1). */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const userId = await currentUserId();
  const { clock, compensation } = services();
  const today = CalendarDate.parse(clock.today());
  const result = await compensation.timeline.execute({ userId });
  if (!result.ok) throw new Error(result.error.userMessage);
  if (result.value.employments.length === 0) return <CareerEmpty />;
  return <CareerScreen view={buildCareerView(result.value, today, parseQuery(await searchParams))} />;
}
