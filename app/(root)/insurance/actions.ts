"use server";

import { revalidatePath } from "next/cache";
import { services } from "@/infra/container";
import { fail, ok, type ActionState } from "@/ui/action-state";
import { parsePolicyForm } from "./policy-form";

/**
 * Adds a policy. The owner comes from the session inside `manualFinance()` on every
 * call, never from the form. A domain refusal is a value (`ValidationError`); an
 * unexpected persistence failure propagates and is never reported as success.
 */
export async function createInsurancePolicyAction(_previous: ActionState | null, form: FormData): Promise<ActionState> {
  const finance = await services().manualFinance();
  const parsed = parsePolicyForm(form);
  if (!parsed.ok) return fail(parsed.message, parsed.fieldErrors);

  const result = await finance.createInsurancePolicy.execute({ userId: finance.userId, fields: parsed.fields });
  if (!result.ok) return fail(result.error.message);

  revalidatePath("/insurance");
  return ok(`${parsed.fields.insurer} policy added.`);
}

/** The policy id from the form; the writer still proves it is this owner's live policy. */
function policyId(form: FormData): string | null {
  const value = form.get("policyId");
  return typeof value === "string" && /^[A-Za-z0-9-]{1,64}$/.test(value) ? value : null;
}

/** Saves an edited policy. Its Wallet link is kept; nothing is posted; net worth is untouched. */
export async function updateInsurancePolicyAction(_previous: ActionState | null, form: FormData): Promise<ActionState> {
  const id = policyId(form);
  if (!id) return fail("That policy was not found.");
  const finance = await services().manualFinance();
  const parsed = parsePolicyForm(form);
  if (!parsed.ok) return fail(parsed.message, parsed.fieldErrors);

  const result = await finance.updateInsurancePolicy.execute({ userId: finance.userId, policyId: id, fields: parsed.fields });
  if (!result.ok) return fail(result.error.message);

  revalidatePath("/insurance");
  revalidatePath("/dashboard");
  return ok(`${parsed.fields.insurer} policy saved.`);
}

/** Deletes a policy. Wallet payments are not touched; they simply stop being counted for it. */
export async function deleteInsurancePolicyAction(_previous: ActionState | null, form: FormData): Promise<ActionState> {
  const id = policyId(form);
  if (!id) return fail("That policy was not found.");
  if (form.get("confirm") !== "yes") return fail("Tick the box to confirm.");
  const finance = await services().manualFinance();
  const result = await finance.deleteInsurancePolicy.execute({ userId: finance.userId, policyId: id });
  if (!result.ok) return fail(result.error.message);

  revalidatePath("/insurance");
  revalidatePath("/dashboard");
  revalidatePath("/settings");
  return ok("Policy deleted.");
}
