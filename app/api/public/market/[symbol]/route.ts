/**
 * GET /api/public/market/[symbol]?range=1d|5d|1mo|3mo|6mo|ytd|1y|3y|5y|max —
 * public detail, OHLCV history `{t,o,h,l,c,v}` and history stats for one symbol
 * (plan: _architecture/requirements/public-stock-explorer.md). Fundamentals are a
 * separate endpoint (`./fundamentals`) so a slow crumb handshake never delays the chart.
 *
 * 400 bad symbol/range · 404 unknown symbol · 200 otherwise (upstream failure →
 * null fields with `stale: true`). Public scope: no session, no cookies, no DB.
 * Upstream calls are memoised 60 s per (symbol, range, interval), so the `1d`
 * detail and a `1d` history share one request.
 */
import {
  getSymbolDetail,
  getSymbolHistory,
  getSymbolStats,
  isRange,
  normaliseSymbol,
  type HistoryRange,
} from "@/app/public-market.usecases";
import { createPublicMarketSource, type PublicMarketSourcePort } from "@/infra/providers";
import { clientKey, createMemo, createRateLimiter, rateLimited } from "../../rate-limit";

export const dynamic = "force-dynamic";

const limiter = createRateLimiter(60, 60_000);
const chartMemo = createMemo<unknown>(60_000);
const statsMemo = createMemo<unknown>(10 * 60_000);
let source: PublicMarketSourcePort | null = null;

function memoisedSource(now: number): PublicMarketSourcePort {
  source ??= createPublicMarketSource();
  const upstream = source;
  return {
    search: (q) => upstream.search(q),
    chart: (symbol, range, interval) =>
      // The five-year daily stats window changes slowly: keep it 10 min, the rest 60 s.
      (range === "5y" && interval === "1d" ? statsMemo : chartMemo)(`${symbol}|${range}|${interval}`, now, () =>
        upstream.chart(symbol, range, interval),
      ),
  };
}

const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request, ctx: { params: Promise<{ symbol: string }> }): Promise<Response> {
  const now = Date.now();
  if (!limiter.allow(clientKey(request), now)) return rateLimited(60);

  const symbol = normaliseSymbol((await ctx.params).symbol);
  if (symbol === null) return Response.json({ error: "invalid_symbol" }, { status: 400, headers: noStore });
  const rawRange = new URL(request.url).searchParams.get("range") ?? "1d";
  if (!isRange(rawRange)) return Response.json({ error: "invalid_range" }, { status: 400, headers: noStore });
  const range: HistoryRange = rawRange;

  const deps = { source: memoisedSource(now) };
  try {
    const [detail, history, stats] = await Promise.all([
      getSymbolDetail(deps, symbol),
      getSymbolHistory(deps, symbol, range),
      getSymbolStats(deps, symbol),
    ]);
    if (detail === null) return Response.json({ error: "unknown_symbol" }, { status: 404, headers: noStore });
    return Response.json(
      { detail, history, stats },
      { headers: { "Cache-Control": "public, max-age=30, s-maxage=60, stale-while-revalidate=60" } },
    );
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503, headers: noStore });
  }
}
