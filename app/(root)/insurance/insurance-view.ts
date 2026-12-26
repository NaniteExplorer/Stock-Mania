import { Currency, Money } from "@/core/money";
import { rupee, unknown, type FigureValue } from "@/core/format";
import type { Cadence } from "@/core/recurrence";
import { FinancialYear, type CalendarDate } from "@/core/time";
import {
  annualPremiumOutgo, presenceOf, renewalsBetween,
  type AbsenceDeclaration, type CoverKind, type InsurancePolicy,
} from "@/domain/insurance";
import { categorySpec, describeDetail, findInsurer } from "@/domain/insurance-catalog";
import type { PremiumsPaid } from "@/domain/insurance-premiums";

/**
 * Everything `/insurance` shows, derived from the domain and nothing else.
 *
 * Presence only (PRODUCT §4.1): no sum insured is compared with anything, and an
 * empty list is **unknown**, never "not covered". Every figure that cannot be
 * computed is `unknown(reason)`, never zero.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "12 Jun 2026", from the ISO form, without a JavaScript Date. */
export function displayDate(date: CalendarDate): string {
  const [year, month, day] = date.toISO().split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
}

export const KIND_LABELS: Readonly<Record<CoverKind, string>> = {
  HEALTH: "Health", TERM_LIFE: "Term life", PERSONAL_ACCIDENT: "Personal accident",
  MOTOR: "Motor", HOME: "Home", OTHER: "Other",
};
export const CADENCE_LABELS: Readonly<Record<Cadence, string>> = {
  MONTHLY: "a month", QUARTERLY: "a quarter", HALF_YEARLY: "every six months", ANNUAL: "a year",
};
/** The kinds whose presence matters first (DESIGN §9d), in strip order. */
export const STRIP_KINDS: readonly CoverKind[] = ["HEALTH", "TERM_LIFE", "PERSONAL_ACCIDENT"];
export const RENEWAL_WINDOW_DAYS = 60;

export type PresenceCell =
  | { readonly kind: CoverKind; readonly label: string; readonly state: "covered"; readonly detail: string }
  | { readonly kind: CoverKind; readonly label: string; readonly state: "declared-absent"; readonly detail: string }
  | { readonly kind: CoverKind; readonly label: string; readonly state: "unknown"; readonly value: FigureValue; readonly detail: string };

export interface PolicyRow {
  readonly id: string;
  readonly kind: string;
  readonly insurer: string;
  readonly insured: string;
  readonly sumInsured: FigureValue;
  readonly premium: FigureValue;
  readonly cadence: string;
  /** Either a date, an "Ended …" line, or a reason no premium is due. */
  readonly nextDue: string;
  readonly cancelBy: FigureValue | string;
  readonly ended: boolean;
  /** Registry id for the insurer's mark; null for a typed-in insurer. */
  readonly insurerId: string | null;
  /** "Scooter", "Health"… — the category when known, else the kind. */
  readonly category: string;
  /** What the sum is called for this category: Sum insured, Sum assured, IDV. */
  readonly sumLabel: string;
  /** The plan name, when entered. Never a policy number or registration (those are identifiers). */
  readonly headline: string | null;
  /** Registration and policy number, raw. Render masked (`maskIdentifier`) unless revealed on the detail page. */
  readonly identifiers: readonly { readonly label: string; readonly value: string }[];
  readonly details: readonly { readonly label: string; readonly value: string }[];
  /** Premiums already paid, from Wallet-synced expenses. Null when the policy is not linked. */
  readonly paid: { readonly total: FigureValue; readonly detail: string } | null;
  /** The Wallet payments counted in `paid`, newest first. Refunds carry `refund: true`. */
  readonly payments: readonly { readonly id: string; readonly on: string; readonly note: string; readonly amount: FigureValue; readonly refund: boolean }[];
  /** The current Wallet link, to prefill the edit form. */
  readonly link: { readonly accountId: string; readonly keyword: string | null } | null;
}

