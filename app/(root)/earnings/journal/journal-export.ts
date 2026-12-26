/**
 * CSV export of the owner's live journal entries (P12-AC12). Pure, so the columns and
 * escaping are testable. Amounts are exact rupee text from bigint minor units — never a float.
 * Includes the for-whom fields. Removed (tombstoned) entries are not exported.
 */
import { CATEGORY_LABELS, effectiveNet, forWhomOf, type MoneyJournalEntry } from "@/domain/money-journal";

export const JOURNAL_EXPORT_HEADER = [
  "Date", "Direction", "Category", "Title", "Counterparty", "Gross (INR)", "TDS (INR)", "Other deductions (INR)", "In-hand stated (INR)",
  "In-hand effective (INR)", "for_whom", "beneficiary_name", "beneficiary_relation", "Tags", "Note",
] as const;

/** Spreadsheet-safe cell: quotes when needed and defuses a leading formula character. */
export const csvCell = (v: string) => (/[",\n\r]/.test(v) || /^[=+\-@\t\r]/.test(v) ? `"${v.replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""')}"` : v);

/** `12345678` minor → `123456.78`; exact, no float. */
export function rupeesText(minor: bigint): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  return `${negative ? "-" : ""}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

export function journalCsv(entries: readonly MoneyJournalEntry[]): string {
  const money = (m: { minor: bigint } | null) => (m === null ? "" : rupeesText(m.minor));
  const lines = entries.map((e) => {
    const f = forWhomOf(e);
    return [
      e.occurredOn.toISO(), e.direction, CATEGORY_LABELS[e.category], e.title, e.counterparty ?? "",
      money(e.gross), money(e.tds), money(e.otherDeductions), money(e.net), e.direction === "IN" ? money(effectiveNet(e)) : "",
      f.forWhom, f.beneficiaryName ?? "", f.beneficiaryRelation ?? "", e.tags.join(" "), e.note ?? "",
    ].map(csvCell).join(",");
  });
  return [JOURNAL_EXPORT_HEADER.join(","), ...lines].join("\r\n") + "\r\n";
}
