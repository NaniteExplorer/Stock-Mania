"use server";

/**
 * Server actions for the reallocation dialog. They return plain data only: the
 * Money-bearing impact is turned into strings here, because class instances
 * cannot cross the server→client boundary.
 */
import { HorizonReallocationCommand } from "./horizon-reallocation-command";
import { ReallocationImpactPresenter, type ReallocationImpactView } from "./_model/reallocation-impact-presenter";

export type ReallocationPreviewResult = { ok: true; impact: ReallocationImpactView } | { ok: false; code: string; message: string };
export type ReallocationConfirmResult =
  | { ok: true; outcome: "WRITTEN" | "UNCHANGED" | "REPLAYED" }
  | { ok: false; code: "STALE"; message: string; impact: ReallocationImpactView | null }
  | { ok: false; code: string; message: string };

export async function previewReallocation(kind: string, id: string, to: string): Promise<ReallocationPreviewResult> {
  const result = await new HorizonReallocationCommand().preview(kind, id, to);
  return result.ok ? { ok: true, impact: new ReallocationImpactPresenter().present(result.impact) } : result;
}

export async function confirmReallocation(formData: FormData): Promise<ReallocationConfirmResult> {
  const result = await new HorizonReallocationCommand().commit(formData);
  if (!result) return { ok: false, code: "VALIDATION_FAILED", message: "Invalid reallocation." };
  if (result.ok) return result;
  if (result.code === "STALE" && "impact" in result) {
    return { ok: false, code: "STALE", message: result.message, impact: result.impact ? new ReallocationImpactPresenter().present(result.impact) : null };
  }
  return { ok: false, code: result.code, message: result.message };
}
