/**
 * Financial-health pillars: progress of pillars still waiting for data, and the
 * triage that shows only what needs attention. Pure, no I/O, no clock.
 */
import { pillarDisplay } from "@/domain/scoring/composite";
import type { ScoreCard } from "@/domain/scoring/score-card";
import { PILLAR_LABEL } from "../../standing/standing-model";

export interface WaitingPillar {
  readonly name: string;
  /** "19 of 24 months", or the raw reason when it is not a month count. */
  readonly progress: string;
  /** "scores from about May 2027" when months simply need to pass, else null. */
  readonly eta: string | null;
  /** True when the pillar already scores provisionally and is waiting only to become firm. */
  readonly provisional?: boolean;
  /** 0–100 for the progress bar; null when there is no count. */
  readonly percent: number | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Reads "Needs 24 consecutive months …; 19 recorded up to 2026-11." into progress and an ETA. */
export function waitingPillar(name: string, missing: readonly string[]): WaitingPillar {
  const text = missing.join("; ");
  const firm = /Provisional: (\d+) of (\d+) months recorded up to (\d{4})-(\d{2})/.exec(missing.join("; "));
  if (firm) {
    const have = Number(firm[1]), need = Number(firm[2]);
    const at = Number(firm[3]) * 12 + (Number(firm[4]) - 1) + Math.max(0, need - have) + 1;
    return { name, progress: `Provisional · ${have} of ${need} months`, eta: `firm from about ${MONTHS[at % 12]} ${Math.floor(at / 12)}`, percent: Math.min(100, Math.round((have / need) * 100)), provisional: true };
  }
  const m = /Needs (\d+) consecutive months[^;]*; (\d+) recorded up to (\d{4})-(\d{2})/.exec(text);
  if (!m) return { name, progress: text.replace(/^[^:]+:\s*/, ""), eta: null, percent: null };
  const need = Number(m[1]), have = Number(m[2]);
  // The last missing month must close before it scores, so the score arrives the month after.
  const index = Number(m[3]) * 12 + (Number(m[4]) - 1) + Math.max(0, need - have) + 1;
  return {
    name, progress: `${have} of ${need} months recorded`,
    eta: have >= need ? null : `scores from about ${MONTHS[index % 12]} ${Math.floor(index / 12)}`,
    percent: Math.min(100, Math.round((have / need) * 100)),
  };
}

export interface TriagedPillar {
  readonly name: string;
  /** Score to two places, or the em-dash. */
  readonly value: string;
  /** Raw score; null when unknown or not applicable. */
  readonly score: number | null;
  readonly provisional: boolean;
  readonly note: string | null;
}

export interface FinancialHealthTriageResult {
  /** Scored below the bar, weakest first. */
  readonly attention: readonly TriagedPillar[];
  /** Scored at or above the bar. */
  readonly strong: readonly TriagedPillar[];
  /** All pillars in the card's order. */
  readonly all: readonly TriagedPillar[];
}

/** Shows only what needs attention: scored pillars below `bar`, weakest first. */
export class FinancialHealthTriage {
  constructor(private readonly bar: number) {}

  triage(card: ScoreCard): FinancialHealthTriageResult {
    const all = card.composite.pillars.map((p): TriagedPillar => {
      const provisionalNotes = card.provisional.filter((q) => q.pillar === p.pillar).map((q) => q.note);
      const provisional = provisionalNotes.length > 0;
      const name = PILLAR_LABEL[p.pillar];
      const note = p.state === "unknown"
        ? `Waiting: ${waitingPillar(name, p.missing).progress}`
        : p.state === "not-applicable" ? "Does not apply to you"
        : provisional ? waitingPillar(name, provisionalNotes).progress : null;
      return { name, value: pillarDisplay(p), score: p.state === "scored" ? Number(p.score) : null, provisional, note };
    });
    const scored = all.filter((p) => p.score !== null);
    return {
      attention: scored.filter((p) => p.score! < this.bar).sort((a, b) => a.score! - b.score!),
      strong: scored.filter((p) => p.score! >= this.bar),
      all,
    };
  }
}
