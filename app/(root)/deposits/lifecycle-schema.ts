/**
 * Validation for the deposit lifecycle sheets (slice 2). Pure, so it is unit-tested
 * without a server; `actions.ts` calls it and maps the result to use-case input.
 */
import { z } from "zod";

const blank = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const uuid = z.string().uuid("Choose an account.");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date.");
const rate = z.string().trim().regex(/^\d{1,2}(\.\d{1,4})?$/, "Enter a rate like 6.5.");
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess(blank, schema.optional());

export const closeEarlySchema = z.object({
  accountId: uuid,
  closedOn: isoDate,
  destinationAccountId: uuid,
  heldPeriodRate: optional(rate),
  penalty: optional(rate),
});

export const markMaturedSchema = z.object({
  accountId: uuid,
  destinationAccountId: uuid,
  maturedOn: optional(isoDate),
});

export const renewSchema = z
  .object({
    accountId: uuid,
    rollover: z.enum(["PRINCIPAL", "PRINCIPAL_AND_INTEREST"]),
    interestAccountId: optional(uuid),
    rate,
    newMaturesOn: isoDate,
    name: optional(z.string().trim().max(120)),
  })
  .refine((value) => value.rollover === "PRINCIPAL_AND_INTEREST" || value.interestAccountId !== undefined, {
    message: "Choose where the interest goes.",
    path: ["interestAccountId"],
  });

export const instalmentSchema = z.object({
  accountId: uuid,
  instalmentNo: z.coerce.number().int().min(1, "Instalment number starts at 1."),
});

export const payInstalmentSchema = instalmentSchema.extend({
  fromAccountId: uuid,
  paidOn: optional(isoDate),
});

/** A YYYY-MM-DD string naming a day that exists (2027-02-30 does not). */
export function isRealIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Edit deposit (slice 2b; repair: an impossible maturity date is a field error, not a throw). */
export const editDepositSchema = z.object({
  accountId: z.string().uuid(),
  name: z.string().trim().min(1, "Give it a name.").max(120),
  institution: z.string().trim().max(120).optional(),
  rate: z.string().trim().regex(/^\d{1,2}(\.\d{1,4})?$/, "A rate like 7.25").optional().or(z.literal("")),
  maturesOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date")
    .refine(isRealIsoDate, "That date does not exist.")
    .optional()
    .or(z.literal("")),
  months: z.string().regex(/^\d{1,3}$/, "Whole months").optional().or(z.literal("")),
  autoDebitShown: z.string().optional(),
  autoDebit: z.string().optional(),
});

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; fieldErrors: Record<string, string[]> };

export function parseWith<T extends z.ZodTypeAny>(schema: T, raw: Record<string, unknown>): ParseResult<z.infer<T>> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of parsed.error.issues) {
    const key = String(issue.path[0] ?? "form");
    (fieldErrors[key] ??= []).push(issue.message);
  }
  return { ok: false, message: "Check the highlighted fields.", fieldErrors };
}
