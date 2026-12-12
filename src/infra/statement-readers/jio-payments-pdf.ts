/**
 * Jio Payments Bank account PDF (2022–26 layout).
 *
 * Rows: Transaction Date (DD-Mon-YYYY) | Value Date | Narration | Withdrawals |
 * Deposits | Balance, Indian grouping, "0.00" printed in the unused column. The
 * period is "from <Month DD, YYYY> to <Month DD, YYYY>"; one summary line holds
 * opening, total withdrawals, total deposits, both counts and closing. No page
 * headers repeat; a legend/footer follows the last row. The extractor often glues narration to the
 * amount ("…Fee Mar-2026 to May202629.50"); the shared engine resolves the
 * amount from the running balance.
 */
import { CalendarDate } from "@/core/time";
import { BankPdfReader, findMatch, parseDayFirst, parseMoneyToken, type BankPdfLayout, type PrintedSummary } from "./bank-pdf-table";

const MONEY = "(-?(?:\\d{1,3}(?:,\\d{2,3})+|\\d*)\\.\\d{2})";
const DATE = /^\d{2}-[A-Za-z]{3}-\d{4}$/;

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** `July 06, 2022` */
function parseLongDate(text: string): CalendarDate {
  const m = /^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(text.trim());
  const month = m ? MONTH_NAMES.indexOf(m[1]!.toLowerCase()) + 1 : 0;
  if (!m || month === 0) throw new RangeError(`Not a date: ${text}`);
  return CalendarDate.of(+m[3]!, month, +m[2]!);
}

function summary(lines: readonly string[]): PrintedSummary {
  const out: PrintedSummary = {};
  const period = findMatch(lines, /from ([A-Za-z]+ \d{1,2}, \d{4}) to ([A-Za-z]+ \d{1,2}, \d{4})/i);
  if (period) { out.periodStart = parseLongDate(period[1]!); out.periodEnd = parseLongDate(period[2]!); }
  // Under the OPENING / TOTAL / TOTAL / NO. OF / NO. OF labels, one line:
  // opening, total withdrawals, total deposits, withdrawal count, deposit count, closing.
  const figures = findMatch(lines, new RegExp(`^${MONEY} ${MONEY} ${MONEY} (\\d+) (\\d+) ${MONEY}$`));
  if (figures) {
    const where = "Jio summary";
    out.opening = parseMoneyToken(figures[1]!, where);
    out.debitTotal = parseMoneyToken(figures[2]!, where);
    out.creditTotal = parseMoneyToken(figures[3]!, where);
    out.debitCount = Number(figures[4]);
    out.creditCount = Number(figures[5]);
    out.closing = parseMoneyToken(figures[6]!, where);
  }
  return out;
}

export const JIO_PAYMENTS_PDF_LAYOUT: BankPdfLayout = {
  id: "jio-payments-pdf@2026",
  detect: [/Jio Payments Bank/i, /^Account Statement$/i, /^NO\. OF$/i],
  rowStart: /^(\d{2}-[A-Za-z]{3}-\d{4})(?=\s|$)/,
  parseDate: parseDayFirst,
  columnHeader: /^Transaction Date\b.*Narration/i,
  furniture: [/^Page \d+/i, /computer generated/i, /Jio Payments Bank Limited/i],
  tableEnd: /^Account opening date|^Legend for transactions/i,
  fields(tokens) {
    const rest = [...tokens];
    const valueDate = rest.length > 0 && DATE.test(rest[0]!) ? parseDayFirst(rest.shift()!) : null;
    return { valueDate, reference: null, narration: rest };
  },
  required: ["periodStart", "periodEnd", "opening", "debitCount", "creditCount", "debitTotal", "creditTotal", "closing"],
  summary,
};

export const jioPaymentsPdfReader = new BankPdfReader(JIO_PAYMENTS_PDF_LAYOUT);
