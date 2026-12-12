/**
 * A CSV reader driven by a column mapping, for banks without a dedicated reader
 * yet. Amounts must have at most two decimals: a value the bank never printed is
 * refused, never rounded into existence.
 */
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Ratio } from "@/core/units";
import type { StatementRow } from "@/domain/statement-chain";
import { StatementReadError, type ReadStatement, type StatementReader, type StatementSource } from "./types";

export interface CsvMapping {
  readonly id: string;
  /** Header cells that must all be present (case-insensitive) for detect() to claim the file. */
  readonly date: string;
  readonly dateFormat: "DD/MM/YYYY" | "DD-MM-YYYY" | "YYYY-MM-DD" | "DD MMM YYYY";
  readonly debit?: string;
  readonly credit?: string;
  /** A single signed amount column, used when there is no debit/credit pair. */
  readonly amount?: string;
  readonly balance: string;
  readonly reference?: string;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const AMOUNT = /^-?\d+(\.\d{1,2})?$/;

export function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted && ch === '"' && line[i + 1] === '"') { cell += '"'; i++; }
    else if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) { cells.push(cell.trim()); cell = ""; }
    else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

export function parseAmount(text: string, where: string): Money | null {
  let clean = text.replace(/[₹,\s]/g, "").trim();
  if (clean === "" || clean === "-") return null;
  const suffix = /(dr|cr)$/i.exec(clean)?.[1]?.toLowerCase() ?? null;
  if (suffix) clean = clean.slice(0, -2);
  const bracketed = /^\((.*)\)$/.exec(clean);
  if (bracketed) clean = `-${bracketed[1]}`;
  if (suffix && clean.startsWith("-")) {
    throw new StatementReadError(`${where}: "${text}" carries two signs.`);
  }
  if (!AMOUNT.test(clean)) throw new StatementReadError(`${where}: "${text}" is not an exact amount.`);
  const money = Money.fromRupees(clean, Money.zero().currency);
  return suffix === "dr" ? Money.zero(money.currency).minus(money) : money;
}

export function parseDate(text: string, format: CsvMapping["dateFormat"], where: string): CalendarDate {
  const t = text.trim();
  const fail = () => new StatementReadError(`${where}: "${text}" is not a ${format} date.`);
  let parts: RegExpExecArray | null;
  if (format === "YYYY-MM-DD") {
    parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
    if (!parts) throw fail();
    return CalendarDate.of(+parts[1]!, +parts[2]!, +parts[3]!);
  }
  if (format === "DD MMM YYYY") {
    parts = /^(\d{1,2})[ -]([A-Za-z]{3})[ -](\d{4})$/.exec(t);
    const month = parts ? MONTHS.indexOf(parts[2]!.toLowerCase()) + 1 : 0;
    if (!parts || month === 0) throw fail();
    return CalendarDate.of(+parts[3]!, month, +parts[1]!);
  }
  const separator = format === "DD/MM/YYYY" ? "/" : "-";
  parts = new RegExp(`^(\\d{1,2})\\${separator}(\\d{1,2})\\${separator}(\\d{4})$`).exec(t);
  if (!parts) throw fail();
  return CalendarDate.of(+parts[3]!, +parts[2]!, +parts[1]!);
}

/** A debit column holds a positive or negative figure; either way it leaves the account. */
function debitOf(debit: Money): Money {
  return debit.minor < 0n ? debit : Money.zero(debit.currency).minus(debit);
}

/** Whether each printed balance follows from the previous one in this order. */
function runsForward(rows: readonly StatementRow[]): boolean {
  for (let i = 1; i < rows.length; i++) {
    const before = rows[i - 1]!.balanceAfter;
    const after = rows[i]!.balanceAfter;
    if (before && after && before.plus(rows[i]!.signedAmount).minor !== after.minor) return false;
  }
  return true;
}

/**
 * Banks export oldest-first or newest-first. Dates decide when they differ; the
 * printed balances decide when they do not. A file consistent in neither order is
 * refused rather than read with the wrong opening.
 */
