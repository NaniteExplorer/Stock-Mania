/**
 * Vercel `vercel-build` step: apply pending migrations to the PRODUCTION
 * database before the new build goes live. Preview/development builds skip it,
 * so a preview can never migrate a shared database.
 *
 * Migrations must be backward compatible (expand/contract): this runs before the
 * build, and if the build then fails the previous deployment keeps serving
 * against the new schema. Split destructive changes across two deploys.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const env = process.env.VERCEL_ENV;
if (env !== "production") {
  console.log(`[migrate-on-deploy] VERCEL_ENV=${env ?? "unset"}: skipping migrations (production only).`);
  process.exit(0);
}
if (!process.env.DATABASE_URL) {
  console.error("[migrate-on-deploy] DATABASE_URL is not set for production; refusing to build.");
  process.exit(1);
}

// drizzle-kit does not export its bin; resolve it from the install directory.
const drizzleKit = join(process.cwd(), "node_modules", "drizzle-kit", "bin.cjs");
if (!existsSync(drizzleKit)) {
  console.error("[migrate-on-deploy] drizzle-kit is not installed; refusing to build.");
  process.exit(1);
}
console.log("[migrate-on-deploy] Applying pending migrations to production...");
const result = spawnSync(process.execPath, [drizzleKit, "migrate"], { stdio: "inherit", env: process.env });
if (result.status !== 0) {
  console.error("[migrate-on-deploy] Migration failed; deploy stopped. The live deployment is unchanged.");
  process.exit(result.status ?? 1);
}
console.log("[migrate-on-deploy] Migrations applied.");
