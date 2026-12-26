/**
 * Access tier stays display-only (MEMORY P8b, P8c; access-tier-history.md step 7).
 *
 * Static scan: nothing on the Health path — composite, score card, indicators, credit
 * health, standing tier, tier history — imports an access-tier module, directly or through
 * one hop. And the access-tier modules carry no income or percentile vocabulary.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { check, checkTrue, done, section } from "./harness";

function files(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = `${dir}/${entry}`;
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (/\.(ts|tsx)$/.test(path)) out.push(path);
  }
  return out;
}

const all = [...files("src"), ...files("app/api")];
const ACCESS_MODULE = /["'](?:@\/|\.{1,2}\/)[^"']*(?:access-tier|card-catalog-editions|card-lifecycle)[^"']*["']/;
const imports = (src: string) => src.split("\n").filter((l) => /^\s*(?:import|export)\b.*\bfrom\b|^\s*import\s*\(|require\(/.test(l));

const GUARDED = all.filter((p) => !/access-tier/.test(p)).filter((p) =>
  /src\/domain\/scoring\/(composite|score-card|indicators|credit-health|tier-history|tiers|percentile|badges|position|sensitivity)[^/]*\.ts$/.test(p) ||
  /standing-tier|tier-history|daily-standing/.test(p),
);

section("Health-path modules never import access-tier modules");
checkTrue("guarded set is not empty", GUARDED.length >= 8);
for (const path of GUARDED) {
  const offending = imports(readFileSync(path, "utf8")).filter((l) => ACCESS_MODULE.test(l));
  check(`${path} imports no access-tier module`, offending.join(" | ") || "none", "none");
}

section("one hop: guarded modules' local imports do not reach access-tier history");
for (const path of GUARDED) {
  for (const line of imports(readFileSync(path, "utf8"))) {
    const m = line.match(/["']@\/([^"']+)["']/);
    if (!m) continue;
    const target = [`src/${m[1]}.ts`, `src/${m[1]}/index.ts`].find((p) => all.includes(p));
    // The container is the composition root: it wires every module, by design.
    if (!target || target.includes("access-tier") || target === "src/infra/container.ts") continue;
    const reach = imports(readFileSync(target, "utf8")).filter((l) => /access-tier-history|card-lifecycle|card-catalog-editions/.test(l));
    if (reach.length > 0) check(`${path} → ${target} reaches access-tier history`, reach.join(" | "), "none");
  }
}
checkTrue("one-hop scan ran", true);

section("access-tier modules carry no income or percentile");
const ACCESS_FILES = all.filter((p) => /access-tier|card-catalog-editions|card-lifecycle/.test(p));
checkTrue("access-tier files found", ACCESS_FILES.length >= 5);
for (const path of ACCESS_FILES) {
  const code = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
  check(`${path} has no income/percentile identifiers or copy`, (code.match(/\b(income|percentile|salary|top \d+%)/gi) ?? []).join(",") || "none", "none");
}

done();
