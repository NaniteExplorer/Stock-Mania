/**
 * Zod schemas and pure parsers for PPF/EPF/NPS contribution actions (slice 3).
 * No server imports: the client sheets and tests use the CSV parser too.
 */
import { z } from "zod";
import { isRealIsoDate } from "./lifecycle-schema";

const uuid = z.string().uuid();
const isoDate = z.string().refine(isRealIsoDate, "Enter a real date (YYYY-MM-DD)");
const optionalDate = z.union([z.literal(""), isoDate]).optional().transform((v) => (v ? v : undefined));
const money = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v.replace(/[₹,\s]/g, "") : ""))
  .refine((v) => v === "" || /^\d+(\.\d{1,2})?$/.test(v), "Enter an amount like 1500 or 1500.50");
const decimal = z
  .string()
  .trim()
  .optional()
  .transform((v) => v ?? "")
  .refine((v) => v === "" || /^\d+(\.\d{1,8})?$/.test(v), "Enter a number");
const optionalUuid = z.union([z.literal(""), uuid]).optional().transform((v) => (v ? v : undefined));

export const schemeRowSchema = z.object({
  on: isoDate,
  amount: money,
  employee: money,
  employer: money,
  voluntary: money,
  npsScheme: z.union([z.literal(""), z.enum(["E", "C", "G", "A"])]).optional().transform((v) => (v ? v : undefined)),
  units: decimal,
  nav: decimal,
});
export type SchemeRowInput = z.infer<typeof schemeRowSchema>;

export const addContributionSchema = schemeRowSchema.extend({
  accountId: uuid,
  kind: z.enum(["CONTRIBUTION", "OPENING_BALANCE", "PASSBOOK_YEAR"]).default("CONTRIBUTION"),
  financialYear: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}$/, "Like 2025-26")]).optional().transform((v) => (v ? v : undefined)),
  fromAccountId: optionalUuid,
  requestKey: z.string().min(8).max(80),
  replaceRowId: z.string().max(80).optional().transform((v) => (v ? v : undefined)),
  sipDueOn: optionalDate,
});

export const backfillSchema = z.object({
  accountId: uuid,
  fromAccountId: optionalUuid,
  requestKey: z.string().min(8).max(80),
  source: z.enum(["BACKFILL", "IMPORT"]).default("BACKFILL"),
  rows: z
    .string()
    .transform((text, ctx) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "The rows could not be read." });
        return z.NEVER;
      }
    })
    .pipe(z.array(schemeRowSchema).min(1, "Add at least one row.").max(600, "At most 600 rows at once.")),
});

export const removeContributionSchema = z.object({ accountId: uuid, rowId: z.string().min(1).max(80) });
export const skipSipSchema = z.object({ accountId: uuid, dueOn: isoDate });

export const sipSchema = z.object({
  accountId: uuid,
  from: isoDate,
  stop: z.enum(["on", "true", ""]).optional().transform((v) => v === "on" || v === "true"),
  day: z.coerce.number().int().min(1, "1 to 31").max(31, "1 to 31").optional(),
  /** AUTO (default): due dates up to today count as paid. MANUAL: nothing assumed. WALLET: only synced Wallet payments count. */
  mode: z.union([z.literal(""), z.enum(["AUTO", "MANUAL", "WALLET"])]).optional().transform((v) => (v ? v : undefined)),
  frequency: z.union([z.literal(""), z.enum(["MONTHLY", "QUARTERLY", "HALF_YEARLY", "YEARLY"])]).optional().transform((v) => (v ? v : undefined)),
  amount: money,
  employee: money,
  employer: money,
  voluntary: money,
  fromAccountId: optionalUuid,
  npsScheme: z.union([z.literal(""), z.enum(["E", "C", "G", "A"])]).optional().transform((v) => (v ? v : undefined)),
});

/** Phase 2: the actual interest a PPF/EPF passbook shows for one financial year. */
export const schemeInterestSchema = z.object({
  accountId: uuid,
  financialYear: z.string().regex(/^\d{4}-\d{2}$/, "Like 2024-25"),
  amount: money.refine((v) => v !== "" && Number(v) > 0, "Enter the interest credited, like 10650.00"),
  requestKey: z.string().min(8).max(80),
});

export interface ParsedCsv {
  readonly rows: SchemeRowInput[];
  readonly errors: readonly { line: number; message: string }[];
}

/**
 * Paste/CSV: `date,amount` (PPF/NPS), `date,employee,employer,vpf` (EPF), NPS may
 * add `,units,nav`. A header line and blank lines are skipped; dates may be
 * YYYY-MM-DD or DD/MM/YYYY; amounts may carry ₹ and commas inside quotes.
 */
export function parseSchemeCsv(text: string, kind: "PPF" | "EPF" | "NPS"): ParsedCsv {
  const rows: SchemeRowInput[] = [];
  const errors: { line: number; message: string }[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const cells = splitCsv(line);
    if (index === 0 && /[a-z]/i.test(cells[0]) && !/^\d/.test(cells[0])) return;
    const date = toIso(cells[0] ?? "");
    const value =
      kind === "EPF"
        ? { on: date, employee: cells[1], employer: cells[2], voluntary: cells[3] ?? "" }
        : { on: date, amount: cells[1], units: kind === "NPS" ? cells[2] ?? "" : "", nav: kind === "NPS" ? cells[3] ?? "" : "", npsScheme: kind === "NPS" ? cells[4] ?? "" : "" };
    const parsed = schemeRowSchema.safeParse(value);
    if (!parsed.success) errors.push({ line: index + 1, message: parsed.error.issues[0]?.message ?? "Invalid row" });
    else rows.push(parsed.data);
  });
  return { rows, errors };
}

function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if ((ch === "," || ch === "\t") && !quoted) {
      out.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  out.push(cell.trim());
  return out;
}

function toIso(value: string): string {
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value.trim());
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return value.trim();
}

/** Official rates editor (deposit-wallet-sync.md Phase 2 step 2). The use case does the range checks. */
export const officialRateSchema = z.object({
  scheme: z.enum(["PPF", "EPF"], { message: "Choose PPF or EPF" }),
  effectiveFrom: isoDate,
  percent: z.string().trim().transform((v) => v.replace(/[%\s]/g, "")).refine((v) => /^\d+(\.\d{1,4})?$/.test(v), "Enter a rate like 7.1"),
  declaredOn: optionalDate,
  sourceNote: z.string().trim().max(200, "Keep the note under 200 characters").optional().transform((v) => (v ? v : undefined)),
});

export const removeOfficialRateSchema = z.object({ id: z.string().min(1).max(80) });
