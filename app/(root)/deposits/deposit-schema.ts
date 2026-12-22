/**
 * Validation for the add-deposit form.
 *
 * Lives outside `actions.ts` because a `"use server"` module may only export async
 * functions, and this schema is tested directly.
 *
 * Two rules shape it:
 * - **Blank is "not given", never zero.** A browser submits an empty box as `""`;
 *   `z.coerce.number()` turns that into `0`, which then failed `min(1)` and
 *   rejected every FD whose (irrelevant) months box was empty. Every optional
 *   field is preprocessed `"" → undefined` first.
 * - **Derived values are derived here, not typed.** An FD is entered as a tenure
 *   *or* a maturity date; the server computes the maturity date from the tenure,
 *   so the two can never disagree. Fields that do not apply to the chosen kind are
 *   dropped rather than passed through.
 */

import { z } from "zod";
import { maturityFromTenure, parseDate, parseTenure } from "@/domain/deposit-entry";
import { sipSchema } from "./scheme-schema";

export const DEPOSIT_KINDS = ["FIXED_DEPOSIT", "RECURRING_DEPOSIT", "PPF", "EPF", "NPS"] as const;
export type DepositKindValue = (typeof DEPOSIT_KINDS)[number];

const KIND_NAME: Record<DepositKindValue, string> = {
  FIXED_DEPOSIT: "FD",
  RECURRING_DEPOSIT: "RD",
  PPF: "PPF",
  EPF: "EPF",
  NPS: "NPS",
};

const blank = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const optional = <T extends z.ZodType>(type: T) => z.preprocess(blank, type.optional());

const AMOUNT = z.string().trim().regex(/^\d+(\.\d{1,2})?$/, "Enter an amount like 100000.00");
const DECIMAL = z.string().trim().regex(/^\d+(\.\d{1,4})?$/, "Enter a rate like 7.1");
const ISO_DATE = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.");
const WHOLE = z.string().trim().regex(/^\d{1,4}$/, "Whole numbers only.");

const raw = z.object({
  kind: z.enum(DEPOSIT_KINDS, { error: "Pick what kind of deposit this is." }),
  /** NEW = opened just now (may be paid from a tracked account); EXISTING = predates the app. */
  mode: z.enum(["NEW", "EXISTING"]).default("EXISTING"),
  name: optional(z.string().trim().max(120)),
  institution: optional(z.string().trim().max(120)),
  openedOn: z.preprocess(blank, ISO_DATE.optional()).refine((v) => v !== undefined, "When was it opened?"),
  rate: optional(DECIMAL),
  compounding: z
    .enum(["DAILY", "MONTHLY", "QUARTERLY", "HALF_YEARLY", "ANNUALLY", "AT_MATURITY"])
    .default("QUARTERLY"),
  accrualBasis: z.enum(["SIMPLE", "COMPOUND"]).default("COMPOUND"),
  payout: z.enum(["CUMULATIVE", "PERIODIC_PAYOUT"]).default("CUMULATIVE"),
  principal: optional(AMOUNT),
  /** FD only: whether the user typed a tenure or a maturity date. */
  term: z.enum(["TENURE", "DATE"]).default("TENURE"),
  tenureYears: optional(WHOLE),
  tenureMonths: optional(WHOLE),
  tenureDays: optional(WHOLE),
  maturesOn: optional(ISO_DATE),
  instalment: optional(AMOUNT),
  months: optional(z.coerce.number().int("Whole months only.").min(1, "At least 1 month.").max(600)),
  prematurePenalty: optional(DECIMAL),
  npsTier: optional(z.enum(["TIER_I", "TIER_II"])),
  fundedFromAccountId: optional(z.uuid("Pick an account from the list.")),
  /** Wallet-mode SIP: the Wallet account to link to the new deposit (optional). */
  walletAccountId: optional(z.string().trim().max(200, "Pick a Wallet account from the list.")),
  /** RD: checkbox ("on" when ticked); `autoDebitShown` says the box was on the form. */
  autoDebit: z.string().optional(),
  autoDebitShown: z.string().optional(),
  /** RD "Payments" choice; WALLET links `walletAccountId` once the deposit exists. */
  rdPaymentMode: z.enum(["AUTO", "MANUAL", "WALLET"]).optional(),
  /** DUI.5 — PPF/EPF/NPS: "on" when payments sync from a Wallet account (no SIP needed). */
  schemeWalletSync: z.string().optional(),
});

export interface DepositFormValues {
  kind: DepositKindValue;
  name: string;
  institution: string | null;
  openedOn: string;
  rate?: string;
  compounding: z.infer<typeof raw>["compounding"];
  accrualBasis: "SIMPLE" | "COMPOUND";
  payout: "CUMULATIVE" | "PERIODIC_PAYOUT";
  principal?: string;
  maturesOn?: string;
  instalment?: string;
  months?: number;
  prematurePenalty?: string;
  npsTier?: "TIER_I" | "TIER_II";
  fundedFromAccountId?: string;
  /** Wallet account to link once the deposit exists (Wallet-mode SIP only). */
  walletAccountId?: string;
  /** RD only: instalments auto-debited (default true). */
  autoDebit?: boolean;
  /** RD only: the "Payments" choice on the form. */
  rdPaymentMode?: "AUTO" | "MANUAL" | "WALLET";
  /** PPF/EPF/NPS only: link `walletAccountId` once the deposit exists, with or without a SIP. */
  schemeWalletSync?: boolean;
}

