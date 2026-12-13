import { readFileSync } from "node:fs";
import { checkTrue, done, section } from "./harness";

const dir = "app/(root)/investments/schedules";
const page = readFileSync(`${dir}/page.tsx`, "utf8");
const actions = readFileSync(`${dir}/actions.ts`, "utf8");
const form = readFileSync(`${dir}/action-form.tsx`, "utf8");
const css = readFileSync("components/ui/schedule-board.module.css", "utf8");

section("schedules page reads the built use case");
checkTrue("reads plans.schedules with asOf today", /plans\.schedules\.execute\(\{ userId, asOf: today \}\)/.test(page));
checkTrue("searchParams is awaited as a Promise", /searchParams: Promise</.test(page) && /await searchParams/.test(page));
checkTrue("manage panel is a ?manage= URL", page.includes("?manage=${encodeURIComponent(schedule.id)}"));
checkTrue("header shows monthly committed", page.includes("rupee(view.monthlyCommitted"));
checkTrue("due in next 30 days strip", page.includes("Due in next 30 days") && page.includes("view.dueNext30.map"));
checkTrue("empty state with one action", page.includes("No schedules yet") && page.includes("<NewScheduleForm"));
checkTrue("posting note present", page.includes("Each instalment posts on its due date and is confirmed with one tap"));

section("instalment marks are not colour alone");
for (const [status, glyph] of [["PAID", "✓"], ["LATE", "!"], ["MISSED", "×"], ["SKIPPED", "–"]]) {
  checkTrue(`${status} has glyph ${glyph} and a text label`, new RegExp(`${status}: \\{ glyph: "${glyph}", label: "\\w+" \\}`).test(page));
}
checkTrue("screen-reader label per mark", page.includes("styles.srOnly") && page.includes("Last six:"));

section("manage panel offers every action");
for (const intent of ["OVERRIDE", "SKIP", "PAID", "CHANGE_AMOUNT", "PAUSE", "STOP", "RESUME"]) {
  checkTrue(`form for ${intent}`, page.includes(`intent="${intent}"`));
  checkTrue(`action parses ${intent}`, actions.includes(`case "${intent}"`));
}
checkTrue("pause is limited to 1–6 months", actions.includes("months < 1 || months > 6") && page.includes("[1, 2, 3, 4, 5, 6]"));

section("server actions validate and revalidate");
checkTrue("'use server'", actions.startsWith('"use server"'));
checkTrue("amounts parsed exactly with Money.fromRupees", actions.includes("Money.fromRupees") && !/parseFloat|Number\(text\(form, "amount"\)\)/.test(actions));
checkTrue("returns errors instead of throwing input errors", actions.includes("ok: false, message: null, error"));
checkTrue("revalidates the schedules path", actions.includes('revalidatePath("/investments/schedules")'));
checkTrue("uses writes() for user scope", actions.includes("services().plans.writes()") && actions.includes("userId: w.userId"));
checkTrue("form uses useActionState and a live region", form.includes("useActionState") && form.includes('aria-live="polite"'));

section("composes from components/ui (RULES 7.7)");
checkTrue("no raw hex in CSS", !/#[\da-f]{3,8}\b/i.test(css));
checkTrue("no raw hex in TSX", !/#[\da-f]{6}\b/i.test(page + form));
checkTrue("no hand-rolled <button> or <select>", !/<button|<select/.test(page + form));

done();