function orderOldestFirst(rows: StatementRow[], fileName: string): void {
  const first = rows[0]!.date;
  const last = rows[rows.length - 1]!.date;
  if (first.isAfter(last)) { rows.reverse(); return; }
  if (first.isBefore(last) || runsForward(rows)) return;
  rows.reverse();
  if (!runsForward(rows)) {
    rows.reverse();
    throw new StatementReadError(`${fileName}: row order cannot be determined from dates or balances.`);
  }
}

export class GenericCsvReader implements StatementReader {
  readonly formats = ["csv"] as const;
  readonly id: string;
  constructor(private readonly mapping: CsvMapping) {
    this.id = `csv:${mapping.id}`;
  }

  private columns(): string[] {
    const m = this.mapping;
    return [m.date, m.balance, m.debit, m.credit, m.amount, m.reference]
      .filter((c): c is string => Boolean(c))
      .map((c) => c.toLowerCase());
  }

  private headerIndex(source: StatementSource): number {
    const wanted = this.columns();
    return source.lines.findIndex((line) => {
      const cells = splitCsvLine(line).map((c) => c.toLowerCase());
      return wanted.every((w) => cells.includes(w));
    });
  }

  detect(source: StatementSource): Ratio {
    return Ratio(this.headerIndex(source) >= 0 ? 0.6 : 0);
  }

  read(source: StatementSource): ReadStatement {
    const m = this.mapping;
    const at = this.headerIndex(source);
    if (at < 0) throw new StatementReadError(`${source.fileName}: header row not found.`);
    const header = splitCsvLine(source.lines[at]!).map((c) => c.toLowerCase());
    const col = (name?: string) => (name ? header.indexOf(name.toLowerCase()) : -1);
    const [iDate, iDebit, iCredit, iAmount, iBalance, iRef] =
      [m.date, m.debit, m.credit, m.amount, m.balance, m.reference].map(col);
    if (iAmount < 0 && (iDebit < 0 || iCredit < 0)) {
      throw new StatementReadError(`${source.fileName}: the mapping needs an amount column or a debit/credit pair.`);
    }

    const rows: StatementRow[] = [];
    source.lines.slice(at + 1).forEach((line, offset) => {
      if (line.trim() === "") return;
      const cells = splitCsvLine(line);
      const where = `${source.fileName} line ${at + offset + 2}`;
      const dateText = cells[iDate] ?? "";
      if (dateText === "") return; // footer / totals line
      const date = parseDate(dateText, m.dateFormat, where);
      let signed: Money | null;
      if (iAmount >= 0) signed = parseAmount(cells[iAmount] ?? "", where);
      else {
        const debit = parseAmount(cells[iDebit] ?? "", where);
        const credit = parseAmount(cells[iCredit] ?? "", where);
        if (debit && credit && debit.minor !== 0n && credit.minor !== 0n) {
          throw new StatementReadError(`${where}: both debit and credit are filled.`);
        }
        signed = debit && debit.minor !== 0n ? debitOf(debit) : credit;
      }
      if (!signed) throw new StatementReadError(`${where}: no amount.`);
      const reference = iRef >= 0 ? (cells[iRef] ?? "").trim() || null : null;
      rows.push({ date, signedAmount: signed, balanceAfter: parseAmount(cells[iBalance] ?? "", where), bankReference: reference });
    });
    if (rows.length === 0) throw new StatementReadError(`${source.fileName}: no transactions found.`);
    orderOldestFirst(rows, source.fileName);

    const first = rows[0]!;
    const last = rows[rows.length - 1]!;
    if (!first.balanceAfter || !last.balanceAfter) {
      throw new StatementReadError(`${source.fileName}: the first and last rows must print a balance.`);
    }
    const dates = rows.map((r) => r.date);
    // A CSV prints no period. Monthly statements cover whole months, so the period
    // snaps to the calendar months its rows fall in; otherwise a month whose first
    // transaction is on the 3rd would look like a gap and never chain.
    return {
      readerId: this.id,
      accountHint: null,
      periodStart: dates.reduce(CalendarDate.min).startOfMonth(),
      periodEnd: dates.reduce(CalendarDate.max).endOfMonth(),
      openingPrinted: first.balanceAfter.minus(first.signedAmount),
      closingPrinted: last.balanceAfter,
      rows,
    };
  }
}
