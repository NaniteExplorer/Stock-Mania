"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentUserId, services } from "@/infra/container";
import { fail, ok, type ActionState } from "@/ui/action-state";
import { parseEditForm, parseRecordForm, parseRepostForm } from "./family-form";

/** Marshalling only: parse, hand to the use case, report. The owner comes from the session, never a form field. */
const done = (id?: string) => { revalidatePath("/family"); if (id) revalidatePath(`/family/${id}`); revalidatePath("/worth"); };
const idOf = (f: FormData) => String(f.get("id") ?? "").trim();
const versionOf = (f: FormData) => Number(String(f.get("updatedAt") ?? ""));

export async function recordFamilyAction(_p: ActionState | null, f: FormData): Promise<ActionState> {
  const parsed = parseRecordForm(f);
  if (!parsed.ok) return fail("Check the highlighted fields.", parsed.fieldErrors);
  const userId = await currentUserId();
  const result = await services().familyHeld.record(userId, parsed.value.draft, parsed.value.key);
  if (!result.ok) return fail(result.error.userMessage);
  done(result.value.id);
  redirect(`/family/${result.value.id}`);
}

export async function updateFamilyAction(_p: ActionState | null, f: FormData): Promise<ActionState> {
  const parsed = parseEditForm(f);
  if (!parsed.ok) return fail("Check the highlighted fields.", parsed.fieldErrors);
  const id = idOf(f);
  const result = await services().familyHeld.update(await currentUserId(), id, parsed.value, versionOf(f));
  if (!result.ok) return fail(result.error.userMessage);
  done(id);
  return ok("Saved. The ledger was not touched.");
}

export async function repostFamilyAction(_p: ActionState | null, f: FormData): Promise<ActionState> {
  const parsed = parseRepostForm(f);
  if (!parsed.ok) return fail("Check the highlighted fields.", parsed.fieldErrors);
  const id = idOf(f);
  const result = await services().familyHeld.repost(await currentUserId(), id, parsed.value, versionOf(f));
  if (!result.ok) return fail(result.error.userMessage);
  done(id);
  return ok("The old payment was reversed and the corrected one posted.");
}

export async function voidFamilyAction(_p: ActionState | null, f: FormData): Promise<ActionState> {
  const id = idOf(f);
  const result = await services().familyHeld.void(await currentUserId(), id);
  if (!result.ok) return fail(result.error.userMessage);
  done(id);
  return ok("Removed, and its payment reversed. You can restore it.");
}

export async function restoreFamilyAction(_p: ActionState | null, f: FormData): Promise<ActionState> {
  const id = idOf(f);
  const result = await services().familyHeld.restore(await currentUserId(), id);
  if (!result.ok) return fail(result.error.userMessage);
  done(id);
  return ok("Restored, and its payment posted again.");
}
