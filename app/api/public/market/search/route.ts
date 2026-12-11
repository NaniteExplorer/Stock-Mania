/**
 * GET /api/public/market/search?q= — public symbol search (plan:
 * _architecture/requirements/public-stock-explorer.md).
 *
 * Public scope: no session, no cookies, no user data, no DB. Per-IP limit and a
 * 5-minute in-module memo per normalised query; `s-maxage` for any CDN.
 * An upstream failure answers 503 `{error:"unavailable"}` with `no-store` and is never memoised.
 */
import { normaliseQuery, searchSymbols, type SymbolSearchOutcome } from "@/app/public-market.usecases";
import { createPublicMarketSource, type PublicMarketSourcePort } from "@/infra/providers";
import { clientKey, createMemo, createRateLimiter, rateLimited } from "../../rate-limit";

export const dynamic = "force-dynamic";

const limiter = createRateLimiter(60, 60_000);
const memo = createMemo<SymbolSearchOutcome>(5 * 60_000);
let source: PublicMarketSourcePort | null = null;

export async function GET(request: Request): Promise<Response> {
  const now = Date.now();
  if (!limiter.allow(clientKey(request), now)) return rateLimited(60);

  const query = normaliseQuery(new URL(request.url).searchParams.get("q"));
  if (query === null) {
    return Response.json({ error: "invalid_query" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  source ??= createPublicMarketSource();
  const deps = { source };
  try {
    const key = query.toLowerCase();
    const outcome = await memo(key, now, () => searchSymbols(deps, query));
    if (outcome.failed) {
      // An upstream failure is not an answer: drop it from the memo and keep CDNs off it.
      memo.forget(key);
      return Response.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(
      { query, results: outcome.results },
      { headers: { "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=300" } },
    );
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
