/**
 * NPS plan form boundary (plan step 5): percent text → basis points, blank
 * returns → defaults, Active-only allocation, clear, and shape errors.
 */
import { validateNpsPlan } from "@/domain/nps-projection";
import { bpsToPercent, parseNpsPlanForm, percentToBps } from "../app/(root)/deposits/nps-plan-schema";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const id = "11111111-2222-3333-4444-555555555555";

section("percent ↔ bps");
check("10 → 1000", percentToBps("10"), 1000);
check("7.5 → 750", percentToBps("7.5"), 750);
check("0.05 → 5", percentToBps("0.05"), 5);
check("blank → null", percentToBps("  "), null);
check("three decimals invalid", percentToBps("1.234"), undefined);
check("negative invalid", percentToBps("-1"), undefined);
check("750 → 7.5", bpsToPercent(750), "7.5");
check("1000 → 10", bpsToPercent(1000), "10");
check("5 → 0.05", bpsToPercent(5), "0.05");

section("parse");
const active = parseNpsPlanForm({ accountId: id, choice: "ACTIVE", allocE: "50", allocC: "25", allocG: "25", allocA: "", retE: "12", subscriber: "GOVT" });
checkTrue("active ok", active.ok);
if (active.ok && active.plan) {
  checkDeep("allocation in bps, blank = 0", active.plan.allocation, { E: 5000, C: 2500, G: 2500, A: 0 });
  checkDeep("partial returns filled from defaults", active.plan.returns, { E: 1200, C: 800, G: 750, A: 800 });
  check("subscriber", active.plan.subscriber, "GOVT");
  checkDeep("domain accepts it", validateNpsPlan(active.plan, "TIER_I"), {});
}
const auto = parseNpsPlanForm({ accountId: id, choice: "AUTO_LC50", allocE: "90" });
checkTrue("auto ok", auto.ok);
if (auto.ok && auto.plan) {
  check("auto ignores allocation", auto.plan.allocation, null);
  check("all-blank returns = null (defaults)", auto.plan.returns, null);
  check("subscriber defaults to NON_GOVT", auto.plan.subscriber, "NON_GOVT");
  check("no target date", auto.plan.targetDate, null);
}
const cleared = parseNpsPlanForm({ accountId: id, clear: "1" });
checkTrue("clear → null plan", cleared.ok && cleared.plan === null);
const bad = parseNpsPlanForm({ accountId: id, choice: "NOPE", retC: "abc", targetDate: "2030-02-30" });
checkTrue("bad fails", !bad.ok);
if (!bad.ok) {
  checkTrue("choice error", Boolean(bad.fieldErrors.choice));
  checkTrue("returns.C error", Boolean(bad.fieldErrors["returns.C"]));
  checkTrue("targetDate error", Boolean(bad.fieldErrors.targetDate));
}
checkTrue("bad account id fails", !parseNpsPlanForm({ accountId: "x", choice: "BLC" }).ok);
const overSum = parseNpsPlanForm({ accountId: id, choice: "ACTIVE", allocE: "80", allocC: "30", allocG: "", allocA: "" });
checkTrue("over-cap shape ok (domain rejects)", overSum.ok && overSum.plan !== null && Object.keys(validateNpsPlan(overSum.plan, "TIER_I")).length > 0);

done();
