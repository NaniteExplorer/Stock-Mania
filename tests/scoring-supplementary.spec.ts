import { check, checkDeep, done, section } from "./harness";
import { composite, scorePillar, scoreIndicator, type Measurement } from "@/domain/scoring/composite";
import { INDICATORS, indicator } from "@/domain/scoring/indicators";
import { sensitivity } from "@/domain/scoring/sensitivity";
import { Ratio } from "@/core/units";

const byId = (id: string) => INDICATORS.find((i) => i.id === id)!;
const m = (v: number): Measurement => ({ state: "measured", value: Ratio(v) });
const base = (): Map<string, Measurement> =>
  new Map<string, Measurement>([
    ["runway-months", m(3)],
    ["savings-rate", m(0.6)],
    ["debt-service-ratio", m(0.4)],
    ["foir-ceiling", m(0.3)],
    ["income-stability", m(0.8)],
    ["health-cover-present", m(1)],
    ["term-cover-present", m(1)],
    ["independence-multiple", m(10)],
  ]);
const debt = (c: ReturnType<typeof composite>) => c.pillars.find((p) => p.pillar === "DEBT")!;

section("roles");
check("credit-health is supplementary", byId("credit-health").role, "SUPPLEMENTARY");
check("every other indicator is CORE", INDICATORS.filter((i) => i.id !== "credit-health").every((i) => i.role === "CORE"), true);
check("indicator() defaults role to CORE", indicator({ ...byId("runway-months"), id: "x", role: undefined }).role, "CORE");
check("registry has 9 indicators", INDICATORS.length, 9);

section("unknown credit leaves DEBT and the composite bit-identical");
const coreOnly = INDICATORS.filter((i) => i.role !== "SUPPLEMENTARY");
const before = composite(base(), coreOnly);
const after = composite(base());
check("composite identical", after.state === "scored" && before.state === "scored" && after.score === before.score, true);
const d = debt(after);
check("DEBT identical", d.state === "scored" && d.score === (debt(before) as { score: number }).score, true);
check("DEBT = (0.5 + 1)/2", d.state === "scored" ? d.score : null, 0.75);
check("credit not in missing", d.state, "scored");
check("unknown credit reported with its reason", d.indicators.find((s) => s.indicator.id === "credit-health")?.state, "unknown");

section("measured credit joins the mean");
const withCredit = base();
withCredit.set("credit-health", m(0.25));
const dc = debt(composite(withCredit));
check("DEBT = (0.5 + 1 + 0.25)/3", dc.state === "scored" ? Number(dc.score.toFixed(10)) : null, Number((1.75 / 3).toFixed(10)));

section("never refuses");
const noCore = base();
noCore.delete("debt-service-ratio");
noCore.set("credit-health", m(1));
const r = composite(noCore);
check("CORE unknown still refuses DEBT", debt(r).state, "unknown");
checkDeep("missing names only the CORE indicator", (() => { const p = debt(r); return p.state === "unknown" ? p.missing.length : null; })(), 1);

section("supplementary needs a scored CORE sibling");
const naScores = [
  scoreIndicator(byId("debt-service-ratio"), { state: "not-applicable", reason: "no debt" }),
  scoreIndicator(byId("foir-ceiling"), { state: "not-applicable", reason: "no debt" }),
  scoreIndicator(byId("credit-health"), m(0.9)),
];
check("debt-free household: credit unscored, pillar n/a (Q3)", scorePillar("DEBT", naScores).state, "not-applicable");

section("coverage is over CORE indicators");
check("unknown credit keeps full coverage", sensitivity(base()).coverage, 1);
check("measured credit keeps full coverage", sensitivity(withCredit).coverage, 1);

done();
