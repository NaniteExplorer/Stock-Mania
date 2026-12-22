/**
 * Parses the career forms into domain fields. Pure, so it is testable without a
 * request. Amounts stay strings until `Money.fromRupees`: no float ever exists. A
 * blank amount is "not entered" (null), never zero.
 */
import { z } from "zod";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Count, Months, Years } from "@/core/units";
import {
  COMPENSATION_CURRENCY, compensationComponent, COMPONENT_KINDS, END_REASONS, REVISION_KINDS,
  type CompensationComponent, type CompensationRevisionFields, type ComponentKind, type EmploymentFields, type InHandPay,
} from "@/domain/compensation";

const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;
const amountMessage = "Enter an amount like 1500000 or leave it blank.";
const optionalAmount = z.string().trim().regex(AMOUNT, amountMessage).optional().or(z.literal(""));
const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal(""));
const isoDate = (message: string) => z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, message);

/** Bonuses are one-time by rule: they count in full in the FY they are dated (D-CC4). */
export const ONE_TIME_KINDS: ReadonlySet<ComponentKind> = new Set(["JOINING_BONUS", "RETENTION_BONUS"]);
/** The simple (non-equity) component inputs, named `c_<KIND>`. */
export const AMOUNT_COMPONENTS = COMPONENT_KINDS.filter((k) => k !== "EQUITY_GRANT");

export type Parsed<T> = { readonly ok: true; readonly id: string | null; readonly fields: T } | { readonly ok: false; readonly fieldErrors: Record<string, string[]> };

const fail = (field: string, message: string): { ok: false; fieldErrors: Record<string, string[]> } => ({ ok: false, fieldErrors: { [field]: [message] } });
const money = (value: string | undefined): Money | null => (value ? Money.fromRupees(value, COMPENSATION_CURRENCY) : null);
function date(value: string | undefined): CalendarDate | null | "invalid" {
  if (!value) return null;
  try { return CalendarDate.parse(value); } catch { return "invalid"; }
}

const employmentSchema = z.object({
  id: z.string().trim().max(64).optional().or(z.literal("")),
  employerName: z.string().trim().min(1, "Name the employer.").max(120),
  role: z.string().trim().min(1, "Give the role.").max(120),
  team: optionalText(120),
  location: optionalText(120),
  startedOn: isoDate("Pick the start date."),
  endedOn: isoDate("Pick a valid end date.").optional().or(z.literal("")),
  endReason: z.enum(END_REASONS as [string, ...string[]]).optional().or(z.literal("")),
  notes: optionalText(500),
});

export function parseEmploymentForm(formData: FormData): Parsed<Omit<EmploymentFields, "id">> {
  const raw = Object.fromEntries(formData);
  // "I currently work here" (on by default): the end fields are hidden and ignored.
  if (raw.current === "on") { raw.endedOn = ""; raw.endReason = ""; }
  delete raw.current;
  const parsed = employmentSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]> };
  const input = parsed.data;
  const startedOn = date(input.startedOn), endedOn = date(input.endedOn);
  if (startedOn === null || startedOn === "invalid") return fail("startedOn", "That date does not exist.");
  if (endedOn === "invalid") return fail("endedOn", "That date does not exist.");
  if (endedOn !== null && endedOn.isBefore(startedOn)) return fail("endedOn", "The end date cannot be before the start date.");
  if (endedOn === null && input.endReason) return fail("endedOn", "Pick the date you left.");
  if (endedOn !== null && !input.endReason) return fail("endReason", "Pick why you left.");
  return {
    ok: true,
    id: input.id || null,
    fields: {
      employerName: input.employerName, institutionId: null, role: input.role, team: input.team || null, location: input.location || null,
      startedOn, endedOn, endReason: endedOn === null ? null : (input.endReason as EmploymentFields["endReason"]), notes: input.notes || null,
    },
  };
}

const revisionShape: Record<string, z.ZodType> = {
  id: z.string().trim().max(64).optional().or(z.literal("")),
  employmentId: z.string().trim().min(1, "Pick the job."),
  effectiveOn: isoDate("Pick the effective date."),
  kind: z.enum(REVISION_KINDS as [string, ...string[]]),
  titleAtRevision: optionalText(120),
  ctcTotal: optionalAmount,
  gross: optionalAmount, employeePf: optionalAmount, professionalTax: optionalAmount, tds: optionalAmount, otherDeductions: optionalAmount, net: optionalAmount,
  grantValue: optionalAmount,
  units: z.string().trim().regex(/^\d{1,9}$/, "Whole units.").optional().or(z.literal("")),
  vestingYears: z.string().trim().regex(/^(10|[1-9])$/, "1 to 10 years.").optional().or(z.literal("")),
  cliffMonths: z.string().trim().regex(/^\d{1,3}$/, "Whole months, 0 to 120.").optional().or(z.literal("")),
  vestingStartOn: isoDate("Pick a valid date.").optional().or(z.literal("")),
  notes: optionalText(500),
};
for (const kind of AMOUNT_COMPONENTS) revisionShape[`c_${kind}`] = optionalAmount;
const revisionSchema = z.object(revisionShape);

export function parseRevisionForm(formData: FormData): Parsed<Omit<CompensationRevisionFields, "id">> {
  const parsed = revisionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]> };
  const input = parsed.data as Record<string, string | undefined>;
  const effectiveOn = date(input.effectiveOn);
  if (effectiveOn === null || effectiveOn === "invalid") return fail("effectiveOn", "That date does not exist.");
  if (input.kind === "PROMOTION" && !input.titleAtRevision) return fail("titleAtRevision", "A promotion needs the new title.");
  try {
    const components: CompensationComponent[] = AMOUNT_COMPONENTS.flatMap((kind) => {
      const annual = money(input[`c_${kind}`]);
      return annual === null ? [] : [compensationComponent({ kind, annual, isOneTime: ONE_TIME_KINDS.has(kind) })];
    });
    if (input.grantValue) {
      const start = date(input.vestingStartOn);
      if (start === "invalid") return fail("vestingStartOn", "That date does not exist.");
      if (!input.vestingYears) return fail("vestingYears", "How many years does the grant vest over?");
      components.push(compensationComponent({
        kind: "EQUITY_GRANT",
        equity: { grantValue: money(input.grantValue)!, units: input.units ? Count(Number(input.units)) : null, vestingYears: Years(Number(input.vestingYears)), cliffMonths: Months(Number(input.cliffMonths || "0")), vestingStartOn: start ?? effectiveOn },
      }));
    }
    const inHand: InHandPay = { gross: money(input.gross), employeePf: money(input.employeePf), professionalTax: money(input.professionalTax), tds: money(input.tds), otherDeductions: money(input.otherDeductions), net: money(input.net) };
    const ctcTotal = money(input.ctcTotal);
    if (ctcTotal === null && components.length === 0) return fail("ctcTotal", "Enter the total CTC, or add a breakdown.");
    return {
      ok: true,
      id: input.id || null,
      fields: { employmentId: input.employmentId!, effectiveOn, kind: input.kind as CompensationRevisionFields["kind"], titleAtRevision: input.titleAtRevision || null, ctcTotal, inHand, components, notes: input.notes || null },
    };
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return fail("form", error.message);
    throw error;
  }
}
