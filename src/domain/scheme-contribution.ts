/**
 * Dated PPF / EPF / NPS contributions (deposits slice 3) — pure domain.
 *
 * A row is one payment, an opening balance, an EPF passbook year total or a
 * skipped SIP due date. SIP rows are *derived*: every due date up to today counts
 * as paid (like an auto-debit RD) unless a stored row confirms, edits or skips it.
 *
 * No double count: a PASSBOOK_YEAR row (and every legacy FY row) is the whole of
 * that FY, so dated CONTRIBUTION rows (stored or derived) inside that FY are left
 * out of the totals. Opening balances never count toward any yearly limit.
 */
import type { UserId } from "@/core/kernel";
import { type Currency, Money } from "@/core/money";
import { Quantity, UnitPrice } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import type { NpsScheme, NpsTier } from "@/domain/deposits";
import { EPF_TAXABLE_OWN_THRESHOLD, NPS_TIER1_YEAR_MIN, PPF_MULTIPLE, PPF_YEAR_MAX, PPF_YEAR_MIN } from "@/domain/scheme-limits";

export type SchemeKind = "PPF" | "EPF" | "NPS";
/**
 * INTEREST_CREDIT: an actual interest credit (passbook / Wallet income record). It is
 * never a contribution: excluded from contribution totals, limits, SIP matching and
 * the passbook no-double-count rule; it only replaces the estimated interest of its FY.
 */
export type SchemeRowKind = "CONTRIBUTION" | "OPENING_BALANCE" | "PASSBOOK_YEAR" | "SIP_SKIP" | "INTEREST_CREDIT";
export type SchemeRowSource = "MANUAL" | "SIP" | "BACKFILL" | "IMPORT" | "WALLET";

export interface SchemeRow {
  /** Null for a derived (assumed-paid) SIP row. */
  readonly id: string | null;
  readonly kind: SchemeRowKind;
  readonly on: CalendarDate;
  readonly financialYear: string;
  /** Total paid in: PPF/NPS amount; EPF employee + employer + VPF. */
  readonly amount: Money;
  readonly employee: Money;
  readonly employer: Money;
  readonly voluntary: Money;
  readonly npsScheme: NpsScheme | null;
  readonly units: Quantity | null;
  readonly nav: UnitPrice | null;
  readonly source: SchemeRowSource;
  readonly sipDueOn: CalendarDate | null;
  readonly transactionId: string | null;
  readonly equityTransactionId: string | null;
  readonly fromAccountId: string | null;
  /** True for a SIP due date assumed paid and not yet stored. */
  readonly derived: boolean;
}

/** A regular contribution plan, stored on deposit_terms (sip_day + sip_json). */
export interface SipPlan {
  readonly startOn: CalendarDate;
  /** 1–28 recommended; 29–31 clamp to the month end. */
  readonly day: number;
  /** PPF/NPS: the amount. EPF: ignored (the three shares are used). */
  readonly amount: Money;
  readonly employee: Money;
  readonly employer: Money;
  readonly voluntary: Money;
  readonly fromAccountId: string | null;
  readonly npsScheme: NpsScheme | null;
  /** Optional last due date (a SIP that was stopped). */
  readonly endOn: CalendarDate | null;
  /**
   * AUTO (default): due dates up to today count as paid ("auto · assumed") until
   * the user records, edits or skips them. MANUAL: nothing is assumed; only
   * recorded rows count. WALLET: like MANUAL (nothing assumed) — the linked Wallet
   * account's records are the source. Stored in sip_json; absent = AUTO.
   */
  readonly mode: SipMode;
  /** Absent in older sip_json = MONTHLY. */
  readonly frequency: SipFrequency;
}

export type SipMode = "AUTO" | "MANUAL" | "WALLET";
export const SIP_MODES: readonly SipMode[] = ["AUTO", "MANUAL", "WALLET"];

/** True when the mode derives assumed-paid rows (only AUTO does). */
export const sipDerivesRows = (mode: SipMode): boolean => mode === "AUTO";

