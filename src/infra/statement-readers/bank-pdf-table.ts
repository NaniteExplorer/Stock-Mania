/**
 * The shared engine behind every bank PDF reader.
 *
 * A bank PDF is a table of rows `date … amount balance`, interrupted by repeated
 * page headers and footers, closed by a printed summary. Everything that is the
 * same across banks lives here:
 *
 *   - skipping page furniture (a header/footer block runs until the column header
 *     repeats or the next dated row starts), so a narration wrapped across a page
 *     break still joins its own row;
 *   - joining wrapped narration lines onto the row they belong to;
 *   - exact amount parsing, Indian (2,50,881.17) or Western (250,881.17) grouping,
 *     ".00" style bare fractions;
 *   - deciding debit vs credit, and which trailing digits are the amount when the
 *     extractor glued narration to it ("…Gupchup40.00"), from the running
 *     balance: previous ± amount must equal the printed balance;
 *   - the self-check against the printed summary (counts, totals, closing).
 *
 * Any row that does not add up refuses the whole statement, naming the row. A
 * statement is never imported partially.
 *
 * A bank is a `BankPdfLayout` value (see `hdfc-pdf.ts`) — nothing else.
 */
import { rupee } from "@/core/format";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Ratio } from "@/core/units";
import {
  StatementReadError,
  type ReadRow,
  type ReadStatement,
  type StatementReader,
  type StatementSource,
} from "./types";

/** The figures a bank prints about the whole statement. Any it does not print stay undefined. */
export interface PrintedSummary {
  periodStart?: CalendarDate;
  periodEnd?: CalendarDate;
  opening?: Money;
  closing?: Money;
  debitCount?: number;
  creditCount?: number;
  debitTotal?: Money;
  creditTotal?: Money;
}

/** What a layout makes of the tokens between the row date and the amount. */
export interface RowFields {
  readonly valueDate: CalendarDate | null;
  readonly reference: string | null;
  readonly narration: readonly string[];
}

export interface BankPdfLayout {
  /** Reader id with layout era, e.g. `hdfc-pdf@2026`. */
  readonly id: string;
  /** Every pattern must match some line for the reader to claim the file. */
  readonly detect: readonly RegExp[];
  /** A line that starts a row. Group 1 is the row date. */
  readonly rowStart: RegExp;
  readonly parseDate: (text: string) => CalendarDate;
  /** The repeated column-header line; ends a furniture block. */
  readonly columnHeader: RegExp;
  /** Lines that open a page header/footer block, skipped until the column header or the next row. */
  readonly furniture: readonly RegExp[];
  /** Lines that are printed figures, not rows (OPENING BALANCE, totals). They end the current row. */
  readonly summaryLine?: RegExp;
  /** A line after which the table is over (e.g. the statement summary). */
  readonly tableEnd?: RegExp;
  /** A trailing token printed after the balance that is not money (e.g. a branch code). */
  readonly trailingNonAmount?: RegExp;
  /** Splits the tokens between the date and the amount into value date, reference and narration. */
  readonly fields: (tokens: string[]) => RowFields;
  /**
   * Summary figures this bank always prints. A missing one refuses the file:
   * a statement cut short must not slip through unchecked.
   */
  readonly required: readonly (keyof PrintedSummary)[];
  /** Reads the printed summary from all lines of the file. */
  readonly summary: (lines: readonly string[]) => PrintedSummary;
}

/* ═══ Amounts ═══════════════════════════════════════════════════════════ */

/** One exact amount: Indian or Western grouping, optional sign, bare ".00" allowed. */
export const AMOUNT_TOKEN = /^-?(?:\d{1,3}(?:,\d{2,3})+|\d*)\.\d{2}$/;
/** A token that ends in something money-shaped (possibly glued to narration). */
const ENDS_IN_AMOUNT = /\d?\.\d{2}$/;
/** The zero a bank prints in the unused debit/credit column. */
const ZERO_PLACEHOLDER = /^0?\.00$/;

export function parseMoneyToken(token: string, where: string): Money {
  const t = token.trim();
  if (!AMOUNT_TOKEN.test(t)) throw new StatementReadError(`${where}: "${t}" is not an exact amount.`);
  let clean = t.replace(/,/g, "");
  if (clean.startsWith(".")) clean = `0${clean}`;
  if (clean.startsWith("-.")) clean = `-0${clean.slice(1)}`;
  return Money.fromRupees(clean);
}

/** Every reading of `token`'s tail as an amount, longest first, with the narration left before it. */
export function amountCandidates(token: string): { amount: Money; rest: string }[] {
  const out: { amount: Money; rest: string }[] = [];
  for (let i = 0; i < token.length; i++) {
    const tail = token.slice(i);
    if (tail.startsWith(",") || tail.startsWith("-") || /^0\d/.test(tail)) continue;
    if (!AMOUNT_TOKEN.test(tail)) continue;
    out.push({ amount: parseMoneyToken(tail, "amount"), rest: token.slice(0, i) });
  }
  return out;
}

