/**
 * The Family register — pure domain rules (family-held-assets-feasibility.md,
 * Amendment 2026-12-25). No infrastructure imports.
 *
 * A record categorises family-related money as a SPEND, an ASSET held by a family
 * member, or a LIABILITY the owner took on for family. The money is an ordinary
 * ledger transaction; nothing here computes or touches net worth. Estimates are
 * display-only and never summed with anything else (D2).
 *
 * All amounts are bigint minor units (INR, v1). Quantities are scaled integers
 * (`quantityMilli` = grams × 1000, sq ft × 1000 …).
 */

export const RECORD_TYPES = ["SPEND", "ASSET", "LIABILITY"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
export const RELATIONS = ["SPOUSE", "CHILD", "PARENT", "SIBLING", "GRANDPARENT", "GRANDCHILD", "PARENT_IN_LAW", "SIBLING_SPOUSE", "OTHER_RELATIVE", "NON_RELATIVE"] as const;
export type Relation = (typeof RELATIONS)[number];
export const ITEM_KINDS = ["GOLD", "SILVER", "LAND", "PROPERTY", "VEHICLE", "EDUCATION", "MEDICAL", "HOUSEHOLD", "EVENT", "LOAN_EMI", "OTHER"] as const;
export type FamilyItemKind = (typeof ITEM_KINDS)[number];
export const UNITS = ["GRAM", "SQFT", "SQM", "ACRE", "UNIT"] as const;
export type Unit = (typeof UNITS)[number];
export type Treatment = "GIFT" | "LOAN";
export type ExpenseAccountCode = "Expenses:Family" | "Expenses:Gifts";
export const DEFAULT_EXPENSE_ACCOUNT: ExpenseAccountCode = "Expenses:Family"; // D4
/** Where a loan to family is booked (D6: repaid through "Money Owed to Me"). */
export const RECEIVABLE_ACCOUNT_CODE = "Assets:Receivables";

export type Valuation =
  | { readonly mode: "NONE" }
  | { readonly mode: "MANUAL"; readonly valueMinor: bigint; readonly valuedOn: string }
  | { readonly mode: "METAL_FEED" };

/** ISO calendar date text (YYYY-MM-DD). Kept as text so the domain stays pure. */
export type IsoDate = string;

export interface FamilyHeldDraft {
  readonly recordType: RecordType;
  readonly beneficiaryName: string;
  readonly relation: Relation;
  readonly beneficiaryIsMinor: boolean;
  readonly kind: FamilyItemKind;
  readonly description: string;
  readonly quantityMilli?: bigint | null;
  readonly unit?: Unit | null;
  readonly purityPermille?: number | null;
  readonly purchaseDate: IsoDate;
  readonly costMinor: bigint;
  readonly chargesMinor: bigint;
  readonly treatment: Treatment;
  readonly fundingAccountId: string;
  readonly expenseAccountCode?: ExpenseAccountCode | null;
  readonly documentRef?: string | null;
  readonly valuation: Valuation;
  readonly note?: string | null;
}

/** A draft that passed {@link validateDraft}: trimmed, defaults applied. */
export interface ValidDraft extends FamilyHeldDraft {
  readonly __valid: true;
  readonly expenseAccountCode: ExpenseAccountCode | null;
  readonly quantityMilli: bigint | null;
  readonly unit: Unit | null;
  readonly purityPermille: number | null;
  readonly documentRef: string | null;
  readonly note: string | null;
}

export interface FamilyHeldItem {
  readonly id: string;
  readonly recordType: RecordType;
  readonly beneficiaryName: string;
  readonly relation: Relation;
  readonly beneficiaryIsMinor: boolean;
  readonly kind: FamilyItemKind;
  readonly description: string;
  readonly quantityMilli: bigint | null;
  readonly unit: Unit | null;
  readonly purityPermille: number | null;
  readonly purchaseDate: IsoDate;
  readonly costMinor: bigint;
  readonly chargesMinor: bigint;
  readonly treatment: Treatment;
  readonly expenseAccountCode: ExpenseAccountCode | null;
  readonly fundingTxnId: string;
  readonly fundingSeq: number;
  readonly documentRef: string | null;
  readonly valuation: Valuation;
  readonly note: string | null;
  readonly updatedAt: number;
  readonly deleted: boolean;
}

export type FamilyHeldError =
  | "NAME_REQUIRED" | "DESCRIPTION_REQUIRED" | "COST_NOT_POSITIVE" | "CHARGES_NEGATIVE" | "FUTURE_DATE" | "BAD_DATE"
  | "UNIT_WITHOUT_QUANTITY" | "QUANTITY_NOT_POSITIVE" | "ITEM_FIELDS_ASSET_ONLY" | "PURITY_NOT_METAL"
  | "MINOR_INVALID_RELATION" | "FEED_NEEDS_METAL_QTY_PURITY" | "MANUAL_VALUE_MISSING" | "VALUATION_ASSET_ONLY"
  | "LOAN_NOT_FOR_LIABILITY" | "FUNDING_ACCOUNT_INVALID" | "TEXT_TOO_LONG"
  | "NOT_FOUND" | "ALREADY_VOIDED" | "NOT_VOIDED" | "STALE_VERSION" | "IDEMPOTENCY_CONFLICT";

export const ERROR_MESSAGES: Readonly<Record<FamilyHeldError, string>> = {
  NAME_REQUIRED: "Say who this was for (1–80 characters).",
  DESCRIPTION_REQUIRED: "Describe it (1–120 characters).",
  COST_NOT_POSITIVE: "The amount paid must be more than zero.",
  CHARGES_NEGATIVE: "Charges cannot be negative.",
  FUTURE_DATE: "The date cannot be in the future.",
  BAD_DATE: "Enter a valid date.",
  UNIT_WITHOUT_QUANTITY: "A unit needs a quantity, and a quantity needs a unit.",
  QUANTITY_NOT_POSITIVE: "Quantity must be more than zero.",
  ITEM_FIELDS_ASSET_ONLY: "Quantity, unit and purity apply only to an asset.",
  PURITY_NOT_METAL: "Purity applies only to gold or silver (1–1000).",
  MINOR_INVALID_RELATION: "Only a child, grandchild or sibling can be marked a minor.",
  FEED_NEEDS_METAL_QTY_PURITY: "A price-feed estimate needs gold or silver, a weight in grams and a purity.",
  MANUAL_VALUE_MISSING: "A manual estimate needs a value and a date.",
  VALUATION_ASSET_ONLY: "Only an asset can carry an estimate.",
  LOAN_NOT_FOR_LIABILITY: "A liability taken for family is booked as a family expense, not as a loan to them.",
  FUNDING_ACCOUNT_INVALID: "Choose one of your own open accounts to pay from.",
  TEXT_TOO_LONG: "Document reference is at most 64 characters and the note at most 500.",
  NOT_FOUND: "That record was not found.",
  ALREADY_VOIDED: "That record is already removed.",
  NOT_VOIDED: "That record is not removed.",
  STALE_VERSION: "Someone changed this record since you opened it. Reload and try again.",
  IDEMPOTENCY_CONFLICT: "This form was already submitted with different details. Reload the form.",
};

const MINOR_OK: ReadonlySet<Relation> = new Set(["CHILD", "GRANDCHILD", "SIBLING"]);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
function validIso(d: string): boolean {
  if (!ISO.test(d)) return false;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}
const trimOrNull = (s: string | null | undefined) => {
  const t = (s ?? "").trim();
  return t.length === 0 ? null : t;
};

export type Validation = { ok: true; value: ValidDraft } | { ok: false; errors: FamilyHeldError[] };

export function validateDraft(d: FamilyHeldDraft, today: IsoDate): Validation {
  const errors: FamilyHeldError[] = [];
  const name = d.beneficiaryName.trim();
  const description = d.description.trim();
  if (name.length < 1 || name.length > 80) errors.push("NAME_REQUIRED");
  if (description.length < 1 || description.length > 120) errors.push("DESCRIPTION_REQUIRED");
  if (d.costMinor <= 0n) errors.push("COST_NOT_POSITIVE");
  if (d.chargesMinor < 0n) errors.push("CHARGES_NEGATIVE");
  if (!validIso(d.purchaseDate)) errors.push("BAD_DATE");
  else if (d.purchaseDate > today) errors.push("FUTURE_DATE");
  if (d.beneficiaryIsMinor && !MINOR_OK.has(d.relation)) errors.push("MINOR_INVALID_RELATION");

  const qty = d.quantityMilli ?? null, unit = d.unit ?? null, purity = d.purityPermille ?? null;
  const isAsset = d.recordType === "ASSET";
  if (!isAsset && (qty !== null || unit !== null || purity !== null)) errors.push("ITEM_FIELDS_ASSET_ONLY");
  if ((qty === null) !== (unit === null)) errors.push("UNIT_WITHOUT_QUANTITY");
  if (qty !== null && qty <= 0n) errors.push("QUANTITY_NOT_POSITIVE");
  const metal = d.kind === "GOLD" || d.kind === "SILVER";
  if (purity !== null && (!metal || !Number.isInteger(purity) || purity < 1 || purity > 1000)) errors.push("PURITY_NOT_METAL");

  if (d.valuation.mode !== "NONE" && !isAsset) errors.push("VALUATION_ASSET_ONLY");
  if (d.valuation.mode === "METAL_FEED" && (!metal || qty === null || unit !== "GRAM" || purity === null)) errors.push("FEED_NEEDS_METAL_QTY_PURITY");
  if (d.valuation.mode === "MANUAL" && (d.valuation.valueMinor < 0n || !validIso(d.valuation.valuedOn))) errors.push("MANUAL_VALUE_MISSING");

  if (d.treatment === "LOAN" && d.recordType === "LIABILITY") errors.push("LOAN_NOT_FOR_LIABILITY");
  if (d.fundingAccountId.trim().length === 0) errors.push("FUNDING_ACCOUNT_INVALID");
  const documentRef = trimOrNull(d.documentRef), note = trimOrNull(d.note);
  if ((documentRef?.length ?? 0) > 64 || (note?.length ?? 0) > 500) errors.push("TEXT_TOO_LONG");

  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    value: Object.freeze({
      ...d, __valid: true as const, beneficiaryName: name, description,
      quantityMilli: qty, unit, purityPermille: purity, documentRef, note,
      expenseAccountCode: d.treatment === "GIFT" ? (d.expenseAccountCode ?? DEFAULT_EXPENSE_ACCOUNT) : null,
    }),
  };
}

