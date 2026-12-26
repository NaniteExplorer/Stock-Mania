/**
 * avg-buy-price-incl-excl-tax.md AC10: the health score and pillar scores do not move
 * when charges are recorded component by component instead of as one total.
 *
 * Two halves:
 *  1. The import graph from every scoring / standing entry point reaches none of the new
 *     cost-view modules (trade-charges, cost-views, pl-labels), and none of them reads
 *     the portfolio valuation's realised figure — so nothing the feature changed can
 *     feed a score.
 *  2. The valuation figures that *other* screens consume (invested, market value,
 *     unrealised, absolute return) are byte-identical for the same position recorded
 *     with a fused total vs. a full breakdown of the same total.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { Currency, Money } from "@/core/money";
import { Quantity, UnitPrice } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { InstrumentId, ListedEquity, type InstrumentRepository, type PriceLookup } from "@/domain/instruments";
import { Lot, type LotRepository } from "@/domain/lots";
import { AccountId } from "@/domain/accounts";
import { ValuePortfolio } from "@/app/investing.usecases";
import { UserId } from "@/core/kernel";
import { check, checkDeep, checkTrue, done, section } from "./harness";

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
  // Type-only imports erase at compile time, so they cannot carry a value into a score.
  const text = readFileSync(file, "utf8").replace(/^import type [^;]+;/gm, "");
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
    if (file === COMPOSITION_ROOT) continue;
    for (const dep of importsOf(file)) if (!seen.has(dep)) stack.push(dep);
  }
  return seen;
}
const walk = (dir: string): string[] => existsSync(dir) ? readdirSync(dir).flatMap((name) => {
  const p = `${dir}/${name}`;
  return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(name) ? [p] : [];
}) : [];

async function main() {
  section("scoring entry points reach none of the new modules");
  const entries = [
    ...walk("src/domain/scoring"),
    "src/app/standing.usecases.ts", "src/app/daily-standing.usecases.ts", "src/app/standing-tier.usecases.ts",
  ].filter((p) => existsSync(p));
  checkTrue("scoring tree found", entries.length > 3);
  const reached = closure(entries);
  const leaks = [...reached].filter((f) => /domain\/(trade-charges|cost-views|pl-labels)\.ts$/.test(f));
  check("new modules reached from scoring", leaks.join(", "), "");
  const readsRealised = entries.filter((f) => /realisedNet|realisedGross|costGross|chargesStatus/.test(readFileSync(f, "utf8")));
  check("scoring files reading the new fields", readsRealised.join(", "), "");

  section("valuation figures identical: fused total vs. breakdown of the same total");
  const inst = new ListedEquity({
    id: InstrumentId.from("iso-1"), symbol: "ISO", name: "Iso", currency: Currency.INR, assetAccountId: AccountId.from("00000000-0000-4000-8000-000000000001"),
  } as unknown as ConstructorParameters<typeof ListedEquity>[0]);
  const prices: PriceLookup = { async priceOn() { return { price: UnitPrice.of("1050", Currency.INR), pricedOn: CalendarDate.parse("2025-06-01"), isStale: false, rung: "EXACT" }; } };
  const run = async (lot: Lot) => {
    const result = await new ValuePortfolio(
      { list: async () => [inst] } as unknown as InstrumentRepository,
      { allLots: async () => [lot], disposalsWithin: async () => [], tradesFor: async () => [] } as unknown as LotRepository,
      prices,
    ).execute({ userId: UserId.from("u"), asOf: CalendarDate.parse("2025-06-01") });
    if (!result.ok) throw new Error(result.error.message);
    const v = result.value;
    return [v.totalCost?.toString(), v.totalMarketValue?.toString(), v.unrealisedGain?.toString(), v.absoluteReturn?.toString(), v.realisedGain?.toString()];
  };
  const base = { instrumentId: inst.id, acquiredOn: CalendarDate.parse("2025-04-01"), originalQuantity: Quantity.fromString("10"), cost: Money.fromRupees("10000"), buyCharges: Money.fromRupees("11.88"), openedByTransactionId: "t" };
  const fused = await run(Lot.open(base));
  const split = await run(Lot.open({ ...base, nonDeductibleBuyCharges: Money.fromRupees("10") }));
  checkDeep("totalCost, MV, unrealised, absolute return, realised unchanged", split, fused);
  done();
}
void main();
