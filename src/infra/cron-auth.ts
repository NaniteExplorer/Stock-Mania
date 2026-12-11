import { timingSafeEqual } from "node:crypto";
import { config } from "@/core/config";

/**
 * Cron bearer verification (security-hardening-routes F1/F2).
 *
 * Constant-time over equal-length buffers; refuses outright when no secret is
 * configured, so an unset `CRON_SECRET` can never mean "open".
 * `secret` is injectable for tests; production callers omit it.
 */
export function verifyCronBearer(
  request: Request,
  secret: string | undefined = config.marketData().cronSecret,
): boolean {
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const expected = Buffer.from(`Bearer ${secret}`, "utf8");
  const actual = Buffer.from(header, "utf8");
  if (actual.length !== expected.length) {
    // Burn a comparison of equal cost so the length check is not a cheap oracle.
    timingSafeEqual(expected, expected);
    return false;
  }
  return timingSafeEqual(actual, expected);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Which user a bearer call may act for: only a well-formed UUID that is in the
 * market-sync user list (users the cron sweep itself would visit).
 */
export function resolveBearerUser(
  forUser: string | null,
  allowedUserIds: readonly string[],
): { ok: true; userId: string } | { ok: false; status: number; error: string } {
  if (!forUser) return { ok: false, status: 400, error: "A bearer call must name the userId." };
  if (!UUID.test(forUser) || !allowedUserIds.includes(forUser)) {
    return { ok: false, status: 403, error: "Forbidden" };
  }
  return { ok: true, userId: forUser };
}
