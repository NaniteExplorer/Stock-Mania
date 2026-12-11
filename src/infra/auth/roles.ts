/**
 * Access scopes (requirement: _architecture/requirements/access-scopes-rbac.md).
 *
 * Pure policy, no `server-only`, so the spec can exercise it directly. The
 * server helpers that read the session live in `./access.ts`.
 *
 * The role is server-authoritative: it is read from the `user.role` column via
 * the session, never from request input. better-auth is told the field is
 * `input: false`, so sign-up and update-user payloads cannot set it; the only
 * way to change it is `scripts/grant-admin.mjs` run by the operator.
 */
export const ROLES = ["user", "admin"] as const;
export type Role = (typeof ROLES)[number];
export type Scope = "public" | "user" | "admin";

export const DEFAULT_ROLE: Role = "user";

/** better-auth `user.additionalFields` — shared by the auth instance and the spec. */
export const userAdditionalFields = {
  role: {
    type: "string",
    required: false,
    defaultValue: DEFAULT_ROLE,
    input: false,
  },
} as const;

/** Anything that is not exactly "admin" is treated as a plain user (fail closed). */
export function roleOf(value: unknown): Role {
  return value === "admin" ? "admin" : DEFAULT_ROLE;
}

type SessionLike = { user?: { id?: string | null; role?: unknown } | null } | null | undefined;

export function scopeOf(session: SessionLike): Scope {
  if (!session?.user?.id) return "public";
  return roleOf(session.user.role) === "admin" ? "admin" : "user";
}

export const isAdmin = (session: SessionLike): boolean => scopeOf(session) === "admin";
