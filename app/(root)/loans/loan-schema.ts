import { z } from "zod";

/** The open-loan form, parsed on the server. Kept out of actions.ts (a "use server" file) so it can be tested. */
export const AMOUNT = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, "Enter an amount like 5000000.00");
export const DECIMAL = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,4})?$/, "Enter a rate like 8.5");

export const openLoanSchema = z.object({
  name: z.string().trim().min(1, "Give the loan a name.").max(120),
  kind: z.enum(["HOME", "VEHICLE", "PERSONAL", "EDUCATION", "GOLD", "OTHER"]),
  institution: z.string().trim().max(120).optional().or(z.literal("")),
  principal: AMOUNT,
  annualRate: DECIMAL,
  periods: z.coerce.number().int().min(1).max(600),
  frequency: z.enum(["MONTHLY", "QUARTERLY", "ANNUALLY"]),
  accrualBasis: z.enum(["REDUCING_BALANCE", "FLAT"]),
  disbursedOn: z.string().trim().min(1),
  firstPaymentOn: z.string().trim().optional().or(z.literal("")),
  prepaymentPenalty: DECIMAL.optional().or(z.literal("")),
  disbursedToAccountId: z.string().uuid().optional().or(z.literal("")),
}).refine((input) => !input.firstPaymentOn || !input.disbursedOn || input.firstPaymentOn >= input.disbursedOn, {
  // ISO dates compare correctly as text. A loan cannot be repaid before it is paid out.
  path: ["firstPaymentOn"],
  message: "The first payment cannot be before the disbursal date.",
});
