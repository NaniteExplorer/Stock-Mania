import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { moneyJournalServices } from "@/infra/money-journal-wiring";
import { journalCsv } from "../journal-export";

/** CSV of the session owner's live journal entries, including for whom (P12-AC12). Never public; no-store. */
export async function GET(): Promise<Response> {
  await connection();
  const { userId, clock, overview } = await moneyJournalServices();
  const data = await overview.execute({ userId, filter: {}, asOf: CalendarDate.parse(clock.today()), withHints: false });
  return new Response(journalCsv(data.rows.map((r) => r.entry)), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="money-journal.csv"', "cache-control": "no-store" },
  });
}
