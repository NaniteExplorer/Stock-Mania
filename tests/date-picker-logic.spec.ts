/**
 * Date picker pure logic: ISO parsing, month grid, range checks, typed input,
 * keyboard date math. Everything is YYYY-MM-DD string math (no local timezone).
 */
import {
  addDays, addMonths, clampToRange, formatDisplay, isOutOfRange, keyTarget, monthGrid,
  parseIso, parseTyped, weekday,
} from "../src/ui/date-picker-logic";
import { check, checkDeep, checkTrue, done, section } from "./harness";

section("parseIso");
checkDeep("valid", parseIso("2026-12-11"), { y: 2026, m: 12, d: 11 });
check("impossible day", parseIso("2026-02-30"), null);
check("leap day", parseIso("2024-02-29") !== null, true);
check("non-leap", parseIso("2025-02-29"), null);
check("garbage", parseIso("11-12-2026"), null);

section("arithmetic");
check("add day across year", addDays("2026-12-31", 1), "2027-01-01");
check("sub day across March", addDays("2024-03-01", -1), "2024-02-29");
check("month clamps", addMonths("2026-01-31", 1), "2026-02-28");
check("month back across year", addMonths("2026-01-15", -1), "2025-12-15");
check("year forward", addMonths("2024-02-29", 12), "2025-02-28");
check("weekday Fri", weekday("2026-12-11"), 5);

section("monthGrid");
const grid = monthGrid(2026, 12);
check("42 cells", grid.length, 42);
check("starts Sunday", weekday(grid[0].iso), 0);
check("first cell is 29 Nov", grid[0].iso, "2026-11-29");
check("first cell out of month", grid[0].inMonth, false);
check("in-month count", grid.filter((c) => c.inMonth).length, 31);
checkTrue("contains 1 Dec in first week", grid.slice(0, 7).some((c) => c.iso === "2026-12-01"));

section("range");
check("below min", isOutOfRange("2026-01-01", "2026-02-01"), true);
check("above max", isOutOfRange("2026-12-12", undefined, "2026-12-11"), true);
check("on max", isOutOfRange("2026-12-11", undefined, "2026-12-11"), false);
check("no bounds", isOutOfRange("1900-01-01"), false);
check("clamp", clampToRange("2027-01-01", undefined, "2026-12-11"), "2026-12-11");

section("typed input");
check("dd-mm-yyyy", parseTyped("11-12-2026"), "2026-12-11");
check("d/m/yyyy", parseTyped("1/2/1990"), "1990-02-01");
check("dd.mm.yyyy", parseTyped("05.06.2020"), "2020-06-05");
check("iso", parseTyped("2026-12-11"), "2026-12-11");
check("display form", parseTyped("11 Dec 2026"), "2026-12-11");
check("long month", parseTyped("3 september 2001"), "2001-09-03");
check("blank", parseTyped("  "), "");
check("impossible", parseTyped("31-02-2026"), null);
check("junk", parseTyped("tomorrow"), null);

section("display");
check("format", formatDisplay("2026-12-11"), "11 Dec 2026");
check("format single digit", formatDisplay("2026-01-05"), "5 Jan 2026");
check("empty", formatDisplay(""), "");

section("keyboard");
check("left", keyTarget("2026-12-01", "ArrowLeft"), "2026-11-30");
check("down", keyTarget("2026-12-28", "ArrowDown"), "2027-01-04");
check("page down", keyTarget("2026-01-31", "PageDown"), "2026-02-28");
check("shift page up", keyTarget("2026-12-11", "PageUp", true), "2025-12-11");
check("home -> Sunday", keyTarget("2026-12-11", "Home"), "2026-12-06");
check("end -> Saturday", keyTarget("2026-12-11", "End"), "2026-12-12");
check("other key", keyTarget("2026-12-11", "a"), null);

done();
