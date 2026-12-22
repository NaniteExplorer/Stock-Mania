"use server";

/**
 * Credit-health server actions (credit-health.md CH.6). Zod-validated; every write
 * goes through the audited class-B writer. No PAN or report number is accepted.
 * Late payments are recorded for display only (Q7 = display-only).
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { CalendarDate } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { services } from "@/infra/container";
import { CreditHealthRefusedError } from "@/infra/credit-health-store";
import { safeError } from "@/infra/safe-log";

import type { ActionState } from "@/ui/action-state";

export type CreditActionState = ActionState;

const DATE = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.").refine((v) => {
  try { return CalendarDate.parse(v).toISO() === v; } catch { return false; }
}, "Pick a real date.").refine((v) => v <= todayInIST().toISO(), "The date can't be in the future.");
const optionalText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : null));

const scoreSchema = z.object({
  bureau: z.enum(["CIBIL", "EXPERIAN", "EQUIFAX", "CRIF"], { message: "Choose the bureau." }),
  score: z.coerce.number({ message: "Enter the score." }).int("Whole numbers only.").min(300, "Scores run from 300.").max(900, "Scores run to 900."),
  asOf: DATE,
  sourceNote: z.string().trim().min(1, "Say where the score came from.").max(120, "120 characters at most."),
});
const eventSchema = z.object({
  kind: z.enum(["LATE_PAYMENT", "HARD_ENQUIRY"]),
  occurredOn: DATE,
  lender: optionalText(80),
  note: optionalText(200),
});
const attestSchema = z.object({
  kind: z.enum(["LATE_PAYMENT", "HARD_ENQUIRY"]),
  attestedOn: DATE,
  windowMonths: z.coerce.number().int().min(6).max(24).default(12),
});
const removeSchema = z.object({
  table: z.enum(["credit_score_snapshots", "credit_events", "credit_attestations"]),
  id: z.string().trim().min(1).max(64),
});

const invalid = (error: z.ZodError): CreditActionState => ({ ok: false, message: "Check the highlighted fields.", fieldErrors: z.flattenError(error).fieldErrors as Record<string, string[]> });

async function run(write: () => Promise<unknown>, done: string): Promise<CreditActionState> {
  try {
    await write();
  } catch (error) {
    if (error instanceof CreditHealthRefusedError) return { ok: false, message: error.message };
    console.error("credit-health action failed", safeError(error));
    return { ok: false, message: "That didn't save. Try again." };
  }
  revalidatePath("/standing");
  return { ok: true, message: done };
}

export async function addCreditScoreAction(_prev: CreditActionState | null, form: FormData): Promise<CreditActionState> {
  const parsed = scoreSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return invalid(parsed.error);
  const { userId, writer } = await services().creditHealth.writes();
  const v = parsed.data;
  return run(() => writer.addScore(userId, { bureau: v.bureau, score: v.score, asOf: CalendarDate.parse(v.asOf), sourceNote: v.sourceNote }), "Score saved.");
}

export async function addCreditEventAction(_prev: CreditActionState | null, form: FormData): Promise<CreditActionState> {
  const parsed = eventSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return invalid(parsed.error);
  const { userId, writer } = await services().creditHealth.writes();
  const v = parsed.data;
  return run(() => writer.addEvent(userId, { kind: v.kind, occurredOn: CalendarDate.parse(v.occurredOn), accountId: null, lender: v.lender, note: v.note }), v.kind === "HARD_ENQUIRY" ? "Enquiry saved." : "Late payment saved.");
}

export async function attestCreditListAction(_prev: CreditActionState | null, form: FormData): Promise<CreditActionState> {
  const parsed = attestSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return invalid(parsed.error);
  const { userId, writer } = await services().creditHealth.writes();
  const v = parsed.data;
  return run(() => writer.attest(userId, { kind: v.kind, attestedOn: CalendarDate.parse(v.attestedOn), windowMonths: v.windowMonths }), "Statement saved.");
}

export async function removeCreditRecordAction(_prev: CreditActionState | null, form: FormData): Promise<CreditActionState> {
  const parsed = removeSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { ok: false, message: "That record could not be found." };
  const { userId, writer } = await services().creditHealth.writes();
  return run(() => writer.remove(userId, parsed.data.table, parsed.data.id), "Removed.");
}
