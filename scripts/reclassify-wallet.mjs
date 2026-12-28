/**
 * Wallet reclassification runner (earned-income-and-wallet-reclassification.md).
 * Bundles scripts/reclassify-wallet-entry.ts and runs it; arguments pass through.
 *
 *   node scripts/reclassify-wallet.mjs            # dry run
 *   node scripts/reclassify-wallet.mjs --apply    # apply (owner-approved only)
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";

mkdirSync("tmp", { recursive: true });

const out = "tmp/reclassify-wallet.mjs";
execFileSync(
  "npx",
  [
    "esbuild",
    "scripts/reclassify-wallet-entry.ts",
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
