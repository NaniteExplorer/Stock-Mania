"use server";

import { revalidatePath } from "next/cache";
import { CATEGORY_LABELS } from "@/domain/money-journal";
import { moneyJournalServices } from "@/infra/money-journal-wiring";
import { fail, ok, type ActionState } from "@/ui/action-state";
import { parseJournalForm } from "./journal-form";

/**
 * Marshalling only: parse, hand to the use case, report. The owner comes from the
 * session inside `moneyJournalServices()`, never from a form field.
 */
export async function createJournalEntryAction(_previous: ActionState | null, formData: FormData): Promise<ActionState> {
  const parsed = parseJournalForm(formData, CATEGORY_LABELS);
  if (!parsed.ok) return fail(parsed.fieldErrors.form?.[0] ?? "Check the highlighted fields.", parsed.fieldErrors);
  const { userId, create } = await moneyJournalServices();
  const result = await create.execute({ userId, input: parsed.input });
  if (!result.ok) return fail(result.error.userMessage);
  revalidatePath("/earnings/journal");
  return ok(`${parsed.input.title} added to the journal.`);
}

export async function updateJournalEntryAction(_previous: ActionState | null, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return fail("No entry was named.");
  const parsed = parseJournalForm(formData, CATEGORY_LABELS);
  if (!parsed.ok) return fail(parsed.fieldErrors.form?.[0] ?? "Check the highlighted fields.", parsed.fieldErrors);
  const { userId, update } = await moneyJournalServices();
  const result = await update.execute({ userId, id, input: parsed.input });
  if (!result.ok) return fail(result.error.userMessage);
  revalidatePath("/earnings/journal");
  revalidatePath("/earnings/journal/cycles", "layout");
  return ok(`${parsed.input.title} updated.`);
}

export async function removeJournalEntryAction(_previous: ActionState | null, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return fail("No entry was named.");
  const { userId, remove } = await moneyJournalServices();
  const result = await remove.execute({ userId, id });
  if (!result.ok) return fail(result.error.userMessage);
  revalidatePath("/earnings/journal");
  return ok("Entry removed. Restore it from Removed entries.");
}

export async function restoreJournalEntryAction(_previous: ActionState | null, formData: FormData): Promise<ActionState> {
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return fail("No entry was named.");
  const { userId, restore } = await moneyJournalServices();
  const result = await restore.execute({ userId, id });
  if (!result.ok) return fail(result.error.userMessage);
  revalidatePath("/earnings/journal");
  return ok(`${result.value.title} restored.`);
}
