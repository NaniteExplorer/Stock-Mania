/**
 * D-MJ1 / D-MJ2 — the money journal is an island. Proved from the import graph:
 *
 * 1. Only the journal's own files (plus the schema re-export and the composition
 *    root) import any journal module, so net worth, standing, scoring, ratings and
 *    projections cannot read journal figures or sum them with the ledger.
 * 2. The journal's modules import nothing that writes to the ledger or computes
 *    net worth, standing, scoring or projections.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { check, checkTrue, done, section } from "./harness";

const ROOTS = ["src", "app", "components", "lib"];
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
ROOTS.forEach(walk);

const SPEC = /(?:import|export)\s[^"']*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;
function specifiers(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(SPEC)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
/** Resolves `@/x` and relative specifiers to a repo-relative path without extension. */
function resolve(from: string, spec: string): string {
  if (spec.startsWith("@/components/")) return spec.slice(2);
  if (spec.startsWith("@/lib/")) return spec.slice(2);
  if (spec.startsWith("@/")) return `src/${spec.slice(2)}`;
  if (spec.startsWith(".")) return posix.normalize(posix.join(posix.dirname(from), spec));
  return spec;
}
const strip = (p: string) => p.replace(/\.(ts|tsx|mts)$/, "").replace(/\/index$/, "");

const isJournalModule = (p: string) =>
  /^src\/domain\/money-journal$/.test(p) || /^src\/domain\/salary-cycles$/.test(p)
  // Normal spend (Amendment 2026-12-27, D-NS1): the owner-approved read-only exception lives on the island too.
  || /^src\/domain\/normal-spend$/.test(p) || /^src\/infra\/money-journal-[a-z]+$/.test(p) || /^src\/app\/money-journal\.usecases$/.test(p)
  || p.startsWith("app/(root)/earnings/journal/")
  // Lent money (lent-money-and-gadgets.md D-LG1): journal `lent` rows only, held to the same island rules.
  || /^src\/domain\/lent-money$/.test(p) || /^src\/app\/lent-money\.usecases$/.test(p)
  // Earnings hub Overview (earnings-hub.md D-EH2) reads journal figures, so it is held to the same island rules.
  || /^src\/domain\/earnings-overview$/.test(p) || /^app\/\(root\)\/earnings\/[^/]+$/.test(p);
/** D-MF2 (earnings-money-flow.md): the single allowlisted composition module and its use case. */
const isFlowModule = (p: string) => p === "src/domain/money-flow" || p === "src/app/money-flow.usecases";
const MAY_IMPORT_JOURNAL = (file: string) =>
  isJournalModule(strip(file))
  || isFlowModule(strip(file))                  // D-MF2: the one read-only composition exception
  || file === "src/infra/db/schema.ts"          // re-exports the table so drizzle-kit sees it
  || file === "src/infra/container.ts";         // composition root only

section("nobody outside the journal imports it");
const offenders: string[] = [];
for (const file of files) {
  if (MAY_IMPORT_JOURNAL(file)) continue;
  for (const spec of specifiers(readFileSync(file, "utf8"))) {
    if (isJournalModule(strip(resolve(file, spec)))) offenders.push(`${file} → ${spec}`);
  }
}
check("no outside importer", offenders.join("\n"), "");

section("container exposes the journal only as its own service");
const container = readFileSync("src/infra/container.ts", "utf8");
const containerJournalLines = container.split("\n").filter((line) => /money-?journal/i.test(line) && /import/.test(line));
checkTrue("container imports at most the wiring/store/use cases", containerJournalLines.every((line) => /money-journal-(wiring|store|readers)|money-journal\.usecases/.test(line)));

section("journal modules import nothing that posts or scores");
const FORBIDDEN = [
  /^src\/domain\/(scoring|projection)(\/|$)/, /^src\/domain\/(transactions|portfolio|risk|milestones|horizon|balance-health|reports)$/,
  /^src\/app\/(standing|standing-tier|daily-standing|projection|ledger|reports|nps-projection|banking)\.usecases$/,
  /^src\/infra\/(repositories|manual-finance-writes|projection-store|tier-history-store|standing-snapshot-users)$/,
  /^app\/\(root\)\/(dashboard|worth|standing|projection)(\/|$)/,
];
const leaks: string[] = [];
for (const file of files.filter((f) => isJournalModule(strip(f)))) {
  for (const spec of specifiers(readFileSync(file, "utf8"))) {
    const target = strip(resolve(file, spec));
    if (FORBIDDEN.some((re) => re.test(target))) leaks.push(`${file} → ${spec}`);
  }
}
check("no forbidden dependency", leaks.join("\n"), "");
checkTrue("the scan actually saw the journal files", files.filter((f) => isJournalModule(strip(f))).length >= 8);