/** Total moved by the funding transaction. */
export const fundingAmount = (i: { costMinor: bigint; chargesMinor: bigint }) => i.costMinor + i.chargesMinor;

/** Which ledger account the funding transaction debits. */
export function debitAccountCode(i: { treatment: Treatment; expenseAccountCode: ExpenseAccountCode | null }): string {
  return i.treatment === "LOAN" ? RECEIVABLE_ACCOUNT_CODE : (i.expenseAccountCode ?? DEFAULT_EXPENSE_ACCOUNT);
}

export function clubbingNotice(rel: Relation, minor: boolean): "SPOUSE" | "MINOR_CHILD" | null {
  if (rel === "SPOUSE") return "SPOUSE";
  if (minor && rel === "CHILD") return "MINOR_CHILD";
  return null;
}

/** NON_RELATIVE: gifts above ₹50,000 a year may be taxable to the recipient. OTHER_RELATIVE: depends on the exact relation. */
export function giftRelativeNotice(rel: Relation): "RELATIVE" | "NOT_RELATIVE" | "CHECK" {
  if (rel === "NON_RELATIVE") return "NOT_RELATIVE";
  if (rel === "OTHER_RELATIVE") return "CHECK";
  return "RELATIVE";
}

/** A metal price: rupees per gram of fine (999) metal, scaled by 1e8 (the `price_quotes` scale). */
export interface MetalQuote { readonly priceScaled: bigint; readonly asOf: IsoDate }

