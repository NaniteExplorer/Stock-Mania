import { readFileSync } from "node:fs";
import { check, checkTrue, done, section } from "./harness";

const page = readFileSync("app/(root)/worth/page.tsx", "utf8");
const actions = readFileSync("app/(root)/worth/actions.ts", "utf8");
// Step 11: validation and the write moved from the action file into the server-side command;
// the dialog's actions return plain data only.
const command = readFileSync("app/(root)/worth/horizon-reallocation-command.ts", "utf8");
const reallocationActions = readFileSync("app/(root)/worth/reallocation-actions.ts", "utf8");
// Redesign (dashboard-worth-disclosure-redesign.md steps 7, 11): lines and their horizon
// control live in the liquidity-bucket model, sheet and reallocation dialog.
const model = readFileSync("app/(root)/worth/_model/liquidity-bucket-builder.ts", "utf8");
const sheet = readFileSync("app/(root)/worth/_components/liquidity-bucket-sheet.tsx", "utf8") + readFileSync("app/(root)/worth/_components/reallocation-dialog.tsx", "utf8");
const nav = readFileSync("src/ui/nav.ts", "utf8");

section("Worth page reads the plans use case");
checkTrue("calls plans.worth and plans.worthHistory", page.includes("plans.worth.execute") && page.includes("plans.worthHistory.execute"));
checkTrue("awaits connection()", page.includes("await connection()"));
checkTrue("money via rupee/FigureText", page.includes("rupee(") && page.includes("<FigureText"));
check("no raw hex colours", /#[\da-f]{3,8}\b/i.test(page), false);

section("Formula written out");
checkTrue("net formula", page.includes("Short + Mid − Liabilities = Net"));
checkTrue("total formula", page.includes("Net + Long = Total"));
for (const title of ["Short · under 1 year", "Mid · 1–5 years", "Long · retirement", "Liabilities · loans and cards"]) checkTrue(`bucket ${title}`, model.includes(title));

section("Liabilities, banner, empty state");
checkTrue("owed cards with liabilities, overpaid cards in Short, placeholder gone", model.includes('if (line.side === "LIABILITY") return "LIABILITIES"') && model.includes('if (line.group === "CREDIT_CARD") return line.horizon ?? "SHORT"') && !page.includes("linked later"));
checkTrue("paid-off and overpaid cards labelled", model.includes('"paid off"') && model.includes('"overpaid, counted in Short"'));
checkTrue("banner on unclassified or at cost", page.includes("b.unclassifiedCount > 0 || atCostCount > 0") && page.includes("<Banner"));
checkTrue("empty state", page.includes("lines.length === 0") && page.includes("Nothing to count yet"));

section("Per-line horizon control (reallocation dialog)");
checkTrue("no inline controls on the page", !page.includes("setLineHorizon") && !page.includes("<form"));
checkTrue("legacy form action kept", actions.includes("export async function setLineHorizon"));
checkTrue("source marker", model.includes('"your choice"') && sheet.includes(">Default<") && sheet.includes(">Now<"));
checkTrue("choice is a labelled radio group, not colour-only", sheet.includes('type="radio"') && sheet.includes("<legend") && sheet.includes("{meaning.label}"));
checkTrue("reset sends DEFAULT", sheet.includes('pick("DEFAULT")'));
checkTrue("Reallocate copy, no MOVE", sheet.includes(">Reallocate</Button>") && !/\bMOVE\b/.test(sheet));

section("Server action");
checkTrue("use server", actions.startsWith('"use server"') && reallocationActions.startsWith('"use server"'));
checkTrue("command is not a server-action module", !command.includes('"use server"'));
check("actions.ts exports only the legacy form action", [...actions.matchAll(/export\s+(?:async\s+)?(?:function|const|let|class)\s+(\w+)/g)].map((m) => m[1]).join(","), "setLineHorizon");
check("reallocation actions exported", [...reallocationActions.matchAll(/export\s+async\s+function\s+(\w+)/g)].map((m) => m[1]).join(","), "previewReallocation,confirmReallocation");
checkTrue("reallocation actions present Money as strings", reallocationActions.includes("new ReallocationImpactPresenter().present("));
checkTrue("validates horizon/kind", command.includes("HORIZONS.has(raw)") && command.includes("KINDS.has(kind)"));
checkTrue("owner from session writes()", command.includes("plans.writes()") && command.includes("w.userId"));
checkTrue("DEFAULT resets to null", command.includes('raw === "DEFAULT" ? null'));
checkTrue("revalidates /worth", command.includes('revalidatePath("/worth")'));

section("Navigation");
checkTrue("sidebar links /worth", nav.includes('href: "/worth"'));

done();
