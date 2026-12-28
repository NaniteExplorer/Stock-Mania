import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { services } from "@/infra/container";
import { buildGadgetsView, categoryOptions } from "./gadgets-model";
import { GadgetsScreen } from "./gadgets-view";

export const metadata: Metadata = { title: "Gadgets" };

/** Gadget lifecycle register (lent-money-and-gadgets.md). An island: reads only the gadget tables. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const params = await searchParams;
  const { clock, gadgets } = services();
  const { userId } = await gadgets.writes();
  const view = await gadgets.query.execute({ userId, asOf: CalendarDate.parse(clock.today()) });
  return <GadgetsScreen view={buildGadgetsView(view, params.mask === "1")} categories={categoryOptions()} />;
}
