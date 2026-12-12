/**
 * Axis Bank account PDF (2025–26 layout).
 *
 * Columns: Tran Date (DD-MM-YYYY) | Chq No | Particulars | Debit | Credit | Balance |
 * Init.Br. The opening is printed as an "OPENING BALANCE" line (often ".00"); the
 * table closes with "TRANSACTION TOTAL <debits> <credits>" and "CLOSING BALANCE".
 * Axis prints no counts, so totals and closing are what the self-check compares.
 */
import { BankPdfReader, findMatch, findMoney, parseDayFirst, parseMoneyToken, type BankPdfLayout, type PrintedSummary } from "./bank-pdf-table";

const MONEY = "(-?(?:\\d{1,3}(?:,\\d{2,3})+|\\d*)\\.\\d{2})";

function summary(lines: readonly string[]): PrintedSummary {
  const out: PrintedSummary = {};
  const period = findMatch(lines, /From\s*:?\s*(\d{2}-\d{2}-\d{4})\s*To\s*:?\s*(\d{2}-\d{2}-\d{4})/i);
  if (period) { out.periodStart = parseDayFirst(period[1]!); out.periodEnd = parseDayFirst(period[2]!); }
  out.opening = findMoney(lines, new RegExp(`OPENING BALANCE\\s+${MONEY}`, "i"));
  out.closing = findMoney(lines, new RegExp(`CLOSING BALANCE\\s+${MONEY}`, "i"));
  const totals = findMatch(lines, new RegExp(`TRANSACTION TOTAL\\s+${MONEY}\\s+${MONEY}`, "i"));
  if (totals) {
    out.debitTotal = parseMoneyToken(totals[1]!, "Axis transaction total");
    out.creditTotal = parseMoneyToken(totals[2]!, "Axis transaction total");
  }
  return out;
}

export const AXIS_PDF_LAYOUT: BankPdfLayout = {
  id: "axis-pdf@2025",
  detect: [/AXIS BANK/i, /Tran Date/i, /Particulars/i],
  rowStart: /^(\d{2}-\d{2}-\d{4})(?=\s|$)(?!.*OPENING BALANCE)/,
  parseDate: parseDayFirst,
  columnHeader: /^Tran Date\b.*Particulars/i,
  furniture: [/^Page \d+/i, /system generated/i, /Unless the constituent/i, /Registered Office/i, /^Legends?\b/i],
  summaryLine: /OPENING BALANCE|TRANSACTION TOTAL|CLOSING BALANCE/i,
  tableEnd: /CLOSING BALANCE/i,
  trailingNonAmount: /^\d{1,6}$/,
  fields(tokens) {
    const rest = [...tokens];
    const reference = rest.length > 1 && /^\d{4,}$/.test(rest[0]!) ? rest.shift()! : null;
    return { valueDate: null, reference, narration: rest };
  },
  required: ["opening", "debitTotal", "creditTotal", "closing"],
  summary,
};

export const axisPdfReader = new BankPdfReader(AXIS_PDF_LAYOUT);