/** A row the user is about to save (before it has an id or a transaction). */
export interface SchemeDraft {
  readonly kind: Exclude<SchemeRowKind, "SIP_SKIP">;
  readonly on: CalendarDate;
  /** PASSBOOK_YEAR: the FY label it totals; otherwise derived from `on`. */
  readonly financialYear?: string;
  readonly amount: Money;
  readonly employee: Money;
  readonly employer: Money;
  readonly voluntary: Money;
  readonly npsScheme: NpsScheme | null;
  readonly units: Quantity | null;
  readonly nav: UnitPrice | null;
  readonly sipDueOn: CalendarDate | null;
}

export const financialYearOf = (date: CalendarDate): string => FinancialYear.containing(date).label;

/** The FY label a draft belongs to. */
export const draftYear = (draft: SchemeDraft): string => draft.financialYear ?? financialYearOf(draft.on);

/** EPF total of the three shares; PPF/NPS the amount itself. */
export function draftTotal(kind: SchemeKind, draft: Pick<SchemeDraft, "amount" | "employee" | "employer" | "voluntary">): Money {
  return kind === "EPF" ? draft.employee.plus(draft.employer).plus(draft.voluntary) : draft.amount;
}

/**
 * The part of a draft the user paid from their own pocket: PPF/NPS amount, EPF
 * employee + VPF. The EPF employer share is never the user's money.
 */
export function ownShare(kind: SchemeKind, draft: Pick<SchemeDraft, "amount" | "employee" | "employer" | "voluntary">): Money {
  return kind === "EPF" ? draft.employee.plus(draft.voluntary) : draft.amount;
}

/** Monthly dates on `day` (clamped to the month end) from `start` to `end`, inclusive. */
export function monthlyDates(start: CalendarDate, end: CalendarDate, day: number, frequency: SipFrequency = "MONTHLY"): CalendarDate[] {
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new TypeError("Day of month must be 1 to 31.");
  const step = FREQUENCY_MONTHS[frequency];
  if (!step) throw new TypeError("Unknown frequency.");
  const out: CalendarDate[] = [];
  let year = start.year;
  let month = start.month;
  // The first date is the first `day` on or after start; later ones step by the frequency.
  if (CalendarDate.of(year, month, Math.min(day, CalendarDate.daysInMonth(year, month))).isBefore(start)) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  for (let guard = 0; guard < 1200; guard += 1) {
    const date = CalendarDate.of(year, month, Math.min(day, CalendarDate.daysInMonth(year, month)));
    if (date.isAfter(end)) break;
    out.push(date);
    month += step;
    while (month > 12) {
      month -= 12;
      year += 1;
    }
  }
  return out;
}

/** How often a regular contribution falls due. Stored in sip_json; absent = MONTHLY. */
export type SipFrequency = "MONTHLY" | "QUARTERLY" | "HALF_YEARLY" | "YEARLY";
export const SIP_FREQUENCIES: readonly SipFrequency[] = ["MONTHLY", "QUARTERLY", "HALF_YEARLY", "YEARLY"];
export const FREQUENCY_MONTHS: Readonly<Record<SipFrequency, number>> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 };

/** SIP due dates up to `today` (and the plan's end, if any). */
export function sipDueDates(plan: SipPlan, today: CalendarDate): CalendarDate[] {
  const end = plan.endOn && plan.endOn.isBefore(today) ? plan.endOn : today;
  return monthlyDates(plan.startOn, end, plan.day, plan.frequency);
}

/**
 * The SIP rows assumed paid: every due date up to today that no live stored row
 * confirms, edits or skips (matched on `sipDueOn`).
 */
export function deriveSipRows(kind: SchemeKind, plan: SipPlan, stored: readonly SchemeRow[], today: CalendarDate): SchemeRow[] {
  if (!sipDerivesRows(plan.mode)) return [];
  const handled = new Set(stored.filter((row) => row.sipDueOn && row.kind !== "INTEREST_CREDIT").map((row) => row.sipDueOn!.toISO()));
  const zero = Money.zero(plan.amount.currency);
  return sipDueDates(plan, today)
    .filter((date) => !handled.has(date.toISO()))
    .map((date) => {
      const employee = kind === "EPF" ? plan.employee : zero;
      const employer = kind === "EPF" ? plan.employer : zero;
      const voluntary = kind === "EPF" ? plan.voluntary : zero;
      const amount = kind === "EPF" ? employee.plus(employer).plus(voluntary) : plan.amount;
      return {
        id: null,
        kind: "CONTRIBUTION" as const,
        on: date,
        financialYear: financialYearOf(date),
        amount,
        employee,
        employer,
        voluntary,
        npsScheme: kind === "NPS" ? plan.npsScheme : null,
        units: null,
        nav: null,
        source: "SIP" as const,
        sipDueOn: date,
        transactionId: null,
        equityTransactionId: null,
        fromAccountId: plan.fromAccountId,
        derived: true,
      };
    });
}

