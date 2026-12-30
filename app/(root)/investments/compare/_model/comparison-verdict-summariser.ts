import type { ComparisonSection } from "./instrument-comparison-table-builder";

export interface SlotVerdict {
  readonly slotIndex: number;
  readonly rowsWon: number;
  /** Section titles where this slot won the most rows; several when tied; empty with no wins. */
  readonly strongest: readonly string[];
}

export interface ComparisonVerdict {
  /** Rows that had a winner at all. */
  readonly contestedRows: number;
  /** Slots with the most wins; more than one is a tie; empty when nothing was contested. */
  readonly leaders: readonly number[];
  readonly slots: readonly SlotVerdict[];
}

/**
 * Pure: counts the winners the table already picked. It invents nothing — no
 * weights, no scores beyond "rows won" — and states ties as ties.
 */
export class ComparisonVerdictSummariser {
  summarise(sections: readonly ComparisonSection[], slotCount: number): ComparisonVerdict {
    let contestedRows = 0;
    const perSection = sections.map((section) => {
      const wins = new Array<number>(slotCount).fill(0);
      for (const row of section.rows) {
        if (row.winner === null || row.winner >= slotCount) continue;
        wins[row.winner] += 1;
        contestedRows += 1;
      }
      return { title: section.title, wins };
    });
    const slots: SlotVerdict[] = Array.from({ length: slotCount }, (_, slotIndex) => {
      const rowsWon = perSection.reduce((sum, one) => sum + one.wins[slotIndex], 0);
      const best = Math.max(0, ...perSection.map((one) => one.wins[slotIndex]));
      const strongest = best === 0 ? [] : perSection.filter((one) => one.wins[slotIndex] === best).map((one) => one.title);
      return { slotIndex, rowsWon, strongest };
    });
    const top = Math.max(0, ...slots.map((one) => one.rowsWon));
    const leaders = top === 0 ? [] : slots.filter((one) => one.rowsWon === top).map((one) => one.slotIndex);
    return { contestedRows, leaders, slots };
  }
}