/** Signed amount that takes `previous` to `balance` from one of the candidates, or null. */
export function resolveAmount(
  previous: Money,
  balance: Money,
  token: string,
): { signed: Money; rest: string } | null {
  for (const candidate of amountCandidates(token)) {
    if (candidate.amount.minor === 0n) continue;
    if (previous.plus(candidate.amount).minor === balance.minor) return { signed: candidate.amount, rest: candidate.rest };
    if (previous.minus(candidate.amount).minor === balance.minor) {
      return { signed: candidate.amount.negated(), rest: candidate.rest };
    }
  }
  return null;
}

/* ═══ Rows ═══════════════════════════════════════════════════════════════ */

interface RawRecord {
  readonly date: CalendarDate;
  readonly dateText: string;
  readonly lines: string[];
}

function matchesAny(line: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((p) => p.test(line));
}

/** Groups the table lines into rows, skipping page furniture and summary lines. */
export function collectRecords(layout: BankPdfLayout, lines: readonly string[], fileName: string): RawRecord[] {
  const records: RawRecord[] = [];
  let current: RawRecord | null = null;
  let inFurniture = true; // everything before the first column header or row is the page header
  for (const [index, line] of lines.entries()) {
    if (layout.tableEnd?.test(line)) break;
    if (layout.columnHeader.test(line)) { inFurniture = false; continue; }
    if (layout.summaryLine?.test(line)) { current = null; continue; }
    const start = layout.rowStart.exec(line);
    if (start) {
      inFurniture = false;
      let date: CalendarDate;
      try {
        date = layout.parseDate(start[1]!);
      } catch {
        throw new StatementReadError(`${fileName} line ${index + 1}: "${start[1]}" is not a valid date.`);
      }
      current = { date, dateText: start[1]!, lines: [line.slice(start[0].length).trim()] };
      records.push(current);
      continue;
    }
    if (matchesAny(line, layout.furniture)) { inFurniture = true; continue; }
    if (inFurniture || !current) continue;
    current.lines.push(line);
  }
  return records;
}

function isAmountLine(tokens: readonly string[]): boolean {
  const n = tokens.length;
  return n >= 2 && AMOUNT_TOKEN.test(tokens[n - 1]!) && ENDS_IN_AMOUNT.test(tokens[n - 2]!);
}

/** Turns grouped records into exact rows, proving every printed balance on the way. */
export function resolveRows(
  layout: BankPdfLayout,
  records: readonly RawRecord[],
  opening: Money,
  fileName: string,
): ReadRow[] {
  const rows: ReadRow[] = [];
  let previous = opening;
  records.forEach((record, index) => {
    const where = `${fileName}: row ${index + 1} (${record.dateText})`;
    const tokenLines = record.lines.map((l) => l.split(" ").filter(Boolean));
    for (const tokens of tokenLines) {
      if (layout.trailingNonAmount && tokens.length > 2 && layout.trailingNonAmount.test(tokens[tokens.length - 1]!)
        && AMOUNT_TOKEN.test(tokens[tokens.length - 2]!)) tokens.pop();
    }
    const at = tokenLines.findIndex(isAmountLine);
    if (at < 0) throw new StatementReadError(`${where}: no amount and balance found on this row.`);
    const tokens = tokenLines[at]!;
    // Banks that print "0.00" in the unused debit/credit column: drop it so the
    // real amount sits next to the balance.
    while (tokens.length >= 3 && ZERO_PLACEHOLDER.test(tokens[tokens.length - 2]!)
      && ENDS_IN_AMOUNT.test(tokens[tokens.length - 3]!)) tokens.splice(tokens.length - 2, 1);
    const balance = parseMoneyToken(tokens[tokens.length - 1]!, where);
    const resolved = resolveAmount(previous, balance, tokens[tokens.length - 2]!);
    if (!resolved) {
      throw new StatementReadError(
        `${where}: printed balance ${rupee(balance)} does not follow from the previous balance ${rupee(previous)} and this row's amount.`,
      );
    }
    const before = tokens.slice(0, -2);
    // A credit printed as "0.00 <amount> <balance>": the zero is the empty debit column, not narration.
    if (!resolved.rest && before.length > 0 && ZERO_PLACEHOLDER.test(before[before.length - 1]!)) before.pop();
    if (resolved.rest) before.push(resolved.rest);
    const fields = layout.fields(at === 0 ? before : [...tokenLines[0]!]);
    const continuation = tokenLines.slice(1).map((t, i) => (i + 1 === at ? before : t).join(" "));
    const narration = [fields.narration.join(" "), ...continuation].filter(Boolean).join(" ");
    rows.push({
      date: record.date,
      valueDate: fields.valueDate,
      signedAmount: resolved.signed,
      balanceAfter: balance,
      bankReference: fields.reference,
      narration,
    });
    previous = balance;
  });
  return rows;
}

