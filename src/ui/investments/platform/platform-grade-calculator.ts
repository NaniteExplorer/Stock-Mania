/**
 * Platform grade — "sync reliability, cost, and how much rides on it" (Platforms mockup),
 * built only from data Kosh holds. Statement-sync history does not exist yet, so the
 * reliability factor is price freshness weighted by value. Scores are presentation
 * numbers (0–100), not money.
 */
import type { Sourced } from "./platform-ports";

export type PlatformGradeLetter = "A+" | "A" | "B+" | "B" | "C" | "D" | "E";

export interface PlatformGradeFactor {
  readonly label: string;
  readonly rule: string;
  /** 0–100, or the reason this factor has no source. */
  readonly score: Sourced<number>;
  readonly detail: string;
}

export type PlatformGrade =
  | { readonly ok: true; readonly letter: PlatformGradeLetter; readonly score: number; readonly factors: readonly PlatformGradeFactor[] }
  | { readonly ok: false; readonly reason: string; readonly factors: readonly PlatformGradeFactor[] };

export interface PlatformGradeInput {
  /** Fresh-priced value ÷ total value, 0–1. */
  readonly freshShare: Sourced<number>;
  /** Lifetime charges ÷ lifetime cost-in, as a percent (0.25 = 0.25%). */
  readonly chargesPercent: Sourced<number>;
  /** This platform's share of all investments, as a percent. */
  readonly sharePercent: Sourced<number>;
}

const BANDS: readonly { readonly floor: number; readonly letter: PlatformGradeLetter }[] = [
  { floor: 90, letter: "A+" },
  { floor: 80, letter: "A" },
  { floor: 70, letter: "B+" },
  { floor: 60, letter: "B" },
  { floor: 50, letter: "C" },
  { floor: 35, letter: "D" },
  { floor: 0, letter: "E" },
];

export class PlatformGradeCalculator {
  static readonly CHEAP_CHARGES_PERCENT = 0.1;
  static readonly COSTLY_CHARGES_PERCENT = 1;
  static readonly SAFE_SHARE_PERCENT = 25;
  static readonly RISKY_SHARE_PERCENT = 60;

  grade(input: PlatformGradeInput): PlatformGrade {
    const factors: PlatformGradeFactor[] = [
      {
        label: "Data freshness",
        rule: "value-weighted-price-freshness",
        score: this.map(input.freshShare, (share) => this.clamp(share * 100)),
        detail: input.freshShare.ok ? `${this.round(input.freshShare.value * 100)}% of value priced on a current quote` : input.freshShare.reason,
      },
      {
        label: "Cost",
        rule: "lifetime-charges-over-cost-in",
        score: this.map(input.chargesPercent, (pct) => this.linear(pct, PlatformGradeCalculator.CHEAP_CHARGES_PERCENT, PlatformGradeCalculator.COSTLY_CHARGES_PERCENT)),
        detail: input.chargesPercent.ok ? `Charges ${input.chargesPercent.value.toFixed(2)}% of everything bought` : input.chargesPercent.reason,
      },
      {
        label: "Concentration",
        rule: "platform-share-of-investments",
        score: this.map(input.sharePercent, (pct) => this.linear(pct, PlatformGradeCalculator.SAFE_SHARE_PERCENT, PlatformGradeCalculator.RISKY_SHARE_PERCENT)),
        detail: input.sharePercent.ok ? `${this.round(input.sharePercent.value)}% of your investments ride on it` : input.sharePercent.reason,
      },
    ];
    const missing = factors.filter((factor) => !factor.score.ok);
    if (missing.length > 0) {
      return { ok: false, reason: `Grade needs ${missing.map((factor) => factor.label.toLowerCase()).join(" and ")}: ${missing.map((factor) => (factor.score.ok ? "" : factor.score.reason)).join("; ")}`, factors };
    }
    const score = this.round(factors.reduce((sum, factor) => sum + (factor.score.ok ? factor.score.value : 0), 0) / factors.length);
    return { ok: true, letter: this.letterFor(score), score, factors };
  }

  letterFor(score: number): PlatformGradeLetter {
    return (BANDS.find((band) => score >= band.floor) ?? BANDS[BANDS.length - 1]).letter;
  }

  /** 100 at or below `good`, 0 at or above `bad`, linear between. */
  private linear(value: number, good: number, bad: number): number {
    if (value <= good) return 100;
    if (value >= bad) return 0;
    return this.clamp(100 - ((value - good) / (bad - good)) * 100);
  }

  private map(input: Sourced<number>, score: (value: number) => number): Sourced<number> {
    return input.ok ? { ok: true, value: this.round(score(input.value)), rule: input.rule } : input;
  }

  private clamp(value: number): number {
    return Math.min(100, Math.max(0, value));
  }

  private round(value: number): number {
    return Math.round(value);
  }
}
