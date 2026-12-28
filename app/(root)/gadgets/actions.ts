"use server";

import { revalidatePath } from "next/cache";
import { services } from "@/infra/container";
import { fail, ok, type ActionState } from "@/ui/action-state";
import { parseCostForm, parseGadgetForm } from "./gadget-form-parse";

/** Marshalling only. The owner comes from the session, never a form field. Touches only gadget tables. */
const writes = () => services().gadgets.writes();
const done = (message: string) => { revalidatePath("/gadgets"); return ok(message); };

export async function saveGadgetAction(_p: ActionState | null, f: FormData): Promise<ActionState> {
  const parsed = parseGadgetForm(f);
  if (!parsed.ok) return fail("Check the highlighted fields.", parsed.fieldErrors);
  const id = String(f.get("id") ?? "").trim();
  const { userId, commands } = await writes();
  const r = id ? await commands.update(userId, id, parsed.input) : await commands.create(userId, parsed.input);
  if (!r.ok) return fail(r.error.userMessage);
  return done(id ? `${parsed.input.name} updated.` : `${parsed.input.name} added.`);
}

export async function removeGadgetAction(_p: ActionState | null, f: FormData): Promise<ActionState> {
  const id = String(f.get("id") ?? "").trim();
  if (!id) return fail("No gadget was named.");
  const { userId, commands } = await writes();
  const r = await commands.remove(userId, id);
  if (!r.ok) return fail(r.error.userMessage);
  return done("Gadget removed.");
}

export async function addCostAction(_p: ActionState | null, f: FormData): Promise<ActionState> {
  const gadgetId = String(f.get("gadgetId") ?? "").trim();
  if (!gadgetId) return fail("No gadget was named.");
  const parsed = parseCostForm(f);
  if (!parsed.ok) return fail("Check the highlighted fields.", parsed.fieldErrors);
  const { userId, commands } = await writes();
  const r = await commands.addCost(userId, gadgetId, parsed.input);
  if (!r.ok) return fail(r.error.userMessage);
  return done(parsed.input.kind === "REPAIR" ? "Repair added." : "Accessory added.");
}

export async function removeCostAction(_p: ActionState | null, f: FormData): Promise<ActionState> {
  const id = String(f.get("id") ?? "").trim();
  if (!id) return fail("No cost was named.");
  const { userId, commands } = await writes();
  const r = await commands.removeCost(userId, id);
  if (!r.ok) return fail(r.error.userMessage);
  return done("Cost removed.");
}
