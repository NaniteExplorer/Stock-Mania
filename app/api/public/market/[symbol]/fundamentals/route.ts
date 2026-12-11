/**
 * GET /api/public/market/[symbol]/fundamentals — market cap, P/E, EPS, dividend
 * yield, sector, industry and a short description (plan:
 * _architecture/requirements/public-stock-explorer.md, "Analysis chart").
 *
 * Strictly optional data: any upstream failure answers 200
 * `{fundamentals: null, available: false}` with `no-store`, and the failure is
 * never memoised. Successful upstream payloads are memoised 1 h per symbol.
 * Public scope: no session, no cookies read or set, no DB.
 */
import { getSymbolFundamentals, normaliseSymbol, type PublicMarketSourcePort } from "@/app/public-market.usecases";
import { createPublicMarketSource } from "@/infra/providers";
import { clientKey, createMemo, createRateLimiter, rateLimited } from "../../../rate-limit";

export const dynamic = "force-dynamic";

const limiter = createRateLimiter(30, 60_000);
const memo = createMemo<unknown>(60 * 60_000);
let source: PublicMarketSourcePort | null = null;

const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request, ctx: { params: Promise<{ symbol: string }> }): Promise<Response> {
  const now = Date.now();
  if (!limiter.allow(clientKey(request), now)) return rateLimited(60);
  const symbol = normaliseSymbol((await ctx.params).symbol);
  if (symbol === null) return Response.json({ error: "invalid_symbol" }, { status: 400, headers: noStore });

  source ??= createPublicMarketSource();
  const upstream = source;
  const load = upstream.quoteSummary;
  const deps = {
    source: {
      search: (q: string) => upstream.search(q),
      chart: (sym: string, range: string, interval: string) => upstream.chart(sym, range, interval),
      quoteSummary: load ? (sym: string) => memo(sym, now, () => load.call(upstream, sym)) : undefined,
    },
  };
  const outcome = await getSymbolFundamentals(deps, symbol);
  if (!outcome.available) {
    memo.forget(symbol);
    return Response.json({ symbol, ...outcome }, { headers: noStore });
  }
  return Response.json(
    { symbol, ...outcome },
    { headers: { "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=3600" } },
  );
}
