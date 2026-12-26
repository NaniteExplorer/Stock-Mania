/**
 * AC4 — the Family register is an island (family-held-assets-feasibility.md).
 * Proved from the import graph:
 * 1. Only family-held files, the schema re-export, the composition root and the
 *    `/family` screens import any family-held module.
 * 2. No worth / standing / scoring / ratings / projection / portfolio / access-tier /
 *    money-flow module imports one.
 * 3. Family-held modules import none of those.
 * 4. The store never sums postings (it posts only through the atomic writer).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { check, checkTrue, done, section } from "./harness";

const files: string[] = [];
function walk(dir: string) {
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (name !== "node_modules" && name !== "migrations") walk(path); }
    else if (/\.(ts|tsx|mts)$/.test(name)) files.push(path.split("\\").join("/"));
  }
}
["src", "app", "components", "lib"].forEach(walk);

const SPEC = /(?:import|export)\s[^"']*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;
const specifiers = (source: string) => [...source.matchAll(SPEC)].map((m) => m[1] ?? m[2] ?? m[3]);
function resolve(from: string, spec: string): string {
  if (spec.startsWith("@/components/") || spec.startsWith("@/lib/")) return spec.slice(2);
  if (spec.startsWith("@/")) return `src/${spec.slice(2)}`;
  if (spec.startsWith(".")) return posix.normalize(posix.join(posix.dirname(from), spec));
  return spec;
}
const strip = (p: string) => p.replace(/\.(ts|tsx|mts)$/, "").replace(/\/index$/, "");

const isFamilyModule = (p: string) => p === "src/domain/family-held" || /^src\/infra\/family-held-[a-z]+$/.test(p) || p === "src/app/family-held.usecases";
const isFamilyScreen = (p: string) => p.startsWith("app/(root)/family/");
const MAY_IMPORT = (file: string) => isFamilyModule(strip(file)) || isFamilyScreen(file) || file === "src/infra/db/schema.ts" || file === "src/infra/container.ts";

section("nobody outside the island imports it");
const offenders: string[] = [];
for (const file of files) {
  if (MAY_IMPORT(file)) continue;
  for (const spec of specifiers(readFileSync(file, "utf8"))) if (isFamilyModule(strip(resolve(file, spec)))) offenders.push(`${file} → ${spec}`);
}
check("no outside importer", offenders.join("\n"), "");

const WORTH = /^(src\/domain\/(scoring|projection|horizon|portfolio|risk|milestones|balance-health|reports|assets|money-flow)(\/|$)|src\/app\/(standing|standing-tier|daily-standing|projection|nps-projection|reports|investment-plans|money-flow|access-tier-history|signals)\.usecases|src\/infra\/(projection-store|tier-history-store|standing-snapshot-users|worth-history[a-z-]*|money-flow-store)|app\/\(root\)\/(dashboard|worth|standing|projection|investments)(\/|$))/;

section("worth / standing / scoring never import the island");
const worthLeaks: string[] = [];
for (const file of files.filter((f) => WORTH.test(strip(f)))) {
  for (const spec of specifiers(readFileSync(file, "utf8"))) if (isFamilyModule(strip(resolve(file, spec)))) worthLeaks.push(`${file} → ${spec}`);
}
check("no worth module imports family-held", worthLeaks.join("\n"), "");

section("the island imports no worth / standing / scoring module");
const leaks: string[] = [];
const island = files.filter((f) => isFamilyModule(strip(f)) || isFamilyScreen(f));
for (const file of island) {
  for (const spec of specifiers(readFileSync(file, "utf8"))) if (WORTH.test(strip(resolve(file, spec)))) leaks.push(`${file} → ${spec}`);
}
check("no forbidden dependency", leaks.join("\n"), "");
checkTrue("the scan saw the island", island.length >= 5);

section("the store never sums postings");
const store = readFileSync("src/infra/family-held-store.ts", "utf8");
checkTrue("no SUM over postings", !/sum\s*\(/i.test(store));
const domain = readFileSync("src/domain/family-held.ts", "utf8");
checkTrue("domain is pure (no infra import)", !/@\/infra|\.\/db/.test(domain));
const usecases = readFileSync("src/app/family-held.usecases.ts", "utf8");
checkTrue("use cases import no infra (ports only)", !/from\s+["']@\/infra/.test(usecases));

section("worth link shows a count, never money");
const worthPage = files.filter((f) => f.startsWith("app/(root)/worth/")).map((f) => readFileSync(f, "utf8")).join("\n");
const familyLines = worthPage.split("\n").filter((l) => /familyHeld/.test(l));
checkTrue("worth reads only familyHeld.count", familyLines.every((l) => !/familyHeld\.(list|detail|record|repost)/.test(l)));
done();
