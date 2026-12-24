import { createElement as h } from "react";
import { renderToStaticMarkup as render } from "react-dom/server.browser";
import { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { worth } from "@/domain/horizon";
import { scoreCard, type ScoreCard } from "@/domain/scoring/score-card";
import {
  buildDashboardView, MAX_MOVES, NO_MOVES, parseMode, TOGGLE_LABEL, toggleHref, type DashboardInputs,
} from "../app/(root)/dashboard/dashboard-model";
import { DashboardHero, DisclosureToggle, FullAnalytics, InsightRow, NextMoves, PillarList } from "../app/(root)/dashboard/dashboard-view";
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
  liquid: inr("500000"), liquidShortfall: null, pendingImportRows: 0, unmatchedTransfers: Money.zero(),
  assets: inr("4200000"), liabilities: inr("100000"), peak: inr("1750000"), income12: inr("1800000"), expense12: inr("1100000"),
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
const view = buildDashboardView(base);
check("net = short + mid − near liabilities", view.net, "₹17,00,000");
check("total adds long", view.total, "₹41,00,000");
const hero = strip(render(h(DashboardHero, { view })));
checkTrue("hero leads with Net worth, Total secondary (owner reversed Q1, 2026-12-24)", hero.includes("Net worth") && hero.includes("₹17,00,000") && hero.includes("Total worth ₹41,00,000"));

section("health: a refused composite stays refused — no invented score");
check("word", view.health.word, "Unscored");
check("six pillars listed", view.health.pillars.length, 6);
checkTrue("unknown pillars show the em-dash", view.health.pillars.every((p) => p.value === "—" && !p.known));
const scored = { ...refusedCard, tier: { tier: "MIDDLE", label: "Tier 2", earned: "MIDDLE", ceilings: [], toNext: null, droppedFrom: null, heldByMargin: false } } as unknown as ScoreCard;
check("scored tier shows as one level word", buildDashboardView({ ...base, card: scored }).health.word, "Level 2");
const pillarsHtml = strip(render(h(PillarList, { view })));
checkTrue("pillar list renders names", ["Runway", "Savings", "Debt", "Protection"].every((n) => pillarsHtml.includes(n)));
checkTrue("no points or gamified words", !/\bpoints?\b|\bXP\b|streak|badge/i.test(pillarsHtml));

section("next moves: facts that need action, at most three");
checkTrue("capped", view.moves.length <= MAX_MOVES);
checkTrue("unknown pillar asks for data", view.moves.some((m) => m.href === "/standing"));
const busy = buildDashboardView({ ...base, pendingImportRows: 3, liquidShortfall: inr("20000") });
check("pending import comes first", busy.moves[0]!.href, "/imports");
check("still three", busy.moves.length, 3);
const calm = buildDashboardView({ ...base, card: { ...scored, composite: { ...scored.composite, pillars: [] } } as ScoreCard, lines: [] , breakdown: worth([]) });
check("nothing to do", calm.moves.length, 0);
checkTrue("empty state copy", strip(render(h(NextMoves, { view: calm }))).includes(NO_MOVES));

section("disclosure: the default hides the full analytics");
check("four insights by default", view.insights.length, 4);
const toggle = render(h(DisclosureToggle, { mode: "simple", href: toggleHref("simple", "real") }));
checkTrue("toggle is a link to ?view=full", toggle.includes('href="/dashboard?view=full"') && toggle.includes(TOGGLE_LABEL.simple));
checkTrue("toggle says collapsed", toggle.includes('aria-expanded="false"'));
const full = render(h(FullAnalytics, { view }));
checkTrue("full view has the horizon table", full.includes("<table") && strip(full).includes("Retirement"));
checkTrue("unset horizon is shown, not guessed", strip(full).includes("Vehicles"));
checkTrue("cash-flow bars drawn with a text alternative", full.includes("<svg") && full.includes("Money in and out by month"));
checkTrue("no outcome predictions", !/will (grow|reach|rise)|predict|forecast/i.test(strip(full) + strip(render(h(InsightRow, { insights: view.insights, label: "x" })))));

done();