/* ═══ Self-check ═════════════════════════════════════════════════════════ */

/** Counts, totals and closing against what the bank printed. Throws on the first disagreement. */
export function checkAgainstSummary(rows: readonly ReadRow[], summary: PrintedSummary, closing: Money, fileName: string): void {
  const debits = rows.filter((r) => r.signedAmount.isNegative);
  const credits = rows.filter((r) => r.signedAmount.isPositive);
  const debitTotal = Money.total(debits.map((r) => r.signedAmount.negated()), closing.currency);
  const creditTotal = Money.total(credits.map((r) => r.signedAmount), closing.currency);
  const fail = (what: string, read: string, printed: string) =>
    new StatementReadError(`${fileName}: ${what} read as ${read} but the statement prints ${printed}; not imported.`);
  if (summary.debitCount !== undefined && summary.debitCount !== debits.length) {
    throw fail("debit count", String(debits.length), String(summary.debitCount));
  }
  if (summary.creditCount !== undefined && summary.creditCount !== credits.length) {
    throw fail("credit count", String(credits.length), String(summary.creditCount));
  }
  if (summary.debitTotal && summary.debitTotal.minor !== debitTotal.minor) {
    throw fail("total debits", debitTotal.toDecimalString(), summary.debitTotal.toDecimalString());
  }
  if (summary.creditTotal && summary.creditTotal.minor !== creditTotal.minor) {
    throw fail("total credits", creditTotal.toDecimalString(), summary.creditTotal.toDecimalString());
  }
  if (summary.closing && summary.closing.minor !== closing.minor) {
    throw fail("closing balance", closing.toDecimalString(), summary.closing.toDecimalString());
  }
}

/* ═══ The reader ═════════════════════════════════════════════════════════ */

export class BankPdfReader implements StatementReader {
  readonly formats = ["pdf"] as const;
  readonly id: string;
  constructor(private readonly layout: BankPdfLayout) {
    this.id = layout.id;
  }

  detect(source: StatementSource): Ratio {
    const hits = this.layout.detect.filter((p) => source.lines.some((l) => p.test(l))).length;
    return Ratio(hits === this.layout.detect.length ? 0.9 : 0);
  }

  read(source: StatementSource): ReadStatement {
    const name = source.fileName;
    const summary = this.layout.summary(source.lines);
    const missing = this.layout.required.filter((figure) => summary[figure] === undefined);
    if (missing.length > 0) {
      throw new StatementReadError(
        `${name}: summary not found (${missing.join(", ")}) — the file may be cut short or the layout changed; not imported.`,
      );
    }
    if (!summary.opening) throw new StatementReadError(`${name}: the opening balance is not printed where expected.`);
    const records = collectRecords(this.layout, source.lines, name);
    if (records.length === 0) throw new StatementReadError(`${name}: no transactions found.`);
    if (records[0]!.date.isAfter(records[records.length - 1]!.date)) records.reverse();
    const rows = resolveRows(this.layout, records, summary.opening, name);
    const closing = rows[rows.length - 1]!.balanceAfter!;
    checkAgainstSummary(rows, summary, closing, name);
    return {
      readerId: this.id,
      accountHint: null,
      periodStart: summary.periodStart ?? rows[0]!.date,
      periodEnd: summary.periodEnd ?? rows[rows.length - 1]!.date,
      openingPrinted: summary.opening,
      closingPrinted: summary.closing ?? closing,
      rows,
    };
  }
}

/* ═══ Helpers for layouts ════════════════════════════════════════════════ */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** `DD/MM/YY`, `DD-MM-YYYY`, `DD-Mon-YYYY` and friends. Two-digit years are 20xx. */
export function parseDayFirst(text: string): CalendarDate {
  const m = /^(\d{1,2})[-/ ]([A-Za-z]{3}|\d{1,2})[-/ ](\d{2}|\d{4})$/.exec(text.trim());
  if (!m) throw new RangeError(`Not a date: ${text}`);
  const month = /\d/.test(m[2]!) ? +m[2]! : MONTHS.indexOf(m[2]!.toLowerCase()) + 1;
  const year = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
  return CalendarDate.of(year, month, +m[1]!);
}

/** First capture of `pattern` across all lines, parsed as money. */
export function findMoney(lines: readonly string[], pattern: RegExp): Money | undefined {
  for (const line of lines) {
    const m = pattern.exec(line);
    if (m) return parseMoneyToken(m[1]!, "summary");
  }
  return undefined;
}

/** First line matching `pattern`, its captures. */
export function findMatch(lines: readonly string[], pattern: RegExp): RegExpExecArray | undefined {
  for (const line of lines) {
    const m = pattern.exec(line);
    if (m) return m;
  }
  return undefined;
}
