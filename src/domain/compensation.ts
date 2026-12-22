/**
 * Career compensation — employments and their dated CTC revisions (CC-2).
 *
 * A **reference record only** (D-CC1, MEMORY.md 2026-12-23): class B, no postings,
 * never part of net worth, standing, ratings or projections. CTC is a contract
 * figure, not cash; the cash that arrives belongs to income streams (§4.4).
 *
 * A revision is a dated *rate*: it applies from its effective date until the next
 * revision of the same employment, or the employment's end (D-CC4). Every total is
 * computed when read (RULES §2.3); nothing derived is stored.
 */

import { Currency, Money } from "@/core/money";
import type { UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import type { Count, Months, Years } from "@/core/units";

export type EndReason = "SWITCH" | "LAYOFF" | "OTHER";
export type RevisionKind = "JOINING" | "APPRAISAL" | "PROMOTION" | "COUNTER_OFFER" | "CORRECTION";
export type ComponentKind =
  | "BASE" | "HRA_ALLOWANCES" | "VARIABLE_TARGET" | "JOINING_BONUS" | "RETENTION_BONUS"
  | "EQUITY_GRANT" | "EMPLOYER_PF" | "GRATUITY" | "BENEFITS" | "OTHER";

export const END_REASONS: readonly EndReason[] = ["SWITCH", "LAYOFF", "OTHER"];
export const REVISION_KINDS: readonly RevisionKind[] = ["JOINING", "APPRAISAL", "PROMOTION", "COUNTER_OFFER", "CORRECTION"];
export const COMPONENT_KINDS: readonly ComponentKind[] = [
  "BASE", "HRA_ALLOWANCES", "VARIABLE_TARGET", "JOINING_BONUS", "RETENTION_BONUS",
  "EQUITY_GRANT", "EMPLOYER_PF", "GRATUITY", "BENEFITS", "OTHER",
];

export const COMPONENT_LABELS: Readonly<Record<ComponentKind, string>> = Object.freeze({
  BASE: "Base / fixed", HRA_ALLOWANCES: "HRA & allowances", VARIABLE_TARGET: "Variable (target)",
  JOINING_BONUS: "Joining bonus", RETENTION_BONUS: "Retention bonus", EQUITY_GRANT: "ESOP / RSU (notional)",
  EMPLOYER_PF: "Employer PF", GRATUITY: "Gratuity", BENEFITS: "Benefits", OTHER: "Other",
});

/** Whether a component kind carries an equity grant (and is therefore notional, not cash; D-CC6). */
export const CARRIES_GRANT: Readonly<Record<ComponentKind, boolean>> = Object.freeze({
  BASE: false, HRA_ALLOWANCES: false, VARIABLE_TARGET: false, JOINING_BONUS: false, RETENTION_BONUS: false,
  EQUITY_GRANT: true, EMPLOYER_PF: false, GRATUITY: false, BENEFITS: false, OTHER: false,
});

/** v1 is INR only (Q6, D-CC11). */
export const COMPENSATION_CURRENCY = Currency.INR;

export interface EmploymentFields {
  readonly id: string;
  readonly employerName: string;
  /** Optional link to an `institutions` row (Q5); the free-text name is always kept. */
  readonly institutionId: string | null;
  readonly role: string;
  readonly team: string | null;
  readonly location: string | null;
  readonly startedOn: CalendarDate;
  readonly endedOn: CalendarDate | null;
  readonly endReason: EndReason | null;
  readonly notes: string | null;
}

export class Employment implements EmploymentFields {
  readonly id: string;
  readonly employerName: string;
  readonly institutionId: string | null;
  readonly role: string;
  readonly team: string | null;
  readonly location: string | null;
  readonly startedOn: CalendarDate;
  readonly endedOn: CalendarDate | null;
  readonly endReason: EndReason | null;
  readonly notes: string | null;

  constructor(fields: EmploymentFields) {
    if (!fields.employerName.trim()) throw new RangeError("An employment needs an employer.");
    if (!fields.role.trim()) throw new RangeError("An employment needs a role.");
    if (fields.endedOn !== null && fields.endedOn.isBefore(fields.startedOn)) throw new RangeError("The end date cannot be before the start date.");
    if (fields.endedOn === null && fields.endReason !== null) throw new RangeError("An end reason needs an end date.");
    if (fields.endedOn !== null && fields.endReason === null) throw new RangeError("An end date needs a reason for leaving.");
    this.id = fields.id;
    this.employerName = fields.employerName.trim();
    this.institutionId = fields.institutionId;
    this.role = fields.role.trim();
    this.team = fields.team?.trim() || null;
    this.location = fields.location?.trim() || null;
    this.startedOn = fields.startedOn;
    this.endedOn = fields.endedOn;
    this.endReason = fields.endReason;
    this.notes = fields.notes?.trim() || null;
  }

  /** Whether `date` falls inside this employment (both ends inclusive; open-ended runs on). */
  covers(date: CalendarDate): boolean {
    return !date.isBefore(this.startedOn) && (this.endedOn === null || !date.isAfter(this.endedOn));
  }

  /** Overlap with another employment — allowed, but the UI warns (D-CC10). */
  overlaps(other: Employment): boolean {
    const aEnd = this.endedOn, bEnd = other.endedOn;
    const startsBeforeOtherEnds = bEnd === null || !this.startedOn.isAfter(bEnd);
    const otherStartsBeforeThisEnds = aEnd === null || !other.startedOn.isAfter(aEnd);
    return startsBeforeOtherEnds && otherStartsBeforeThisEnds;
  }
}

/** ESOP/RSU grant facts. Notional: no market price is ever fetched (D-CC6). */
export interface EquityGrant {
  readonly grantValue: Money;
  readonly units: Count | null;
  readonly vestingYears: Years;
  readonly cliffMonths: Months;
  readonly vestingStartOn: CalendarDate;
}

export interface CompensationComponent {
  readonly kind: ComponentKind;
  readonly label: string;
  /** Annual amount. For an equity grant: grant value ÷ vesting years (half-even), derived. */
  readonly annual: Money;
  /** One-time amounts (joining bonus) count in full in the FY of the revision's effective date. */
  readonly isOneTime: boolean;
  readonly equity: EquityGrant | null;
}

/** Builds and validates one component; an equity grant's annual figure is derived, never typed. */
export function compensationComponent(input: {
  kind: ComponentKind; label?: string | null; annual?: Money | null; isOneTime?: boolean; equity?: EquityGrant | null;
}): CompensationComponent {
  const needsGrant = CARRIES_GRANT[input.kind];
  const equity = input.equity ?? null;
  if (needsGrant !== (equity !== null)) throw new RangeError(needsGrant ? "An ESOP/RSU component needs its grant value and vesting years." : "Only an ESOP/RSU component carries a grant.");
  const annual = equity !== null ? annualisedGrant(equity) : input.annual ?? null;
  if (annual === null) throw new RangeError(`${COMPONENT_LABELS[input.kind]} needs an amount.`);
  assertInr(annual, COMPONENT_LABELS[input.kind]);
  if (annual.isNegative) throw new RangeError(`${COMPONENT_LABELS[input.kind]} cannot be negative.`);
  return Object.freeze({
    kind: input.kind,
    label: input.label?.trim() || COMPONENT_LABELS[input.kind],
    annual,
    isOneTime: equity !== null ? false : input.isOneTime ?? false,
    equity,
  });
}

/** grant value ÷ vesting years, rounded once half-even. Years must be whole, 1–10 (D-CC10). */
export function annualisedGrant(grant: EquityGrant): Money {
  if (!Number.isInteger(grant.vestingYears) || grant.vestingYears < 1 || grant.vestingYears > 10) throw new RangeError("Vesting years must be a whole number from 1 to 10.");
  if (!Number.isInteger(grant.cliffMonths) || grant.cliffMonths < 0 || grant.cliffMonths > 120) throw new RangeError("Cliff months must be a whole number from 0 to 120.");
  assertInr(grant.grantValue, "The grant value");
  if (grant.grantValue.isNegative) throw new RangeError("The grant value cannot be negative.");
  return grant.grantValue.dividedBy(BigInt(grant.vestingYears), "HALF_EVEN");
}

/** Monthly in-hand pay, as the owner enters it. Nothing is computed from tax slabs (D-CC8). */
export interface InHandPay {
  readonly gross: Money | null;
  readonly employeePf: Money | null;
  readonly professionalTax: Money | null;
  readonly tds: Money | null;
  readonly otherDeductions: Money | null;
  readonly net: Money | null;
}

export const NO_IN_HAND: InHandPay = Object.freeze({ gross: null, employeePf: null, professionalTax: null, tds: null, otherDeductions: null, net: null });

export interface ResolvedInHand {
  /** The figure to show: the entered net, else gross − deductions, else null. */
  readonly net: Money | null;
  readonly source: "ENTERED" | "DERIVED" | "UNKNOWN";
  /** gross − deductions, when gross is known. */
  readonly derived: Money | null;
  /** entered net − derived, when both exist and differ. Both figures are kept. */
  readonly gap: Money | null;
  readonly formula: string;
}

export function resolveInHand(pay: InHandPay): ResolvedInHand {
  const zero = Money.zero(COMPENSATION_CURRENCY);
  const deductions = [pay.employeePf, pay.professionalTax, pay.tds, pay.otherDeductions].reduce<Money>((sum, d) => (d === null ? sum : sum.plus(d)), zero);
  const derived = pay.gross === null ? null : pay.gross.minus(deductions);
  const formula = "net = gross − employee PF − professional tax − TDS − other deductions";
  if (pay.net !== null) {
    const gap = derived !== null && !derived.equals(pay.net) ? pay.net.minus(derived) : null;
    return { net: pay.net, source: "ENTERED", derived, gap, formula: gap === null ? "net as entered" : `net as entered; differs from (${formula}) by the gap` };
  }
  if (derived !== null) return { net: derived, source: "DERIVED", derived, gap: null, formula };
  return { net: null, source: "UNKNOWN", derived: null, gap: null, formula: "no in-hand figures entered" };
}

export interface CompensationRevisionFields {
  readonly id: string;
  readonly employmentId: string;
  readonly effectiveOn: CalendarDate;
  readonly kind: RevisionKind;
  readonly titleAtRevision: string | null;
  /** Total CTC as stated, including any notional equity. Null when only components are known. */
  readonly ctcTotal: Money | null;
  readonly inHand: InHandPay;
  readonly components: readonly CompensationComponent[];
  readonly notes: string | null;
}

export class CompensationRevision implements CompensationRevisionFields {
  readonly id: string;
  readonly employmentId: string;
  readonly effectiveOn: CalendarDate;
  readonly kind: RevisionKind;
  readonly titleAtRevision: string | null;
  readonly ctcTotal: Money | null;
  readonly inHand: InHandPay;
  readonly components: readonly CompensationComponent[];
  readonly notes: string | null;

  constructor(fields: CompensationRevisionFields) {
    if (fields.ctcTotal === null && fields.components.length === 0) throw new RangeError("A revision needs a total CTC or at least one component.");
    if (fields.ctcTotal !== null) {
      assertInr(fields.ctcTotal, "Total CTC");
      if (fields.ctcTotal.isNegative) throw new RangeError("Total CTC cannot be negative.");
    }
    for (const [name, value] of Object.entries(fields.inHand) as [string, Money | null][]) {
      if (value === null) continue;
      assertInr(value, name);
      if (value.isNegative) throw new RangeError("In-hand amounts cannot be negative.");
    }
    const keys = new Set<string>();
    for (const c of fields.components) {
      const key = `${c.kind}|${c.label.toLowerCase()}`;
      if (keys.has(key)) throw new RangeError(`${c.label} is listed twice.`);
      keys.add(key);
    }
    this.id = fields.id;
    this.employmentId = fields.employmentId;
    this.effectiveOn = fields.effectiveOn;
    this.kind = fields.kind;
    this.titleAtRevision = fields.titleAtRevision?.trim() || null;
    this.ctcTotal = fields.ctcTotal;
    this.inHand = fields.inHand;
    this.components = Object.freeze([...fields.components]);
    this.notes = fields.notes?.trim() || null;
  }

  /** Checks the revision against its employment: the effective date must fall inside it (D-CC10). */
  assertWithin(employment: Employment): void {
    if (employment.id !== this.employmentId) throw new RangeError("This revision belongs to another employment.");
    if (!employment.covers(this.effectiveOn)) throw new RangeError(`The effective date must fall within ${employment.employerName} (${employment.startedOn.toISO()} to ${employment.endedOn?.toISO() ?? "now"}).`);
  }
}

/** Breakdown of one revision; Unallocated is shown, never spread (acceptance criterion). */
export interface RevisionBreakdown {
  readonly componentsTotal: Money;
  /** stated total − components; negative means over-allocated. Null when no total is stated. */
  readonly unallocated: Money | null;
  /** The total CTC: the stated figure, else the sum of components. Includes notional equity. */
  readonly totalCtc: Money;
  /** Total CTC less notional equity (D-CC6). */
  readonly cashCtc: Money;
  readonly equityAnnual: Money;
  /** One-time amounts (joining/retention bonus flagged one-time) included in the totals above. */
  readonly oneTime: Money;
  /** BASE components only. Null when the breakdown has no base line. */
  readonly fixedPay: Money | null;
  readonly variableTarget: Money;
  readonly formula: string;
}

export function breakdownOf(revision: CompensationRevision): RevisionBreakdown {
  const zero = Money.zero(COMPENSATION_CURRENCY);
  const sum = (items: readonly CompensationComponent[]) => items.reduce((total, c) => total.plus(c.annual), zero);
  const componentsTotal = sum(revision.components);
  const equityAnnual = sum(revision.components.filter((c) => c.equity !== null));
  const oneTime = sum(revision.components.filter((c) => c.isOneTime));
  const base = revision.components.filter((c) => c.kind === "BASE");
  const totalCtc = revision.ctcTotal ?? componentsTotal;
  const unallocated = revision.ctcTotal === null ? null : revision.ctcTotal.minus(componentsTotal);
  return {
    componentsTotal,
    unallocated,
    totalCtc,
    cashCtc: totalCtc.minus(equityAnnual),
    equityAnnual,
    oneTime,
    fixedPay: base.length === 0 ? null : sum(base),
    variableTarget: sum(revision.components.filter((c) => c.kind === "VARIABLE_TARGET")),
    formula: revision.ctcTotal === null
      ? "total CTC = sum of components; cash CTC = total − ESOP/RSU (grant ÷ vesting years)"
      : "unallocated = stated total − sum of components; cash CTC = total − ESOP/RSU (grant ÷ vesting years)",
  };
}

function assertInr(value: Money, what: string): void {
  if (!value.currency.equals(COMPENSATION_CURRENCY)) throw new RangeError(`${what} must be in INR.`);
}

/** Owner-scoped reads; tombstoned rows are never returned. */
export interface CompensationRepository {
  employments(userId: UserId): Promise<readonly Employment[]>;
  revisions(userId: UserId): Promise<readonly CompensationRevision[]>;
}

/**
 * Audited class-B writes. Every method re-checks ownership inside its transaction; a
 * row that is not the caller's reads as not found. A revision and its components are
 * written in one transaction.
 */
export interface CompensationWriter {
  createEmployment(userId: UserId, employment: Employment): Promise<void>;
  updateEmployment(userId: UserId, employment: Employment): Promise<void>;
  tombstoneEmployment(userId: UserId, id: string): Promise<void>;
  restoreEmployment(userId: UserId, id: string): Promise<void>;
  createRevision(userId: UserId, revision: CompensationRevision): Promise<void>;
  updateRevision(userId: UserId, revision: CompensationRevision): Promise<void>;
  tombstoneRevision(userId: UserId, id: string): Promise<void>;
  restoreRevision(userId: UserId, id: string): Promise<void>;
}