export const depositFormSchema = raw.transform((input, ctx): DepositFormValues => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  const openedOn = input.openedOn!;
  const base = {
    kind: input.kind,
    name: input.name || [input.institution, KIND_NAME[input.kind]].filter(Boolean).join(" "),
    institution: input.institution ?? null,
    openedOn,
    compounding: input.compounding,
    accrualBasis: input.accrualBasis,
    payout: "CUMULATIVE" as const,
    walletAccountId: input.walletAccountId,
    schemeWalletSync: input.schemeWalletSync === "on" && (input.kind === "PPF" || input.kind === "EPF" || input.kind === "NPS"),
  };

  switch (input.kind) {
    case "FIXED_DEPOSIT": {
      if (!input.principal) issue("principal", "How much did you put in?");
      if (!input.rate) issue("rate", "What rate does it earn?");
      let maturesOn: string | undefined;
      if (input.term === "TENURE") {
        const tenure = parseTenure(input.tenureYears ?? "", input.tenureMonths ?? "", input.tenureDays ?? "");
        const opened = parseDate(openedOn);
        if (!tenure) issue("tenureYears", "Enter the tenure in years, months or days.");
        else if (opened) maturesOn = maturityFromTenure(opened, tenure).toISO();
      } else {
        maturesOn = input.maturesOn;
        if (!maturesOn) issue("maturesOn", "When does it mature?");
        else if (maturesOn <= openedOn) issue("maturesOn", "It must mature after it opens.");
      }
      return {
        ...base,
        payout: input.payout,
        rate: input.rate,
        principal: input.principal,
        maturesOn,
        prematurePenalty: input.prematurePenalty,
        // Only a deposit opened now can have been paid from a tracked account.
        fundedFromAccountId: input.mode === "NEW" ? input.fundedFromAccountId : undefined,
      };
    }
    case "RECURRING_DEPOSIT":
      if (!input.instalment) issue("instalment", "How much goes in each month?");
      if (input.months === undefined) issue("months", "For how many months?");
      if (!input.rate) issue("rate", "What rate does it earn?");
      return {
        ...base, rate: input.rate, instalment: input.instalment, months: input.months,
        autoDebit: input.autoDebitShown ? input.autoDebit === "on" : true,
        rdPaymentMode: input.rdPaymentMode,
      };
    case "NPS":
      return { ...base, npsTier: input.npsTier ?? "TIER_I" };
    case "PPF":
      // Entered like an RD's rate; the form pre-fills the current government rate.
      if (!input.rate) issue("rate", "What rate does it earn?");
      return { ...base, rate: input.rate };
    case "EPF":
      return base;
  }
});

export type DepositFieldErrors = Record<string, string[]>;

/** Parses submitted form entries; on failure returns field errors keyed by input name. */
export function parseDepositForm(
  entries: Record<string, unknown>,
): { ok: true; value: DepositFormValues } | { ok: false; message: string; fieldErrors: DepositFieldErrors } {
  const parsed = depositFormSchema.safeParse(entries);
  if (parsed.success) return { ok: true, value: parsed.data };
  const flattened = z.flattenError(parsed.error);
  return {
    ok: false,
    message: flattened.formErrors[0] ?? "Check the highlighted fields.",
    fieldErrors: flattened.fieldErrors as DepositFieldErrors,
  };
}

/* ── Slice 3b: optional SIP in the add form (PPF / EPF / NPS) ── */

/** The add form's SIP inputs are `sip_<name>`, so they cannot collide with the deposit's own fields. */
export const SIP_FIELD_PREFIX = "sip_";

/**
 * The SIP sheet's own zod schema, minus what the add form does not have yet (the
 * account id) or does not ask (stop; the day is the start date's day). No rule
 * is restated here; the use case applies the domain rules (`buildSipPlan`).
 */
const addFormSipSchema = sipSchema.omit({ accountId: true, stop: true, day: true });
export type AddFormSip = z.infer<typeof addFormSipSchema>;

/** `null` when the SIP toggle is off; field errors are keyed by the form's `sip_` names. */
export function parseAddFormSip(
  entries: Record<string, unknown>,
): { ok: true; value: AddFormSip | null } | { ok: false; message: string; fieldErrors: DepositFieldErrors } {
  if (entries.sipEnabled !== "on") return { ok: true, value: null };
  const picked: Record<string, unknown> = {};
  for (const key of Object.keys(addFormSipSchema.shape)) picked[key] = entries[`${SIP_FIELD_PREFIX}${key}`];
  const parsed = addFormSipSchema.safeParse(picked);
  if (parsed.success) return { ok: true, value: parsed.data };
  const fieldErrors: DepositFieldErrors = {};
  for (const issue of parsed.error.issues) (fieldErrors[`${SIP_FIELD_PREFIX}${String(issue.path[0])}`] ??= []).push(issue.message);
  return { ok: false, message: "Check the SIP fields.", fieldErrors };
}