section("D-MF2: only the Earnings page and its adapter import the money-flow modules");
const MAY_IMPORT_FLOW = (file: string) =>
  isFlowModule(strip(file)) || /^app\/\(root\)\/earnings\/[^/]+$/.test(strip(file))
  || file === "src/infra/money-flow-store.ts" || file === "src/infra/container.ts";
const flowOffenders: string[] = [];
const WORTH_SCORING = /^(src\/domain\/(scoring|projection|horizon|portfolio|risk|milestones|balance-health|reports)|src\/app\/(standing|standing-tier|daily-standing|projection|nps-projection|reports)|app\/\(root\)\/(dashboard|worth|standing|projection))/;
const worthLeaks: string[] = [];
for (const file of files) {
  for (const spec of specifiers(readFileSync(file, "utf8"))) {
    if (!isFlowModule(strip(resolve(file, spec)))) continue;
    if (!MAY_IMPORT_FLOW(file)) flowOffenders.push(`${file} → ${spec}`);
    if (WORTH_SCORING.test(strip(file))) worthLeaks.push(`${file} → ${spec}`);
  }
}
check("no other importer of money-flow", flowOffenders.join("\n"), "");
check("no worth, scoring, standing or projection module imports money-flow", worthLeaks.join("\n"), "");
checkTrue("the flow modules exist", files.some((f) => strip(f) === "src/domain/money-flow") && files.some((f) => strip(f) === "src/app/money-flow.usecases"));
const flowStore = readFileSync("src/infra/money-flow-store.ts", "utf8");
checkTrue("the flow adapter only reads", !/\b(insert|update|delete)\b/i.test(flowStore.replace(/deleted_at/g, "")));

section("P12-AC10: salary cycles stay on the island");
const cyclesSrc = readFileSync("src/domain/salary-cycles.ts", "utf8");
const cycleImports = specifiers(cyclesSrc).map((spec) => strip(resolve("src/domain/salary-cycles.ts", spec)));
checkTrue("salary-cycles imports only journal/family domain and core", cycleImports.every((t) => /^src\/(core\/|domain\/(money-journal|family-held)$)/.test(t)));
const cycleImporters = files.filter((f) => specifiers(readFileSync(f, "utf8")).some((spec) => strip(resolve(f, spec)) === "src/domain/salary-cycles"));
check("no worth/standing/scoring/projection module imports salary-cycles", cycleImporters.filter((f) => WORTH_SCORING.test(strip(f))).join("\n"), "");
const readersSrc = readFileSync("src/infra/money-journal-readers.ts", "utf8");
checkTrue("cycle readers never write", !/\.(insert|update|delete)\(/.test(readersSrc));
checkTrue("cycle readers import no ledger code (net worth arrives as a structural port)", !/repositories|domain\/transactions/.test(readersSrc));

section("D-NS1: normal spend stays on the island");
const nsImports = specifiers(readFileSync("src/domain/normal-spend.ts", "utf8")).map((spec) => strip(resolve("src/domain/normal-spend.ts", spec)));
checkTrue("normal-spend imports only core, the journal and salary cycles", nsImports.every((t) => /^src\/(core\/|domain\/(money-journal|salary-cycles)$)/.test(t)));
const nsImporters = files.filter((f) => specifiers(readFileSync(f, "utf8")).some((spec) => strip(resolve(f, spec)) === "src/domain/normal-spend"));
check("no worth/standing/scoring/projection module imports normal-spend", nsImporters.filter((f) => WORTH_SCORING.test(strip(f))).join("\n"), "");

section("the store never writes ledger tables");
const store = readFileSync("src/infra/money-journal-store.ts", "utf8");
checkTrue("no insert/update on postings, transactions or accounts", !/\.(insert|update|delete)\(\s*(postings|transactions|ledgerAccounts)\b/.test(store));
checkTrue("every journal write touches no ledger account", (store.match(/touchedAccountIds: \[\]/g) ?? []).length === 4);

done();
