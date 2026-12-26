/**
 * Form marshalling for the Family register. Amounts stay strings until
 * `Money.fromRupees` (exact minor units): never a float. Pure: no request reads.
 */
import { Currency, Money } from "@/core/money";
import {
  ITEM_KINDS, RECORD_TYPES, RELATIONS, UNITS,
  type ExpenseAccountCode, type FamilyHeldDraft, type FamilyItemKind, type FundingChange, type RecordType, type RegisterFieldsPatch, type Relation, type Unit, type Valuation,
} from "@/domain/family-held";

export type Parsed<T> = { ok: true; value: T } | { ok: false; fieldErrors: Record<string, string[]> };
const INR = Currency.of("INR");
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const oneOf = <T extends string>(list: readonly T[], v: string): T | null => ((list as readonly string[]).includes(v) ? (v as T) : null);

function rupees(f: FormData, k: string, errors: Record<string, string[]>, required: boolean): bigint | null {
  const v = str(f, k).replace(/,/g, "");
  if (!v) { if (required) errors[k] = ["Enter an amount."]; return null; }
  if (!/^\d+(\.\d{1,2})?$/.test(v)) { errors[k] = ["Enter rupees, up to two decimals."]; return null; }
  return Money.fromRupees(v, INR).minor;
}
function quantity(f: FormData, errors: Record<string, string[]>): bigint | null {
  const v = str(f, "quantity");
  if (!v) return null;
  if (!/^\d+(\.\d{1,3})?$/.test(v)) { errors.quantity = ["Up to three decimals."]; return null; }
  const [w, d = ""] = v.split(".");
  return BigInt(w) * 1000n + BigInt((d + "000").slice(0, 3));
}
function valuation(f: FormData, errors: Record<string, string[]>): Valuation {
  const mode = str(f, "valuationMode");
  if (mode === "MANUAL") {
    const value = rupees(f, "manualValue", errors, true);
    return { mode: "MANUAL", valueMinor: value ?? 0n, valuedOn: str(f, "manualValuedOn") };
  }
  return mode === "METAL_FEED" ? { mode: "METAL_FEED" } : { mode: "NONE" };
}
function registerFields(f: FormData, errors: Record<string, string[]>) {
  const relation = oneOf<Relation>(RELATIONS, str(f, "relation"));
  const kind = oneOf<FamilyItemKind>(ITEM_KINDS, str(f, "kind"));
  if (!relation) errors.relation = ["Choose a relation."];
  if (!kind) errors.kind = ["Choose what it was."];
  const unit = str(f, "unit") ? oneOf<Unit>(UNITS, str(f, "unit")) : null;
  const purityText = str(f, "purity");
  const purity = purityText ? Number.parseInt(purityText, 10) : null;
  if (purityText && (!/^\d{1,4}$/.test(purityText))) errors.purity = ["Purity in parts per thousand, e.g. 916."];
  return {
    beneficiaryName: str(f, "beneficiaryName"), relation: relation ?? "PARENT", beneficiaryIsMinor: str(f, "minor") === "yes",
    kind: kind ?? "OTHER", description: str(f, "description"), quantityMilli: quantity(f, errors), unit, purityPermille: purity,
    documentRef: str(f, "documentRef") || null, valuation: valuation(f, errors), note: str(f, "note") || null,
  };
}

export function parseRecordForm(f: FormData): Parsed<{ draft: FamilyHeldDraft; key: string }> {
  const errors: Record<string, string[]> = {};
  const recordType = oneOf<RecordType>(RECORD_TYPES, str(f, "recordType"));
  if (!recordType) errors.recordType = ["Choose spend, asset or liability."];
  const cost = rupees(f, "cost", errors, true);
  const charges = rupees(f, "charges", errors, false) ?? 0n;
  const treatment = str(f, "treatment") === "LOAN" ? "LOAN" : "GIFT";
  const expense = str(f, "expenseAccount") === "Expenses:Gifts" ? "Expenses:Gifts" : "Expenses:Family";
  const reg = registerFields(f, errors);
  const fundingAccountId = str(f, "fundingAccountId");
  if (!fundingAccountId) errors.fundingAccountId = ["Choose where the money came from."];
  const key = str(f, "idempotencyKey");
  if (Object.keys(errors).length > 0) return { ok: false, fieldErrors: errors };
  return {
    ok: true,
    value: {
      key,
      draft: { recordType: recordType!, ...reg, purchaseDate: str(f, "purchaseDate"), costMinor: cost!, chargesMinor: charges, treatment, fundingAccountId, expenseAccountCode: expense as ExpenseAccountCode },
    },
  };
}

export function parseEditForm(f: FormData): Parsed<RegisterFieldsPatch> {
  const errors: Record<string, string[]> = {};
  const reg = registerFields(f, errors);
  return Object.keys(errors).length > 0 ? { ok: false, fieldErrors: errors } : { ok: true, value: reg };
}

export function parseRepostForm(f: FormData): Parsed<FundingChange> {
  const errors: Record<string, string[]> = {};
  const cost = rupees(f, "cost", errors, true);
  const charges = rupees(f, "charges", errors, false) ?? 0n;
  const treatment = str(f, "treatment") === "LOAN" ? "LOAN" : "GIFT";
  const fundingAccountId = str(f, "fundingAccountId");
  if (Object.keys(errors).length > 0) return { ok: false, fieldErrors: errors };
  return { ok: true, value: { costMinor: cost!, chargesMinor: charges, purchaseDate: str(f, "purchaseDate"), treatment, ...(fundingAccountId ? { fundingAccountId } : {}), ...(treatment === "GIFT" ? { expenseAccountCode: str(f, "expenseAccount") === "Expenses:Gifts" ? "Expenses:Gifts" as const : "Expenses:Family" as const } : {}) } };
}
