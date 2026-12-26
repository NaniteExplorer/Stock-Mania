/**
 * D-QA1 (AC10): in masked mode the Family detail page sends no amount or document
 * reference to the edit/repost client components — `editDefaults` returns null and
 * the page renders a "Show amounts to edit" link instead. Made-up figures.
 */
import { readFileSync } from "node:fs";
import type { FamilyHeldItem } from "@/domain/family-held";
import { editDefaults } from "../app/(root)/family/family-view";
import { check, checkTrue, done, section } from "./harness";

const item: FamilyHeldItem = {
  id: "i1", recordType: "ASSET", beneficiaryName: "Ma", relation: "PARENT", beneficiaryIsMinor: false, kind: "GOLD", description: "Chain",
  quantityMilli: 10_000n, unit: "GRAM", purityPermille: 916, purchaseDate: "2026-11-01", costMinor: 6_000_000n, chargesMinor: 50_000n,
  treatment: "GIFT", expenseAccountCode: "Expenses:Family", fundingTxnId: "t1", fundingSeq: 1, documentRef: "INV-778812",
  valuation: { mode: "MANUAL", valueMinor: 7_700_000n, valuedOn: "2026-12-01" }, note: null, updatedAt: 1, deleted: false,
};

section("masked: nothing to serialise");
check("editDefaults is null when masked", editDefaults(item, "acct", true), null);

section("unmasked: real values for the forms");
const d = editDefaults(item, "acct", false)!;
check("cost", d.cost, "60000.00");
check("charges", d.charges, "500.00");
check("manual value", d.manualValue, "77000.00");
check("document ref", d.documentRef, "INV-778812");

section("page wiring");
const page = readFileSync("app/(root)/family/[id]/page.tsx", "utf8");
checkTrue("page builds defaults through editDefaults with the mask flag", /editDefaults\(item, fundingAccountId, masked\)/.test(page));
checkTrue("forms render only when defaults exist", /!item\.deleted && d && <>/.test(page) && /Show amounts to edit/.test(page));
checkTrue("no amount helper feeds the forms directly", !/rupeesText\(/.test(page));
const list = readFileSync("app/(root)/family/page.tsx", "utf8");
checkTrue("clubbing tag carries visible not-tax-advice text (no title-only text)", /Clubbing may apply · general information, not tax advice/.test(list) && !/title="Clubbing/.test(list));
done();
