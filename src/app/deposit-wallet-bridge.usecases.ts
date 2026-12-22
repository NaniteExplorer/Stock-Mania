/**
 * Wallet → deposit payments (deposit-wallet-sync.md steps 3–4).
 *
 * Runs after every Wallet sync. Each live Wallet transfer into a deposit account that
 * no deposit record uses yet becomes one: a dated contribution (PPF/EPF/NPS) or a paid
 * instalment (RD). The ledger transfer is the Wallet sync's; this only adopts it, so
 * no money moves twice. An NPS Tier I deposit with a split sends its share on to the
 * Tier II deposit as an ordinary Tier I → Tier II contribution.
 *
 * Deleting or editing the record in Wallet tombstones its transfer; the adopted
 * record then stops counting by itself (link liveness), and a split made for it is
 * reversed here on the next run.
 */
import { Err, Ok, type AppError, type Clock, type Result, type UserId } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import { AccountId, type AccountRepository } from "@/domain/accounts";
import { EmployeeProvidentFund, NationalPensionSystem, PublicProvidentFund, RecurringDeposit, type DepositStore } from "@/domain/deposits";
import { TERMINAL_KINDS, depositEventKey, type DepositEventStore } from "@/domain/deposit-events";
import { financialYearOf, type SchemeContributionStore } from "@/domain/scheme-contribution";
import {
  planWalletDepositPayments,
  walletInterestKey,
  walletRowKey,
  walletSplitRequestKey,
  type BridgeAction,
  type BridgeDeposit,
  type DepositWalletBridgeStore,
} from "@/domain/deposit-wallet-bridge";
import type { DeleteSchemeContribution, RecordSchemeContributions } from "./lending.usecases";
import { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { ValidationError } from "@/core/kernel";

export interface LinkWalletDepositPaymentsOutput {
  readonly linked: number;
  readonly split: number;
  readonly unsplit: number;
  /** Phase 2: Wallet income records adopted as actual interest (PPF/EPF). */
  readonly interest: number;
  /** One plain sentence per payment left alone (double entry, closed deposit, …). */
  readonly problems: readonly string[];
}

export class LinkWalletDepositPayments {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly deposits: DepositStore,
    private readonly scheme: SchemeContributionStore,
    private readonly events: DepositEventStore,
    private readonly bridge: DepositWalletBridgeStore,
    private readonly recordContributions: RecordSchemeContributions,
    private readonly deleteContribution: DeleteSchemeContribution,
    private readonly clock: Clock,
  ) {}

  /**
   * Phase 2: the actions the next run would take, without applying any. Used by
   * {@link ListDepositWalletStatus} to count open problems (SKIPs) per deposit.
   */
  async dryRun(input: { userId: UserId }): Promise<BridgeAction[]> {
    return this.plan(input.userId, CalendarDate.parse(this.clock.today()));
  }

  /** What each deposit already holds, and the planner's actions for unlinked Wallet payments. */
  private async plan(userId: UserId, today: CalendarDate): Promise<BridgeAction[]> {
    const chart = await this.accounts.list(userId, { includeClosed: true });
    const loaded = await this.deposits.loadDeposits(userId, chart, today);
    const events = await this.events.listEvents(userId);
    const splits = new Map((await this.bridge.splits(userId)).map((split) => [split.accountId, split]));
    const bridgeDeposits: BridgeDeposit[] = [];
    for (const deposit of loaded) {
      const id = deposit.account.id.value;
      const mine = events.filter((event) => event.accountId.value === id);
      const ended = mine.some((event) => TERMINAL_KINDS.includes(event.kind));
      if (deposit instanceof RecurringDeposit) {
        const used = new Set(mine.filter((e) => e.kind === "INSTALMENT_PAID" || e.kind === "INSTALMENT_MISSED").map((e) => e.instalmentNo));
        const free: number[] = [];
        for (let n = 1; n <= Number(deposit.terms.months); n++) if (!used.has(n)) free.push(n);
        bridgeDeposits.push({
          accountId: id,
          name: deposit.displayName,
          kind: "RECURRING_DEPOSIT",
          ended,
          openedOn: deposit.terms.openedOn,
          instalment: deposit.terms.instalment,
          freeInstalments: free,
          existing: mine
            .filter((e) => e.kind === "INSTALMENT_PAID" && e.amount)
            .map((e) => ({ on: e.effectiveOn, amount: e.amount!, manual: e.details.source !== "WALLET", sipDueOn: null })),
        });
        continue;
      }
      if (!(deposit instanceof PublicProvidentFund || deposit instanceof EmployeeProvidentFund || deposit instanceof NationalPensionSystem)) continue;
      const kind = deposit instanceof PublicProvidentFund ? "PPF" : deposit instanceof EmployeeProvidentFund ? "EPF" : "NPS";
      const { rows } = await this.scheme.schemeRows(userId, id, kind, today);
      const split = kind === "NPS" ? splits.get(id) : undefined;
      bridgeDeposits.push({
        accountId: id,
        name: deposit.displayName,
        kind,
        ended,
        openedOn: deposit.terms.openedOn,
        split: split ? { toAccountId: split.toAccountId, share: split.share } : undefined,
        existing: rows
          .filter((row) => row.kind === "CONTRIBUTION")
          .map((row) => ({
            on: row.on,
            amount: row.amount,
            manual: !row.derived && row.source !== "WALLET",
            sipDueOn: row.derived ? row.sipDueOn : null,
          })),
      });
    }
    const payments = await this.bridge.unlinkedWalletPayments(userId, bridgeDeposits.map((deposit) => deposit.accountId));
    return planWalletDepositPayments(bridgeDeposits, payments);
  }

  private async backdateOpenings(userId: UserId, today: CalendarDate): Promise<number> {
    const chart = await this.accounts.list(userId, { includeClosed: true });
    const loaded = await this.deposits.loadDeposits(userId, chart, today);
    const schemes = loaded.filter(
      (d): d is PublicProvidentFund | EmployeeProvidentFund | NationalPensionSystem =>
        d instanceof PublicProvidentFund || d instanceof EmployeeProvidentFund || d instanceof NationalPensionSystem,
    );
    if (schemes.length === 0) return 0;
    const payments = await this.bridge.unlinkedWalletPayments(userId, schemes.map((d) => d.account.id.value));
    let moved = 0;
    for (const deposit of schemes) {
      const earliest = payments
        .filter((p) => p.accountId === deposit.account.id.value && p.amount.isPositive)
        .reduce<CalendarDate | null>((min, p) => (min === null || p.on.isBefore(min) ? p.on : min), null);
      if (earliest && earliest.isBefore(deposit.terms.openedOn)) {
        await this.deposits.updateTerms(userId, deposit.account.id, { openedOn: earliest });
        moved += 1;
      }
    }
    return moved;
  }

  async execute(input: { userId: UserId }): Promise<Result<LinkWalletDepositPaymentsOutput, AppError>> {
    const { userId } = input;
    const today = CalendarDate.parse(this.clock.today());
    const problems: string[] = [];

    // 1. A split whose Wallet payment was deleted/edited is reversed.
    let unsplit = 0;
    for (const orphan of await this.bridge.orphanSplitRows(userId)) {
      const removed = await this.deleteContribution.execute({ userId, accountId: AccountId.from(orphan.accountId), rowId: orphan.rowId });
      if (removed.ok) unsplit += 1;
      else problems.push(`A Tier II share could not be reversed: ${removed.error.message}`);
    }

    // Owner, 2026-12-22: a scheme cannot receive money before it opened, so a PPF/EPF/NPS whose linked Wallet
    // history starts earlier than its stored opening date is moved back to the first payment (never forward).
    await this.backdateOpenings(userId, today);

    // 2–3. Plan and apply.
    const actions = await this.plan(userId, today);
    let linked = 0;
    let split = 0;
    let interest = 0;
    for (const action of actions) {
      try {
        if (action.type === "SKIP") {
          problems.push(action.reason);
        } else if (action.type === "INTEREST_CREDIT") {
          // The Wallet sync already posted Income → deposit; this only adopts that
          // transaction as the FY's actual interest (no second posting).
          const zero = Money.zero(action.payment.amount.currency);
          await this.scheme.appendSchemeRow(userId, {
            accountId: action.deposit.accountId,
            kind: "INTEREST_CREDIT",
            on: action.payment.on,
            financialYear: action.financialYear,
            amount: action.payment.amount,
            employee: zero,
            employer: zero,
            voluntary: zero,
            npsScheme: null,
            units: null,
            nav: null,
            source: "WALLET",
            sipDueOn: null,
            transactionId: action.payment.transactionId,
            equityTransactionId: null,
            fromAccountId: null,
            idempotencyKey: walletInterestKey(action.deposit.accountId, action.payment.externalId),
          });
          interest += 1;
        } else if (action.type === "RD_INSTALMENT") {
          await this.events.append(userId, {
            accountId: AccountId.from(action.deposit.accountId),
            kind: "INSTALMENT_PAID",
            effectiveOn: action.payment.on,
            instalmentNo: action.instalmentNo,
            amount: action.payment.amount,
            transactionId: action.payment.transactionId,
            interestTransactionId: null,
            renewedToAccountId: null,
            details: { source: "WALLET", wallet: action.payment.externalId },
            idempotencyKey: depositEventKey.instalment(AccountId.from(action.deposit.accountId), action.instalmentNo),
          });
          linked += 1;
        } else if (action.type === "SCHEME_ROW") {
          const zero = Money.zero(action.amount.currency);
          await this.scheme.appendSchemeRow(userId, {
            accountId: action.deposit.accountId,
            kind: "CONTRIBUTION",
            on: action.payment.on,
            financialYear: financialYearOf(action.payment.on),
            amount: action.amount,
            // EPF: a Wallet payment is the owner's own share.
            employee: action.deposit.kind === "EPF" ? action.amount : zero,
            employer: zero,
            voluntary: zero,
            npsScheme: null,
            units: null,
            nav: null,
            source: "WALLET",
            sipDueOn: action.sipDueOn,
            transactionId: action.payment.transactionId,
            equityTransactionId: null,
            fromAccountId: action.payment.fromAccountId,
            idempotencyKey: walletRowKey(action.deposit.accountId, action.payment.externalId),
          });
          linked += 1;
        } else {
          const result = await this.recordContributions.execute({
            userId,
            accountId: AccountId.from(action.toAccountId),
            fromAccountId: AccountId.from(action.fromAccountId),
            source: "WALLET",
            requestKey: walletSplitRequestKey(action.payment.transactionId),
            drafts: [{
              kind: "CONTRIBUTION",
              on: action.payment.on,
              amount: action.amount,
              employee: Money.zero(action.amount.currency),
              employer: Money.zero(action.amount.currency),
              voluntary: Money.zero(action.amount.currency),
              npsScheme: null,
              units: null,
              nav: null,
              sipDueOn: null,
            }],
          });
          if (result.ok) split += 1;
          else problems.push(`Tier II share of ${action.payment.on.toISO()} could not be recorded: ${result.error.message}`);
        }
      } catch (error) {
        problems.push(`A Wallet payment of ${action.payment.on.toISO()} could not be linked: ${error instanceof Error ? error.message : "unknown error"}`);
      }
    }
    return Ok({ linked, split, unsplit, interest, problems });
  }
}

