/**
 * Wallet → deposit payments — the pure planner.
 *
 * The Wallet sync already posts a transfer AXIS → deposit for a Wallet account the
 * owner linked to a deposit. Deposits are valued from their own records, though
 * (PPF/EPF/NPS dated contribution rows, RD paid-instalment events), so each such
 * transfer must also become one of those records. This decides which, with no I/O.
 *
 * Plan: _architecture/requirements/deposit-wallet-sync.md step 3.
 */
import { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import type { CalendarDate } from "@/core/time";
import type { UserId } from "@/core/kernel";
import { FinancialYear } from "@/core/time";

export type BridgeDepositKind = "RECURRING_DEPOSIT" | "PPF" | "EPF" | "NPS";

/** A Wallet transfer into a deposit account that no deposit record uses yet. */
export interface WalletDepositPayment {
  readonly transactionId: string;
  /** The Wallet record's external id (`wallet:<record id>`). */
  readonly externalId: string;
  readonly accountId: string;
  readonly on: CalendarDate;
  readonly amount: Money;
  /** The account the money left (AXIS, …), from the transfer's other leg. */
  readonly fromAccountId: string | null;
  /**
   * Phase 2: the other leg is an INCOME account — an interest credit recorded in
   * Wallet, not money the owner paid in.
   */
  readonly fromIncome: boolean;
}

/** A record the deposit already holds, used to spot a payment also entered by hand. */
export interface ExistingDepositEntry {
  readonly on: CalendarDate;
  readonly amount: Money;
  /** Entered by hand (or SIP/backfill), as opposed to adopted from Wallet. */
  readonly manual: boolean;
  /** A SIP date assumed paid and not yet stored: a Wallet payment confirms it. */
  readonly sipDueOn: CalendarDate | null;
}

export interface BridgeDeposit {
  readonly accountId: string;
  readonly name: string;
  readonly kind: BridgeDepositKind;
  readonly existing: readonly ExistingDepositEntry[];
  /** RD: the fixed instalment, and the instalment numbers still free, in order. */
  readonly instalment?: Money;
  readonly freeInstalments?: readonly number[];
  /** NPS Tier I: the share of each payment that belongs to the Tier II deposit. */
  readonly split?: { readonly toAccountId: string; readonly share: Percentage };
  /** Closed, matured or renewed: takes no more payments. */
  readonly ended: boolean;
  /** The deposit's opening date: an earlier Wallet payment is held back until the date is corrected. */
  readonly openedOn?: CalendarDate;
}

export type BridgeAction =
  | {
      readonly type: "SCHEME_ROW";
      readonly payment: WalletDepositPayment;
      readonly deposit: BridgeDeposit;
      /** The part that stays with this deposit (all of it unless split). */
      readonly amount: Money;
      readonly sipDueOn: CalendarDate | null;
    }
  | {
      readonly type: "SPLIT";
      readonly payment: WalletDepositPayment;
      readonly fromAccountId: string;
      readonly toAccountId: string;
      readonly amount: Money;
    }
  | { readonly type: "RD_INSTALMENT"; readonly payment: WalletDepositPayment; readonly deposit: BridgeDeposit; readonly instalmentNo: number }
  /** PPF/EPF: an interest credit from Wallet — actual interest for its FY, never a contribution. */
  | { readonly type: "INTEREST_CREDIT"; readonly payment: WalletDepositPayment; readonly deposit: BridgeDeposit; readonly financialYear: string }
  | { readonly type: "SKIP"; readonly payment: WalletDepositPayment; readonly reason: string };

/** PPF and EPF credit interest once a year, as of 31 March. */
const isInterestCreditDay = (on: CalendarDate) => on.toISO().slice(5) === "03-31";
const sameMonth = (a: CalendarDate, b: CalendarDate) => a.toISO().slice(0, 7) === b.toISO().slice(0, 7);
const rupees = (amount: Money) => `₹${amount.toDecimalString()}`;

/**
 * One action list for every unlinked payment, oldest first so RD instalments are
 * numbered in date order. A payment matching a record already entered by hand
 * (same deposit, day and amount) is skipped and reported, never counted twice.
 */
export function planWalletDepositPayments(deposits: readonly BridgeDeposit[], payments: readonly WalletDepositPayment[]): BridgeAction[] {
  const byId = new Map(deposits.map((deposit) => [deposit.accountId, deposit]));
  const free = new Map(deposits.map((deposit) => [deposit.accountId, [...(deposit.freeInstalments ?? [])]]));
  const usedManual = new Set<ExistingDepositEntry>();
  const usedSip = new Set<string>();
  const actions: BridgeAction[] = [];
  const ordered = [...payments].sort((a, b) => a.on.toISO().localeCompare(b.on.toISO()) || a.transactionId.localeCompare(b.transactionId));

  for (const payment of ordered) {
    const deposit = byId.get(payment.accountId);
    const label = `${payment.on.toISO()} ${rupees(payment.amount)}`;
    if (!deposit) continue;
    if (!payment.amount.isPositive) {
      actions.push({ type: "SKIP", payment, reason: `${deposit.name}: ${label} is money taken out, not a payment — record withdrawals on the deposit.` });
      continue;
    }
    if (deposit.ended) {
      actions.push({ type: "SKIP", payment, reason: `${deposit.name} is closed; ${label} from Wallet was not added to it.` });
      continue;
    }
    if (deposit.openedOn && payment.on.isBefore(deposit.openedOn)) {
      actions.push({ type: "SKIP", payment, reason: `${deposit.name}: ${label} is before the deposit's opening date (${deposit.openedOn.toISO()}). Edit the deposit and set the real opening date; it will be linked on the next sync.` });
      continue;
    }
    // Root rule (owner, 2026-12-22): the owner records payments into deposits as income in Wallet, so income
    // is a payment by default. Only PPF/EPF income dated 31 March — the one day those schemes credit interest —
    // is treated as interest. RD and NPS never receive credited interest, so their income is always a payment.
    if (payment.fromIncome && (deposit.kind === "PPF" || deposit.kind === "EPF") && isInterestCreditDay(payment.on)) {
      actions.push({ type: "INTEREST_CREDIT", payment, deposit, financialYear: FinancialYear.containing(payment.on).label });
      continue;
    }
    const twin = deposit.existing.find(
      (entry) => entry.manual && !usedManual.has(entry) && entry.on.equals(payment.on) && entry.amount.equals(payment.amount),
    );
    if (twin) {
      usedManual.add(twin);
      actions.push({ type: "SKIP", payment, reason: `${deposit.name}: ${label} is in Wallet and was also entered by hand. Remove one so it is not counted twice.` });
      continue;
    }

    if (deposit.kind === "RECURRING_DEPOSIT") {
      if (deposit.instalment && !payment.amount.equals(deposit.instalment)) {
        actions.push({ type: "SKIP", payment, reason: `${deposit.name}: ${label} differs from the ${rupees(deposit.instalment)} instalment — check the Wallet record.` });
        continue;
      }
      const next = free.get(deposit.accountId)!.shift();
      if (next === undefined) {
        actions.push({ type: "SKIP", payment, reason: `${deposit.name}: every instalment is already recorded; ${label} was not added.` });
        continue;
      }
      actions.push({ type: "RD_INSTALMENT", payment, deposit, instalmentNo: next });
      continue;
    }

    let own = payment.amount;
    if (deposit.split) {
      const share = deposit.split.share.applyTo(payment.amount, "HALF_UP");
      if (share.isPositive) {
        own = payment.amount.minus(share);
        actions.push({ type: "SPLIT", payment, fromAccountId: deposit.accountId, toAccountId: deposit.split.toAccountId, amount: share });
      }
    }
    // A SIP assumed paid this month is confirmed by the Wallet payment, not doubled.
    const sip = deposit.existing.find(
      (entry) => entry.sipDueOn !== null && !usedSip.has(`${deposit.accountId}:${entry.sipDueOn.toISO()}`) && sameMonth(entry.sipDueOn, payment.on),
    );
    if (sip?.sipDueOn) usedSip.add(`${deposit.accountId}:${sip.sipDueOn.toISO()}`);
    actions.push({ type: "SCHEME_ROW", payment, deposit, amount: own, sipDueOn: sip?.sipDueOn ?? null });
  }
  return actions;
}

/** Idempotency key of the row adopted from one Wallet record. */
export const walletRowKey = (accountId: string, externalId: string) => `wallet-pay:${accountId}:${externalId}`;
/** Idempotency key of the INTEREST_CREDIT row adopted from one Wallet income record. */
export const walletInterestKey = (accountId: string, externalId: string) => `wallet-int:${accountId}:${externalId}`;
/** Request key of the Tier I → Tier II split posted for one Wallet transaction. */
export const walletSplitRequestKey = (transactionId: string) => `wallet-split:${transactionId}`;

/* ═══ Persistence port ═══ */

export interface DepositSplitSetting {
  readonly accountId: string;
  readonly toAccountId: string;
  readonly share: Percentage;
}

export interface OrphanSplitRow {
  readonly rowId: string;
  readonly accountId: string;
}

/** A live Wallet account → Kosh account mapping. */
export interface WalletAccountLink {
  readonly koshAccountId: string;
  readonly walletAccountName: string;
}

/** Per deposit: live records adopted from Wallet (scheme CONTRIBUTION rows + RD paid instalments). */
export interface WalletPaymentStats {
  readonly accountId: string;
  readonly count: number;
  readonly lastOn: CalendarDate | null;
}

export interface DepositWalletBridgeStore {
  /** Phase 2: live wallet_account_map rows (one Kosh account may have several sources). */
  walletLinks(userId: UserId): Promise<WalletAccountLink[]>;
  /** Phase 2: counts of live WALLET-source records per deposit account. */
  walletPaymentStats(userId: UserId): Promise<WalletPaymentStats[]>;
  /** Live Wallet transfers posted to these accounts that no live deposit record links. */
  unlinkedWalletPayments(userId: UserId, accountIds: readonly string[]): Promise<WalletDepositPayment[]>;
  splits(userId: UserId): Promise<DepositSplitSetting[]>;
  saveSplit(userId: UserId, accountId: string, split: { toAccountId: string; share: Percentage } | null): Promise<void>;
  /** Tier II rows made by a split whose Wallet payment was since deleted or edited. */
  orphanSplitRows(userId: UserId): Promise<OrphanSplitRow[]>;
}
