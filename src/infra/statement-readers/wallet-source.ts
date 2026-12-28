/**
 * Wallet (BudgetBakers) as a pulled statement source.
 *
 * A strategy beside the file readers: it turns Wallet's accounts and records
 * into the same normalised `StatementMovement` rows a PDF/CSV reader produces,
 * grouped per mapped Kosh account, plus the removals a mutable source needs.
 * The shared pipeline (`PostPullSource`) stages, categorises and posts them.
 *
 * Diff decisions come from the pure engine in `src/domain/wallet-sync.ts`;
 * an edit is detected by the shared import fingerprint (what the ledger stores).
 */
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Count, Ordinal } from "@/core/units";
import { AccountId } from "@/domain/accounts";
import {
  fingerprintOf,
  type PullSourceBatch,
  type PullSourceCapabilities,
  type PullSourceRun,
  type RowDirection,
  type StatementMovement,
} from "@/domain/banking";
import {
  holdRemovals,
  planSync,
  type LocalWalletEntry,
  type PlannedEntry,
  type UnsignedEntry,
  type WalletAccount,
  type WalletRecord,
} from "@/domain/wallet-sync";
import { WalletCategoryMapper } from "@/domain/wallet-category-mapper";
import type { PullSource } from "./types";

export interface WalletSourceInput {
  readonly accounts: readonly WalletAccount[];
  readonly records: readonly WalletRecord[];
  /** Live transactions already posted from Wallet (externalId prefix "wallet"). */
  readonly local: readonly { transactionId: string; externalId: string; fingerprint: string | null }[];
  /** Wallet account id → Kosh account id. */
  readonly mapping: ReadonlyMap<string, string>;
  /** `Equity:Opening Balances`, for the once-only opening entry. */
  readonly openingAccountId: string | null;
  /** Owner explicitly confirmed the held removals: bypass the mass-removal guard once. */
  readonly applyHeldRemovals?: boolean;
  /** Kosh accounts that are liabilities (amendment 2026-12-25: liability opening sign). */
  readonly liabilityAccountIds?: ReadonlySet<string>;
  /**
   * Ledger account code → id for the targets {@link WalletCategoryMapper} may name
   * (earned-income-and-wallet-reclassification.md). Absent: every category row is
   * left to the keyword categoriser, as before.
   */
  readonly categoryAccounts?: ReadonlyMap<string, string>;
}

export interface WalletSourceOutput {
  readonly run: PullSourceRun;
  readonly created: number;
  readonly replaced: number;
  readonly removed: number;
  readonly unchanged: number;
  readonly skippedUnmapped: number;
  /** Set when the mass-removal guard held this run's removals. */
  readonly removalsHeld: string | null;
  /** How many removals the guard held back (0 when none). */
  readonly heldRemovalCount: number;
}

const CAPABILITIES: PullSourceCapabilities = { mutable: true, externalIdPrefix: "wallet" };

const isNegative = (decimal: string) => decimal.trim().startsWith("-");
const directionOf = (entry: UnsignedEntry): RowDirection => (isNegative(entry.amount) ? "DEBIT" : "CREDIT");
const moneyOf = (entry: UnsignedEntry): Money =>
  Money.fromRupees(entry.amount.trim().replace(/^-/, ""), Currency.of(entry.currencyCode));

/** The same fingerprint staging computes for this row, so diff and ledger agree. */
export function walletFingerprint(entry: UnsignedEntry): string {
  return fingerprintOf({
    accountId: AccountId.from(entry.koshAccountId),
    date: CalendarDate.parse(entry.date),
    amount: moneyOf(entry),
    direction: directionOf(entry),
    description: entry.narration,
    occurrence: entry.occurrence,
  });
}

/**
 * Amendment 2026-12-25 (liability opening sign): a liability opening is posted
 * with occurrence 1 instead of 0. Occurrence is part of the fingerprint but is
 * never shown, so a legacy (inverted) opening's fingerprint differs and the
 * normal replace path repairs it once; the description stays clean and asset
 * openings do not churn.
 */
export const LIABILITY_OPENING_OCCURRENCE = Ordinal(1);
function postedOccurrence(entry: UnsignedEntry, liabilities: ReadonlySet<string>): Ordinal {
  return entry.counter.via === "opening" && liabilities.has(entry.koshAccountId)
    ? LIABILITY_OPENING_OCCURRENCE
    : entry.occurrence;
}

/**
 * Wallet's own category → ledger treatment. A balance-sheet target (transit,
 * receivable) becomes the row's counterpart; an income/expense target its
 * classification. Unmapped categories, or targets the user's chart lacks, change
 * nothing. Neither is part of the fingerprint, so already-posted rows do not churn.
 */