/** Phase 2 read model: how a deposit stands with Wallet. */
export interface DepositWalletStatus {
  readonly accountId: string;
  /** The linked Wallet account's name (several sources joined with ", "), or null. */
  readonly walletAccountName: string | null;
  /** Live records adopted from Wallet: scheme CONTRIBUTION rows + RD paid instalments. */
  readonly walletPayments: number;
  /** ISO date of the latest of those, or null. */
  readonly lastWalletOn: string | null;
  /** SKIPs the planner would report now (a dry run of the next sync), for this deposit. */
  readonly problems: number;
}

/**
 * One status per deposit the user holds (every kind; FDs simply show zeros).
 * `problems` comes from a dry run of {@link LinkWalletDepositPayments} — the same
 * reads a sync does, no writes.
 */
export class ListDepositWalletStatus {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly deposits: DepositStore,
    private readonly bridge: DepositWalletBridgeStore,
    private readonly linker: LinkWalletDepositPayments,
    private readonly clock: Clock,
  ) {}

  async execute(input: { userId: UserId }): Promise<Result<DepositWalletStatus[], AppError>> {
    const today = CalendarDate.parse(this.clock.today());
    const chart = await this.accounts.list(input.userId, { includeClosed: true });
    const [loaded, links, stats, actions] = await Promise.all([
      this.deposits.loadDeposits(input.userId, chart, today),
      this.bridge.walletLinks(input.userId),
      this.bridge.walletPaymentStats(input.userId),
      this.linker.dryRun({ userId: input.userId }),
    ]);
    const names = new Map<string, string[]>();
    for (const link of links) names.set(link.koshAccountId, [...(names.get(link.koshAccountId) ?? []), link.walletAccountName]);
    const statsBy = new Map(stats.map((stat) => [stat.accountId, stat]));
    const problems = new Map<string, number>();
    for (const action of actions) {
      if (action.type === "SKIP") problems.set(action.payment.accountId, (problems.get(action.payment.accountId) ?? 0) + 1);
    }
    return Ok(
      loaded.map((deposit) => {
        const id = deposit.account.id.value;
        const stat = statsBy.get(id);
        return {
          accountId: id,
          walletAccountName: names.get(id)?.join(", ") ?? null,
          walletPayments: stat?.count ?? 0,
          lastWalletOn: stat?.lastOn?.toISO() ?? null,
          problems: problems.get(id) ?? 0,
        };
      }),
    );
  }
}

