import { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { worth } from "@/domain/horizon";
import { scoreCard, type ScoreCard } from "@/domain/scoring/score-card";
import type { DashboardInputs } from "../app/(root)/dashboard/_model/net-worth-summary-builder";
import { PendingReconciliationItem } from "../app/(root)/dashboard/_model/pending-reconciliation-item";
import { DashboardOverviewBuilder, FINANCIAL_HEALTH_PANEL } from "../app/(root)/dashboard/_model/dashboard-overview-builder";
import { DashboardPanelState } from "../app/(root)/dashboard/_model/dashboard-panel-state";
import { ActionItemBuilder, DEFAULT_ACTION_ITEM_ROUTES } from "../app/(root)/dashboard/_model/action-item-builder";
import { DEFAULT_KPI_THRESHOLDS, KpiAssessmentPolicy, KpiSummaryBuilder } from "../app/(root)/dashboard/_model/kpi-summary-builder";
import { FinancialHealthTriage } from "../app/(root)/dashboard/_model/financial-health-triage";
import { check, checkDeep, checkTrue, done, section } from "./harness";

// Made-up figures only.
const inr = (v: string) => Money.fromRupees(v);
const breakdown = worth([
  { side: "ASSET", horizon: "SHORT", value: inr("600000") },
  { side: "ASSET", horizon: "LONG", value: inr("2400000") },
  { side: "LIABILITY", horizon: null, value: inr("100000") },
]);
const base: DashboardInputs = {
  breakdown, card: scoreCard(new Map(), { healthCover: "covered", foir: null }, null), change: inr("38900"), changeSince: "Nov 2026",
  savingsRate: Percentage.ratio(inr("41"), inr("100")), runwayMonths: 5.8, liquid: inr("500000"), liquidShortfall: null,
  pendingImports: new PendingReconciliationItem([]), unmatchedTransfers: Money.zero(), assets: inr("3000000"), liabilities: inr("100000"),
  peak: inr("1750000"), earnedIncome12: inr("1800000"), coreExpense12: inr("1100000"), earnedByAccount: [], unclassifiedInflows: Money.zero(), unclassifiedOutflows: Money.zero(), lines: [], flows: [],
};

section("panel state: only known keys open; href keeps other params");
const keys = new DashboardPanelState("/dashboard", new Set(["kpi-runway", "financial-health"]));
check("known", keys.parse("kpi-runway"), "kpi-runway");
check("unknown is closed", keys.parse("evil"), null);
check("missing is closed", keys.parse(undefined), null);
check("array takes first", keys.parse(["financial-health", "x"]), "financial-health");
check("open keeps view", keys.href({ view: "full", panel: "old", range: undefined }, "financial-health"), "/dashboard?view=full&panel=financial-health");
check("close removes panel", keys.href({ panel: "financial-health" }, null), "/dashboard");

section("KPI assessments: thresholds injected");
const v = new KpiAssessmentPolicy(DEFAULT_KPI_THRESHOLDS);
check("savings low", v.savings(6.5).tone, "warning");
check("savings fair", v.savings(15).word, "Fair");
check("savings healthy", v.savings(41).word, "Healthy");
check("savings unknown", v.savings(null).word, "Not enough data");
check("runway thin", v.runway(1.2).word, "Thin");
check("runway okay", v.runway(5.8).word, "Okay");
check("runway comfortable", v.runway(14.1).word, "Comfortable");
check("change up", v.change(inr("10")).word, "▲ Net worth up");
check("change down", v.change(inr("-10")).word, "▼ Net worth down");
check("change none", v.change(null).word, "Not enough data");
check("liquid short", v.liquid(inr("5")).tone, "loss");
check("custom thresholds", new KpiAssessmentPolicy({ ...DEFAULT_KPI_THRESHOLDS, runwayComfortable: 5 }).runway(5.8).word, "Comfortable");

section("financial-health triage: below the bar, weakest first; strong ones apart");
const stub = {
  composite: { pillars: [
    { state: "scored", pillar: "RUNWAY", score: 0.2, indicators: [] },
    { state: "scored", pillar: "SAVINGS", score: 0.14, indicators: [] },
    { state: "scored", pillar: "DEBT", score: 1, indicators: [] },
    { state: "scored", pillar: "STABILITY", score: 0.7, indicators: [] },
    { state: "unknown", pillar: "PROTECT", missing: ["x: no data"], indicators: [] },
    { state: "not-applicable", pillar: "RETIREMENT", indicators: [] },
  ] },
  provisional: [{ pillar: "SAVINGS", note: "Provisional: 19 of 24 months recorded up to 2026-11." }],
} as unknown as ScoreCard;
const t = new FinancialHealthTriage(0.7).triage(stub);
checkDeep("attention order", t.attention.map((p) => p.name), ["Savings", "Runway"]);
checkDeep("strong (0.70 is not below)", t.strong.map((p) => p.name), ["Debt", "Income stability"]);
check("all six", t.all.length, 6);
check("provisional tagged", t.attention[0]!.provisional, true);
check("unknown has no score", t.all.find((p) => p.name === "Protection")!.score, null);

section("action items: only real facts, with routes");
const builder = new ActionItemBuilder(DEFAULT_ACTION_ITEM_ROUTES);
checkDeep("unscored pillars are an action item", builder.build(base).map((c) => c.key), ["pillar-data"]);
const imports = new PendingReconciliationItem([{ batchId: "b1", rows: 3, source: "WALLET" }] as never);
const cards = builder.build({ ...base, pendingImports: imports, unmatchedTransfers: inr("19767") });
checkDeep("keys", cards.map((c) => c.key), ["reconcile-imports", "reconcile-transfers", "pillar-data"]);
check("imports count", cards[0]!.count, "3");
check("imports CTA from PendingReconciliationItem", cards[0]!.panel.primary?.href, imports.href);
check("transfers primary", cards[1]!.panel.primary?.href, "/transactions");
checkTrue("never 'an account Kosh doesn't know'", !cards[1]!.line.includes("doesn't know"));
// Transit amendment 2026-12-29: only the legs the resolver could not pair.
const unpaired = builder.build({ ...base, unmatchedTransfers: inr("-234698"), unpairedTransfers: {
  count: 2, net: inr("-1500"),
  legs: [
    { date: "2026-05-01", account: "Card A", description: "Card payment", amount: inr("-2000") },
    { date: "2026-05-03", account: "Bank B", description: "Move", amount: inr("500") },
  ],
} });
const transitCard = unpaired.find((c) => c.key === "reconcile-transfers")!;
check("unpaired line", transitCard.line, "2 transfers Kosh couldn't pair");
check("unpaired panel lists each leg", transitCard.panel.rows.length, 2);
check("unpaired row label is the account", transitCard.panel.rows[0]!.label, "Card A");
checkTrue("no Wallet-fix wording", !/wallet/i.test(transitCard.panel.description));
check("all paired: no card", builder.build({ ...base, unmatchedTransfers: inr("-234698"), unpairedTransfers: { count: 0, net: Money.zero(), legs: [] } }).some((c) => c.key === "reconcile-transfers"), false);

section("composition and render");
const d = DashboardOverviewBuilder.standard().build({ ...base, card: stub });
check("four KPIs", d.kpis.length, 4);
checkTrue("financial-health panel key", d.panelKeys.has(FINANCIAL_HEALTH_PANEL));
check("runway assessment from real input", d.kpis.find((x) => x.key === "kpi-runway")!.assessment.word, "Okay");
checkDeep("doing well", d.health.strong.map((p) => `${p.name} ${p.value}`), ["Debt 1.00", "Income stability 0.70"]);
// The view (dialog/Radix) is not renderable in this esbuild runner; it is covered by typecheck and check:ui.

section("savings rate panel: earned income, breakdown, to-categorise note");
const kpis = new KpiSummaryBuilder(new KpiAssessmentPolicy(DEFAULT_KPI_THRESHOLDS));
const savings = (input: DashboardInputs) => kpis.build(input).find((k) => k.key === "kpi-savings")!.panel;
const calm = savings(base);
check("label", calm.rows[0]?.label, "Earned income (last 12 months)");
check("no note when nothing unclassified", calm.note, undefined);
check("kept = earned − core", calm.rows[calm.rows.length - 1]?.label, "Kept");
const busy = savings({ ...base, earnedByAccount: [{ name: "Salary", amount: inr("1500000") }, { name: "Bonus", amount: inr("300000") }],
  unclassifiedInflows: inr("1000000"), unclassifiedOutflows: inr("250000") });
checkDeep("breakdown rows", busy.rows.slice(1, 3).map((r) => r.label), ["Salary", "Bonus"]);
checkTrue("note names both sides", (busy.note?.text ?? "").startsWith("To categorise: ") && (busy.note?.text ?? "").includes(" in · ") && (busy.note?.text ?? "").endsWith(" out"));
check("note links to transactions", busy.note?.href, "/transactions");
const inOnly = savings({ ...base, unclassifiedInflows: inr("5"), unclassifiedOutflows: Money.zero() });
checkTrue("note when only inflows", inOnly.note !== undefined);

done();
