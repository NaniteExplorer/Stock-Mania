import { readFileSync } from "node:fs";
import { check, checkTrue, done, section } from "./harness";

const page = readFileSync("app/(root)/worth/page.tsx", "utf8");
const actions = readFileSync("app/(root)/worth/actions.ts", "utf8");
const nav = readFileSync("src/ui/nav.ts", "utf8");

section("Worth page reads the plans use case");
checkTrue("calls plans.worth and plans.worthHistory", page.includes("plans.worth.execute") && page.includes("plans.worthHistory.execute"));
checkTrue("awaits connection()", page.includes("await connection()"));
checkTrue("money via rupee/FigureText", page.includes("rupee(") && page.includes("<FigureText"));
check("no raw hex colours", /#[\da-f]{3,8}\b/i.test(page), false);

section("Formula written out");
checkTrue("net formula", page.includes("Short + Mid − Liabilities = Net"));
checkTrue("total formula", page.includes("Net + Long = Total"));
for (const title of ["Short · under 1 year", "Mid · 1–5 years", "Long · retirement"]) checkTrue(`column ${title}`, page.includes(title));

section("Liabilities, banner, empty state");
checkTrue("cards listed with liabilities, placeholder gone", page.includes("line.side === \"LIABILITY\" || isCard(line)") && !page.includes("linked later"));
checkTrue("paid-off and overpaid cards labelled", page.includes(" · paid off") && page.includes(" · overpaid, counted in Short"));
checkTrue("banner on unclassified or at cost", page.includes("b.unclassifiedCount > 0 || atCostCount > 0") && page.includes("<Banner"));
checkTrue("empty state", page.includes("lines.length === 0") && page.includes("Nothing to count yet"));

section("Per-line horizon control");
checkTrue("form posts to server action", page.includes("action={setLineHorizon}"));
checkTrue("source marker", page.includes('"your choice"') && page.includes('"default"'));
checkTrue("pressed state not colour-only", page.includes("aria-pressed"));
checkTrue("reset sends DEFAULT", page.includes('value="DEFAULT"'));

section("Server action");
checkTrue("use server", actions.startsWith('"use server"'));
checkTrue("validates horizon/kind", actions.includes("HORIZONS.has(raw)") && actions.includes("KINDS.has(kind)"));
checkTrue("owner from session writes()", actions.includes("plans.writes()") && actions.includes("w.userId"));
checkTrue("DEFAULT resets to null", actions.includes('raw === "DEFAULT" ? null'));
checkTrue("revalidates /worth", actions.includes('revalidatePath("/worth")'));

section("Navigation");
checkTrue("sidebar links /worth", nav.includes('href: "/worth"'));

done();
