/**
 * GET /api/public/quotes — public, read-only landing-page quotes.
 *
 * No session, no cookies, no user data, no DB writes. `/api/*` is outside the
 * `proxy.ts` matcher, so signed-out visitors reach it.
 *
 * Caching: Cache Components is off in this app, so a GET handler is uncached by
 * default (docs: getting-started/route-handlers § Caching). This handler reads the
 * client IP for rate limiting, so it stays dynamic; the 60 s freshness comes from
 * an in-module memo (one upstream refresh per minute per instance, concurrent
 * callers share it) plus `Cache-Control: s-maxage=60` for any CDN in front.
 */
import { getPublicQuotes, type PublicQuotesResponse } from "@/app/public-quotes.usecases";
import { createPublicQuoteSource, type PublicQuoteSourcePort } from "@/infra/providers";
import { clientKey, createRateLimiter, rateLimited } from "../rate-limit";

export const dynamic = "force-dynamic";

const TTL_MS = 60_000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 30;

let source: PublicQuoteSourcePort | null = null;
let memo: { at: number; body: Promise<PublicQuotesResponse> } | null = null;
const limiter = createRateLimiter(RATE_MAX, RATE_WINDOW_MS);

function quotes(now: number): Promise<PublicQuotesResponse> {
  if (memo && now - memo.at < TTL_MS) return memo.body;
  source ??= createPublicQuoteSource();
  const body = getPublicQuotes({ source });
  memo = { at: now, body };
  // A rejected refresh (should not happen — the use case never throws for a
  // source failure) must not be served for a minute.
  body.catch(() => {
    if (memo?.body === body) memo = null;
  });
  return body;
}

export async function GET(request: Request): Promise<Response> {
  const now = Date.now();
  if (!limiter.allow(clientKey(request), now)) return rateLimited(60);
  try {
    return Response.json(await quotes(now), {
      headers: { "Cache-Control": "public, max-age=30, s-maxage=60, stale-while-revalidate=60" },
    });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
