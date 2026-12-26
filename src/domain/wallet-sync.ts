/**
 * Wallet (BudgetBakers) sync — the pure diff engine.
 *
 * Given what Wallet holds now, what Kosh already imported from it, and which
 * Wallet account feeds which Kosh account, decide what to create, what to
 * replace (an edited record: the old transaction is removed through the audited
 * path and a new one posted — never mutated in place) and what to remove.
 * No I/O; categories are resolved later by the use case (keywords, never AI).
 *
 * Spec: _architecture/requirements/wallet-sync.md.
 */
import { Count, Ordinal } from "@/core/units";

export interface WalletAccount {
  readonly id: string;
  readonly name: string;
  readonly accountType: string;
  readonly archived: boolean;
  readonly currencyCode: string;
  /** Signed decimal strings in major units ("-8946.00"). */
  readonly initial: string;
  readonly currentBalance: string;
  readonly creditBalance: string | null;
  readonly balanceMode: string | null;
}

export interface WalletTransferLeg {
  readonly transferId: string;
  readonly mirrorRecordId: string | null;
  readonly mirrorAccountId: string | null;
}

export interface WalletRecord {
  readonly id: string;
  readonly accountId: string;
  readonly note: string;
  /** Signed decimal, major units: negative = money out of `accountId`. */
  readonly amount: string;
  readonly currencyCode: string;
  /** UTC ISO instant as Wallet returns it. */
  readonly recordDate: string;
  readonly recordType: string;
  readonly categoryName: string | null;
  readonly updatedAt: string;
  readonly transfer: WalletTransferLeg | null;
}

/** A live Kosh transaction that came from Wallet. */
export interface LocalWalletEntry {
  readonly externalId: string;
  readonly transactionId: string;
  /** The signature stored when it was posted (see {@link PlannedEntry.signature}). */
  readonly signature: string | null;
}

/** The other side of a planned posting. */
export type WalletCounter =
  | { readonly via: "category"; readonly categoryName: string | null }
  | { readonly via: "account"; readonly koshAccountId: string }
  | { readonly via: "transit" }
  | { readonly via: "opening" };

export interface PlannedEntry {
  readonly walletAccountId?: string;
  readonly externalId: string;
  readonly koshAccountId: string;
  /** Signed decimal: positive = money into `koshAccountId`. Never zero. */
  readonly amount: string;
  readonly currencyCode: string;
  /** YYYY-MM-DD in the owner's zone. */
  readonly date: string;
  readonly narration: string;
  readonly counter: WalletCounter;
  /** 0-based index among identical (account, date, amount, narration) entries, by externalId. */
  readonly occurrence: Ordinal;
  /** Wallet's own updatedAt, null for an opening entry. */
  readonly updatedAt: string | null;
  /** Content signature; a different value on the next sync means "edited". */
  readonly signature: string;
}

export interface WalletSyncPlan {
  readonly create: readonly PlannedEntry[];
  readonly replace: readonly { readonly old: LocalWalletEntry; readonly next: PlannedEntry }[];
  readonly remove: readonly LocalWalletEntry[];
  readonly unchanged: Count;
  readonly skippedUnmapped: Count;
  readonly skippedZero: Count;
}

export const WALLET_RECORD_PREFIX = "wallet:";
export const WALLET_OPENING_PREFIX = "wallet-opening:";

export const walletRecordExternalId = (recordId: string): string => WALLET_RECORD_PREFIX + recordId;
export const walletOpeningExternalId = (accountId: string): string => WALLET_OPENING_PREFIX + accountId;

/** IST by default: Wallet stores the instant, the owner thinks in local days. */
const IST_OFFSET_MS = 330 * 60_000;
export function walletLocalDate(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso.slice(0, 10);
  return new Date(at + IST_OFFSET_MS).toISOString().slice(0, 10);
}

const isZero = (decimal: string): boolean => !/[1-9]/.test(decimal);
const isNegative = (decimal: string): boolean => decimal.trim().startsWith("-");

function narrationOf(record: WalletRecord): string {
  const note = record.note.trim();
  const category = record.categoryName?.trim() ?? "";
  if (note && category) return `${note} · ${category}`;
  return note || category || "Wallet record";
}

export type UnsignedEntry = Omit<PlannedEntry, "signature">;

