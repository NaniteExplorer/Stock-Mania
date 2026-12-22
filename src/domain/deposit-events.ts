/**
 * Deposit lifecycle events (deposits redesign, slice 2).
 *
 * An append-only record of what happened to a deposit after it was opened:
 * closed early, matured, renewed, an RD instalment paid or missed. A deposit's
 * status is **derived** from these events (RULES §1: derived, never stored), so
 * there is no status column to drift from the facts.
 *
 * Every event that moves money names the ledger transaction(s) that moved it.
 * The event itself never carries a balance; the ledger stays the only record of
 * money.
 */

import type { UserId } from "@/core/kernel";
import type { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import type { AccountId } from "@/domain/accounts";

export const DEPOSIT_EVENT_KINDS = [
  "CLOSED_EARLY",
  "MATURED",
  "RENEWED",
  "INSTALMENT_PAID",
  "INSTALMENT_MISSED",
  /**
   * Slice 2b (R1): written on the OLD FD right after a renewal opens the new,
   * still-unfunded FD; `renewedToAccountId` names it. A retry after a failed batch
   * reuses exactly that account. Not terminal and moves no money.
   */
  "RENEWAL_PENDING",
] as const;
export type DepositEventKind = (typeof DEPOSIT_EVENT_KINDS)[number];

/** Kinds that end a deposit's life. At most one live terminal event per deposit. */
export const TERMINAL_KINDS: readonly DepositEventKind[] = ["CLOSED_EARLY", "MATURED", "RENEWED"];

export type DepositStatus = "ACTIVE" | "MATURITY_DUE" | "MATURED" | "CLOSED" | "RENEWED";

export interface DepositEvent {
  readonly id: string;
  readonly accountId: AccountId;
  readonly kind: DepositEventKind;
  readonly effectiveOn: CalendarDate;
  /** RD instalment number (1-based) for INSTALMENT_* events. */
  readonly instalmentNo: number | null;
  /** The money that moved (proceeds, instalment), when any did. */
  readonly amount: Money | null;
  /** The transfer that moved the money. */
  readonly transactionId: string | null;
  /** The interest income (or clawback charge) posted with it, when any. */
  readonly interestTransactionId: string | null;
  /** RENEWED only: the new deposit's account. */
  readonly renewedToAccountId: AccountId | null;
  /** Inputs used for the calculation (rates, penalty), for audit. JSON object. */
  readonly details: Readonly<Record<string, string>>;
  readonly idempotencyKey: string;
}

export type NewDepositEvent = Omit<DepositEvent, "id">;

export interface DepositEventStore {
  /** Live (not tombstoned) events for the user, optionally one deposit. */
  listEvents(userId: UserId, accountId?: AccountId): Promise<readonly DepositEvent[]>;
  findByIdempotencyKey(userId: UserId, key: string): Promise<DepositEvent | null>;
  append(userId: UserId, event: NewDepositEvent): Promise<DepositEvent>;
  /** Slice 2b: tombstones one live event (a correction; never a hard delete). */
  tombstone(userId: UserId, eventId: string): Promise<void>;
  /** How many tombstoned rows a key has had — a re-post's fingerprint generation. */
  tombstonedCount(userId: UserId, key: string): Promise<number>;
}

/** Deterministic keys: the same request twice maps to the same event. */
export const depositEventKey = {
  terminal: (accountId: AccountId) => `deposit:${accountId.value}:terminal`,
  instalment: (accountId: AccountId, n: number) => `deposit:${accountId.value}:instalment:${n}`,
  renewalTarget: (accountId: AccountId) => `deposit:${accountId.value}:renewal-target`,
} as const;

/**
 * The status a deposit's events imply.
 *
 * `maturesOn` lets an un-actioned deposit past its date show MATURITY_DUE rather
 * than pretending to still be active.
 */
export function deriveDepositStatus(
  events: readonly DepositEvent[],
  maturesOn: CalendarDate | null,
  asOf: CalendarDate,
): DepositStatus {
  const terminal = events.find((event) => TERMINAL_KINDS.includes(event.kind));
  if (terminal?.kind === "CLOSED_EARLY") return "CLOSED";
  if (terminal?.kind === "MATURED") return "MATURED";
  if (terminal?.kind === "RENEWED") return "RENEWED";
  if (maturesOn && asOf.isOnOrAfter(maturesOn)) return "MATURITY_DUE";
  return "ACTIVE";
}

/** RD instalment numbers by state, from the events. */
export function instalmentStates(events: readonly DepositEvent[]): { paid: Set<number>; missed: Set<number> } {
  const paid = new Set<number>();
  const missed = new Set<number>();
  for (const event of events) {
    if (event.instalmentNo === null) continue;
    if (event.kind === "INSTALMENT_PAID") paid.add(event.instalmentNo);
    if (event.kind === "INSTALMENT_MISSED") missed.add(event.instalmentNo);
  }
  return { paid, missed };
}

/** Which lifecycle actions the UI may offer. */
export interface DepositActions {
  readonly closeEarly: boolean;
  readonly markMatured: boolean;
  readonly renew: boolean;
  /** RD: the next instalment that is neither paid nor missed and is due, or null. */
  readonly nextInstalment: number | null;
  /**
   * RD (slice 2b): every due instalment with no PAID or MISSED record, oldest
   * first. Unrecorded means unpaid — these are overdue and earn nothing.
   */
  readonly overdue: readonly number[];
}

export function availableDepositActions(input: {
  kind: "FIXED_DEPOSIT" | "RECURRING_DEPOSIT";
  status: DepositStatus;
  /** RD only: instalments due by today. */
  dueInstalments?: readonly number[];
  events?: readonly DepositEvent[];
  /** RD: auto-debited instalments are paid, so none is ever overdue. */
  autoDebit?: boolean;
}): DepositActions {
  const open = input.status === "ACTIVE" || input.status === "MATURITY_DUE";
  let overdue: number[] = [];
  // Overdue unpaid instalments stay payable after maturity until a terminal event.
  // Auto-debit RDs have no overdue: due instalments count as paid unless marked missed.
  if (input.kind === "RECURRING_DEPOSIT" && open && !input.autoDebit) {
    const { paid, missed } = instalmentStates(input.events ?? []);
    overdue = (input.dueInstalments ?? []).filter((n) => !paid.has(n) && !missed.has(n));
  }
  return {
    closeEarly: input.status === "ACTIVE",
    markMatured: input.status === "MATURITY_DUE",
    renew: input.kind === "FIXED_DEPOSIT" && input.status === "MATURITY_DUE" && open,
    nextInstalment: overdue[0] ?? null,
    overdue,
  };
}