export interface ScheduleInput {
  readonly kind: SchemeKind;
  readonly start: CalendarDate;
  readonly end: CalendarDate;
  readonly day: number;
  readonly amount: Money;
  readonly employee?: Money;
  readonly employer?: Money;
  readonly voluntary?: Money;
  readonly npsScheme?: NpsScheme | null;
  readonly frequency?: SipFrequency;
}

/** Backfill: one editable draft per due date (monthly by default) between start and end. */
export function generateSchedule(input: ScheduleInput): SchemeDraft[] {
  if (input.end.isBefore(input.start)) throw new TypeError("The end date is before the start date.");
  const zero = Money.zero(input.amount.currency);
  const employee = input.kind === "EPF" ? input.employee ?? zero : zero;
  const employer = input.kind === "EPF" ? input.employer ?? zero : zero;
  const voluntary = input.kind === "EPF" ? input.voluntary ?? zero : zero;
  const amount = input.kind === "EPF" ? employee.plus(employer).plus(voluntary) : input.amount;
  return monthlyDates(input.start, input.end, input.day, input.frequency ?? "MONTHLY").map((on) => ({
    kind: "CONTRIBUTION" as const,
    on,
    amount,
    employee,
    employer,
    voluntary,
    npsScheme: input.kind === "NPS" ? input.npsScheme ?? null : null,
    units: null,
    nav: null,
    sipDueOn: null,
  }));
}

/** A draft as a row, for folding into totals before it is saved. */
export function draftAsRow(draft: SchemeDraft, source: SchemeRowSource = "MANUAL"): SchemeRow {
  return {
    id: null,
    kind: draft.kind,
    on: draft.on,
    financialYear: draftYear(draft),
    amount: draft.amount,
    employee: draft.employee,
    employer: draft.employer,
    voluntary: draft.voluntary,
    npsScheme: draft.npsScheme,
    units: draft.units,
    nav: draft.nav,
    source,
    sipDueOn: draft.sipDueOn,
    transactionId: null,
    equityTransactionId: null,
    fromAccountId: null,
    derived: false,
  };
}

/**
 * The rows that count: skips and interest credits dropped, and dated contributions inside an FY that
 * has a passbook total dropped (the total already covers them).
 */
export function effectiveRows(rows: readonly SchemeRow[]): SchemeRow[] {
  const passbookYears = new Set(rows.filter((row) => row.kind === "PASSBOOK_YEAR").map((row) => row.financialYear));
  return rows.filter((row) => {
    if (row.kind === "SIP_SKIP" || row.kind === "INTEREST_CREDIT") return false;
    if (row.kind === "CONTRIBUTION" && passbookYears.has(row.financialYear)) return false;
    return true;
  });
}

export interface YearTotal {
  readonly financialYear: string;
  readonly amount: Money;
  readonly employee: Money;
  readonly employer: Money;
  readonly voluntary: Money;
}

/** FY totals of contributions (opening balances excluded). Input should be effective rows. */
export function yearTotals(rows: readonly SchemeRow[], currency = rows[0]?.amount.currency): Map<string, YearTotal> {
  const out = new Map<string, YearTotal>();
  if (!currency) return out;
  const zero = Money.zero(currency);
  for (const row of rows) {
    if (row.kind === "OPENING_BALANCE" || row.kind === "SIP_SKIP" || row.kind === "INTEREST_CREDIT") continue;
    const prev = out.get(row.financialYear) ?? { financialYear: row.financialYear, amount: zero, employee: zero, employer: zero, voluntary: zero };
    out.set(row.financialYear, {
      financialYear: row.financialYear,
      amount: prev.amount.plus(row.amount),
      employee: prev.employee.plus(row.employee),
      employer: prev.employer.plus(row.employer),
      voluntary: prev.voluntary.plus(row.voluntary),
    });
  }
  return out;
}