function categoryRouting(
  entry: PlannedEntry,
  mapper: WalletCategoryMapper,
  accounts: ReadonlyMap<string, string> | undefined,
): Pick<StatementMovement, "counterpart" | "classification"> {
  if (!accounts || entry.counter.via !== "category") return {};
  const category = entry.counter.categoryName;
  const note = category && entry.narration.endsWith(` · ${category}`)
    ? entry.narration.slice(0, -(category.length + 3))
    : category && entry.narration === category ? "" : entry.narration;
  const decision = mapper.map({ category, note });
  const code = decision.targetCodes.find((candidate) => accounts.has(candidate));
  const accountId = code ? accounts.get(code) : undefined;
  if (!accountId) return {};
  return decision.balanceSheet
    ? { counterpart: { accountId: AccountId.from(accountId) } }
    : { classification: { accountId: AccountId.from(accountId), because: decision.because } };
}

function counterpartOf(entry: PlannedEntry, openingAccountId: string | null): StatementMovement["counterpart"] {
  const counter = entry.counter;
  if (counter.via === "account") return { accountId: AccountId.from(counter.koshAccountId) };
  if (counter.via === "transit") return { accountId: null };
  if (counter.via === "opening") return { accountId: openingAccountId ? AccountId.from(openingAccountId) : null };
  return null;
}

export class WalletSource implements PullSource<WalletSourceInput, WalletSourceOutput> {
  readonly id = "wallet";
  readonly capabilities = CAPABILITIES;

  constructor(private readonly categories: WalletCategoryMapper = new WalletCategoryMapper()) {}

  read(input: WalletSourceInput): WalletSourceOutput {
    const local: LocalWalletEntry[] = input.local.map((entry) => ({
      externalId: entry.externalId,
      transactionId: entry.transactionId,
      signature: entry.fingerprint,
    }));
    const mapping = new Map(input.mapping);
    const liabilities = input.liabilityAccountIds ?? new Set<string>();
    const plan = planSync(
      { accounts: input.accounts, records: input.records },
      local,
      mapping,
      { signature: (entry) => walletFingerprint({ ...entry, occurrence: postedOccurrence(entry, liabilities) }) },
    );
    // An opening with nowhere to post (no equity account) is not staged.
    let create = plan.create.filter((entry) => entry.counter.via !== "opening" || input.openingAccountId);
    // Same for a refreshed opening: keep the old one rather than park the new one in transit.
    const replace = plan.replace.filter((pair) => pair.next.counter.via !== "opening" || input.openingAccountId);
    const remoteMapped = input.records.filter((record) => mapping.has(record.accountId)).length;
    const removalsHeld = input.applyHeldRemovals ? null : holdRemovals(plan, local, Count(remoteMapped));
    const heldIds = new Set(removalsHeld ? plan.remove.map((e) => e.externalId) : []);
    create = create.filter((entry) => {
      const record = input.records.find((r) => `wallet:${r.id}` === entry.externalId);
      return !record?.transfer?.mirrorRecordId || !heldIds.has(`wallet:${record.transfer.mirrorRecordId}`);
    });
    const toPost = [...create, ...replace.map((pair) => pair.next)];

    const byAccount = new Map<string, PlannedEntry[]>();
    for (const entry of toPost) {
      byAccount.set(entry.koshAccountId, [...(byAccount.get(entry.koshAccountId) ?? []), entry]);
    }
    const names = new Map(input.accounts.map((account) => [account.id, account.name]));
    const walletNamesByKosh = new Map<string, string[]>();
    for (const [walletId, koshId] of mapping) walletNamesByKosh.set(koshId, [...(walletNamesByKosh.get(koshId) ?? []), names.get(walletId) ?? "account"]);

    const batches: PullSourceBatch[] = [...byAccount].map(([koshAccountId, entries]) => {
      const sorted = [...entries].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      const rows: StatementMovement[] = sorted.map((entry, index) => ({
        rowIndex: Ordinal(index),
        date: CalendarDate.parse(entry.date),
        description: entry.narration,
        reference: null,
        externalId: entry.externalId,
        amount: moneyOf(entry),
        direction: directionOf(entry),
        balanceAfter: null,
        occurrence: postedOccurrence(entry, liabilities),
        raw: JSON.stringify({ source: "wallet", externalId: entry.externalId, walletAccountId: entry.walletAccountId, walletAccountName: entry.walletAccountId ? names.get(entry.walletAccountId) : null }),
        counterpart: counterpartOf(entry, input.openingAccountId),
        ...categoryRouting(entry, this.categories, input.categoryAccounts),
      }));
      const walletName = (walletNamesByKosh.get(koshAccountId) ?? ["account"]).join(" + ");
      return {
        accountId: AccountId.from(koshAccountId),
        label: `Wallet sync — ${walletName}`,
        statement: { rows, problems: [] },
      };
    });

    const removals = removalsHeld ? [] : plan.remove;
    const remove = [...replace.map((pair) => pair.old), ...removals].map((entry) => ({
      transactionId: entry.transactionId,
      externalId: entry.externalId,
    }));

    return {
      run: { capabilities: CAPABILITIES, remove, batches },
      created: create.length,
      replaced: replace.length,
      removed: removals.length,
      unchanged: plan.unchanged,
      skippedUnmapped: plan.skippedUnmapped,
      removalsHeld,
      heldRemovalCount: removalsHeld ? plan.remove.length : 0,
    };
  }
}

export const walletSource = new WalletSource();