/** Integer division rounding half to even. Denominator must be positive. */
export function divHalfEven(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError("divisor must be positive");
  const neg = n < 0n;
  const a = neg ? -n : n;
  let q = a / d;
  const r = a % d;
  if (r * 2n > d || (r * 2n === d && q % 2n === 1n)) q += 1n;
  return neg ? -q : q;
}

/**
 * The display-only estimate. `null` means "no estimate" — never zero. A feed
 * estimate is quote × grams × purity/999 (fine-metal benchmark), HALF_EVEN to the paisa.
 */
export function estimateValue(item: Pick<FamilyHeldItem, "recordType" | "valuation" | "quantityMilli" | "purityPermille" | "unit">, quote?: MetalQuote | null):
  { minor: bigint; asOf: IsoDate; source: "MANUAL" | "METAL_FEED" } | null {
  if (item.recordType !== "ASSET") return null;
  const v = item.valuation;
  if (v.mode === "MANUAL") return { minor: v.valueMinor, asOf: v.valuedOn, source: "MANUAL" };
  if (v.mode === "METAL_FEED") {
    if (!quote || item.quantityMilli === null || item.purityPermille === null || item.unit !== "GRAM") return null;
    const purity = BigInt(Math.min(item.purityPermille, 999));
    // priceScaled (₹×1e8 per g) × qtyMilli (g×1e3) × purity/999 × 100 (paise)
    const minor = divHalfEven(quote.priceScaled * item.quantityMilli * purity * 100n, 100_000_000n * 1000n * 999n);
    return { minor, asOf: quote.asOf, source: "METAL_FEED" };
  }
  return null;
}

