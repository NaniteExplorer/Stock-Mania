"use server";

import { revalidatePath } from "next/cache";
import { services } from "@/infra/container";

const HORIZONS = new Set(["SHORT", "MID", "LONG"]);
const KINDS = new Set(["ACCOUNT", "HOLDING"]);

/**
 * Sets (or resets, with horizon "DEFAULT") the horizon of one Worth line.
 * The owner comes from the session inside `writes()`, never from the form.
 */
export async function setLineHorizon(formData: FormData): Promise<void> {
  const kind = String(formData.get("kind") ?? "");
  const id = String(formData.get("id") ?? "").trim();
  const raw = String(formData.get("horizon") ?? "");
  if (!KINDS.has(kind) || !id || (raw !== "DEFAULT" && !HORIZONS.has(raw))) return;
  const w = await services().plans.writes();
  const result = await w.setHorizon.execute({
    userId: w.userId,
    kind: kind as "ACCOUNT" | "HOLDING",
    id,
    horizon: raw === "DEFAULT" ? null : (raw as "SHORT" | "MID" | "LONG"),
  });
  if (!result.ok) throw new Error(result.error.message);
  revalidatePath("/worth");
  revalidatePath("/deposits");
}
