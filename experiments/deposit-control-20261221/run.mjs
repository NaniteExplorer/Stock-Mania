import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
const folder = dirname(fileURLToPath(import.meta.url));
const root = resolve(folder, "../..");
await build({ entryPoints: [resolve(folder, "probe.ts")], outfile: resolve(folder, "probe.generated.mjs"), bundle: true, platform: "node", format: "esm", target: "node20", alias: { "@": resolve(root, "src") }, external: ["@libsql/client"] });
execFileSync(process.execPath, [resolve(folder, "probe.generated.mjs")], { cwd: root, stdio: "inherit" });