/** "Given to family · lifetime": live GIFT rows only, cost + charges. Never includes estimates or loans. */
export function lifetimeGiven(items: readonly Pick<FamilyHeldItem, "treatment" | "deleted" | "costMinor" | "chargesMinor">[]): bigint {
  return items.reduce((s, i) => (!i.deleted && i.treatment === "GIFT" ? s + fundingAmount(i) : s), 0n);
}

/** Lent to family (live LOAN rows, principal paid out). Repayment runs through "Money Owed to Me" (D6). */
export function lifetimeLent(items: readonly Pick<FamilyHeldItem, "treatment" | "deleted" | "costMinor" | "chargesMinor">[]): bigint {
  return items.reduce((s, i) => (!i.deleted && i.treatment === "LOAN" ? s + fundingAmount(i) : s), 0n);
}

export interface FamilyBreakdown {
  readonly byRelation: readonly { key: Relation; minor: bigint; count: number }[];
  readonly byKind: readonly { key: FamilyItemKind; minor: bigint; count: number }[];
  readonly byType: readonly { key: RecordType; minor: bigint; count: number }[];
  readonly byMonth: readonly { key: string; minor: bigint; count: number }[];
}

/** Family spend analytics (A4): live GIFT rows (money that left for family), grouped. A subset view — never added to other totals. */
export function familyBreakdown(items: readonly FamilyHeldItem[]): FamilyBreakdown {
  const live = items.filter((i) => !i.deleted && i.treatment === "GIFT");
  const group = <K extends string>(key: (i: FamilyHeldItem) => K) => {
    const m = new Map<K, { minor: bigint; count: number }>();
    for (const i of live) {
      const k = key(i);
      const cur = m.get(k) ?? { minor: 0n, count: 0 };
      m.set(k, { minor: cur.minor + fundingAmount(i), count: cur.count + 1 });
    }
    return [...m.entries()].map(([k, v]) => ({ key: k, ...v }));
  };
  const desc = <T extends { minor: bigint }>(a: T, b: T) => (a.minor === b.minor ? 0 : a.minor > b.minor ? -1 : 1);
  return {
    byRelation: group((i) => i.relation).sort(desc),
    byKind: group((i) => i.kind).sort(desc),
    byType: group((i) => i.recordType).sort(desc),
    byMonth: group((i) => i.purchaseDate.slice(0, 7)).sort((a, b) => b.key.localeCompare(a.key)),
  };
}

