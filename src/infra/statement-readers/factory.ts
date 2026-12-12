/**
 * Picks the reader for a file: every registered strategy scores `detect()`, the
 * single most confident one wins. A close tie is refused rather than guessed,
 * because reading a statement with the wrong layout produces confident nonsense.
 */
import { StatementReadError, type StatementReader, type StatementSource } from "./types";
import { axisPdfReader } from "./axis-pdf";
import { hdfcPdfReader } from "./hdfc-pdf";
import { jioPaymentsPdfReader } from "./jio-payments-pdf";

/** Every bank PDF reader. A new bank is one reader file plus one entry here. */
export const BANK_PDF_READERS: readonly StatementReader[] = [
  hdfcPdfReader,
  axisPdfReader,
  jioPaymentsPdfReader,
];

export const MIN_CONFIDENCE = 0.5;
export const TIE_MARGIN = 0.1;

export class ReaderFactory {
  constructor(private readonly readers: readonly StatementReader[]) {
    const ids = new Set<string>();
    for (const reader of readers) {
      if (ids.has(reader.id)) throw new Error(`Duplicate statement reader id: ${reader.id}`);
      ids.add(reader.id);
    }
  }

  pick(source: StatementSource): StatementReader {
    const scored = this.readers
      .filter((reader) => reader.formats.includes(source.format))
      .map((reader) => ({ reader, score: safeScore(reader, source) }))
      .filter((entry) => entry.score >= MIN_CONFIDENCE)
      .sort((a, b) => b.score - a.score);
    const [best, runnerUp] = scored;
    if (!best) {
      throw new StatementReadError(
        `${source.fileName}: this layout is not recognised yet. Send a sample so a reader can be added for it.`,
      );
    }
    if (runnerUp && best.score - runnerUp.score < TIE_MARGIN - 1e-9) {
      throw new StatementReadError(
        `${source.fileName}: matches both ${best.reader.id} and ${runnerUp.reader.id}; pick the bank by hand.`,
      );
    }
    return best.reader;
  }
}

function safeScore(reader: StatementReader, source: StatementSource): number {
  try {
    const score = reader.detect(source);
    return Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0;
  } catch {
    return 0;
  }
}
