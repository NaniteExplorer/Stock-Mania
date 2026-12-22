/**
 * Credit health — the value of the supplementary `credit-health` indicator inside
 * the DEBT pillar (plan: `_architecture/requirements/credit-health.md`, D-CH2/D-CH3).
 *
 * Pure. No I/O, no clock: `today` is passed in. Each signal is measured, unknown
 * (with a reason) or refused; the indicator value is the arithmetic mean of the
 * **scored** signals, and unknown when none is scored.
 *
 * Scored: bureau score, aggregate card utilisation (MEMORY P8a).
 * Display-only: hard enquiries (no cited threshold, Q4), credit mix.
 * Display-only too: late payments (owner answer Q7 = (b), 2026-12-23) — shown as a
 * count, never in the mean. `lateSignal` stays for a possible future change.
 *
 * Refused by design (P8a): APR, reward rate, interest, card tier, limit as
 * achievement, any percentile. None of them is an input here.
 */

import { CalendarDate } from "@/core/time";
import { Ratio } from "@/core/units";
import type { Measurement } from "./composite";

export type Bureau = "CIBIL" | "EXPERIAN" | "EQUIFAX" | "CRIF";
export const BUREAUS: readonly Bureau[] = Object.freeze(["CIBIL", "EXPERIAN", "EQUIFAX", "CRIF"]);

/** Every Indian bureau reports on 300–900 (appendix A of the plan). */
export const BUREAU_RANGE: Readonly<Record<Bureau, { readonly min: number; readonly max: number }>> = Object.freeze({
  CIBIL: Object.freeze({ min: 300, max: 900 }),
  EXPERIAN: Object.freeze({ min: 300, max: 900 }),
  EQUIFAX: Object.freeze({ min: 300, max: 900 }),
  CRIF: Object.freeze({ min: 300, max: 900 }),
});

/** 750: lender convention for "good" (appendix A). Not a rule. */
export const SCORE_TARGET = 750;
/** 30%: lender convention for utilisation (appendix A). Not a rule. */
export const UTILISATION_CEILING = 0.3;
/** Q1: a score or statement older than this many days is stale. */
export const STALE_DAYS = 183;
/** Q5: event windows are 12 months. */
export const WINDOW_MONTHS = 12;

export const UTILISATION_LABEL = "30% is a convention used by lenders, not a rule";

/**
 * Band labels. Only a bureau-published band table may appear here (appendix A);
 * an uncited bureau has no band and the screen shows "band not published".
 */
export interface Band {
  readonly from: number;
  readonly label: string;
}
export const BUREAU_BANDS: Readonly<Record<Bureau, readonly Band[] | null>> = Object.freeze({
  CIBIL: null,
  EXPERIAN: null,
  EQUIFAX: null,
  CRIF: null,
});