/**
 * Default signature: every field that matters, updatedAt included. Production
 * passes the shared import fingerprint instead (what the ledger stores), so an
 * edit is detected by content: amount, date, note/category, account, occurrence.
 */
export function defaultSignature(entry: UnsignedEntry): string {
  return JSON.stringify([
    entry.koshAccountId,
    entry.amount,
    entry.currencyCode,
    entry.date,
    entry.narration,
    entry.counter,
    entry.occurrence,
    entry.updatedAt,
  ]);
}

/**
 * Which counter a record posts against, or null when the record is covered by
 * its mirror leg (the incoming side of a transfer between two mapped accounts).
 */
function counterFor(
  record: WalletRecord,
  mapping: ReadonlyMap<string, string>,
): WalletCounter | null {
  const transfer = record.transfer;
  if (!transfer) return { via: "category", categoryName: record.categoryName };
  const mirrorKosh = transfer.mirrorAccountId ? mapping.get(transfer.mirrorAccountId) : undefined;
  if (!mirrorKosh) return { via: "transit" };
  if (mirrorKosh === mapping.get(record.accountId)) return null;
  // Both legs mapped: one Kosh transfer, keyed by the outgoing leg.
  return isNegative(record.amount) ? { via: "account", koshAccountId: mirrorKosh } : null;
}

export function planSync(
  remote: { readonly accounts: readonly WalletAccount[]; readonly records: readonly WalletRecord[] },
  local: readonly LocalWalletEntry[],
  mapping: ReadonlyMap<string, string>,
  options: { readonly signature?: (entry: UnsignedEntry) => string } = {},
): WalletSyncPlan {
  const sign = options.signature ?? defaultSignature;
  const unsigned: Omit<UnsignedEntry, "occurrence">[] = [];
  let skippedUnmapped = 0;
  let skippedZero = 0;
  const remoteIds = new Set<string>();
  const recordAccount = new Map<string, string>();

  for (const record of remote.records) {
    remoteIds.add(record.id);
    recordAccount.set(record.id, record.accountId);
    const koshAccountId = mapping.get(record.accountId);
    if (!koshAccountId) {
      skippedUnmapped += 1;
      continue;
    }
    const counter = counterFor(record, mapping);
    if (!counter) continue;
    if (isZero(record.amount)) {
      skippedZero += 1;
      continue;
    }
    const base = {
      walletAccountId: record.accountId,
      externalId: walletRecordExternalId(record.id),
      koshAccountId,
      amount: record.amount,
      currencyCode: record.currencyCode,
      date: walletLocalDate(record.recordDate),
      narration: counter.via === "account"
        ? `${narrationOf(record)} ? Transfer to ${remote.accounts.find((a) => a.id === record.transfer?.mirrorAccountId)?.name ?? "linked account"}`
        : narrationOf(record),
      counter,
      updatedAt: record.updatedAt,
    };
    unsigned.push(base);
  }
  const planned = withOccurrences(unsigned).map((entry) => ({ ...entry, signature: sign(entry) }));

  // Opening balances: one per mapped account, keyed by walletOpeningExternalId.
  // Amendment 2026-12-25: an opening follows the same rules as any synced entry.
  // A changed signature (initial edited in Wallet) → replace (reversal + new
  // entry, never edited in place); initial now zero → removal through the normal
  // removal path, so the mass-removal hold still applies; same signature → no-op.
  const earliest = new Map<string, string>();
  for (const entry of planned) {
    const seen = earliest.get(entry.koshAccountId);
    if (!seen || entry.date < seen) earliest.set(entry.koshAccountId, entry.date);
  }
  const localByExternal = new Map(local.map((entry) => [entry.externalId, entry]));
  const openings: PlannedEntry[] = [];
  const openingReplace: { old: LocalWalletEntry; next: PlannedEntry }[] = [];
  const openingRemove: LocalWalletEntry[] = [];
  let openingUnchanged = 0;
  for (const account of remote.accounts) {
    const koshAccountId = mapping.get(account.id);
    if (!koshAccountId) continue; // unmapped: leave whatever was imported alone
    const externalId = walletOpeningExternalId(account.id);
    const existing = localByExternal.get(externalId);
    if (isZero(account.initial)) {
      if (existing) openingRemove.push(existing);
      continue;
    }
    const first = earliest.get(koshAccountId);
    const base = {
      walletAccountId: account.id,
      externalId,
      koshAccountId,
      amount: account.initial,
      currencyCode: account.currencyCode,
      date: first ? dayBefore(first) : "2000-01-01",
      narration: `Opening balance from Wallet (${account.name}; ${account.id})`,
      counter: { via: "opening" } as const,
      occurrence: Ordinal(0),
      updatedAt: null,
    };
    const next = { ...base, signature: sign(base) };
    if (!existing) openings.push(next);
    else if (existing.signature === next.signature) openingUnchanged += 1;
    else openingReplace.push({ old: existing, next });
  }

  const create: PlannedEntry[] = [...openings];
  const replace: { old: LocalWalletEntry; next: PlannedEntry }[] = [...openingReplace];
  let unchanged = openingUnchanged;
  const plannedIds = new Set<string>();
  for (const entry of planned) {
    plannedIds.add(entry.externalId);
    const existing = localByExternal.get(entry.externalId);
    if (!existing) create.push(entry);
    else if (existing.signature === entry.signature) unchanged += 1;
    else replace.push({ old: existing, next: entry });
  }

  const remove: LocalWalletEntry[] = [...openingRemove];
  for (const entry of local) {
    if (!entry.externalId.startsWith(WALLET_RECORD_PREFIX)) continue;
    if (plannedIds.has(entry.externalId)) continue;
    const recordId = entry.externalId.slice(WALLET_RECORD_PREFIX.length);
    // Gone from Wallet entirely → deleted there.
    if (!remoteIds.has(recordId)) {
      remove.push(entry);
      continue;
    }
    // Still in Wallet on a mapped account but no longer planned under this key
    // (e.g. a transit leg now covered by its mapped mirror) → superseded.
    const account = recordAccount.get(recordId);
    if (account && mapping.has(account)) remove.push(entry);
    // Otherwise its account was unmapped: leave what was imported alone.
  }

  return { create, replace, remove, unchanged: Count(unchanged), skippedUnmapped: Count(skippedUnmapped), skippedZero: Count(skippedZero) };
}

