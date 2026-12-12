/**
 * The scheduled Wallet sweep (wallet-sync.md, step 5).
 *
 * `GET /api/cron/wallet-sync`, bearer-gated by the shared cron secret. Visits
 * users whose interval has elapsed (Off = never), at most 10 per run, one at a
 * time; a user in 429 back-off or already syncing is skipped. Route handlers
 * are not cached by default in this Next (15-route-handlers.md); nothing here
 * opts in. No token or Wallet data is returned.
 */
import { verifyCronBearer } from "@/infra/cron-auth";
import { services } from "@/infra/container";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  if (!verifyCronBearer(request)) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    const report = await services().wallet.syncDue.execute();
    return Response.json({ ok: report.failed === 0, ...report });
  } catch {
    return Response.json({ ok: false, error: "Wallet sync sweep could not run." }, { status: 503 });
  }
}
