/**
 * Server-side horizon reallocation for one Worth line: the impact preview and the
 * compare-and-set write. Deliberately not a server-action module — its results carry
 * `Money` instances, so it is only ever called from the plain-data server actions
 * (`reallocation-actions.ts`, and the legacy `setLineHorizon` in `actions.ts`).
 * The owner always comes from the session inside `writes()`, never from the form.
 */
import { revalidatePath } from "next/cache";
import { services } from "@/infra/container";
import { todayInIST } from "@/core/time/today";
import type { HorizonChoice } from "@/domain/horizon";
import type { HorizonState, HorizonReallocationImpact } from "@/app/investment-plans.usecases";

export type WorthLineKind = "ACCOUNT" | "HOLDING";

export type HorizonReallocationPreviewResult =
  | { ok: true; impact: HorizonReallocationImpact }
  | { ok: false; code: string; message: string };

export type HorizonReallocationCommitResult =
  | { ok: true; outcome: "WRITTEN" | "UNCHANGED" | "REPLAYED" }
  | { ok: false; code: "STALE"; message: string; current: HorizonState; impact: HorizonReallocationImpact | null }
  | { ok: false; code: string; message: string };

const HORIZONS = new Set(["SHORT", "MID", "LONG"]);
const KINDS = new Set(["ACCOUNT", "HOLDING"]);

export class HorizonReallocationCommand {
  private validKind(v: string): v is WorthLineKind {
    return KINDS.has(v);
  }

  private validChoice(v: string): v is HorizonChoice {
    return v === "DEFAULT" || HORIZONS.has(v);
  }

  /** Read-only: the server-computed Net/Total impact of choosing `to` for one line. */
  async preview(kind: string, id: string, to: string): Promise<HorizonReallocationPreviewResult> {
    if (!this.validKind(kind) || !id.trim() || !this.validChoice(to)) return { ok: false, code: "VALIDATION_FAILED", message: "Invalid reallocation." };
    const w = await services().plans.writes();
    const result = await services().plans.previewReallocation.execute({ userId: w.userId, kind, id: id.trim(), to, asOf: todayInIST(new Date()) });
    return result.ok ? { ok: true, impact: result.value } : { ok: false, code: result.error.code, message: result.error.userMessage };
  }

  /**
   * Sets (or resets, with horizon "DEFAULT") the horizon of one Worth line.
   * Optional fields `expectedHorizon` + `expectedVersion` (from the preview) enable
   * compare-and-set; `idempotencyKey` (one per dialog open) makes a double submit a no-op.
   * Without them the old last-write-wins behaviour applies. Invalid input → undefined.
   */
  async commit(formData: FormData): Promise<HorizonReallocationCommitResult | undefined> {
    const kind = String(formData.get("kind") ?? "");
    const id = String(formData.get("id") ?? "").trim();
    const raw = String(formData.get("horizon") ?? "");
    if (!KINDS.has(kind) || !this.validKind(kind) || !id || !(raw === "DEFAULT" || HORIZONS.has(raw)) || !this.validChoice(raw)) return undefined;
    const expectedVersion = formData.get("expectedVersion");
    const expectedHorizon = String(formData.get("expectedHorizon") ?? "");
    const key = String(formData.get("idempotencyKey") ?? "").trim();
    const w = await services().plans.writes();
    const result = await w.setHorizon.execute({
      userId: w.userId,
      kind,
      id,
      horizon: raw === "DEFAULT" ? null : raw,
      ...(typeof expectedVersion === "string" && expectedVersion
        ? { expected: { version: expectedVersion, horizon: HORIZONS.has(expectedHorizon) ? (expectedHorizon as "SHORT" | "MID" | "LONG") : null } }
        : {}),
      ...(key ? { idempotencyKey: key.slice(0, 100) } : {}),
      asOf: todayInIST(new Date()),
    });
    if (!result.ok) {
      const e = result.error;
      if (e.code === "STALE" && "current" in e) {
        const stale = e as unknown as { current: HorizonState; preview: HorizonReallocationImpact | null };
        return { ok: false, code: "STALE", message: e.userMessage, current: stale.current, impact: stale.preview };
      }
      if (e.code === "NOT_FOUND" || e.code === "NOT_OWNED") return { ok: false, code: e.code, message: e.userMessage };
      throw e;
    }
    revalidatePath("/worth");
    revalidatePath("/dashboard");
    revalidatePath("/deposits");
    return { ok: true, outcome: result.value.outcome };
  }
}
