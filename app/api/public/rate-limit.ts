/**
 * Fixed-window per-IP limiter shared by the public, unauthenticated routes
 * (`/api/public/*`). One instance per route, so each route has its own budget.
 * In-memory per server instance: a best-effort guard for the free upstreams,
 * not a security boundary. Reads only forwarding headers — never cookies.
 */
export interface RateLimiter {
  allow(key: string, now: number): boolean;
}

export function createRateLimiter(max: number, windowMs: number): RateLimiter {
  const hits = new Map<string, { windowStart: number; count: number }>();
  return {
    allow(key, now) {
      if (hits.size > 10_000) {
        for (const [k, v] of hits) if (now - v.windowStart >= windowMs) hits.delete(k);
      }
      const entry = hits.get(key);
      if (!entry || now - entry.windowStart >= windowMs) {
        hits.set(key, { windowStart: now, count: 1 });
        return true;
      }
      entry.count += 1;
      return entry.count <= max;
    },
  };
}

export function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

export function rateLimited(retryAfterSeconds: number): Response {
  return Response.json(
    { error: "rate_limited" },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds), "Cache-Control": "no-store" } },
  );
}

/** A small TTL memo bounded by key count; a rejected promise is evicted at once. */
export interface Memo<T> {
  (key: string, now: number, load: () => Promise<T>): Promise<T>;
  forget(key: string): void;
}

export function createMemo<T>(ttlMs: number, maxKeys = 500): Memo<T> {
  const store = new Map<string, { at: number; value: Promise<T> }>();
  const memo = (key: string, now: number, load: () => Promise<T>): Promise<T> => {
    const hit = store.get(key);
    if (hit && now - hit.at < ttlMs) return hit.value;
    if (store.size >= maxKeys) {
      for (const [k, v] of store) if (now - v.at >= ttlMs) store.delete(k);
      if (store.size >= maxKeys) store.delete(store.keys().next().value as string);
    }
    const value = load();
    store.set(key, { at: now, value });
    value.catch(() => {
      if (store.get(key)?.value === value) store.delete(key);
    });
    return value;
  };
  return Object.assign(memo, { forget: (key: string) => void store.delete(key) });
}
