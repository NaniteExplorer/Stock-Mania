/**
 * Seeds a demo QA user with ~2 years of dummy Indian personal-finance data.
 *
 *   npm run db:seed-demo             # refuses if the demo user already exists
 *   npm run db:seed-demo -- --reset  # deletes the demo user's rows (own process), then re-seeds
 *
 * Same bundle-then-run pattern as `scripts/seed.mjs`, with three differences the
 * auth and composition-root imports need: `@/` resolves through tsconfig paths
 * (auth pulls in `@/lib/*` outside `src/`), `server-only` maps to its empty build,
 * and a `require` shim lets bundled CommonJS reach Node built-ins. Writes only rows
 * owned by the demo user; no network calls.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";

mkdirSync("tmp", { recursive: true });

const out = "tmp/seed-demo.mjs";
await build({
  entryPoints: ["scripts/seed-demo-entry.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outfile: out,
  logLevel: "error",
  alias: { "server-only": "./node_modules/next/dist/compiled/server-only/empty.js" },
  external: ["@libsql/client", "dotenv"],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const args = process.argv.slice(2);
if (args.includes("--reset")) {
  execFileSync("node", [out, "--reset", "--wipe-only"], { stdio: "inherit" });
}
const marker = "tmp/seed-demo.done";
rmSync(marker, { force: true });
try {
  execFileSync("node", [out], { stdio: "inherit" });
} catch (error) {
  // libSQL's native module sometimes crashes during process teardown on Windows
  // (0xC0000005) after every write has committed. The child writes the marker only
  // once it has finished, so a crash after the marker is not a seed failure.
  if (!existsSync(marker)) process.exit(typeof error.status === "number" ? error.status : 1);
  console.warn("note: the seed finished; the child process crashed only while exiting (libSQL teardown).");
}
for (let attempt = 1; ; attempt++) {
  try {
    execFileSync("node", [out, "--verify-only"], { stdio: "inherit" });
    break;
  } catch (error) {
    if (attempt >= 3) throw error;
    console.warn(`note: verification process crashed (attempt ${attempt}); retrying.`);
  }
}
