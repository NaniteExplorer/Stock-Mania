import type { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import { percentage } from "@/core/format";
import type { HistoryLedgerMonth, HistoryStatementLedger } from "./history-statement-builder";

/** A CSV cell. Only `text` cells are formula-guarded; numbers stay numbers. */
export type HistoryCsvCell = { readonly kind: "text"; readonly value: string } | { readonly kind: "number"; readonly value: string };

/** What the previous-period columns compare against. */
export interface HistoryCsvComparison {
  readonly ledger: HistoryStatementLedger;
  /** Period length: month `m` pairs with month `m - shiftMonths`. */
  readonly shiftMonths: number;
}

const FORMULA_LEAD = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;
const MONTH_KEY = /^(\d{4})-(\d{2})$/;

/**
 * The History month statement as RFC 4180 CSV: CRLF line ends, a header row,
 * months newest first, then a totals row. Money is the plain decimal from
 * `Money.toDecimalString()` (no ₹, no grouping), so a spreadsheet can add it up.
 *
 * Text cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'`
 * (CSV formula injection); numeric cells such as `-1200.00` are left intact.
 */
export class HistoryStatementCsvWriter {
  write(current: HistoryStatementLedger, periodLabel: string, comparison: HistoryCsvComparison | null = null): string {
    const header = [
      "Month",
      "Income",
      "Expenses",
      "Saved",
      "Savings rate %",
      ...(comparison ? ["Previous period month", "Previous saved", "Change vs previous period"] : []),
    ].map((value) => this.text(value));

    const previousByMonth = comparison ? new Map(comparison.ledger.months.map((month) => [month.monthKey, month])) : null;
    const rows = [...current.months].reverse().map((month) => {
      const cells = [
        this.text(month.monthKey),
        this.money(month.income),
        this.money(month.expense),
        this.money(month.saved),
        this.rate(month.savingsRate),
      ];
      if (comparison && previousByMonth) {
        const counterpart = previousByMonth.get(this.shift(month.monthKey, -comparison.shiftMonths)) ?? null;
        cells.push(...this.previousCells(month, counterpart));
      }
      return cells;
    });

    const totals = current.totals;
    const totalRow = [
      this.text(`Total ${periodLabel}`),
      this.money(totals.income),
      this.money(totals.expense),
      this.money(totals.saved),
      this.rate(totals.savingsRate),
    ];
    if (comparison) {
      const then = comparison.ledger;
      const first = then.months[0];
      const last = then.months[then.months.length - 1];
      totalRow.push(
        this.text(first && last ? `${first.monthKey}..${last.monthKey}` : ""),
        this.money(then.totals.saved),
        this.money(totals.saved.minus(then.totals.saved)),
      );
    }

    return [header, ...rows, totalRow].map((cells) => cells.map((cell) => this.encode(cell)).join(",")).join("\r\n") + "\r\n";
  }

  /** One cell, RFC 4180-quoted when needed, formula-guarded when text. */
  encode(cell: HistoryCsvCell): string {
    const value = cell.kind === "text" && FORMULA_LEAD.test(cell.value) ? `'${cell.value}` : cell.value;
    return NEEDS_QUOTES.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  }

  private previousCells(month: HistoryLedgerMonth, counterpart: HistoryLedgerMonth | null): HistoryCsvCell[] {
    if (!counterpart) return [this.text(""), this.text(""), this.text("")];
    return [
      this.text(counterpart.monthKey),
      this.money(counterpart.saved),
      this.money(month.saved && counterpart.saved ? month.saved.minus(counterpart.saved) : null),
    ];
  }

  private text(value: string): HistoryCsvCell {
    return { kind: "text", value };
  }

  private money(value: Money | null): HistoryCsvCell {
    return value === null ? this.text("") : { kind: "number", value: value.toDecimalString() };
  }

  private rate(value: Percentage | null): HistoryCsvCell {
    if (value === null) return this.text("");
    // `percentage()` rounds HALF_UP in bigint; normalise its display minus (U+2212) to ASCII "-"; the sign is kept.
    const shown = String(percentage(value, 2)).replace("%", "").replace("\u2212", "-");
    return { kind: "number", value: shown };
  }

  private shift(monthKey: string, months: number): string {
    const match = MONTH_KEY.exec(monthKey);
    if (!match) return monthKey;
    const index = Number(match[1]) * 12 + (Number(match[2]) - 1) + months;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
  }
}