/**
 * Actual interest per FY: the sum of live INTEREST_CREDIT rows (Wallet and manual
 * figures for the same FY add up). Empty when there are none.
 */
export function actualInterestByFinancialYear(rows: readonly SchemeRow[]): Map<string, Money> {
  const out = new Map<string, Money>();
  for (const row of rows) {
    if (row.kind !== "INTEREST_CREDIT" || row.derived) continue;
    const prev = out.get(row.financialYear);
    out.set(row.financialYear, prev ? prev.plus(row.amount) : row.amount);
  }
  return out;
}

export interface ValidationOutcome {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

export interface ValidationContext {
  readonly kind: SchemeKind;
  readonly today: CalendarDate;
  readonly openedOn: CalendarDate;
  readonly npsTier?: NpsTier;
  /** Stored and derived rows already on the account. */
  readonly existing: readonly SchemeRow[];
}

const rupees = (money: Money) => money.toString();

/**
 * Checks drafts against the scheme rules. Errors refuse the save; warnings are
 * shown and the save may go ahead.
 *
 * Refused: amount ≤ 0, a date after today, a contribution before the account
 * opened, a PPF year over ₹1.5L. Warned: a PPF amount not a multiple of ₹50, a
 * finished PPF year under ₹500, a finished NPS Tier I year under ₹1,000, an EPF
 * year where employee + VPF exceeds ₹2.5L, a duplicate date in one batch, a dated
 * row inside a year that already has a passbook total.
 */
export function validateDrafts(drafts: readonly SchemeDraft[], ctx: ValidationContext): ValidationOutcome {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { kind, today } = ctx;
  if (drafts.length === 0) errors.push("Add at least one row.");

  const seen = new Set<string>();
  const passbookYears = new Set(
    [...ctx.existing, ...drafts.map((draft) => draftAsRow(draft))].filter((row) => row.kind === "PASSBOOK_YEAR").map((row) => row.financialYear),
  );
  drafts.forEach((draft, index) => {
    const label = `Row ${index + 1} (${draft.on.toISO()})`;
    const total = draftTotal(kind, draft);
    if (!total.isPositive) errors.push(`${label}: the amount must be more than zero.`);
    if (kind === "EPF" && (draft.employee.isNegative || draft.employer.isNegative || draft.voluntary.isNegative)) {
      errors.push(`${label}: EPF shares cannot be negative.`);
    }
    if (draft.on.isAfter(today)) errors.push(`${label}: the date is in the future.`);
    if (draft.kind === "CONTRIBUTION" && draft.on.isBefore(ctx.openedOn)) {
      errors.push(`${label}: before the account opened on ${ctx.openedOn.toISO()}.`);
    }
    if (kind === "PPF" && draft.kind === "CONTRIBUTION" && total.isPositive && total.minor % PPF_MULTIPLE.minor !== 0n) {
      warnings.push(`${label}: PPF deposits are normally in multiples of ${rupees(PPF_MULTIPLE)}.`);
    }
    if (kind === "EPF" && draft.employer.isGreaterThan(draft.employee) && draft.employee.isPositive) {
      warnings.push(`${label}: the employer share is larger than the employee share.`);
    }
    if (draft.kind === "CONTRIBUTION" && passbookYears.has(draftYear(draft))) {
      warnings.push(`${label}: ${draftYear(draft)} already has a passbook total, so this row is not added on top.`);
    }
    const key = `${draft.kind}:${draft.on.toISO()}:${draft.npsScheme ?? ""}`;
    if (draft.kind === "CONTRIBUTION" && seen.has(key)) warnings.push(`${label}: the same date appears twice.`);
    seen.add(key);
  });

  const touched = new Set(drafts.map(draftYear));
  const totals = yearTotals(effectiveRows([...ctx.existing, ...drafts.map((draft) => draftAsRow(draft))]));
  const currentYear = financialYearOf(today);
  for (const year of [...touched].sort()) {
    const total = totals.get(year);
    if (!total) continue;
    const finished = year < currentYear;
    if (kind === "PPF") {
      if (total.amount.isGreaterThan(PPF_YEAR_MAX)) {
        errors.push(`${year}: PPF total ${rupees(total.amount)} is over the ${rupees(PPF_YEAR_MAX)} yearly limit — the excess earns nothing.`);
      } else if (finished && total.amount.isLessThan(PPF_YEAR_MIN)) {
        warnings.push(`${year}: PPF total ${rupees(total.amount)} is under the ${rupees(PPF_YEAR_MIN)} minimum; the account is treated as discontinued.`);
      }
    }
    if (kind === "NPS" && (ctx.npsTier ?? "TIER_I") === "TIER_I" && finished && total.amount.isLessThan(NPS_TIER1_YEAR_MIN)) {
      warnings.push(`${year}: NPS Tier I total ${rupees(total.amount)} is under the ${rupees(NPS_TIER1_YEAR_MIN)} yearly minimum; the account may be frozen.`);
    }
    if (kind === "EPF") {
      const own = total.employee.plus(total.voluntary);
      if (own.isGreaterThan(EPF_TAXABLE_OWN_THRESHOLD)) {
        warnings.push(`${year}: employee + VPF ${rupees(own)} is over ${rupees(EPF_TAXABLE_OWN_THRESHOLD)}; interest on the excess is taxable.`);
      }
    }
  }
  return { errors, warnings };
}

/** NPS: units per scheme from the rows, and whether any money row has no units yet. */
export function npsUnitsFromRows(rows: readonly SchemeRow[]): { units: Map<NpsScheme, Quantity>; pending: boolean; cost: Money | null } {
  const units = new Map<NpsScheme, Quantity>();
  let pending = false;
  let cost: Money | null = null;
  for (const row of effectiveRows(rows)) {
    cost = cost ? cost.plus(row.amount) : row.amount;
    if (row.units && row.npsScheme) {
      units.set(row.npsScheme, (units.get(row.npsScheme) ?? Quantity.fromString("0")).plus(row.units));
    } else {
      pending = true;
    }
  }
  return { units, pending, cost };
}

/** The idempotency key for a stored row: account + kind + date + discriminator. */
export function schemeRowKey(accountId: string, draft: Pick<SchemeDraft, "kind" | "on" | "npsScheme" | "sipDueOn" | "financialYear">, nonce: string): string {
  const due = draft.sipDueOn ? `sip:${draft.sipDueOn.toISO()}` : "";
  return `scheme:${accountId}:${draft.kind}:${draft.financialYear ?? ""}:${draft.on.toISO()}:${draft.npsScheme ?? ""}:${due}:${nonce}`;
}

/* ═══ Persistence port ════════════════════════════════════════════════ */

/** A row to insert, built once its transactions have ids. */
export interface NewSchemeRow {
  readonly accountId: string;
  readonly kind: SchemeRowKind;
  readonly on: CalendarDate;
  readonly financialYear: string;
  readonly amount: Money;
  readonly employee: Money;
  readonly employer: Money;
  readonly voluntary: Money;
  readonly npsScheme: NpsScheme | null;
  readonly units: Quantity | null;
  readonly nav: UnitPrice | null;
  readonly source: SchemeRowSource;
  readonly sipDueOn: CalendarDate | null;
  readonly transactionId: string | null;
  readonly equityTransactionId: string | null;
  readonly fromAccountId: string | null;
  readonly idempotencyKey: string;
}

/** The SIP history: segments, each from its start to its end (or open). */
export interface SipConfig {
  readonly segments: readonly SipPlan[];
}

/** The id prefix of a legacy deposit_contributions FY row surfaced as a passbook year. */
export const LEGACY_ROW_PREFIX = "legacy:";

export interface SchemeAccountRows {
  /** Stored rows (legacy FY rows as PASSBOOK_YEAR), plus derived SIP rows; oldest first. */
  readonly rows: readonly SchemeRow[];
  readonly sip: SipConfig | null;
}

export interface SchemeContributionStore {
  /** Live rows per account (links to undone transactions are dropped) with SIP rows derived to `asOf`. */
  schemeRows(userId: UserId, accountId: string, kind: SchemeKind, asOf: CalendarDate): Promise<SchemeAccountRows>;
  findSchemeRow(userId: UserId, id: string): Promise<(SchemeRow & { accountId: string }) | null>;
  /** A row that moves no money (a SIP skip). One insert: atomic on its own. */
  appendSchemeRow(userId: UserId, row: NewSchemeRow): Promise<void>;
  /** Tombstones a row with no live money (a skip, or a legacy FY row). Throws when it is not live. */
  tombstoneSchemeRow(userId: UserId, id: string): Promise<void>;
  saveSip(userId: UserId, accountId: string, sip: SipConfig | null): Promise<void>;
}

/** SIP segments → derived rows across all segments. */
export function deriveSipConfigRows(kind: SchemeKind, sip: SipConfig | null, stored: readonly SchemeRow[], today: CalendarDate): SchemeRow[] {
  if (!sip) return [];
  const out: SchemeRow[] = [];
  for (const plan of sip.segments) out.push(...deriveSipRows(kind, plan, [...stored, ...out], today));
  return out.sort((a, b) => a.on.compareTo(b.on));
}

/** Serialises a SIP config for deposit_terms.sip_json (minor units as strings). */
export function sipToJson(sip: SipConfig): string {
  return JSON.stringify({
    segments: sip.segments.map((plan) => ({
      startOn: plan.startOn.toISO(),
      endOn: plan.endOn?.toISO() ?? null,
      day: plan.day,
      currency: plan.amount.currency.code,
      amount: plan.amount.minor.toString(),
      employee: plan.employee.minor.toString(),
      employer: plan.employer.minor.toString(),
      voluntary: plan.voluntary.minor.toString(),
      fromAccountId: plan.fromAccountId,
      npsScheme: plan.npsScheme,
      mode: plan.mode,
      frequency: plan.frequency,
    })),
  });
}

export function sipFromJson(json: string | null, currencyOf: (code: string) => Currency): SipConfig | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as { segments?: Record<string, unknown>[] };
    const segments = (parsed.segments ?? []).map((raw) => {
      const currency = currencyOf(String(raw.currency ?? "INR"));
      const money = (key: string) => Money.fromMinor(BigInt(String(raw[key] ?? "0")), currency);
      return {
        startOn: CalendarDate.parse(String(raw.startOn)),
        endOn: raw.endOn ? CalendarDate.parse(String(raw.endOn)) : null,
        day: Number(raw.day),
        amount: money("amount"),
        employee: money("employee"),
        employer: money("employer"),
        voluntary: money("voluntary"),
        fromAccountId: raw.fromAccountId ? String(raw.fromAccountId) : null,
        npsScheme: (raw.npsScheme as NpsScheme | null) ?? null,
        mode: (raw.mode === "MANUAL" || raw.mode === "WALLET" ? raw.mode : "AUTO") as SipMode,
        frequency: (SIP_FREQUENCIES.includes(raw.frequency as SipFrequency) ? raw.frequency : "MONTHLY") as SipFrequency,
      };
    });
    return segments.length > 0 ? { segments } : null;
  } catch {
    return null;
  }
}

/**
 * Changes the SIP from a date forward: the open segment ends the day before
 * `from`, and the new plan (if any) starts on `from`. Past due dates keep the
 * amounts they had.
 */
export function changeSip(current: SipConfig | null, from: CalendarDate, next: Omit<SipPlan, "startOn" | "endOn"> | null): SipConfig | null {
  const kept = (current?.segments ?? [])
    .filter((plan) => plan.startOn.isBefore(from))
    .map((plan) => (plan.endOn && plan.endOn.isBefore(from) ? plan : { ...plan, endOn: from.plusDays(-1) }));
  const segments = next ? [...kept, { ...next, startOn: from, endOn: null }] : kept;
  return segments.length > 0 ? { segments } : null;
}

/** The SIP segment in force on a date, if any. */
export function activeSip(sip: SipConfig | null, on: CalendarDate): SipPlan | null {
  return sip?.segments.find((plan) => plan.startOn.isOnOrBefore(on) && (!plan.endOn || plan.endOn.isOnOrAfter(on))) ?? null;
}
