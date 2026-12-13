import { timingSafeEqual } from "node:crypto";
import { config } from "@/core/config";
import { services } from "@/infra/container";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Authenticated daily entry: posts due SIP/RD/NPS/PPF/EPF instalments that have auto-confirm on. Never a side effect of a page visit. */
export async function GET(request: Request): Promise<Response> {
  const secret = config.marketData().cronSecret;
  const supplied = request.headers.get("authorization") ?? "";
  const expected = secret ? `Bearer ${secret}` : "";
  if (!secret || Buffer.byteLength(supplied) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    const report = await services().plans.autoPost.execute();
    return Response.json({ ok: report.failed === 0, ...report }, { status: report.failed > 0 ? 503 : 200 });
  } catch {
    return Response.json({ ok: false, error: "Instalments could not be posted. Retry the scheduled request." }, { status: 503 });
  }
}
