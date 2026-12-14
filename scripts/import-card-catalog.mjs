#!/usr/bin/env node
/**
 * Builds Kosh's card catalog (src/infra/card-catalog/catalog.json) from a local clone of
 * the MIT-licensed DrftingWood/credit_cards_india dataset (card-benefits.md, Phase 1).
 *
 *   git clone --depth 1 https://github.com/DrftingWood/credit_cards_india <dir>
 *   npx -p js-yaml node scripts/import-card-catalog.mjs <dir>
 *
 * Only the record in force (effective_until null) of each section is kept, and only the
 * fields Kosh shows. Every card keeps its source URL and retrieved-on date. The output is
 * committed, so each refresh is reviewed as a git diff before it ships; nothing is
 * fetched at runtime. Issuer logos and colours in the dataset are NOT copied (trademarks).
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

const root = process.argv[2];
if (!root) {
  console.error("usage: node scripts/import-card-catalog.mjs <path-to-credit_cards_india-clone>");
  process.exit(2);
}
const require = createRequire(join(process.cwd(), "package.json"));
let yaml;
try {
  yaml = require("js-yaml");
} catch {
  console.error("js-yaml is needed: run with `npx -p js-yaml node scripts/import-card-catalog.mjs <dir>`.");
  process.exit(2);
}

const load = (path) => yaml.load(readFileSync(path, "utf8"));
const current = (list) => (Array.isArray(list) ? list.find((r) => r && r.effective_until == null) ?? null : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const date = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : text(v));

function lounge(scope, raw) {
  if (!raw || typeof raw !== "object") return null;
  const visits = raw.visits_per_cycle === "unlimited" ? "unlimited" : num(raw.visits_per_cycle);
  return {
    scope,
    visits,
    cycle: text(raw.cycle),
    spendThresholdInr: num(raw.spend_threshold_inr),
    spendThresholdCycle: text(raw.spend_threshold_cycle),
    via: Array.isArray(raw.via) ? raw.via.filter((v) => typeof v === "string") : [],
    notes: text(raw.notes),
  };
}

const issuers = Object.fromEntries(
  readdirSync(join(root, "data/issuers")).filter((f) => f.endsWith(".yaml")).map((f) => {
    const i = load(join(root, "data/issuers", f));
    return [i.id, text(i.short_name) ?? text(i.name) ?? i.id];
  }),
);

const cards = [];
const cardsDir = join(root, "data/cards");
for (const issuerDir of readdirSync(cardsDir).sort()) {
  const dir = join(cardsDir, issuerDir);
  if (!statSync(dir).isDirectory()) continue;
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".yaml")).sort()) {
    const c = load(join(dir, file));
    if (!c?.id) continue; // discontinued cards stay: people still hold them
    const fees = current(c.fees);
    const rewards = current(c.rewards);
    const benefits = current(c.benefits) ?? {};
    const la = benefits.lounge_access ?? {};
    const source = benefits.source ?? fees?.source ?? rewards?.source ?? {};
    cards.push({
      id: c.id,
      name: c.name,
      issuer: c.issuer,
      issuerName: issuers[c.issuer] ?? c.issuer,
      network: text(c.network),
      tier: text(c.tier),
      coBrand: text(c.co_brand?.partner),
      status: text(c.status) ?? "active",
      fees: fees && {
        joiningInr: num(fees.joining_fee_inr),
        annualInr: num(fees.annual_fee_inr),
        waiver: typeof fees.fee_waiver === "object" && fees.fee_waiver
          ? { spendInr: num(fees.fee_waiver.spend_inr), cycle: text(fees.fee_waiver.cycle), text: text(fees.fee_waiver.conditions) }
          : text(fees.fee_waiver) ? { spendInr: null, cycle: null, text: text(fees.fee_waiver) } : null,
        forexMarkupPct: num(fees.forex_markup_pct),
      },
      rewards: rewards && {
        currencyName: text(rewards.currency_name) ?? text(rewards.currency),
        baseRate: num(rewards.base?.rate),
        perInr: num(rewards.base?.per_inr),
        unitValueInr: num(rewards.base?.unit_value_inr),
      },
      lounges: [lounge("domestic", la.domestic), lounge("international", la.international)].filter(Boolean),
      milestones: (Array.isArray(benefits.milestones) ? benefits.milestones : [])
        .map((m) => ({ spendInr: num(m.spend_inr), cycle: text(m.cycle), benefit: text(m.benefit) }))
        .filter((m) => m.benefit),
      fuel: benefits.fuel_surcharge_waiver
        ? { pct: num(benefits.fuel_surcharge_waiver.pct), capPerCycleInr: num(benefits.fuel_surcharge_waiver.cap_per_cycle_inr), cycle: text(benefits.fuel_surcharge_waiver.cycle) }
        : null,
      other: (Array.isArray(benefits.other) ? benefits.other : [])
        .map((o) => ({ name: text(o.name), description: text(o.description) }))
        .filter((o) => o.name),
      source: { url: text(source.url), retrievedOn: date(source.retrieved_on) },
      effectiveFrom: date(benefits.effective_from ?? fees?.effective_from),
    });
  }
}

const out = resolve("src/infra/card-catalog");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "catalog.json"), JSON.stringify({ dataset: "DrftingWood/credit_cards_india", license: "MIT", cards }) + "\n");
writeFileSync(join(out, "LICENSE-credit_cards_india.txt"), readFileSync(join(root, "LICENSE"), "utf8"));
console.log(`${cards.length} cards written to ${join(out, "catalog.json")}`);
