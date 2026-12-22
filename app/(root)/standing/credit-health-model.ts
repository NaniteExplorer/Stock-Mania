/**
 * The credit-health panel's view model (DESIGN §9f.3): plain, serialisable strings
 * built from the domain result, so the client panel does no computing. Pure.
 */
import type { PillarScore } from "@/domain/scoring/composite";
import type { CreditHealth, EventDisplay, Signal } from "@/domain/scoring/credit-health";
import { bandOf, SCORE_TARGET, UTILISATION_LABEL, WINDOW_MONTHS } from "@/domain/scoring/credit-health";
import type { CreditRecords } from "@/infra/credit-health-store";

export type PanelState = "empty" | "unknown" | "measured" | "provisional";
export type SignalStatus = "scored" | "shown" | "unknown" | "refused";

export interface SignalRow {
  readonly key: "score" | "utilisation" | "enquiries" | "late" | "mix";
  readonly label: string;
  readonly status: SignalStatus;
  readonly value: string;
  readonly detail: string;
  readonly formula: string;
}

export interface CreditPanelModel {
  readonly state: PanelState;
  /** 0.00–1.00 or the em-dash. */
  readonly value: string;
  readonly reason: string | null;
  readonly provisional: string | null;
  readonly score: { readonly figure: string; readonly bureau: string; readonly band: string; readonly asOf: string; readonly source: string } | null;
  /** How credit health enters Debt, derived from the actual DEBT pillar result. */
  readonly debtLine: string;
  readonly signals: readonly SignalRow[];
  readonly records: readonly { readonly table: "credit_score_snapshots" | "credit_events" | "credit_attestations"; readonly id: string; readonly label: string }[];
}

const FORMULA = {
  score: `(score − 300) ÷ (${SCORE_TARGET} − 300), capped at 1, on the bureau's own 300–900 range. ${SCORE_TARGET} is a lender convention for "good", not a rule. The latest score counts; bureaus are never averaged.`,
  utilisation: `Total credit-card balances ÷ total credit limits, over open INR cards. At or under 30% scores 1; above it, 30% ÷ utilisation. ${UTILISATION_LABEL}.`,
  enquiries: `Hard enquiries you recorded in the last ${WINDOW_MONTHS} months. Shown, not scored: no published threshold was found.`,
  late: `Late payments you recorded in the last ${WINDOW_MONTHS} months. Shown, not scored.`,
  mix: "Open credit cards and loans with a balance, counted from your accounts. Shown, not scored.",
} as const;

function signalRow(key: "score" | "utilisation", label: string, s: Signal): SignalRow {
  if (s.state === "measured") return { key, label, status: "scored", value: s.value.toFixed(2), detail: s.provisional ? `${s.detail} · ${s.provisional}` : s.detail, formula: FORMULA[key] };
  return { key, label, status: s.state, value: "—", detail: s.reason, formula: FORMULA[key] };
}

function eventRow(key: "enquiries" | "late", label: string, e: EventDisplay): SignalRow {
  if (e.state === "unknown") return { key, label, status: "unknown", value: "—", detail: e.reason, formula: FORMULA[key] };
  return { key, label, status: "shown", value: String(e.count), detail: `In ${WINDOW_MONTHS} months · ${e.complete ? "complete list stated" : "list not stated complete"} · shown, not scored`, formula: FORMULA[key] };
}

const WORDS = ["zero", "one", "two", "three", "four", "five"];

/** The Debt line, from the DEBT pillar's own indicator results (never a constant). */
export function debtLine(debt: PillarScore | null): string {
  const credit = debt?.indicators.find((s) => s.indicator.id === "credit-health");
  if (!debt || !credit || credit.state !== "scored") return "Not scored yet, so Debt is worked out without it.";
  if (debt.state === "not-applicable") return "Not part of Debt: Debt doesn't apply to you.";
  if (debt.state !== "scored") return "Not part of Debt yet: Debt itself is unknown.";
  const parts = debt.indicators.filter((s) => s.state === "scored").length;
  return `Joins Debt as one of ${WORDS[parts] ?? parts} equal parts: ${credit.score.toFixed(2)}.`;
}

export function buildCreditPanel(health: (CreditHealth & { readonly mix: { readonly cards: number; readonly loans: number } }) | null, records: CreditRecords | null, debt: PillarScore | null = null): CreditPanelModel {
  if (health === null || records === null) {
    return { state: "unknown", value: "—", reason: "Credit health is not connected on this screen.", provisional: null, score: null, debtLine: debtLine(null), signals: [], records: [] };
  }
  const m = health.measurement;
  const latest = records.snapshots[0] ?? null;
  const nothing = records.snapshots.length === 0 && records.events.length === 0 && records.attestations.length === 0 && health.utilisation.state !== "measured";
  const state: PanelState = nothing ? "empty" : m.state === "measured" ? (m.provisional ? "provisional" : "measured") : "unknown";
  const signals: SignalRow[] = [
    signalRow("score", "Bureau score", health.score),
    signalRow("utilisation", "Card utilisation", health.utilisation),
    eventRow("enquiries", "Hard enquiries", health.enquiries),
    eventRow("late", "Late payments", health.lateDisplay),
    { key: "mix", label: "Credit mix", status: "shown", value: `${health.mix.cards} · ${health.mix.loans}`, detail: `${health.mix.cards} card${health.mix.cards === 1 ? "" : "s"}, ${health.mix.loans} loan${health.mix.loans === 1 ? "" : "s"} · shown, not scored`, formula: FORMULA.mix },
  ];
  const kindLabel = (k: string) => (k === "HARD_ENQUIRY" ? "Enquiry" : "Late payment");
  return {
    state,
    value: m.state === "measured" ? m.value.toFixed(2) : "—",
    reason: m.state === "unknown" ? m.reason : null,
    provisional: m.state === "measured" ? m.provisional ?? null : null,
    score: latest ? { figure: String(latest.score), bureau: latest.bureau, band: bandOf(latest.bureau, latest.score) ?? "band not published", asOf: latest.asOf.toISO(), source: latest.sourceNote } : null,
    debtLine: debtLine(debt),
    signals,
    records: [
      ...records.snapshots.map((s) => ({ table: "credit_score_snapshots" as const, id: s.id, label: `${s.bureau} ${s.score} · ${s.asOf.toISO()}` })),
      ...records.events.map((e) => ({ table: "credit_events" as const, id: e.id, label: `${kindLabel(e.kind)} · ${e.occurredOn.toISO()}${e.lender ? ` · ${e.lender}` : ""}` })),
      ...records.attestations.map((a) => ({ table: "credit_attestations" as const, id: a.id, label: `${kindLabel(a.kind)} list stated complete · ${a.attestedOn.toISO()}` })),
    ],
  };
}
