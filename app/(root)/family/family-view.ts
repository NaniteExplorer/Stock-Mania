/** Display helpers for the Family screens (masked mode, quantities, notices). No tax section numbers (2025 Act renumbering). */
import { Currency, Money } from "@/core/money";
import { rupee } from "@/core/format";
import { maskIdentifier } from "@/core/mask";
import { clubbingNotice, giftRelativeNotice, type FamilyHeldItem } from "@/domain/family-held";

export type EditDefaults = {
  id: string; updatedAt: number; recordType: "SPEND" | "ASSET" | "LIABILITY"; beneficiaryName: string; relation: string; minor: boolean; kind: string;
  description: string; quantity: string; unit: string; purity: string; documentRef: string; valuationMode: string; manualValue: string; manualValuedOn: string; note: string;
  cost: string; charges: string; purchaseDate: string; treatment: "GIFT" | "LOAN"; expenseAccount: string; fundingAccountId: string;
};

export const MASK = "₹ ••••";
export const NOT_ADVICE = "General information, not tax advice.";
export const amount = (minor: bigint, masked: boolean): string => (masked ? MASK : rupee(Money.fromMinor(minor, Currency.of("INR"))));
export const docRef = (ref: string | null, masked: boolean): string => (ref === null ? "—" : masked ? maskIdentifier(ref) : ref);
export const rupeesText = (minor: bigint): string => Money.fromMinor(minor, Currency.of("INR")).toDecimalString();

const UNIT_LABEL = { GRAM: "g", SQFT: "sq ft", SQM: "sq m", ACRE: "acre", UNIT: "unit" } as const;
export function quantityText(i: Pick<FamilyHeldItem, "quantityMilli" | "unit" | "purityPermille">): string | null {
  if (i.quantityMilli === null || i.unit === null) return null;
  const whole = i.quantityMilli / 1000n, frac = (i.quantityMilli % 1000n).toString().padStart(3, "0").replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""} ${UNIT_LABEL[i.unit]}${i.purityPermille !== null ? ` · ${i.purityPermille}` : ""}`;
}
export const quantityInput = (q: bigint | null): string => (q === null ? "" : `${q / 1000n}${q % 1000n ? `.${(q % 1000n).toString().padStart(3, "0").replace(/0+$/, "")}` : ""}`);

/** Tax notices (AC9): concepts only, every one marked as general information. */
export function notices(i: Pick<FamilyHeldItem, "relation" | "beneficiaryIsMinor">): string[] {
  const out: string[] = [];
  const club = clubbingNotice(i.relation, i.beneficiaryIsMinor);
  if (club) out.push(`Income or gains from an asset you give your ${club === "SPOUSE" ? "spouse" : "minor child"} may still be added to your own income for tax. ${NOT_ADVICE}`);
  const rel = giftRelativeNotice(i.relation);
  if (rel === "NOT_RELATIVE") out.push(`Gifts above ₹50,000 a year to a non-relative may be taxable to them. ${NOT_ADVICE}`);
  if (rel === "CHECK") out.push(`Whether a gift is tax-free for the recipient depends on the exact relationship; cousins, for example, do not count as relatives. ${NOT_ADVICE}`);
  return out;
}

/**
 * Form defaults for the edit/repost forms. `null` in masked mode (D-QA1): the page
 * then renders a "Show amounts to edit" link and no amount or document reference
 * is serialised to the client.
 */
export function editDefaults(item: FamilyHeldItem, fundingAccountId: string | null, masked: boolean): EditDefaults | null {
  if (masked) return null;
  return {
    id: item.id, updatedAt: item.updatedAt, recordType: item.recordType, beneficiaryName: item.beneficiaryName, relation: item.relation, minor: item.beneficiaryIsMinor,
    kind: item.kind, description: item.description, quantity: quantityInput(item.quantityMilli), unit: item.unit ?? "", purity: item.purityPermille?.toString() ?? "",
    documentRef: item.documentRef ?? "", valuationMode: item.valuation.mode, manualValue: item.valuation.mode === "MANUAL" ? rupeesText(item.valuation.valueMinor) : "",
    manualValuedOn: item.valuation.mode === "MANUAL" ? item.valuation.valuedOn : "", note: item.note ?? "", cost: rupeesText(item.costMinor), charges: rupeesText(item.chargesMinor),
    purchaseDate: item.purchaseDate, treatment: item.treatment, expenseAccount: item.expenseAccountCode ?? "Expenses:Family", fundingAccountId: fundingAccountId ?? "",
  };
}