export function bandOf(bureau: Bureau, score: number): string | null {
  const bands = BUREAU_BANDS[bureau];
  if (bands === null) return null;
  let label: string | null = null;
  for (const band of bands) if (score >= band.from) label = band.label;
  return label;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export type Signal =
  | { readonly state: "measured"; readonly value: Ratio; readonly provisional?: string; readonly detail: string }
  | { readonly state: "unknown"; readonly reason: string }
  | { readonly state: "refused"; readonly reason: string };

export interface ScoreSnapshot {
  readonly bureau: Bureau;
  readonly score: number;
  readonly asOf: CalendarDate;
  readonly sourceNote: string;
}

/** The latest snapshot per bureau is chosen by the caller's view; here: the single most recent overall. Never averaged across bureaus. */
export function scoreSignal(snapshots: readonly ScoreSnapshot[], today: CalendarDate): Signal {
  const usable = snapshots.filter((s) => s.asOf.isOnOrBefore(today));
  if (usable.length === 0) return { state: "unknown", reason: "No bureau score recorded" };
  const latest = usable.reduce((a, b) => (b.asOf.isAfter(a.asOf) ? b : a));
  const range = BUREAU_RANGE[latest.bureau];
  if (latest.score < range.min || latest.score > range.max) {
    return { state: "refused", reason: `${latest.bureau} score ${latest.score} is outside its ${range.min}–${range.max} range` };
  }
  const value = Ratio(clamp01((latest.score - range.min) / (SCORE_TARGET - range.min)));
  const band = bandOf(latest.bureau, latest.score);
  const detail = `${latest.bureau} ${latest.score}${band ? ` · ${band}` : ""} · as of ${latest.asOf.toISO()} · ${latest.sourceNote}`;
  const age = latest.asOf.daysUntil(today);
  return age > STALE_DAYS
    ? { state: "measured", value, detail, provisional: `Score is ${age} days old (over ${STALE_DAYS}); add a fresh one` }
    : { state: "measured", value, detail };
}

export interface CardPosition {
  readonly accountId: string;
  readonly name: string;
  readonly currency: string;
  /** Outstanding balance owed, minor units; a credit balance is negative and floors at 0. */
  readonly balanceMinor: bigint;
  /** From `credit_card_terms.credit_limit_minor`; null when no terms row. */
  readonly limitMinor: bigint | null;
}

export function utilisationSignal(cards: readonly CardPosition[]): Signal & { readonly utilisation?: Ratio } {
  if (cards.length === 0) return { state: "unknown", reason: "No open credit card" };
  const foreign = cards.find((c) => c.currency !== "INR");
  if (foreign) return { state: "refused", reason: `${foreign.name} is in ${foreign.currency}; utilisation is measured on INR cards only` };
  const noLimit = cards.find((c) => c.limitMinor === null || c.limitMinor <= 0n);
  if (noLimit) return { state: "unknown", reason: `${noLimit.name} has no credit limit recorded` };
  const owed = cards.reduce((sum, c) => sum + (c.balanceMinor > 0n ? c.balanceMinor : 0n), 0n);
  const limit = cards.reduce((sum, c) => sum + (c.limitMinor as bigint), 0n);
  // Exact to 1e-9 before leaving bigint.
  const u = Number((owed * 1_000_000_000n) / limit) / 1_000_000_000;
  const value = Ratio(u <= UTILISATION_CEILING ? 1 : clamp01(UTILISATION_CEILING / u));
  return { state: "measured", value, utilisation: Ratio(u), detail: `${(u * 100).toFixed(1)}% of combined limit · ${UTILISATION_LABEL}` };
}

export type CreditEventKind = "LATE_PAYMENT" | "HARD_ENQUIRY";
export interface CreditEvent {
  readonly kind: CreditEventKind;
  readonly occurredOn: CalendarDate;
}
export interface Attestation {
  readonly kind: CreditEventKind;
  readonly attestedOn: CalendarDate;
  readonly windowMonths: number;
}

function inWindow(date: CalendarDate, today: CalendarDate): boolean {
  return date.isOnOrBefore(today) && date.isAfter(today.plusMonths(-WINDOW_MONTHS));
}

function freshStatement(kind: CreditEventKind, attestations: readonly Attestation[], today: CalendarDate): Attestation | null {
  const fresh = attestations.filter(
    (a) => a.kind === kind && a.attestedOn.isOnOrBefore(today) && a.attestedOn.daysUntil(today) <= STALE_DAYS && a.windowMonths >= WINDOW_MONTHS,
  );
  return fresh.length === 0 ? null : fresh.reduce((a, b) => (b.attestedOn.isAfter(a.attestedOn) ? b : a));
}

/**
 * Late payments (built, not in the mean until Q7). Any recorded → measured 0.
 * None recorded → measured 1 only with a fresh complete-list statement; else unknown.
 * Never declared-absent.
 */
export function lateSignal(events: readonly CreditEvent[], attestations: readonly Attestation[], today: CalendarDate): Signal {
  const count = events.filter((e) => e.kind === "LATE_PAYMENT" && inWindow(e.occurredOn, today)).length;
  if (count > 0) return { state: "measured", value: Ratio(0), detail: `${count} late payment${count === 1 ? "" : "s"} in ${WINDOW_MONTHS} months` };
  const statement = freshStatement("LATE_PAYMENT", attestations, today);
  if (statement === null) return { state: "unknown", reason: "No late payments recorded, and no complete-list statement in the last 183 days" };
  return { state: "measured", value: Ratio(1), detail: `None in ${WINDOW_MONTHS} months · complete list stated ${statement.attestedOn.toISO()}` };
}

/** A display-only event count (enquiries: Q4; late payments: Q7), or unknown under the statement rule. */
export type EventDisplay = { readonly state: "counted"; readonly count: number; readonly complete: boolean } | { readonly state: "unknown"; readonly reason: string };
export type EnquiryDisplay = EventDisplay;
export function eventDisplay(kind: CreditEventKind, events: readonly CreditEvent[], attestations: readonly Attestation[], today: CalendarDate): EventDisplay {
  const count = events.filter((e) => e.kind === kind && inWindow(e.occurredOn, today)).length;
  const complete = freshStatement(kind, attestations, today) !== null;
  const noun = kind === "HARD_ENQUIRY" ? "enquiries" : "late payments";
  if (count === 0 && !complete) return { state: "unknown", reason: `No ${noun} recorded, and no complete-list statement in the last 183 days` };
  return { state: "counted", count, complete };
}
export function enquiryDisplay(events: readonly CreditEvent[], attestations: readonly Attestation[], today: CalendarDate): EventDisplay {
  return eventDisplay("HARD_ENQUIRY", events, attestations, today);
}

export interface CreditHealthInput {
  readonly today: CalendarDate;
  readonly snapshots: readonly ScoreSnapshot[];
  readonly cards: readonly CardPosition[];
  readonly events: readonly CreditEvent[];
  readonly attestations: readonly Attestation[];
}

export interface CreditHealth {
  readonly score: Signal;
  readonly utilisation: Signal;
  /** Never in the mean (Q7 = display-only). */
  readonly late: Signal;
  readonly lateDisplay: EventDisplay;
  readonly enquiries: EventDisplay;
  readonly measurement: Measurement;
}

/** Signals that enter the mean. Late payments never do (Q7 = display-only). */
const SCORED_SIGNALS = ["score", "utilisation"] as const;

export function creditHealth(input: CreditHealthInput): CreditHealth {
  const signals = {
    score: scoreSignal(input.snapshots, input.today),
    utilisation: utilisationSignal(input.cards),
    late: lateSignal(input.events, input.attestations, input.today),
  };
  const scored = SCORED_SIGNALS.map((k) => signals[k]).filter((s): s is Extract<Signal, { state: "measured" }> => s.state === "measured");
  let measurement: Measurement;
  if (scored.length === 0) {
    const reasons = SCORED_SIGNALS.map((k) => {
      const s = signals[k];
      return s.state === "measured" ? "" : `${k}: ${s.reason}`;
    }).filter(Boolean);
    measurement = { state: "unknown", reason: reasons.join("; ") };
  } else {
    const value = Ratio(scored.reduce((sum, s) => sum + s.value, 0) / scored.length);
    const provisional = scored.flatMap((s) => (s.provisional ? [s.provisional] : [])).join("; ");
    measurement = provisional ? { state: "measured", value, provisional } : { state: "measured", value };
  }
  return { ...signals, lateDisplay: eventDisplay("LATE_PAYMENT", input.events, input.attestations, input.today), enquiries: enquiryDisplay(input.events, input.attestations, input.today), measurement };
}