/**
 * Mass-removal guard (QA R1). A truncated or empty answer from Wallet looks
 * exactly like "the owner deleted everything". Removals are held when they
 * would take out more than half of what Wallet posted before, or when Wallet
 * returned no records for the mapped accounts while Kosh holds some.
 * Returns the reason to hold, or null when removals may proceed.
 */
export function holdRemovals(
  plan: WalletSyncPlan,
  local: readonly LocalWalletEntry[],
  remoteMappedRecords: Count,
): string | null {
  if (plan.remove.length === 0) return null;
  const posted = local.filter((entry) => entry.externalId.startsWith(WALLET_RECORD_PREFIX)).length;
  if (remoteMappedRecords === 0 && posted > 0) {
    return `Wallet returned no records for the linked accounts; ${plan.remove.length} removal(s) held. Nothing was deleted.`;
  }
  if (plan.remove.length * 2 > posted) {
    return `Wallet's answer would remove ${plan.remove.length} of ${posted} synced transactions (over half); removals held for safety. Nothing was deleted.`;
  }
  return null;
}

function withOccurrences(entries: readonly Omit<UnsignedEntry, "occurrence">[]): UnsignedEntry[] {
  const sorted = [...entries].sort((a, b) => (a.externalId < b.externalId ? -1 : a.externalId > b.externalId ? 1 : 0));
  const seen = new Map<string, number>();
  return sorted.map((entry) => {
    const key = [entry.koshAccountId, entry.date, entry.amount, entry.narration.toLowerCase()].join("|");
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    return { ...entry, occurrence: Ordinal(occurrence) };
  });
}

function dayBefore(date: string): string {
  const at = Date.parse(`${date}T00:00:00Z`);
  return new Date(at - 86_400_000).toISOString().slice(0, 10);
}

/* ═══ Partial-failure retry (wallet-sync-partial-retry.md) ═══════════════ */

/**
 * How many runs of one Wallet revision may end with retryable problems before
 * the revision is recorded as done anyway ("gave up"). The scheduler interval
 * is the backoff between attempts; there is no extra timer (D3, D8).
 */
export const MAX_REV_ATTEMPTS = 3;

