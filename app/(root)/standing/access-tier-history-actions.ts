"use server";

/**
 * Access tier history server actions (access-tier-history.md step 6). Thin: the use
 * cases validate; these resolve the session user through `writes()` (never a client
 * id), map the Result to a serialisable shape, and revalidate /standing.
 */
import { revalidatePath } from "next/cache";
import { CalendarDate } from "@/core/time";
import { ValidationError, type AppError, type Result } from "@/core/kernel";
import { services } from "@/infra/container";
import type { AcceptRow, LifecycleInput } from "@/app/access-tier-history.usecases";

export type HistoryActionResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; code: string; message: string; fieldErrors?: Record<string, string[]> };

type Patch = { effectiveOn?: string; precision?: LifecycleInput["precision"]; productId?: string | null; isAddOn?: boolean | null; note?: string | null };

function failure(error: AppError): HistoryActionResult<never> {
  const fieldErrors = error instanceof ValidationError ? { ...error.fieldErrors } as Record<string, string[]> : undefined;
  return { ok: false, code: error.code, message: error.code === "NOT_FOUND" ? "That card or event was not found." : error.userMessage, ...(fieldErrors && Object.keys(fieldErrors).length ? { fieldErrors } : {}) };
}

async function run<T, R extends object>(call: (w: Awaited<ReturnType<ReturnType<typeof services>["accessTierHistory"]["writes"]>>, asOf: CalendarDate) => Promise<Result<T, AppError>>, map: (value: T) => R): Promise<HistoryActionResult<R>> {
  try {
    const { accessTierHistory, clock } = services();
    const w = await accessTierHistory.writes();
    const result = await call(w, CalendarDate.parse(clock.today()));
    if (!result.ok) return failure(result.error);
    revalidatePath("/standing");
    return { ok: true, ...map(result.value) };
  } catch {
    return { ok: false, code: "UNEXPECTED", message: "Something went wrong. Try again." };
  }
}

export async function recordCardEvent(input: LifecycleInput) {
  return run((w, asOf) => w.record.execute({ userId: w.userId, asOf, event: input }), (v) => ({ id: v.id }));
}

export async function editCardEvent(eventId: string, patch: Patch) {
  return run((w, asOf) => w.edit.execute({ userId: w.userId, asOf, eventId, patch }), () => ({}));
}

export async function removeCardEvent(eventId: string) {
  return run((w) => w.remove.execute({ userId: w.userId, eventId }), () => ({ eventId }));
}

export async function restoreCardEvent(eventId: string) {
  return run((w) => w.restore.execute({ userId: w.userId, eventId }), () => ({}));
}

export async function acceptBackfill(rows: AcceptRow[]) {
  return run((w, asOf) => w.acceptBackfill.execute({ userId: w.userId, asOf, rows }), (v) => ({ batchId: v.batchId, count: v.ids.length }));
}

export async function undoBackfill(batchId: string) {
  return run((w) => w.undoBackfill.execute({ userId: w.userId, batchId }), (v) => ({ tombstoned: v.tombstoned }));
}
