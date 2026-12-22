import { check, done, section } from "./harness";
import { scoreIndicator, scorePillar, type Measurement } from "@/domain/scoring/composite";
import { INDICATORS } from "@/domain/scoring/indicators";
import { Ratio } from "@/core/units";
import { debtLine } from "../app/(root)/standing/credit-health-model";

const byId = (id: string) => INDICATORS.find((i) => i.id === id)!;
const m = (v: number): Measurement => ({ state: "measured", value: Ratio(v) });
const na: Measurement = { state: "not-applicable", reason: "no debt" };
const unk: Measurement = { state: "unknown", reason: "x" };
const debt = (dsr: Measurement, foir: Measurement, credit: Measurement) =>
  scorePillar("DEBT", [scoreIndicator(byId("debt-service-ratio"), dsr), scoreIndicator(byId("foir-ceiling"), foir), scoreIndicator(byId("credit-health"), credit)]);

section("the Debt line follows the real pillar");
check("both core scored: one of three", debtLine(debt(m(0.1), m(0.3), m(0.8))), "Joins Debt as one of three equal parts: 0.80.");
check("one core n/a: one of two", debtLine(debt(na, m(0.3), m(0.8))), "Joins Debt as one of two equal parts: 0.80.");
check("debt n/a", debtLine(debt(na, na, m(0.8))), "Not part of Debt: Debt doesn't apply to you.");
check("credit unknown", debtLine(debt(m(0.1), m(0.3), unk)), "Not scored yet, so Debt is worked out without it.");
check("no pillar", debtLine(null), "Not scored yet, so Debt is worked out without it.");
check("core unknown", debtLine(debt(unk, m(0.3), m(0.8))), "Not part of Debt yet: Debt itself is unknown.");
done();