export interface RenewalRow {
  readonly policyId: string;
  readonly label: string;
  readonly dueOn: string;
  readonly premium: FigureValue;
  /** The price before this renewal, only when it differs: a fact, shown neutrally. */
  readonly previous: FigureValue | null;
  readonly cancelBy: FigureValue | string;
}

export interface InsuranceView {
  readonly isEmpty: boolean;
  readonly outgo: FigureValue;
  readonly nextRenewal: { readonly label: string; readonly value: FigureValue };
  readonly inForceCount: number;
  readonly presence: readonly PresenceCell[];
  readonly policies: readonly PolicyRow[];
  readonly renewals: readonly RenewalRow[];
  /** Premiums spent, from linked Wallet expenses, by kind. Null when no policy is linked. */
  readonly spend: SpendSummary | null;
}

/** One line of the spend table: a kind, or the total. Net of refunds. */
export interface SpendRow {
  readonly label: string;
  readonly thisYear: FigureValue;
  readonly financialYear: FigureValue;
  readonly allTime: FigureValue;
}
export interface SpendSummary {
  readonly yearLabel: string;
  readonly fyLabel: string;
  readonly rows: readonly SpendRow[];
  readonly total: SpendRow;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const premiumFigure = (policy: InsurancePolicy, on: CalendarDate): FigureValue => {
  const amount = policy.premium.on(on);
  return amount === null ? unknown("Premium not entered") : rupee(amount);
};
const cancelByCell = (date: CalendarDate | null): FigureValue | string =>
  // Unknown notice is not zero notice: never fall back to the due date.
  date === null ? unknown("Notice period not known") : displayDate(date);

export function buildInsuranceView(
  policies: readonly InsurancePolicy[],
  declarations: readonly AbsenceDeclaration[],
  today: CalendarDate,
  premiums: {
    /** From `premiumsPaid`; absent means the ledger was not read (shown as unknown, never zero). */
    readonly paid?: ReadonlyMap<string, PremiumsPaid>;
    readonly accountNames?: ReadonlyMap<string, string>;
  } = {},
): InsuranceView {
  const inForce = policies.filter((policy) => policy.inForceOn(today));
  const reporting = Currency.reporting;
  const foreign = inForce.filter((policy) => !policy.currency.equals(reporting));

  let outgo: FigureValue;
  if (inForce.length === 0) outgo = unknown("No policy in force has been entered");
  else if (foreign.length > 0) outgo = unknown(`${plural(foreign.length, "policy is", "policies are")} not in ${reporting.code}; premiums are not converted`);
  else {
    const total = annualPremiumOutgo(inForce, today, reporting);
    const missing = inForce.filter((policy) => policy.annualPremium(today) === null).length;
    outgo = total === null ? unknown(`${plural(missing, "premium", "premiums")} not entered`) : rupee(total);
  }

  const upcoming = renewalsBetween(inForce, today, today.plusYears(1));
  const first = upcoming[0];
  const nextRenewal = first === undefined
    ? { label: "Next renewal", value: unknown("No renewal is scheduled for a policy in force") }
    : {
        label: `Next renewal · ${displayDate(first.dueOn)}`,
        value: first.premium === null ? unknown("Premium not entered") : rupee(first.premium),
      };

  const presence: PresenceCell[] = STRIP_KINDS.map((kind) => {
    const label = KIND_LABELS[kind];
    const found = presenceOf(kind, policies, declarations, today);
    if (found.state === "covered") {
      const [only] = found.policies;
      const detail = found.policies.length > 1 || only === undefined
        ? plural(found.policies.length, "policy", "policies")
        : `${only.insurer} · ${only.insured}`;
      return { kind, label, state: "covered", detail };
    }
    if (found.state === "declared-absent") {
      return { kind, label, state: "declared-absent", detail: `You said so on ${displayDate(found.declaredOn)}` };
    }
    return { kind, label, state: "unknown", value: unknown(`${label} cover not entered`), detail: "Not entered — add a policy or say you have none" };
  });

  const ordered = [...policies].sort((a, b) => Number(b.inForceOn(today)) - Number(a.inForceOn(today)) || a.startsOn.compareTo(b.startsOn));
  const rows: PolicyRow[] = ordered.map((policy) => {
    const ended = policy.endsOn !== null && policy.endsOn.isBefore(today);
    const renewal = ended ? null : policy.nextRenewal(today);
    const nextDue = ended && policy.endsOn !== null ? `Ended ${displayDate(policy.endsOn)}`
      : renewal !== null ? displayDate(renewal.dueOn) : "No further premium due";
    return {
      id: policy.id,
      kind: KIND_LABELS[policy.kind],
      insurer: policy.insurer,
      insured: policy.insured,
      sumInsured: policy.sumInsured === null ? unknown("Not entered") : rupee(policy.sumInsured),
      premium: premiumFigure(policy, renewal?.dueOn ?? today),
      cadence: CADENCE_LABELS[policy.premiumSchedule.cadence],
      nextDue,
      cancelBy: renewal === null ? unknown("No renewal to cancel") : cancelByCell(renewal.cancelBy),
      ended,
      ...catalogueCells(policy, premiums),
    };
  });

  const byId = new Map(policies.map((policy) => [policy.id, policy]));
  const renewals: RenewalRow[] = renewalsBetween(inForce, today, today.plusDays(RENEWAL_WINDOW_DAYS)).map((renewal) => {
    const policy = byId.get(renewal.policyId);
    const before = policy?.premium.on(renewal.dueOn.plusDays(-1)) ?? null;
    const changed = before !== null && renewal.premium !== null && !before.equals(renewal.premium);
    return {
      policyId: renewal.policyId,
      label: policy ? `${KIND_LABELS[policy.kind]} · ${policy.insurer}` : "Policy",
      dueOn: displayDate(renewal.dueOn),
      premium: renewal.premium === null ? unknown("Premium not entered") : rupee(renewal.premium),
      previous: changed && before !== null ? rupee(before) : null,
      cancelBy: cancelByCell(renewal.cancelBy),
    };
  });

  return { isEmpty: policies.length === 0, outgo, nextRenewal, inForceCount: inForce.length, presence, policies: rows, renewals,
    spend: spendSummary(policies, premiums.paid, today) };
}

const HEADLINE_KEYS = ["planName"] as const;
const IDENTIFIER_KEYS: readonly string[] = ["registration", "policyNumber"];

function catalogueCells(
  policy: InsurancePolicy,
  premiums: { readonly paid?: ReadonlyMap<string, PremiumsPaid>; readonly accountNames?: ReadonlyMap<string, string> },
): Pick<PolicyRow, "insurerId" | "category" | "sumLabel" | "headline" | "identifiers" | "details" | "paid" | "payments" | "link"> {
  const spec = policy.category === null ? null : categorySpec(policy.category);
  const details = spec === null ? [] : spec.fields
    .filter((field) => policy.details[field.key] !== undefined)
    .map((field) => ({ key: field.key, label: field.label, value: describeDetail(field, policy.details[field.key]) }));
  const headlineKey = HEADLINE_KEYS.find((key) => details.some((d) => d.key === key));
  const headline = headlineKey === undefined ? null : details.find((d) => d.key === headlineKey)!.value;

  let paid: PolicyRow["paid"] = null;
  if (policy.premiumLink !== null) {
    const account = premiums.accountNames?.get(policy.premiumLink.accountId) ?? "a removed category";
    const where = policy.premiumLink.keyword ? `${account} · “${policy.premiumLink.keyword}”` : account;
    const found = premiums.paid?.get(policy.id);
    if (found === undefined) paid = { total: unknown("Wallet payments could not be read"), detail: where };
    else if (found.count === 0) paid = { total: unknown("No matching payment yet"), detail: `Nothing yet in ${where}` };
    else {
      const parts = [plural(found.count, "payment", "payments")];
      if (found.lastPaidOn !== null) parts.push(`last ${displayDate(found.lastPaidOn)}`);
      if (found.skippedOtherCurrency > 0) parts.push(`${found.skippedOtherCurrency} in another currency not counted`);
      parts.push(where);
      paid = { total: rupee(found.total), detail: parts.join(" · ") };
    }
  }

  return {
    insurerId: findInsurer(policy.insurerId)?.id ?? null,
    category: spec?.label ?? KIND_LABELS[policy.kind],
    sumLabel: spec?.sumLabel ?? "Sum insured",
    headline,
    identifiers: IDENTIFIER_KEYS.flatMap((key) => details.filter((d) => d.key === key)).map(({ label, value }) => ({ label, value })),
    details: details.filter((d) => d.key !== headlineKey && !IDENTIFIER_KEYS.includes(d.key)).map(({ label, value }) => ({ label, value })),
    paid,
    payments: [...(premiums.paid?.get(policy.id)?.payments ?? [])].reverse().map((leg) => ({
      id: leg.postingId, on: displayDate(leg.on), note: leg.description,
      amount: rupee(leg.amount.abs()), refund: leg.amount.isNegative,
    })),
    link: policy.premiumLink === null ? null : { accountId: policy.premiumLink.accountId, keyword: policy.premiumLink.keyword },
  };
}

const SPEND_ORDER: readonly CoverKind[] = ["HEALTH", "TERM_LIFE", "PERSONAL_ACCIDENT", "MOTOR", "HOME", "OTHER"];

/**
 * Money spent on premiums — read from Wallet expenses the owner linked, by kind.
 * A view of spending only: nothing here is an asset or reaches net worth.
 * Only reporting-currency payments are summed; others are never converted.
 */
export function spendSummary(
  policies: readonly InsurancePolicy[],
  paid: ReadonlyMap<string, PremiumsPaid> | undefined,
  today: CalendarDate,
): SpendSummary | null {
  const linked = policies.filter((policy) => policy.premiumLink !== null);
  if (linked.length === 0) return null;
  const fy = FinancialYear.containing(today);
  const yearLabel = `${today.year}`;
  const fyLabel = `FY ${fy.startYear}-${String(fy.endYear).slice(-2)}`;
  if (paid === undefined) {
    const none = unknown("Wallet payments could not be read");
    return { yearLabel, fyLabel, rows: [], total: { label: "All insurance", thisYear: none, financialYear: none, allTime: none } };
  }
  const reporting = Currency.reporting;
  const zero = () => ({ year: Money.zero(reporting), fy: Money.zero(reporting), all: Money.zero(reporting) });
  const byKind = new Map<CoverKind, ReturnType<typeof zero>>();
  const total = zero();
  for (const policy of linked) {
    const found = paid.get(policy.id);
    if (found === undefined) continue;
    const acc = byKind.get(policy.kind) ?? zero();
    byKind.set(policy.kind, acc);
    for (const leg of found.payments) {
      if (!leg.amount.currency.equals(reporting) || leg.on.isAfter(today)) continue;
      const year = leg.on.year === today.year;
      const inFy = fy.contains(leg.on);
      for (const bucket of [acc, total]) {
        bucket.all = bucket.all.plus(leg.amount);
        if (year) bucket.year = bucket.year.plus(leg.amount);
        if (inFy) bucket.fy = bucket.fy.plus(leg.amount);
      }
    }
  }
  const row = (label: string, b: ReturnType<typeof zero>): SpendRow => ({ label, thisYear: rupee(b.year), financialYear: rupee(b.fy), allTime: rupee(b.all) });
  const rows = SPEND_ORDER.filter((kind) => byKind.has(kind)).map((kind) => row(KIND_LABELS[kind], byKind.get(kind)!));
  return { yearLabel, fyLabel, rows, total: row("All insurance", total) };
}
