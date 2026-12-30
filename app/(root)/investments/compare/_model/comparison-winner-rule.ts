/**
 * Which slot wins a comparison row. Polymorphic per row (RULES 8.1): the table
 * builder never asks what kind of figure it is holding, only `rule.pick()`.
 *
 * Scores are `bigint` (money minor units, `Percentage.scaled`, ratios ×1e6) so
 * no money is ranked as a float (D-C8). `null` is "unavailable" and never wins.
 * A tie for first, or fewer than two available values, has no winner — a row
 * with one figure is a fact, not a contest.
 */
export interface ComparisonWinnerRule {
  /** Short caption shown in the row's last column, e.g. "Higher is better". */
  readonly caption: string;
  pick(scores: readonly (bigint | null)[]): number | null;
}

abstract class RankedWinnerRule implements ComparisonWinnerRule {
  abstract readonly caption: string;
  protected abstract beats(candidate: bigint, best: bigint): boolean;

  pick(scores: readonly (bigint | null)[]): number | null {
    let best: bigint | null = null;
    let winner: number | null = null;
    let tied = false;
    let available = 0;
    scores.forEach((score, index) => {
      if (score === null) return;
      available += 1;
      if (best === null || this.beats(score, best)) {
        best = score;
        winner = index;
        tied = false;
      } else if (score === best) {
        tied = true;
      }
    });
    return available < 2 || tied ? null : winner;
  }
}

export class HigherIsBetterWinnerRule extends RankedWinnerRule {
  constructor(readonly caption: string = "Higher is better") {
    super();
  }
  protected beats(candidate: bigint, best: bigint): boolean {
    return candidate > best;
  }
}

export class LowerIsBetterWinnerRule extends RankedWinnerRule {
  constructor(readonly caption: string = "Lower is better") {
    super();
  }
  protected beats(candidate: bigint, best: bigint): boolean {
    return candidate < best;
  }
}

/** Context rows (invested, current value, thresholds): no figure is "better". */
export class NoWinnerRule implements ComparisonWinnerRule {
  constructor(readonly caption: string = "") {}
  pick(): number | null {
    return null;
  }
}
