import { createElement as h } from "react";
import { renderToStaticMarkup as render } from "react-dom/server.browser";
import { readFileSync } from "node:fs";
import { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { worth } from "@/domain/horizon";
import { scoreCard, type ScoreCard } from "@/domain/scoring/score-card";
import {
  NetWorthSummaryBuilder, parseMode, TOGGLE_LABEL, toggleHref, type DashboardInputs,
} from "../app/(root)/dashboard/_model/net-worth-summary-builder";
import { PendingReconciliationItem } from "../app/(root)/dashboard/_model/pending-reconciliation-item";
import { ActionItemBuilder, DEFAULT_ACTION_ITEM_ROUTES, NO_ACTION_ITEMS } from "../app/(root)/dashboard/_model/action-item-builder";
import { FinancialHealthTriage } from "../app/(root)/dashboard/_model/financial-health-triage";
import { DEFAULT_KPI_THRESHOLDS, KpiAssessmentPolicy, KpiSummaryBuilder } from "../app/(root)/dashboard/_model/kpi-summary-builder";
import { AnalyticsToggle, DashboardHero, FullAnalytics, InsightRow } from "../app/(root)/dashboard/_components/net-worth-analytics";
import { check, checkTrue, done, section } from "./harness";

// Made-up figures only.
const inr = (v: string) => Money.fromRupees(v);
const strip = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const breakdown = worth([
  { side: "ASSET", horizon: "SHORT", value: inr("600000") },
  { side: "ASSET", horizon: "MID", value: inr("1200000") },
  { side: "ASSET", horizon: "LONG", value: inr("2400000") },
  { side: "LIABILITY", horizon: null, value: inr("100000") },
]);
const refusedCard = scoreCard(new Map(), { healthCover: "covered", foir: null }, null);
const base: DashboardInputs = {
  breakdown, card: refusedCard, change: inr("38900"), savingsRate: Percentage.ratio(inr("41"), inr("100")), runwayMonths: 5.8,
  liquid: inr("500000"), liquidShortfall: null, pendingImports: new PendingReconciliationItem([]), unmatchedTransfers: Money.zero(),
  assets: inr("4200000"), liabilities: inr("100000"), peak: inr("1750000"), earnedIncome12: inr("1800000"), coreExpense12: inr("1100000"), earnedByAccount: [], unclassifiedInflows: Money.zero(), unclassifiedOutflows: Money.zero(),
  lines: [
    { side: "ASSET", group: "BANK", horizon: "SHORT", value: inr("600000") },
    { side: "ASSET", group: "RETIREMENT", horizon: "LONG", value: inr("2400000") },
    { side: "ASSET", group: "VEHICLE", horizon: null, value: inr("90000") },
    { side: "LIABILITY", group: "LOAN", horizon: null, value: inr("100000") },
  ],
  flows: [{ month: "2026-11", income: inr("150000"), expense: inr("90000") }, { month: "2026-12", income: inr("150000"), expense: inr("80000") }],
};

section("mode: simple by default, full only on ?view=full");
check("no param", parseMode(undefined), "simple");
check("junk", parseMode("everything"), "simple");
check("full", parseMode("full"), "full");
check("toggle opens", toggleHref("simple", "real"), "/dashboard?view=full");
check("toggle closes", toggleHref("full", "real"), "/dashboard");
check("toggle keeps nominal basis", toggleHref("simple", "nominal"), "/dashboard?basis=nominal&view=full");

section("headline figures come from the horizon breakdown");
const summary = new NetWorthSummaryBuilder();
const view = summary.build(base);
check("net = short + mid − near liabilities", view.net, "₹17,00,000");
check("total adds long", view.total, "₹41,00,000");
const hero = strip(render(h(DashboardHero, { view })));
checkTrue("hero leads with Net worth, Total secondary (owner reversed Q1, 2026-12-24)", hero.includes("Net worth") && hero.includes("₹17,00,000") && hero.includes("Total worth ₹41,00,000"));

section("health: a refused composite stays refused — no invented score");
check("word", view.health.word, "Unscored");
const triage = new FinancialHealthTriage(0.7).triage(refusedCard);
check("six pillars listed", triage.all.length, 6);
checkTrue("unknown pillars show the em-dash", triage.all.every((p) => p.value === "—" && p.score === null));
const scored = { ...refusedCard, tier: { tier: "MIDDLE", label: "Tier 2", earned: "MIDDLE", ceilings: [], toNext: null, droppedFrom: null, heldByMargin: false } } as unknown as ScoreCard;
check("scored tier shows as one level word", summary.build({ ...base, card: scored }).health.word, "Radiant");
const pillarsText = triage.all.map((p) => `${p.name} ${p.value} ${p.note ?? ""}`).join(" ");
checkTrue("pillar triage names every pillar", ["Runway", "Savings", "Debt", "Protection"].every((n) => pillarsText.includes(n)));
checkTrue("no points or gamified words", !/\bpoints?\b|\bXP\b|streak|badge/i.test(pillarsText));

section("action items: facts that need action, in order of urgency");
const actions = new ActionItemBuilder(DEFAULT_ACTION_ITEM_ROUTES);
checkTrue("unknown pillar asks for data", actions.build(base).some((m) => m.panel.primary?.href === "/standing"));
const busy = actions.build({ ...base, pendingImports: new PendingReconciliationItem([{ batchId: "b1", source: "FILE", rows: 1 }, { batchId: "b2", source: "FILE", rows: 2 }]), liquidShortfall: inr("20000") });
check("pending import comes first", busy[0]!.panel.primary?.href, "/imports");
check("imports, shortfall, pillars", busy.map((m) => m.key).join(","), "reconcile-imports,liquidity-shortfall,pillar-data");
const calm = actions.build({ ...base, card: { ...scored, composite: { ...scored.composite, pillars: [] } } as ScoreCard, lines: [] , breakdown: worth([]) });
check("nothing to do", calm.length, 0);
checkTrue("empty state copy", readFileSync("app/(root)/dashboard/_components/dashboard-overview-cards.tsx", "utf8").includes("{NO_ACTION_ITEMS}") && NO_ACTION_ITEMS === "Nothing needs you right now.");

section("full analytics: hidden by default");
check("four KPIs by default", new KpiSummaryBuilder(new KpiAssessmentPolicy(DEFAULT_KPI_THRESHOLDS)).build(base).length, 4);
const toggle = render(h(AnalyticsToggle, { mode: "simple", href: toggleHref("simple", "real") }));
checkTrue("toggle is a link to ?view=full", toggle.includes('href="/dashboard?view=full"') && toggle.includes(TOGGLE_LABEL.simple));
checkTrue("toggle says collapsed", toggle.includes('aria-expanded="false"'));
const full = render(h(FullAnalytics, { view }));
checkTrue("full view has the horizon table", full.includes("<table") && strip(full).includes("Retirement"));
checkTrue("unset horizon is shown, not guessed", strip(full).includes("Vehicles"));
checkTrue("cash-flow bars drawn with a text alternative", full.includes("<svg") && full.includes("Money in and out by month"));
checkTrue("no outcome predictions", !/will (grow|reach|rise)|predict|forecast/i.test(strip(full) + strip(render(h(InsightRow, { insights: view.moreInsights, label: "x" })))));

section("pending reconciliation item is source-aware");
{
  const none = new PendingReconciliationItem([]);
  check("no rows → no prompt", none.prompt(), null);
  const wallet = new PendingReconciliationItem([{ batchId: "w1", source: "WALLET", rows: 4 }]);
  check("wallet wording", wallet.prompt()!.text, "Review 4 synced transactions Wallet couldn't post");
  check("one batch deep-links", wallet.prompt()!.href, "/imports/w1");
  check("wallet banner", wallet.bannerText(), "4 synced transactions are not counted yet.");
  const file = new PendingReconciliationItem([{ batchId: "f1", source: "FILE", rows: 1 }, { batchId: "f2", source: "FILE", rows: 2 }]);
  check("file wording kept", file.prompt()!.text, "Finish reviewing 3 imported rows");
  check("many batches → list", file.href, "/imports");
  const mixed = new PendingReconciliationItem([{ batchId: "w1", source: "WALLET", rows: 1 }, { batchId: "f1", source: "FILE", rows: 1 }]);
  check("mixed wording", mixed.prompt()!.text, "Review 2 imported or synced rows");
  check("mixed href", mixed.href, "/imports");
}

done();
