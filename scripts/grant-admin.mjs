/**
 * Grant or revoke the admin scope for one existing user, by email.
 * The ONLY supported way to change `user.role` (access-scopes-rbac.md).
 *
 *   node scripts/grant-admin.mjs <email>            # grant
 *   node scripts/grant-admin.mjs <email> --revoke   # back to 'user'
 *
 * Runs with operator shell access against DATABASE_URL (loaded from .env.local /
 * .env like drizzle.config.ts). Nothing in the web app can reach this path.
 * The user must already have signed up (and, in production, verified the email).
 */
import { config as loadEnv } from "dotenv";
import { createClient } from "@libsql/client";

loadEnv({ path: ".env.local", quiet: true });
loadEnv({ path: ".env", quiet: true });

const [email, flag] = process.argv.slice(2);
if (!email || (flag && flag !== "--revoke")) {
  console.error("Usage: node scripts/grant-admin.mjs <email> [--revoke]");
  process.exit(2);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}
const role = flag === "--revoke" ? "user" : "admin";
const client = createClient({ url, authToken: process.env.DATABASE_AUTH_TOKEN });
const found = await client.execute({ sql: "SELECT id, emailVerified FROM `user` WHERE email = ?", args: [email.trim().toLowerCase()] });
if (found.rows.length !== 1) {
  console.error("No user with that email.");
  process.exit(1);
}
if (role === "admin" && !Number(found.rows[0].emailVerified)) {
  console.warn("Warning: this account's email is not verified.");
}
await client.execute({ sql: "UPDATE `user` SET role = ?, updatedAt = ? WHERE id = ?", args: [role, Date.now(), found.rows[0].id] });
console.log(`Role set to '${role}'. The change applies on the user's next request.`);
