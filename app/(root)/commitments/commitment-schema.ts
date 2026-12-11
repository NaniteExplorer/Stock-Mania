import { z } from "zod";

/** The add-commitment form, parsed on the server. Kept out of actions.ts so it can be tested. */
const DATE = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.");
export const commitmentSchema = z.object({
  name: z.string().trim().min(1, "Give it a name.").max(120),
  kind: z.enum(["STREAMING", "MOBILE", "BROADBAND", "EDUCATION", "MEMBERSHIP", "SOFTWARE", "OTHER"]),
  cadence: z.enum(["MONTHLY", "QUARTERLY", "HALF_YEARLY", "ANNUAL"]),
  startsOn: DATE,
  // A string, never a coerced number: the amount goes straight to Money.fromRupees.
  // Blank means "not known yet" and is stored as an unknown price, never as zero.
  price: z.string().trim().regex(/^(\d+(\.\d{1,2})?)?$/, "Enter an amount like 649 or 649.00"),
  cancelNoticeDays: z.string().trim().regex(/^(\d{1,3})?$/, "Whole days, or leave blank if not known"),
  endsOn: DATE.optional().or(z.literal("")),
  autoRenews: z.literal("on").optional(),
}).refine((input) => !input.endsOn || !input.startsOn || input.endsOn >= input.startsOn, {
  // ISO dates compare correctly as text. Mirrors insurance/policy-form.ts: an end before the start is refused.
  path: ["endsOn"],
  message: "It cannot end before it starts.",
});