/**
 * Retry state for one Wallet revision, stored inside `wallet_links.last_result`
 * (JSON) so no migration is needed (D1). `lastRev` keeps meaning "last revision
 * fully done"; while this is held and not `gaveUp`, the revision is retried.
 */
export interface WalletRevRetry {
  readonly rev: string;
  readonly attempts: number;
  readonly firstFailedAt: string;
  readonly lastFailedAt: string;
  readonly gaveUp: boolean;
  /** The retryable problems of the latest attempt, already redacted, at most 20. */
  readonly reasons: readonly string[];
}

/** Problems split by who can resolve them (D2). Pure. */
export interface ClassifiedWalletProblems {
  /** May be transient: holds the revision for a bounded retry. */
  readonly retryable: readonly string[];
  /** Only the owner can resolve these: never hold the revision; shown as "needs your attention". */
  readonly needsUser: readonly string[];
  /** Retried on their own path (deposit links): never hold the revision. */
  readonly deferred: readonly string[];
}

/**
 * Classifies one run's problems from structured flags only — never by message
 * text (an "already recorded" duplicate is not a problem once import posting
 * recognises it, and a message can change wording). Unknown pipeline problems
 * default to retryable, bounded by {@link MAX_REV_ATTEMPTS}.
 */
export function classifyWalletProblems(input: {
  readonly pipelineOk: boolean;
  readonly pipelineError: string | null;
  readonly pipelineProblems: readonly string[];
  /** The subset of `pipelineProblems` the pipeline flagged as needing the owner. */
  readonly pipelineNeedsUser: readonly string[];
  readonly trackedProblem: string | null;
  readonly removalsHeld: string | null;
  readonly depositProblems: readonly string[];
}): ClassifiedWalletProblems {
  const needsUser: string[] = [];
  const retryable: string[] = [];
  if (input.removalsHeld) needsUser.push(input.removalsHeld);
  if (input.trackedProblem) retryable.push(input.trackedProblem);
  if (!input.pipelineOk) retryable.push(input.pipelineError ?? "Wallet entries could not be added.");
  else {
    const flagged = [...input.pipelineNeedsUser];
    for (const problem of input.pipelineProblems) {
      const at = flagged.indexOf(problem);
      if (at >= 0) {
        flagged.splice(at, 1);
        needsUser.push(problem);
      } else retryable.push(problem);
    }
  }
  return { retryable, needsUser, deferred: [...input.depositProblems] };
}

/**
 * The retry state after a run of `rev` (D3). `null` when nothing retryable is
 * left. Attempts count up for the same revision and reset for a new one; a run
 * after a give-up (only a forced "Retry now" reaches one) starts over.
 */
export function nextRetryState(
  previous: WalletRevRetry | null | undefined,
  rev: string,
  retryable: readonly string[],
  now: Date,
): WalletRevRetry | null {
  if (retryable.length === 0) return null;
  const continuing = previous && previous.rev === rev && !previous.gaveUp ? previous : null;
  const attempts = (continuing?.attempts ?? 0) + 1;
  return {
    rev,
    attempts,
    firstFailedAt: continuing?.firstFailedAt ?? now.toISOString(),
    lastFailedAt: now.toISOString(),
    gaveUp: attempts >= MAX_REV_ATTEMPTS,
    reasons: retryable.slice(0, 20),
  };
}

/** Reads a stored retry state defensively: an old or malformed `last_result` has none. */
export function storedRetry(lastResult: unknown): WalletRevRetry | null {
  if (!lastResult || typeof lastResult !== "object") return null;
  const retry = (lastResult as { retry?: unknown }).retry;
  if (!retry || typeof retry !== "object") return null;
  const r = retry as Partial<WalletRevRetry>;
  if (typeof r.rev !== "string" || typeof r.attempts !== "number" || typeof r.gaveUp !== "boolean") return null;
  return {
    rev: r.rev,
    attempts: r.attempts,
    firstFailedAt: typeof r.firstFailedAt === "string" ? r.firstFailedAt : "",
    lastFailedAt: typeof r.lastFailedAt === "string" ? r.lastFailedAt : "",
    gaveUp: r.gaveUp,
    reasons: Array.isArray(r.reasons) ? r.reasons.filter((x): x is string => typeof x === "string") : [],
  };
}
