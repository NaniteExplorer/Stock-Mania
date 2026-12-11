import "server-only";

import { notFound, redirect } from "next/navigation";
import { getCurrentSession, getOptionalSession } from "./session";
import { scopeOf, type Scope } from "./roles";

/**
 * Scope helpers for pages, layouts and route handlers.
 *
 * - getScope(): 'public' | 'user' | 'admin'; an auth outage reads as 'public'.
 * - requireUser(): signed-in session or redirect to /sign-in.
 * - requireAdmin(): admin session, otherwise notFound() — the admin area is
 *   indistinguishable from a missing page for anonymous users and plain users.
 *   Route handlers should use `adminOrNull()` and answer 404 themselves.
 *
 * `currentUserId()` in src/infra/container.ts is unchanged and still the way
 * use cases get the owner id.
 */
export async function getScope(): Promise<Scope> {
  return scopeOf(await getOptionalSession());
}

export async function requireUser() {
  const session = await getCurrentSession();
  if (!session?.user?.id) redirect("/sign-in");
  return session;
}

export async function adminOrNull() {
  const session = await getOptionalSession();
  return scopeOf(session) === "admin" ? session : null;
}

export async function requireAdmin() {
  const session = await adminOrNull();
  if (!session) notFound();
  return session;
}
