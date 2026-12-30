import { UserId } from "@/core/kernel";
import { FinancialYear } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { getCurrentSession } from "@/infra/auth/session";
import { ensureSeeded } from "@/infra/container";
import { InvestmentsGainsWiring } from "@/infra/wiring/investments-gains";

/**
 * The selected financial year's disposals as an ITR-ready CSV (taxable realised,
 * exact decimals). 401 without a session, before any service work.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await getCurrentSession();
  const id = session?.user?.id;
  if (!id) return new Response(null, { status: 401, headers: { "Cache-Control": "no-store" } });
  const userId = UserId.from(id);
  await ensureSeeded(userId);

  const asOf = todayInIST();
  let financialYear = FinancialYear.containing(asOf);
  const fy = new URL(request.url).searchParams.get("fy");
  if (fy) {
    try {
      financialYear = FinancialYear.parse(fy);
    } catch {
      return new Response("Unknown financial year", { status: 400, headers: { "Cache-Control": "no-store" } });
    }
  }

  const result = await InvestmentsGainsWiring.fromContainer().capitalGainsStatement.execute({ userId, financialYear, asOf });
  if (!result.ok) return new Response(result.error.message, { status: 400, headers: { "Cache-Control": "no-store" } });
  return new Response(result.value, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="capital-gains-${financialYear.label}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
