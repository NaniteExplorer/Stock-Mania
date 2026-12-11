/**
 * BUD-002: a budget names its category by display name, never the chart code.
 */
import { readFileSync } from "node:fs";
import { categoryLabel } from "../app/(root)/budgets/category-label";
import { check, checkTrue, done, section } from "./harness";

section("Budget category label");

check("uses the display name", categoryLabel({ displayName: "Groceries" }), "Groceries");
check("a missing category reads as a dash", categoryLabel(undefined), "—");
check("a blank name reads as a dash", categoryLabel({ displayName: "  " }), "—");

const page = readFileSync("app/(root)/budgets/page.tsx", "utf8");
checkTrue("the page no longer shows account codes", !/code\.toString\(\)/.test(page));
checkTrue("no Phase 2 label", !/Phase 2/.test(page));

done();