/** Sets or clears an NPS Tier I deposit's Tier II share for synced payments. */
export class SetDepositSplit {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly deposits: DepositStore,
    private readonly bridge: DepositWalletBridgeStore,
  ) {}

  async execute(input: { userId: UserId; accountId: AccountId; toAccountId: AccountId | null; percent: string | null }): Promise<Result<{ set: boolean }, AppError>> {
    const chart = await this.accounts.list(input.userId, { includeClosed: false });
    const loaded = await this.deposits.loadDeposits(input.userId, chart);
    const from = loaded.find((deposit) => deposit.account.id.equals(input.accountId));
    if (!(from instanceof NationalPensionSystem) || from.terms.tier !== "TIER_I") {
      return Err(new ValidationError("Only an NPS Tier I deposit can send a share to Tier II."));
    }
    if (!input.toAccountId || !input.percent) {
      await this.bridge.saveSplit(input.userId, input.accountId.value, null);
      return Ok({ set: false });
    }
    const to = loaded.find((deposit) => deposit.account.id.equals(input.toAccountId!));
    if (!(to instanceof NationalPensionSystem) || to.terms.tier !== "TIER_II") {
      return Err(new ValidationError("Choose an NPS Tier II deposit.", { splitToAccountId: ["Not a Tier II deposit"] }));
    }
    const value = Number(input.percent);
    if (!Number.isFinite(value) || value <= 0 || value >= 100) {
      return Err(new ValidationError("Tier II share must be more than 0 and less than 100%.", { splitPercent: ["Between 0 and 100"] }));
    }
    await this.bridge.saveSplit(input.userId, input.accountId.value, { toAccountId: input.toAccountId.value, share: Percentage.of(input.percent) });
    return Ok({ set: true });
  }
}

/** Every NPS Tier I → Tier II split setting, for the deposits page. */
export class ListDepositSplits {
  constructor(private readonly bridge: DepositWalletBridgeStore) {}

  async execute(input: { userId: UserId }) {
    return Ok(await this.bridge.splits(input.userId));
  }
}
