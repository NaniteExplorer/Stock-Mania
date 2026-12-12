/**
 * Statement readers: one strategy per bank and file layout.
 *
 * A reader only turns a file's text into a `ReadStatement`. Every check after
 * that — running balance, residual, chain, duplicates — is shared and lives in
 * `src/domain/statement-chain.ts`, identical for every bank. A new bank is a new
 * reader and nothing else.
 */
import type { StatementRow } from "@/domain/statement-chain";
import type { PullSourceCapabilities } from "@/domain/banking";
import type { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import type { Ratio } from "@/core/units";

export type SourceFormat = "pdf" | "csv" | "json";

/** A file already opened (and unlocked, if it was locked) into text lines. */
export interface StatementSource {
  readonly fileName: string;
  readonly format: SourceFormat;
  readonly lines: readonly string[];
}

/** A row as read from a file: the chain's fields plus what the bank printed around them. */
export interface ReadRow extends StatementRow {
  /** Value date, when printed and different readers care; null when not printed. */
  readonly valueDate?: CalendarDate | null;
  /** Narration with wrapped lines joined by single spaces. */
  readonly narration?: string;
}

/** What a reader hands to the engine: the bank's printed figures, untouched. */
export interface ReadStatement {
  readonly readerId: string;
  readonly accountHint: string | null;
  readonly periodStart: CalendarDate;
  readonly periodEnd: CalendarDate;
  readonly openingPrinted: Money;
  readonly closingPrinted: Money;
  readonly rows: readonly ReadRow[];
}

export interface StatementReader {
  /** Stable id plus layout era, e.g. `sbi-pdf@2024`. */
  readonly id: string;
  readonly formats: readonly SourceFormat[];
  /** 0 = not mine, 1 = certainly mine. Must be cheap and must not throw. */
  detect(source: StatementSource): Ratio;
  /** Throws `StatementReadError` with a user-facing reason when the file cannot be read exactly. */
  read(source: StatementSource): ReadStatement;
}

export class StatementReadError extends Error {
  override readonly name = "StatementReadError";
}

/**
 * A pulled source (an API, not a file). It produces the same normalised rows a
 * file reader does — as a `PullSourceRun` for the shared pipeline — and never
 * posts by itself. Registered in `PULL_SOURCES` (factory.ts).
 */
export interface PullSource<Input = unknown, Output = unknown> {
  readonly id: string;
  readonly capabilities: PullSourceCapabilities;
  read(input: Input): Output;
}
