/**
 * Access scopes / RBAC scaffold (_architecture/requirements/access-scopes-rbac.md):
 * role default, scope policy, admin gate, role not settable from request
 * payloads, migration 0026 up/down. Temp DB only.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { newUuid } from "@/core/kernel";
import * as schema from "@/infra/db/schema";
import { DEFAULT_ROLE, isAdmin, roleOf, scopeOf, userAdditionalFields } from "@/infra/auth/roles";
import { check, checkTrue, done, section, throwsAsync } from "./harness";

const file = `tmp/access-scopes-${newUuid()}.db`;
const client = createClient({ url: `file:${file}` });
const db = drizzle(client, { schema });
const dir = "src/infra/db/migrations";
const statements = (path: string) => readFileSync(path, "utf8").split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
const columns = async () => (await client.execute("PRAGMA table_info(`user`)")).rows.map((r) => String(r.name));

async function main() {
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const sql of statements(`${dir}/${name}`)) await client.execute(sql);
  }

  section("migration 0026 up/down");
  checkTrue("role column exists after up", (await columns()).includes("role"));
  await client.execute("INSERT INTO user(id,name,email) VALUES('raw','raw','raw@example.test')");
  check("raw insert defaults to user", (await client.execute("SELECT role FROM user WHERE id='raw'")).rows[0].role, "user");
  for (const sql of statements(`${dir}/rollback/0026_user_role.down.sql`)) await client.execute(sql);
  checkTrue("role column gone after down", !(await columns()).includes("role"));
  check("rows survive down", Number((await client.execute("SELECT count(*) n FROM user")).rows[0].n), 1);
  for (const sql of statements(`${dir}/0026_user_role.sql`)) await client.execute(sql);
  check("re-up backfills existing rows to user", (await client.execute("SELECT role FROM user WHERE id='raw'")).rows[0].role, "user");

  section("scope policy");
  check("default role", DEFAULT_ROLE, "user");
  check("anonymous is public", scopeOf(null), "public");
  check("session without id is public", scopeOf({ user: null }), "public");
  check("user role is user", scopeOf({ user: { id: "u", role: "user" } }), "user");
  check("missing role fails closed to user", scopeOf({ user: { id: "u" } }), "user");
  check("unknown role fails closed", roleOf("ADMIN"), "user");
  check("admin role is admin", scopeOf({ user: { id: "a", role: "admin" } }), "admin");
  checkTrue("requireAdmin predicate rejects anonymous", !isAdmin(null));
  checkTrue("requireAdmin predicate rejects user", !isAdmin({ user: { id: "u", role: "user" } }));
  checkTrue("requireAdmin predicate admits admin", isAdmin({ user: { id: "a", role: "admin" } }));

  section("better-auth: role is not input-able");
  const auth = betterAuth({
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: { user: schema.users, session: schema.sessions, account: schema.authAccounts, verification: schema.verifications },
      transaction: false,
    }),
    secret: "test-secret-test-secret-test-secret-0123",
    baseURL: "http://localhost:3000",
    emailAndPassword: { enabled: true, autoSignIn: true },
    user: { additionalFields: userAdditionalFields },
  });
  const pw = "correct-horse-battery";
  const plain = await auth.api.signUpEmail({ body: { name: "Plain", email: "plain@example.test", password: pw } });
  check("sign-up default role is user", (plain.user as { role?: string }).role, "user");

  // Attempted self-promotion at sign-up: either refused or silently forced to the default.
  let sneaky: string | null = null;
  try {
    const r = await auth.api.signUpEmail({ body: { name: "Sneaky", email: "sneaky@example.test", password: pw, role: "admin" } as never });
    sneaky = (r.user as { role?: string }).role ?? null;
  } catch {
    sneaky = "refused";
  }
  const stored = (await client.execute("SELECT role FROM user WHERE email='sneaky@example.test'")).rows[0]?.role ?? null;
  checkTrue("sign-up with role=admin does not create an admin", sneaky !== "admin" && stored !== "admin");

  const signIn = await auth.api.signInEmail({ body: { email: "plain@example.test", password: pw }, asResponse: true });
  const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0];
  const headers = new Headers({ cookie });
  await throwsAsync("update-user with role=admin is refused", () => auth.api.updateUser({ headers, body: { role: "admin" } as never }), "not allowed");
  check("role unchanged after update attempt", (await client.execute("SELECT role FROM user WHERE email='plain@example.test'")).rows[0].role, "user");
  const session = await auth.api.getSession({ headers });
  check("session exposes role user", scopeOf(session), "user");

  await client.execute("UPDATE user SET role='admin' WHERE email='plain@example.test'");
  check("operator grant reflects on next session read", scopeOf(await auth.api.getSession({ headers })), "admin");

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
