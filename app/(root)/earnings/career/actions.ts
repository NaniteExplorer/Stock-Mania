"use server";

import { revalidatePath } from "next/cache";
import { services } from "@/infra/container";
import { fail, ok, type ActionState } from "@/ui/action-state";
import { parseEmploymentForm, parseRevisionForm } from "./career-form";

/**
 * Marshalling only: parse, hand to the use case, report. The owner comes from the
 * session inside `compensation.writes()`, never from a form field. A refusal (including
 * another user's id, which reads as not found) returns as a message, not a throw.
 */
export async function saveEmploymentAction(_previous: ActionState | null, formData: FormData): Promise<ActionState & { createdId?: string }> {
  const parsed = parseEmploymentForm(formData);
  if (!parsed.ok) return fail(parsed.fieldErrors.form?.[0] ?? "Check the form.", parsed.fieldErrors);
  const { userId, saveEmployment } = await services().compensation.writes();
  const result = await saveEmployment.execute({ userId, id: parsed.id, fields: parsed.fields });
  if (!result.ok) return fail(result.error.userMessage);
  revalidatePath("/earnings/career");
  // A new job hands its id back so the form can open "Add your joining CTC" straight away.
  return { ...ok(parsed.id ? "Job updated." : `${parsed.fields.employerName} added.`), createdId: parsed.id ? undefined : result.value.id };
}

export async function saveRevisionAction(_previous: ActionState | null, formData: FormData): Promise<ActionState> {
  const parsed = parseRevisionForm(formData);
  if (!parsed.ok) return fail(parsed.fieldErrors.form?.[0] ?? "Check the form.", parsed.fieldErrors);
  const { userId, saveRevision } = await services().compensation.writes();
  const result = await saveRevision.execute({ userId, id: parsed.id, fields: parsed.fields });
  if (!result.ok) return fail(result.error.userMessage);
  revalidatePath("/earnings/career");
  return ok(parsed.id ? "Revision updated." : "Revision added.");
}

export async function changeCareerRecordAction(_previous: ActionState | null, formData: FormData): Promise<ActionState> {
  const target = formData.get("target"), id = formData.get("id"), restore = formData.get("restore") === "1";
  if ((target !== "employment" && target !== "revision") || typeof id !== "string" || !id) return fail("Nothing to change.");
  const { userId, changeState } = await services().compensation.writes();
  const result = await changeState.execute({ userId, target, id, restore });
  if (!result.ok) return fail(result.error.userMessage);
  revalidatePath("/earnings/career");
  return ok(restore ? "Restored." : "Removed.");
}