/** Same submission? Used for idempotency: same key + same facts returns the original row. */
export function sameSubmission(item: FamilyHeldItem, d: ValidDraft): boolean {
  return item.recordType === d.recordType && item.beneficiaryName === d.beneficiaryName && item.relation === d.relation
    && item.kind === d.kind && item.description === d.description && item.purchaseDate === d.purchaseDate
    && item.costMinor === d.costMinor && item.chargesMinor === d.chargesMinor && item.treatment === d.treatment;
}

/** Register-only fields: editable in place without touching the ledger (AC7). */
export interface RegisterFieldsPatch {
  readonly beneficiaryName?: string;
  readonly relation?: Relation;
  readonly beneficiaryIsMinor?: boolean;
  readonly kind?: FamilyItemKind;
  readonly description?: string;
  readonly quantityMilli?: bigint | null;
  readonly unit?: Unit | null;
  readonly purityPermille?: number | null;
  readonly documentRef?: string | null;
  readonly valuation?: Valuation;
  readonly note?: string | null;
}

/** Ledger-affecting change: applied by reversal + a new posting (D3). */
export interface FundingChange {
  readonly costMinor?: bigint;
  readonly chargesMinor?: bigint;
  readonly purchaseDate?: IsoDate;
  readonly fundingAccountId?: string;
  readonly treatment?: Treatment;
  readonly expenseAccountCode?: ExpenseAccountCode;
}

/** The draft an item would be with a patch applied — so edits re-run the same validation. */
export function draftOf(item: FamilyHeldItem, fundingAccountId: string, patch: RegisterFieldsPatch & FundingChange = {}): FamilyHeldDraft {
  return {
    recordType: item.recordType,
    beneficiaryName: patch.beneficiaryName ?? item.beneficiaryName,
    relation: patch.relation ?? item.relation,
    beneficiaryIsMinor: patch.beneficiaryIsMinor ?? item.beneficiaryIsMinor,
    kind: patch.kind ?? item.kind,
    description: patch.description ?? item.description,
    quantityMilli: patch.quantityMilli !== undefined ? patch.quantityMilli : item.quantityMilli,
    unit: patch.unit !== undefined ? patch.unit : item.unit,
    purityPermille: patch.purityPermille !== undefined ? patch.purityPermille : item.purityPermille,
    purchaseDate: patch.purchaseDate ?? item.purchaseDate,
    costMinor: patch.costMinor ?? item.costMinor,
    chargesMinor: patch.chargesMinor ?? item.chargesMinor,
    treatment: patch.treatment ?? item.treatment,
    fundingAccountId: patch.fundingAccountId ?? fundingAccountId,
    expenseAccountCode: patch.expenseAccountCode ?? item.expenseAccountCode,
    documentRef: patch.documentRef !== undefined ? patch.documentRef : item.documentRef,
    valuation: patch.valuation ?? item.valuation,
    note: patch.note !== undefined ? patch.note : item.note,
  };
}

export const RELATION_LABELS: Readonly<Record<Relation, string>> = {
  SPOUSE: "Spouse", CHILD: "Child", PARENT: "Parent", SIBLING: "Sibling", GRANDPARENT: "Grandparent", GRANDCHILD: "Grandchild",
  PARENT_IN_LAW: "Parent-in-law", SIBLING_SPOUSE: "Sibling's spouse", OTHER_RELATIVE: "Other relative", NON_RELATIVE: "Not a relative",
};
export const KIND_LABELS: Readonly<Record<FamilyItemKind, string>> = {
  GOLD: "Gold", SILVER: "Silver", LAND: "Land", PROPERTY: "Property", VEHICLE: "Vehicle", EDUCATION: "Education",
  MEDICAL: "Medical", HOUSEHOLD: "Household", EVENT: "Event", LOAN_EMI: "Loan / EMI", OTHER: "Other",
};
export const RECORD_TYPE_LABELS: Readonly<Record<RecordType, string>> = { SPEND: "Spend", ASSET: "Asset held by family", LIABILITY: "Liability for family" };
