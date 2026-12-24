/** "Where it went" view model (D-MF5): ranked groups, shares, residual wording, waterfall geometry. Made-up figures. */
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { moneyFlow, type FlowJournalEntry, type MoneyFlowInput } from "@/domain/money-flow";
import { buildFlowView } from "../app/(root)/earnings/flow-model";
import { check, checkTrue, done, section } from "./harness";

const rs = (n: number) => Money.fromMinor(BigInt(n) * 100n, Currency.INR);
const d = CalendarDate.parse;
let seq = 0;
const j = (on: string, direction: "IN" | "OUT", category: string, rupees: number): FlowJournalEntry =>
  ({ id: `j${++seq}`, occurredOn: d(on), direction, category, title: category, amount: rs(rupees), physicalAssetId: null });
const input = (journal: FlowJournalEntry[]): MoneyFlowInput => ({ journal, ledger: [], premiums: [], hasLedgerLoans: false, skippedOtherCurrency: 0 });
const asOf = d("2026-12-23");

section("no income → no view");
check("null", buildFlowView(moneyFlow(input([]), asOf)), null);

section("ranked groups with shares; residual inferred");
const v = buildFlowView(moneyFlow(input([j("2025-05-01", "IN", "SALARY", 100000), j("2025-06-01", "OUT", "TRAVEL", 10000), j("2025-06-02", "OUT", "FAMILY_SUPPORT", 30000)]), asOf))!;
check("first group", v.groups[0].key, "FAMILY");
check("share", v.groups[0].share, "30.0%");
check("residual label", v.residual.label, "Unaccounted (inferred)");
check("residual share", v.residual.share, "60.0%");
check("child entries", v.groups[1].children[0].entries.length, 1);
check("waterfall steps", v.waterfall.length, 4);
checkTrue("waterfall ends at zero", v.waterfall.at(-1)!.x === 0);

section("negative residual is a surplus, never clamped");
const s = buildFlowView(moneyFlow(input([j("2025-05-01", "IN", "SALARY", 1000), j("2025-06-01", "OUT", "TRAVEL", 3000)]), asOf))!;
check("label", s.residual.label, "Unexplained surplus");
checkTrue("amount negative", s.residual.amount.startsWith("−"));
section("per-FY stacked bars: newest first, fixed slots, absolute scale");
const y = buildFlowView(moneyFlow(input([
  j("2024-05-01", "IN", "SALARY", 50000), j("2024-06-01", "OUT", "TRAVEL", 10000),
  j("2025-05-01", "IN", "SALARY", 100000), j("2025-06-02", "OUT", "FAMILY_SUPPORT", 30000), j("2025-07-01", "OUT", "TRAVEL", 5000),
]), asOf))!;
check("rows", y.years.rows.length, 2);
check("newest first", y.years.rows[0].label.startsWith("FY 2025-26"), true);
check("largest year spans scale", y.years.rows[0].receivedAt, 100);
check("smaller year scaled", y.years.rows[1].receivedAt, 50);
const fam = y.years.rows[0].segments.find((g) => g.key === "FAMILY")!;
check("slot follows overall rank", fam.slot, "c1");
check("segment share", fam.share, "30.0%");
check("residual last", y.years.rows[0].segments.at(-1)!.slot, "residual");
check("legend ends with residual", y.years.legend.at(-1)!.key, "RESIDUAL");
check("table cell", y.years.rows[1].cells.FAMILY, "—");

section("surplus year overhangs the received tick, never clamped");
const sy = s.years.rows[0];
checkTrue("tick inside bar", sy.receivedAt < 100);
checkTrue("overhang note", (sy.overhang ?? "").includes("unexplained surplus"));
checkTrue("table shows negative", sy.cells.RESIDUAL.startsWith("−"));

section("empty years");
check("no rows when no income", buildFlowView(moneyFlow(input([]), asOf)), null);
done();
