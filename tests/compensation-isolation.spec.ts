/**
 * CC-7: career compensation is a reference record (D-CC1/D-CC2). Net worth, standing,
 * scoring/ratings and projections must never import it, directly or transitively.
 * Walks the real import graph from each entry point.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { check, checkTrue, done, section } from "./harness";

const COMPOSITION_ROOT = "src/infra/container.ts";
const EXT = [".ts", ".tsx", "/index.ts", "/index.tsx"];

function resolveSpecifier(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) {
    const rest = spec.slice(2);
    base = ["src/", ""].map((root) => root + rest).find((p) => EXT.some((e) => existsSync(p + e)) || (existsSync(p) && statSync(p).isFile())) ?? `src/${rest}`;
  } else if (spec.startsWith(".")) base = join(dirname(from), spec);
  else return null;
  base = normalize(base).replace(/\\/g, "/");
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const e of EXT) if (existsSync(base + e)) return base + e;
  return null;
}

function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specs = [...text.matchAll(/(?:import|export)[^"'`]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^import\s+["']([^"']+)["']/gm)].map((m) => m[1] ?? m[2] ?? m[3]);
  return specs.flatMap((s) => { const r = resolveSpecifier(file, s); return r ? [r] : []; });
}

function closure(entries: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...entries];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    // The composition root wires every module by design; it computes nothing. Stop there.
    if (file === COMPOSITION_ROOT) continue;
    for (const dep of importsOf(file)) if (!seen.has(dep)) stack.push(dep);
  }
  return seen;
}

const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const p = `${dir}/${name}`;
  return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(name) ? [p] : [];
});

const entries = [
  ...walk("src/domain/scoring"), ...walk("src/domain/projection"),
  "src/domain/accounts.ts", "src/domain/reports.ts", "src/domain/milestones.ts", "src/domain/nps-projection.ts",
  "src/app/standing.usecases.ts", "src/app/daily-standing.usecases.ts", "src/app/standing-tier.usecases.ts",
  "src/app/projection.usecases.ts", "src/app/nps-projection.usecases.ts", "src/app/reports.usecases.ts", "src/app/signals.usecases.ts",
  ...walk("app/(root)/worth"), ...walk("app/(root)/standing"), ...walk("app/(root)/projection"), ...walk("app/(root)/signals"), ...walk("app/(root)/dashboard"),
].filter((p) => existsSync(p));

section("entry points exist");
checkTrue("at least the scoring and projection trees were found", entries.length > 10);

section("no path from net worth / standing / scoring / projection to compensation");
const reached = closure(entries);
const leaks = [...reached].filter((f) => /compensation|app\/\(root\)\/earnings\/career\//.test(f));
check("compensation modules reached", leaks.join(", "), "");

section("the walker actually follows imports");
checkTrue("the dashboard reaches the composition root (so the stop is exercised)", reached.has(COMPOSITION_ROOT));
checkTrue("a known transitive dependency is found (core money)", reached.has("src/core/money.ts"));
checkTrue("the career page itself does reach compensation (sanity)", [...closure(["app/(root)/earnings/career/page.tsx"])].some((f) => f.includes("domain/compensation")));
done();
