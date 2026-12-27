/**
 * Parses the journal entry form into domain input. Pure, so it is testable
 * without a request. Amounts stay strings until `Money.fromRupees`: no float.
 * A blank optional amount is null (unknown/not stated), never zero.
 */
import { z } from "zod";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { BENEFICIARY_RELATIONS, JOURNAL_CATEGORIES, directionOf, type JournalCategory, type JournalEntryInput } from "@/domain/money-journal";

const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;
const optionalAmount = z.string().trim().regex(AMOUNT, "Enter an amount like 150000 or 1500.50, or leave it blank.").optional().or(z.literal(""));
const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal(""));

const schema = z.object({
  occurredOn: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date."),
  direction: z.enum(["IN", "OUT"], { message: "Choose money in or money out." }),
  category: z.enum(JOURNAL_CATEGORIES as [JournalCategory, ...JournalCategory[]], { message: "Choose a category." }),
  gross: z.string().trim().regex(AMOUNT, "Enter the amount, like 150000 or 1500.50."),
  title: optionalText(120),
  counterparty: optionalText(120),
  note: optionalText(1000),
  tds: optionalAmount,
  otherDeductions: optionalAmount,
  net: optionalAmount,
  tags: optionalText(400),
  forWhom: z.enum(["SELF", "FAMILY"]).optional().or(z.literal("")),
  beneficiaryName: z.string().trim().max(60, "A name is at most 60 characters.").optional().or(z.literal("")),
  beneficiaryRelation: z.enum(BENEFICIARY_RELATIONS, { message: "Choose a relation." }).optional().or(z.literal("")),
  // Edit only: carried as hidden fields so an edit keeps the entry's links. The store re-checks ownership.
  postingId: optionalText(64),
  incomeStreamId: optionalText(64),
  physicalAssetId: optionalText(64),
});

export type ParsedJournalForm =
  | { readonly ok: true; readonly input: JournalEntryInput }
  | { readonly ok: false; readonly fieldErrors: Record<string, string[]> };

const humanise = (category: JournalCategory) => category.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export function parseJournalForm(formData: FormData, labels?: Readonly<Record<JournalCategory, string>>): ParsedJournalForm {
  const raw = Object.fromEntries([...formData.entries()].filter(([, v]) => typeof v === "string"));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]> };
  const f = parsed.data;
  let occurredOn: CalendarDate;
  try { occurredOn = CalendarDate.parse(f.occurredOn); } catch { return { ok: false, fieldErrors: { occurredOn: ["That date does not exist."] } }; }
  if (directionOf(f.category) !== f.direction) {
    return { ok: false, fieldErrors: { category: [f.direction === "IN" ? "Pick a money-in category." : "Pick a money-out category."] } };
  }
  const family = f.forWhom === "FAMILY";
  if (family) {
    const errors: Record<string, string[]> = {};
    if (!f.beneficiaryName) errors.beneficiaryName = ["Enter the family member's name."];
    if (!f.beneficiaryRelation) errors.beneficiaryRelation = ["Choose a relation."];
    if (Object.keys(errors).length > 0) return { ok: false, fieldErrors: errors };
  }
  const INR = Currency.INR;
  const money = (value: string | undefined) => (value ? Money.fromRupees(value, INR) : null);
  return {
    ok: true,
    input: {
      occurredOn,
      direction: f.direction,
      category: f.category,
      // Quick-add needs only date, direction, category and amount; the title defaults to the category.
      title: f.title || (labels?.[f.category] ?? humanise(f.category)),
      counterparty: f.counterparty || null,
      note: f.note || null,
      gross: Money.fromRupees(f.gross, INR),
      tds: money(f.tds),
      otherDeductions: money(f.otherDeductions),
      net: money(f.net),
      tags: (f.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean),
      postingId: f.postingId || null,
      incomeStreamId: f.incomeStreamId || null,
      physicalAssetId: f.physicalAssetId || null,
      // Self ignores any name/relation left in hidden fields; Family requires both (P12-AC2).
      forWhom: family ? "FAMILY" : "SELF",
      beneficiaryName: family ? f.beneficiaryName || null : null,
      beneficiaryRelation: family ? f.beneficiaryRelation || null : null,
    },
  };
}
