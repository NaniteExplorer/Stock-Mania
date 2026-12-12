/**
 * HDFC Bank savings/current account PDF (2026 layout).
 *
 * Columns: Date (DD/MM/YY) | Narration | Chq./Ref.No. | Value Dt | Withdrawal Amt. |
 * Deposit Amt. | Closing Balance. Each page repeats the customer/account header
 * and the bank's legal footer. The period comes from "Statement From : … To : …";
 * the opening balance, counts and totals from "STATEMENT SUMMARY :-".
 */
import { AMOUNT_TOKEN, BankPdfReader, findMatch, parseDayFirst, parseMoneyToken, type BankPdfLayout, type PrintedSummary } from "./bank-pdf-table";

const DATE = /^\d{2}\/\d{2}\/\d{2,4}$/;
const REFERENCE = /^(?=.*\d)[0-9A-Z]{6,}$/;

function summary(lines: readonly string[]): PrintedSummary {
  const out: PrintedSummary = {};
  const period = findMatch(lines, /From\s*:\s*(\d{2}\/\d{2}\/\d{2,4})\s*To\s*:\s*(\d{2}\/\d{2}\/\d{2,4})/i);
  if (period) { out.periodStart = parseDayFirst(period[1]!); out.periodEnd = parseDayFirst(period[2]!); }
  const at = lines.findIndex((l) => /STATEMENT SUMMARY/i.test(l));
  if (at < 0) return out;
  // Opening Balance | Dr Count | Cr Count | Debits | Credits | Closing Bal — the first six figures after the marker.
  const figures: string[] = [];
  for (const line of lines.slice(at)) {
    for (const token of line.split(" ")) {
      if (AMOUNT_TOKEN.test(token) || /^\d+$/.test(token)) figures.push(token);
    }
    if (figures.length >= 6) break;
  }
  if (figures.length < 6) return out;
  const [opening, dr, cr, debits, credits, closing] = figures;
  const where = "HDFC statement summary";
  out.opening = parseMoneyToken(opening!, where);
  out.debitCount = Number(dr);
  out.creditCount = Number(cr);
  out.debitTotal = parseMoneyToken(debits!, where);
  out.creditTotal = parseMoneyToken(credits!, where);
  out.closing = parseMoneyToken(closing!, where);
  return out;
}

export const HDFC_PDF_LAYOUT: BankPdfLayout = {
  id: "hdfc-pdf@2026",
  detect: [/HDFC BANK/i, /Withdrawal Amt/i, /Chq\.?\s*\/\s*Ref\.?\s*No/i],
  rowStart: /^(\d{2}\/\d{2}\/\d{2})(?=\s|$)/,
  parseDate: parseDayFirst,
  columnHeader: /^Date\s+Narration\b.*Chq/i,
  furniture: [/HDFC BANK LIMITED/i, /^Page No/i, /Statement From\s*:/i, /Contents of this statement/i, /^\*?Closing balance includes/i],
  tableEnd: /STATEMENT SUMMARY/i,
  fields(tokens) {
    const rest = [...tokens];
    const valueDate = rest.length > 0 && DATE.test(rest[rest.length - 1]!) ? parseDayFirst(rest.pop()!) : null;
    const reference = rest.length > 1 && REFERENCE.test(rest[rest.length - 1]!) ? rest.pop()! : null;
    return { valueDate, reference, narration: rest };
  },
  required: ["periodStart", "periodEnd", "opening", "debitCount", "creditCount", "debitTotal", "creditTotal", "closing"],
  summary,
};

export const hdfcPdfReader = new BankPdfReader(HDFC_PDF_LAYOUT);
