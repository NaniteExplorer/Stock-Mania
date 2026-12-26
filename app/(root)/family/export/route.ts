import { connection } from "next/server";
import { currentUserId, services } from "@/infra/container";
import { KIND_LABELS, RECORD_TYPE_LABELS, RELATION_LABELS } from "@/domain/family-held";
import { maskIdentifier } from "@/core/mask";
import { rupeesText } from "../family-view";

/**
 * CSV export of the owner's family records (AC11: no general exporter exists, so the
 * register ships its own). Document references are exported masked unless `?unmask=1`.
 * Amounts are exact rupee text from minor units. Estimates are not exported (never data).
 */
const cell = (v: string) => (/[",\n\r]/.test(v) || /^[=+\-@\t\r]/.test(v) ? `"${v.replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""')}"` : v);

export async function GET(request: Request): Promise<Response> {
  await connection();
  const unmask = new URL(request.url).searchParams.get("unmask") === "1";
  const userId = await currentUserId();
  const view = await services().familyHeld.list(userId);
  const header = ["Date", "Type", "For", "Relation", "Minor", "Category", "Description", "Amount (INR)", "Charges (INR)", "Given or lent", "Paid from", "Document ref", "Note"];
  const lines = view.rows.map(({ item, paidFrom }) => [
    item.purchaseDate, RECORD_TYPE_LABELS[item.recordType], item.beneficiaryName, RELATION_LABELS[item.relation], item.beneficiaryIsMinor ? "yes" : "no",
    KIND_LABELS[item.kind], item.description, rupeesText(item.costMinor), rupeesText(item.chargesMinor), item.treatment === "LOAN" ? "Lent" : "Given",
    paidFrom ?? "", item.documentRef ? (unmask ? item.documentRef : maskIdentifier(item.documentRef)) : "", item.note ?? "",
  ].map(cell).join(","));
  return new Response([header.join(","), ...lines].join("\r\n") + "\r\n", {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="family-records.csv"', "cache-control": "no-store" },
  });
}
