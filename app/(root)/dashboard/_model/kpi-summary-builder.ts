/**
 * The four key figures (change, savings rate, runway, liquid), each with a short
 * assessment word and a detail panel. Pure, no I/O, no clock. A missing input
 * gives "Not enough data", never an assessment.
 */
import { compact, rupee, type Figure } from "@/core/format";
import type { Money } from "@/core/money";
import type { PanelDetail, PanelNote } from "./dashboard-panel-state";
import type { DashboardInputs } from "./net-worth-summary-builder";

export type KpiAssessmentTone = "gain" | "loss" | "warning" | "neutral";

export interface KpiAssessment {
  readonly word: string;
  readonly tone: KpiAssessmentTone;
}

export interface KpiThresholds {
  /** Savings rate, percent: below `low` is Low, below `healthy` is Fair. */
  readonly savingsLow: number;
  readonly savingsHealthy: number;
  /** Runway, months: below `thin` is Thin, below `comfortable` is Okay. */
  readonly runwayThin: number;
  readonly runwayComfortable: number;
}

export const DEFAULT_KPI_THRESHOLDS: KpiThresholds = Object.freeze({ savingsLow: 10, savingsHealthy: 20, runwayThin: 3, runwayComfortable: 6 });

/** One short word per KPI, from injected thresholds. */
export class KpiAssessmentPolicy {
  constructor(private readonly t: KpiThresholds) {}

  savings(percent: number | null): KpiAssessment {
    if (percent === null) return KpiAssessmentPolicy.UNKNOWN;
    if (percent < this.t.savingsLow) return { word: `Low · aim for ${this.t.savingsHealthy}%+`, tone: "warning" };
    if (percent < this.t.savingsHealthy) return { word: "Fair", tone: "neutral" };
    return { word: "Healthy", tone: "gain" };
  }

  runway(months: number | null): KpiAssessment {
    if (months === null) return KpiAssessmentPolicy.UNKNOWN;
    if (months < this.t.runwayThin) return { word: "Thin", tone: "loss" };
    if (months < this.t.runwayComfortable) return { word: "Okay", tone: "warning" };
    return { word: "Comfortable", tone: "gain" };
  }

  liquid(shortfall: Money | null): KpiAssessment {
    return shortfall === null ? { word: "Spendable today", tone: "neutral" } : { word: "Short of debts", tone: "loss" };
  }

  change(change: Money | null): KpiAssessment {
    if (change === null) return KpiAssessmentPolicy.UNKNOWN;
    if (change.isZero) return { word: "Unchanged", tone: "neutral" };
    return change.minor < 0n ? { word: "▼ Net worth down", tone: "loss" } : { word: "▲ Net worth up", tone: "gain" };
  }

  private static readonly UNKNOWN: KpiAssessment = Object.freeze({ word: "Not enough data", tone: "neutral" });
}

export interface KpiSummary {
  /** Also the `?panel=` key. */
  readonly key: string;
  readonly label: string;
  readonly value: Figure | string;
  /** The change KPI's money, for the signed ▲/▼ figure; null elsewhere. */
  readonly signed: Money | null;
  readonly assessment: KpiAssessment;
  readonly panel: PanelDetail;
}

export class KpiSummaryBuilder {
  constructor(private readonly policy: KpiAssessmentPolicy) {}

  build(input: DashboardInputs): readonly KpiSummary[] {
    const rate = input.savingsRate === null ? null : Number(input.savingsRate.toFixed(1));
    const rateText = input.savingsRate === null ? "—" : `${input.savingsRate.toFixed(1)}%`;
    const runway = input.runwayMonths;
    const runwayText = runway === null ? "—" : `${runway.toFixed(1)} mo`;
    const changeLabel = input.change !== null && input.changeSince ? `Since ${input.changeSince}` : "Change";
    const changeText = input.change === null ? "—" : compact(input.change);
    return [
      {
        key: "kpi-change", label: changeLabel, value: changeText, signed: input.change, assessment: this.policy.change(input.change),
        panel: {
          title: changeLabel, figure: input.change === null ? "—" : rupee(input.change, 0),
          description: input.change === null ? "Needs two months of history." : "Net worth today less Net worth at the previous month-end of the trend.",
          rows: [{ label: "Net worth now", value: rupee(input.breakdown.net, 0) }],
        },
      },
      {
        key: "kpi-savings", label: "Savings rate", value: rateText, signed: null, assessment: this.policy.savings(rate),
        panel: {
          title: "Savings rate", figure: rateText,
          description: "Share of earned income kept over the last 12 months: (earned − spending) ÷ earned. Money not yet categorised is left out.",
          rows: [
            { label: "Earned income (last 12 months)", value: rupee(input.earnedIncome12, 0) },
            ...input.earnedByAccount.map((line) => ({ label: line.name, note: "Earned", value: rupee(line.amount, 0) })),
            { label: "Spending", note: "Last 12 months, after refunds", value: rupee(input.coreExpense12, 0) },
            { label: "Kept", value: rupee(input.earnedIncome12.minus(input.coreExpense12), 0) },
          ],
          ...this.unclassifiedNote(input),
        },
      },
      {
        key: "kpi-runway", label: "Runway", value: runwayText, signed: null, assessment: this.policy.runway(runway),
        panel: {
          title: "Runway", figure: runway === null ? "—" : `${runway.toFixed(1)} months`,
          description: "How long easy-to-reach money lasts at your usual spend: liquid money ÷ monthly spending.",
          rows: [{ label: "Easy-to-reach money", value: rupee(input.liquid, 0) }],
        },
      },
      {
        key: "kpi-liquid", label: "Liquid", value: compact(input.liquid), signed: null, assessment: this.policy.liquid(input.liquidShortfall),
        panel: {
          title: "Liquid", figure: rupee(input.liquid, 0),
          description: "Money you can spend today: bank, cash and wallets.",
          rows: [
            { label: "Liquid", value: rupee(input.liquid, 0) },
            ...(input.liquidShortfall === null ? [] : [{ label: "Short of what you owe", value: rupee(input.liquidShortfall, 0) }]),
          ],
        },
      },
    ];
  }

  /** "To categorise: ₹X in · ₹Y out", only when something is waiting. */
  private unclassifiedNote(input: DashboardInputs): { note?: PanelNote } {
    if (input.unclassifiedInflows.isZero && input.unclassifiedOutflows.isZero) return {};
    return {
      note: {
        text: `To categorise: ${rupee(input.unclassifiedInflows, 0)} in · ${rupee(input.unclassifiedOutflows, 0)} out`,
        href: "/transactions",
        linkLabel: "Categorise in Transactions →",
      },
    };
  }
}
