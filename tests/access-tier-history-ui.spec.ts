import { readFileSync } from "node:fs";
import { checkTrue, done, section } from "./harness";

const dir = "app/(root)/standing/";
const page = readFileSync(`${dir}page.tsx`, "utf8");
const sectionSrc = readFileSync(`${dir}access-tier-history-section.tsx`, "utf8");
const chart = readFileSync(`${dir}access-tier-history-chart.tsx`, "utf8");
const forms = readFileSync(`${dir}access-tier-history-forms.tsx`, "utf8");
const actions = readFileSync(`${dir}access-tier-history-actions.ts`, "utf8");
const css = readFileSync(`${dir}access-tier-history.module.css`, "utf8");
const all = [sectionSrc, chart, forms];

section("page wiring");
checkTrue("existing access tier section still rendered", page.includes("<AccessTierSection access="));
checkTrue("history section rendered", page.includes("<AccessTierHistorySection"));
checkTrue("catalog=current maps to catalogMode", page.includes('params.catalog === "current"') && page.includes('catalogMode: catalogCurrent ? "current" : "point-in-time"'));
checkTrue("only the accessTierHistory service is used for history", page.includes("accessTierHistory.view.execute") && page.includes("accessTierHistory.proposeBackfill.execute"));
checkTrue("product choices from the catalog", page.includes("cards.benefits.catalog.choices()"));
checkTrue("history failure is isolated", page.includes('status: "error"'));

section("server actions");
checkTrue("use server", actions.startsWith('"use server"'));
checkTrue("revalidates /standing", actions.includes('revalidatePath("/standing")'));
checkTrue("always uses writes().userId", actions.includes("accessTierHistory.writes()") && (actions.match(/userId: w\.userId/g) ?? []).length === 6);
checkTrue("no client-supplied userId parameter", !/export async function \w+\([^)]*userId/.test(actions));
checkTrue("failure carries code, message, fieldErrors", actions.includes("code: error.code") && actions.includes("fieldErrors"));
for (const name of ["recordCardEvent", "editCardEvent", "removeCardEvent", "restoreCardEvent", "acceptBackfill", "undoBackfill"]) checkTrue(`exports ${name}`, actions.includes(`export async function ${name}(`));

section("timeline display");
checkTrue("peak line", sectionSrc.includes("`Peak: ${view.peak.tierLabel} since ${fmt(view.peak.since)}`"));
checkTrue("note always shown", sectionSrc.includes("{view.note}"));
checkTrue("months at tier shown", sectionSrc.includes("monthsAtTier"));
checkTrue("masked mode hides product name", sectionSrc.includes("!masked && current.basisProductName") && sectionSrc.includes("masked ? (iv.tierLabel"));
checkTrue("table alternative", sectionSrc.includes("<table") && sectionSrc.includes('scope="col"'));
checkTrue("today's catalog is read-only", sectionSrc.includes("Read-only view") && sectionSrc.includes("!readOnly && <LifecycleEventActions"));
checkTrue("empty states: no cards / no events", sectionSrc.includes("No credit cards yet") && sectionSrc.includes("No card events yet"));
checkTrue("chart is labelled svg", chart.includes('role="img"') && chart.includes("<title"));
checkTrue("low confidence hatched and labelled assumed", chart.includes("iv.lowConfidence") && chart.includes("ath-hatch") && chart.includes(">assumed<"));
checkTrue("event markers", chart.includes("markerMark"));

section("masked mode");
checkTrue("masked hides card names in events", sectionSrc.includes('masked ? "" : `${e.accountName} · `'));
checkTrue("masked hides names in marker titles", chart.includes("masked ? `${e.effectiveOn} · ${KIND_LABEL"));
checkTrue("masked passed to chart", sectionSrc.includes("masked={masked} />"));
checkTrue("masked hides write controls", sectionSrc.includes("const readOnly = catalogCurrent || masked") && sectionSrc.includes("!readOnly && proposals.length") && sectionSrc.includes("!readOnly && <LifecycleEventActions") && sectionSrc.includes("!readOnly && <details"));

section("forms");
checkTrue("future dates blocked", (forms.match(/max=\{today\}/g) ?? []).length >= 2 && forms.includes("effectiveOn > today"));
checkTrue("submit disabled while pending", forms.includes("disabled={pending}"));
checkTrue("product required for opened/product changed", forms.includes('k === "OPENED" || k === "PRODUCT_CHANGED"'));
checkTrue("ADDON_SET sends isAddOn", forms.includes('kind === "ADDON_SET" ? { isAddOn }'));
checkTrue("inline field errors", forms.includes("failure?.fieldErrors") && forms.includes("aria-describedby"));
checkTrue("remove needs confirmation", forms.includes("Yes, remove"));
checkTrue("undo needs confirmation", forms.includes("Yes, undo"));
checkTrue("restore offered after remove", forms.includes("restoreCardEvent(event.id)"));
checkTrue("backfill: own precision unless edited", forms.includes("precision: d.edited ? d.precision : p.precision"));
checkTrue("backfill: edited date offers EXACT or MONTH", forms.includes('<option value="EXACT">Exact day</option><option value="MONTH">Month only</option>'));
checkTrue("backfill: needsProduct blocks accept", forms.includes("missing.length > 0"));
checkTrue("backfill: one batch call + undo with batchId", forms.includes("acceptBackfill(rows)") && forms.includes("undoBackfill(batch.id)"));

section("design rules");
checkTrue("no inline style attributes", all.every((s) => !s.includes("style={")));
checkTrue("no rounded classes", all.every((s) => !/rounded/.test(s)));
checkTrue("no raw hex colours in CSS", !/#[\da-f]{3,8}\b/i.test(css));
checkTrue("square corners", !/border-radius:\s*[1-9]/.test(css));

done();
