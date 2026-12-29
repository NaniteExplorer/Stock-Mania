import { connection, type NextRequest } from "next/server";
import { UserId } from "@/core/kernel";
import { todayInIST } from "@/core/time/today";
import { getCurrentSession } from "@/infra/auth/session";
import { ensureSeeded, services } from "@/infra/container";
import { HistoryPeriodSelection, type HistorySearchParams } from "../_model/history-period-selection";
import { HistoryStatementCsvWriter } from "../_model/history-statement-csv-writer";
import { HistoryStatementLoader } from "../_feature/history-statement-loader";

/**
 * The History month statement for the selected period as CSV. Same params as
 * `/history` (`months`, `fy`, `from`/`to`, `compare=prev`).
 *
 * A route handler is not behind the (root) layout's redirect, so it answers 401
 * itself, before any service work, as `accounts/export` does. Never cached.
 */
export async function GET(request: NextRequest): Promise<Response> {
  await connection();
  const session = await getCurrentSession();
  const id = session?.user?.id;
  if (!id) {
    return new Response(null, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const userId = UserId.from(id);
  await ensureSeeded(userId);

  const params: Record<string, string> = {};
  request.nextUrl.searchParams.forEach((value, key) => {
    if (!(key in params)) params[key] = value;
  });
  const selection = new HistoryPeriodSelection(todayInIST());
  const period = selection.resolve(params as HistorySearchParams);
  const compare = selection.isComparing(params);

  const { repositories } = services();
  const loader = new HistoryStatementLoader(repositories.balances);
  const ledger = await loader.load(userId, period);
  const comparison = compare
    ? { ledger: await loader.load(userId, selection.previous(period)), shiftMonths: period.months }
    : null;

  const csv = new HistoryStatementCsvWriter().write(ledger, period.label, comparison);
  return new Response(`\uFEFF${csv}`, {
    headers: {
      // The BOM makes Excel read UTF-8 (the "–" in period labels) rather than the system codepage.
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="kosh-history-${period.fromMonth}-${period.toMonth}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
