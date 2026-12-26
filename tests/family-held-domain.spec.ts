/** Family register — pure domain rules (validation, notices, estimate, totals). Made-up figures. */
import {
  clubbingNotice, divHalfEven, estimateValue, familyBreakdown, giftRelativeNotice, lifetimeGiven, lifetimeLent, validateDraft,
  type FamilyHeldDraft, type FamilyHeldItem,
} from "@/domain/family-held";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const TODAY = "2026-12-25";
const draft = (o: Partial<FamilyHeldDraft> = {}): FamilyHeldDraft => ({
  recordType: "ASSET", beneficiaryName: " Ma ", relation: "PARENT", beneficiaryIsMinor: false, kind: "GOLD", description: "Chain",
  quantityMilli: 10_000n, unit: "GRAM", purityPermille: 916, purchaseDate: "2026-11-01", costMinor: 6_000_000n, chargesMinor: 50_000n,
  treatment: "GIFT", fundingAccountId: "acct", valuation: { mode: "NONE" }, ...o,
});
const errs = (o: Partial<FamilyHeldDraft>) => { const v = validateDraft(draft(o), TODAY); return v.ok ? [] : v.errors; };

section("validation");
const ok = validateDraft(draft(), TODAY);
checkTrue("valid draft passes", ok.ok);
if (ok.ok) {
  check("name trimmed", ok.value.beneficiaryName, "Ma");
  check("D4: gift defaults to Expenses:Family", ok.value.expenseAccountCode, "Expenses:Family");
}
checkDeep("name required", errs({ beneficiaryName: "  " }), ["NAME_REQUIRED"]);
checkDeep("cost positive", errs({ costMinor: 0n }), ["COST_NOT_POSITIVE"]);
checkDeep("charges non-negative", errs({ chargesMinor: -1n }), ["CHARGES_NEGATIVE"]);
checkDeep("future date", errs({ purchaseDate: "2026-12-26" }), ["FUTURE_DATE"]);
checkDeep("bad date", errs({ purchaseDate: "2026-02-30" }), ["BAD_DATE"]);
checkDeep("unit without quantity", errs({ quantityMilli: null }), ["UNIT_WITHOUT_QUANTITY"]);
checkDeep("purity only on metal", errs({ kind: "LAND", unit: "SQFT" }), ["PURITY_NOT_METAL"]);
checkDeep("minor relation", errs({ beneficiaryIsMinor: true }), ["MINOR_INVALID_RELATION"]);
checkTrue("minor child ok", errs({ relation: "CHILD", beneficiaryIsMinor: true }).length === 0);
checkDeep("feed needs qty+purity", errs({ purityPermille: null, valuation: { mode: "METAL_FEED" } }), ["FEED_NEEDS_METAL_QTY_PURITY"]);
checkDeep("manual needs date", errs({ valuation: { mode: "MANUAL", valueMinor: 1n, valuedOn: "x" } }), ["MANUAL_VALUE_MISSING"]);
checkDeep("item fields only on assets", errs({ recordType: "SPEND", kind: "MEDICAL", purityPermille: null }), ["ITEM_FIELDS_ASSET_ONLY"]);
checkDeep("spend cannot carry an estimate", errs({ recordType: "SPEND", kind: "MEDICAL", quantityMilli: null, unit: null, purityPermille: null, valuation: { mode: "MANUAL", valueMinor: 1n, valuedOn: TODAY } }), ["VALUATION_ASSET_ONLY"]);
checkDeep("liability is never a loan", errs({ recordType: "LIABILITY", kind: "LOAN_EMI", quantityMilli: null, unit: null, purityPermille: null, treatment: "LOAN" }), ["LOAN_NOT_FOR_LIABILITY"]);
const loan = validateDraft(draft({ treatment: "LOAN", expenseAccountCode: "Expenses:Gifts" }), TODAY);
check("loan has no expense account", loan.ok ? loan.value.expenseAccountCode : "x", null);

section("notices");
check("spouse clubbing", clubbingNotice("SPOUSE", false), "SPOUSE");
check("minor child clubbing", clubbingNotice("CHILD", true), "MINOR_CHILD");
check("adult child none", clubbingNotice("CHILD", false), null);
check("parent none", clubbingNotice("PARENT", false), null);
check("non-relative", giftRelativeNotice("NON_RELATIVE"), "NOT_RELATIVE");
check("other relative check", giftRelativeNotice("OTHER_RELATIVE"), "CHECK");
check("sibling relative", giftRelativeNotice("SIBLING"), "RELATIVE");

section("estimate");
check("half-even down", divHalfEven(5n, 2n), 2n);
check("half-even up", divHalfEven(7n, 2n), 4n);
check("half-even above", divHalfEven(11n, 4n), 3n);
const item = (o: Partial<FamilyHeldItem> = {}): FamilyHeldItem => ({
  id: "i", recordType: "ASSET", beneficiaryName: "Ma", relation: "PARENT", beneficiaryIsMinor: false, kind: "GOLD", description: "Chain",
  quantityMilli: 10_000n, unit: "GRAM", purityPermille: 999, purchaseDate: "2026-11-01", costMinor: 6_000_000n, chargesMinor: 50_000n,
  treatment: "GIFT", expenseAccountCode: "Expenses:Family", fundingTxnId: "t", fundingSeq: 1, documentRef: null, valuation: { mode: "METAL_FEED" },
  note: null, updatedAt: 0, deleted: false, ...o,
});
// ₹7,500.00/g fine, 10 g, 999 → ₹75,000.00
check("feed 999", estimateValue(item(), { priceScaled: 750_000_000_000n, asOf: TODAY })?.minor, 7_500_000n);
// 916: 75,000 × 916/999 = 68,768.768… → 6,876,877 paise
check("feed 916 half-even to paisa", estimateValue(item({ purityPermille: 916 }), { priceScaled: 750_000_000_000n, asOf: TODAY })?.minor, 6_876_877n);
check("missing quote → null, never 0", estimateValue(item(), null), null);
check("manual", estimateValue(item({ valuation: { mode: "MANUAL", valueMinor: 123n, valuedOn: TODAY } }))?.minor, 123n);
check("none → null", estimateValue(item({ valuation: { mode: "NONE" } })), null);
check("spend never estimates", estimateValue(item({ recordType: "SPEND", valuation: { mode: "MANUAL", valueMinor: 1n, valuedOn: TODAY } })), null);
checkTrue("estimate is bigint", typeof estimateValue(item(), { priceScaled: 1n, asOf: TODAY })!.minor === "bigint");

section("totals");
const rows = [item(), item({ id: "l", treatment: "LOAN", expenseAccountCode: null }), item({ id: "d", deleted: true }), item({ id: "s", recordType: "SPEND", kind: "MEDICAL", relation: "SPOUSE", purchaseDate: "2026-10-03", costMinor: 100n, chargesMinor: 0n })];
check("given: live GIFT cost+charges only", lifetimeGiven(rows), 6_050_000n + 100n);
check("lent: live LOAN only", lifetimeLent(rows), 6_050_000n);
const b = familyBreakdown(rows);
checkDeep("by relation", b.byRelation.map((r) => [r.key, r.minor]), [["PARENT", 6_050_000n], ["SPOUSE", 100n]]);
checkDeep("by month, newest first", b.byMonth.map((r) => r.key), ["2026-11", "2026-10"]);
checkDeep("by type", b.byType.map((r) => r.key), ["ASSET", "SPEND"]);
done();
