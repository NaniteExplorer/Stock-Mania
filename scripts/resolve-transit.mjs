/**
 * Transit resolution runner (earned-income-and-wallet-reclassification.md, amendment 2026-12-29).
 * Bundles scripts/resolve-transit-entry.ts and runs it; arguments pass through.
 *
 *   node scripts/resolve-transit.mjs            # dry run
 *   node scripts/resolve-transit.mjs --apply    # apply (owner-approved only)
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";

mkdirSync("tmp", { recursive: true });

const out = "tmp/resolve-transit.mjs";
execFileSync(
  "npx",
  [
    "esbuild",
    "scripts/resolve-transit-entry.ts",
    "--bundle",
    "--platform=node",
    "--format=esm",
    "--target=node20",
    `--outfile=${out}`,
    "--log-level=error",
    "--alias:@=./src",
    "--external:@libsql/client",
    "--external:dotenv",
  ],
  { stdio: "inherit", shell: process.platform === "win32" },
);
execFileSync("node", [out, ...process.argv.slice(2)], { stdio: "inherit" });
