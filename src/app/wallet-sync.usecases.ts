/**
 * Wallet (BudgetBakers) sync use cases.
 *
 * Orchestration only: token handling, single-flight, change-rev skip, rate-limit
 * back-off and the settings view. Posting is NOT done here — the Wallet source
 * produces normalised rows and the shared import pipeline (`PostPullSource`)
 * stages, categorises and posts them like any statement.
 *
 * The Wallet token is opened only inside {@link SyncWallet}/{@link ConnectWallet},
 * never returned, never logged; any message stored or returned is redacted.
 * Spec: _architecture/requirements/wallet-sync.md.
 */
import { AppError, Clock, Err, Ok, Result, UserId, ValidationError } from "@/core/kernel";
import type { PullSourceRun, SourceEntryQuery } from "@/domain/banking";
import type { WalletAccount, WalletRecord, WalletRevRetry } from "@/domain/wallet-sync";
import { classifyWalletProblems, nextRetryState, storedRetry } from "@/domain/wallet-sync";
export { MAX_REV_ATTEMPTS, classifyWalletProblems, nextRetryState } from "@/domain/wallet-sync";

/* ═══ Ports ═══════════════════════════════════════════════════════════ */

export type WalletAuthKind = "personal_token" | "oauth";
export type WalletLinkStatus = "active" | "needs_reconnect" | "revoked";

export interface WalletLink {
  linkId: string;
  authKind: WalletAuthKind;
  status: WalletLinkStatus;
  /** Sealed; only a credential provider ever opens it. */
  sealedToken: string | null;
  intervalHours: number;
  lastRev: string | null;
  lastSyncAt: Date | null;
  lastResult: unknown;
  runningSince: Date | null;
  retryAfter: Date | null;
}

export interface WalletMapping {
  walletAccountId: string;
  walletAccountName: string;
  koshAccountId: string;
}

export interface WalletLinkStore {
  get(userId: UserId): Promise<WalletLink | null>;
  /** Stores a sealed personal token and marks the link active. */
  saveToken(userId: UserId, linkId: string, sealedToken: string, now: Date): Promise<void>;
  setStatus(userId: UserId, status: WalletLinkStatus, now: Date): Promise<void>;
  /** Disconnect: wipes every sealed token and marks the link revoked. Mappings are kept. */
  wipe(userId: UserId, now: Date): Promise<void>;
  setInterval(userId: UserId, hours: number, now: Date): Promise<void>;
  mappings(userId: UserId): Promise<WalletMapping[]>;
  release(userId: UserId): Promise<void>;
  mappingHistory(userId: UserId): Promise<WalletMapping[]>;
  replaceMappings(userId: UserId, mappings: readonly WalletMapping[], now: Date): Promise<void>;
  /** `koshAccountId` null = "Don't sync". Throws on a unique clash (Kosh account already linked). */
  setMapping(userId: UserId, walletAccountId: string, walletAccountName: string, koshAccountId: string | null, now: Date): Promise<void>;
  /** Atomic: true only for the caller that set `running_since` (single-flight). */
  claim(userId: UserId, now: Date, staleBefore: Date): Promise<boolean>;
  /** Always clears `running_since`. */
  finish(userId: UserId, patch: { lastRev?: string | null; lastSyncAt?: Date; lastResult: unknown; retryAfter?: Date | null }): Promise<void>;
  withAutoSync(): Promise<{ userId: string; link: WalletLink }[]>;
}

/**
 * How Wallet authenticates for a user. Personal token today; an OAuth provider
 * can replace it later without touching sync, pipeline or schema. Nothing reads
 * a token from the environment.
 */
export interface WalletCredentialProvider {
  readonly kind: WalletAuthKind;
  /** Throws {@link WalletReconnectRequiredError} when there is no usable credential. */
  getAccessToken(userId: UserId): Promise<string>;
  /** Wallet answered 401/403: mark the link needs_reconnect. */
  onUnauthorized(userId: UserId): Promise<void>;
}

/** The personal-token flavour also accepts a freshly pasted token. */
export interface PersonalTokenConnector {
  connect(userId: UserId, token: string, now: Date): Promise<void>;
}

export class WalletReconnectRequiredError extends Error {
  constructor() {
    super("Wallet needs to be connected again. Paste a new token in Settings.");
    this.name = "WalletReconnectRequiredError";
  }
}

/** What a client needs: a way to get the current access token, never the raw env. */
export type WalletTokenSource = () => Promise<string>;

export interface WalletApiPort {
  listAccounts(): Promise<{ accounts: WalletAccount[]; rev: string | null }>;
  listRecords(range: { from: Date; to: Date }): Promise<{ records: WalletRecord[]; rev: string | null }>;
}

export interface WalletSourcePort {
  read(input: {
    accounts: readonly WalletAccount[];
    records: readonly WalletRecord[];
    local: readonly { transactionId: string; externalId: string; fingerprint: string | null }[];
    mapping: ReadonlyMap<string, string>;
    openingAccountId: string | null;
    applyHeldRemovals?: boolean;
    liabilityAccountIds?: ReadonlySet<string>;
    /** Ledger code → account id for Wallet-category targets (WalletCategoryMapper). */
    categoryAccounts?: ReadonlyMap<string, string>;
  }): {
    run: PullSourceRun;
    created: number;
    replaced: number;
    removed: number;
    unchanged: number;
    skippedUnmapped: number;
    removalsHeld: string | null;
    heldRemovalCount?: number;
  };
}

export interface PullPipelinePort {
  execute(
    userId: UserId,
    run: PullSourceRun,
  ): Promise<Result<{ removed: number; refused: number; posted: number; parked: number; held: number; problems: string[]; needsUser?: string[] }, AppError>>;
}

export interface WalletLedgerPort {
  /** Seeds the chart if needed and returns `Equity:Opening Balances`. */
  openingAccountId(userId: UserId): Promise<string | null>;
  /** Open balance-sheet accounts the user may map to. */
  /** `hasTerms`: stored card or loan terms describe ONE physical card/loan, so such an account cannot hold a group. */
  mappableAccounts(userId: UserId): Promise<{ id: string; name: string; kind: string; currency: string; liability: boolean; hasTerms?: boolean }[]>;
  /** Signed in the account's own normal balance, minor units. */
  balanceMinor(userId: UserId, accountId: string): Promise<bigint>;
  /**
   * Optional: open accounts by ledger code (any type), for the Wallet category
   * targets — transit, receivables, salary, refunds. Without it Wallet categories
   * are left to the keyword categoriser.
   */
  accountIdsByCode?(userId: UserId): Promise<ReadonlyMap<string, string>>;
}

/**
 * Records of Wallet accounts of type Insurance, kept outside the ledger so a policy
 * can count its premiums (insurance-catalog.md, 2026-12-14). Never posts; never net worth.
 */
export interface WalletTrackedRecordsPort {
  /** Replaces everything stored for exactly these Wallet accounts with `records`. */
  replace(userId: UserId, walletAccountIds: readonly string[], records: readonly WalletRecord[], at: Date): Promise<void>;
  /** True when nothing is stored yet for the user, so a "no change" sync must still fill the store once. */
  isEmpty(userId: UserId): Promise<boolean>;
}

/** Wallet accounts whose records are tracked for insurance: type Insurance and not connected to a Kosh account. */
export function trackedInsuranceAccounts(accounts: readonly WalletAccount[], mapped: ReadonlySet<string>): string[] {
  return accounts.filter((a) => /insur/i.test(a.accountType) && !mapped.has(a.id)).map((a) => a.id);
}

export interface WalletSyncDeps {
  store: WalletLinkStore;
  credentials: (kind: WalletAuthKind) => WalletCredentialProvider;
  personalToken: PersonalTokenConnector;
  api: (tokens: WalletTokenSource) => WalletApiPort;
  source: WalletSourcePort;
  /** Optional: insurance-account records outside the ledger. */
  tracked?: WalletTrackedRecordsPort;
  /** `hasLiveImportsOn` scopes the history guard to the account a source leaves; without it every Wallet import blocks a move. */
  entries: SourceEntryQuery & { hasLiveImportsOn?(userId: UserId, prefix: string, accountId: string): Promise<boolean> };
  pipeline: PullPipelinePort;
  ledger: WalletLedgerPort;
  clock: Clock;
  /**
   * Optional: runs after a successful post — turns Wallet transfers into linked
   * deposit accounts into deposit payments (deposit-wallet-sync.md). Its problems are
   * reported with the sync's; it never fails the sync.
   */
  afterPost?: (userId: UserId) => Promise<{ linked: number; problems: readonly string[] }>;
}

/* ═══ Stored result ═══════════════════════════════════════════════════ */

export interface WalletAccountSnapshot {
  walletAccountId: string;
  name: string;
  type: string;
  archived: boolean;
  /** Wallet's balance (credit cards: creditBalance when present), minor units as a string. */
  balanceMinor: string;
  currency: string;
}

export interface WalletSyncResult {
  ok: boolean;
  at: string;
  created: number;
  replaced: number;
  removed: number;
  skippedUnmapped: number;
  skippedNoChange: boolean;
  held: number;
  /** Removals held back by the mass-removal guard; the owner can apply them explicitly. */
  heldRemovals?: number;
  parked: number;
  problems: string[];
  message: string | null;
  accounts: WalletAccountSnapshot[];
  /**
   * Retry state of the revision when this run ended with retryable problems
   * (wallet-sync-partial-retry D1/D3). Absent or null: nothing is being retried.
   * Carried forward by runs that do not re-attempt (skip, thrown error).
   */
  retry?: WalletRevRetry | null;
  /** Problems only the owner can resolve; they never hold the revision. */
  needsAttention?: string[];
}

export const WALLET_INTERVALS = [0, 6, 12, 24, 168] as const;
export type WalletInterval = (typeof WALLET_INTERVALS)[number];
const STALE_RUN_MS = 15 * 60_000;
const SYNC_FROM = new Date("1970-01-01T00:00:00.000Z");

/** Removes the token from any text (foreign error messages included). */
export function redact(text: string, token: string | null): string {
  return token && token.length > 0 ? text.split(token).join("[redacted]") : text;
}

function decimalToMinor(decimal: string): string {
  const negative = decimal.trim().startsWith("-");
  const [whole, fraction = ""] = decimal.trim().replace(/^-/, "").split(".");
  const minor = BigInt((whole || "0") + fraction.padEnd(2, "0").slice(0, 2));
  return (negative ? -minor : minor).toString();
}

export function snapshotOf(account: WalletAccount): WalletAccountSnapshot {
  const credit = account.balanceMode?.toLowerCase().includes("credit") && account.creditBalance !== null;
  return {
    walletAccountId: account.id,
    name: account.name,
    type: account.accountType,
    archived: account.archived,
    balanceMinor: decimalToMinor(credit ? (account.creditBalance as string) : account.currentBalance),
    currency: account.currencyCode,
  };
}

function previousAccounts(link: WalletLink | null): WalletAccountSnapshot[] {
  const result = link?.lastResult as Partial<WalletSyncResult> | null;
  return Array.isArray(result?.accounts) ? result.accounts : [];
}

function emptyResult(at: Date, accounts: WalletAccountSnapshot[]): WalletSyncResult {
  return {
    ok: true, at: at.toISOString(), created: 0, replaced: 0, removed: 0, skippedUnmapped: 0,
    skippedNoChange: false, held: 0, parked: 0, problems: [], message: null, accounts,
  };
}

const status = (error: unknown): number | null =>
  error && typeof error === "object" && "status" in error && typeof (error as { status: unknown }).status === "number"
    ? (error as { status: number }).status
    : null;
const retrySeconds = (error: unknown): number => {
  const raw = error && typeof error === "object" ? (error as { retryAfterSeconds?: unknown }).retryAfterSeconds : undefined;
  return typeof raw === "number" && raw > 0 ? raw : 60;
};

/* ═══ Use cases ═══════════════════════════════════════════════════════ */

export class ConnectWallet {
  constructor(private readonly deps: WalletSyncDeps) {}

  /** Tests the token against /accounts, then stores it sealed. The token is never echoed back. */
  async execute(input: { userId: UserId; token: string }): Promise<Result<{ accounts: number }, AppError>> {
    const token = input.token.trim();
    if (token.length < 8 || /\s/.test(token)) return Err(new ValidationError("Paste the Wallet API token exactly as issued."));
    let accounts: WalletAccount[];
    try {
      accounts = (await this.deps.api(async () => token).listAccounts()).accounts;
    } catch (error) {
      // Generic on purpose: nothing about the token (or a foreign message that
      // might quote it) is echoed. Nothing has been saved.
      void error;
      return Err(new ValidationError("Wallet did not accept that token, or could not be reached. Nothing was saved."));
    }
    const now = this.deps.clock.now();
    await this.deps.personalToken.connect(input.userId, token, now);
    await this.deps.store.finish(input.userId, {
      lastResult: { ...emptyResult(now, accounts.map(snapshotOf)), message: "Connected. Link accounts, then sync." },
    });
    return Ok({ accounts: accounts.length });
  }
}

export class DisconnectWallet {
  constructor(private readonly deps: WalletSyncDeps) {}
  /** Wipes the sealed token(s); mappings and imported transactions stay. */
  async execute(input: { userId: UserId }): Promise<Result<void, AppError>> {
    await this.deps.store.wipe(input.userId, this.deps.clock.now());
    return Ok(undefined);
  }
}

export class SetWalletInterval {
  constructor(private readonly deps: WalletSyncDeps) {}
  async execute(input: { userId: UserId; hours: number }): Promise<Result<void, AppError>> {
    if (!(WALLET_INTERVALS as readonly number[]).includes(input.hours)) {
      return Err(new ValidationError("Choose Off, 6 h, 12 h, 24 h or 7 days."));
    }
    const link = await this.deps.store.get(input.userId);
    if (!link || link.status === "revoked") return Err(new ValidationError("Connect Wallet first."));
    await this.deps.store.setInterval(input.userId, input.hours, this.deps.clock.now());
    return Ok(undefined);
  }
}

export class SetWalletMappings {
  constructor(private readonly deps: WalletSyncDeps) {}
  async execute(input: { userId: UserId; mappings: readonly { walletAccountId: string; koshAccountId: string | null }[] }): Promise<Result<void, AppError>> {
    const link = await this.deps.store.get(input.userId);
    if (!link || link.status === "revoked") return Err(new ValidationError("Connect Wallet first."));
    if (link.runningSince && this.deps.clock.now().getTime() - link.runningSince.getTime() < STALE_RUN_MS) return Err(new ValidationError("Wait for the current sync to finish before changing connections."));
    const now = this.deps.clock.now();
    if (!(await this.deps.store.claim(input.userId, now, new Date(now.getTime() - STALE_RUN_MS)))) return Err(new ValidationError("Wait for the current sync or connection save to finish."));
    try { return await this.save(input); }
    finally { await this.deps.store.release(input.userId); }
  }
  /** Live Wallet imports still posted to `accountId` (fallback: any Wallet import, conservatively). */
  private async importsOn(userId: UserId, accountId: string): Promise<boolean> {
    if (this.deps.entries.hasLiveImportsOn) return this.deps.entries.hasLiveImportsOn(userId, "wallet", accountId);
    return (await this.deps.entries.findLiveByExternalIdPrefix(userId, "wallet")).length > 0;
  }
  private async save(input: { userId: UserId; mappings: readonly { walletAccountId: string; koshAccountId: string | null }[] }): Promise<Result<void, AppError>> {
    const link = await this.deps.store.get(input.userId);
    if (!link || link.status === "revoked") return Err(new ValidationError("Connect Wallet first."));
    const wallet = new Map(previousAccounts(link).map((a) => [a.walletAccountId, a]));
    const targets = new Map((await this.deps.ledger.mappableAccounts(input.userId)).map((a) => [a.id, a]));
    const history = await this.deps.store.mappingHistory(input.userId);
    const existing = await this.deps.store.mappings(input.userId);
    if (wallet.size !== input.mappings.length || input.mappings.some((m) => !wallet.has(m.walletAccountId))) return Err(new ValidationError("The complete account list changed. Reopen connections and try again; existing links were kept."));
    const seen = new Set<string>();
    const next: WalletMapping[] = [];
    for (const mapping of input.mappings) {
      if (seen.has(mapping.walletAccountId)) return Err(new ValidationError("Each Wallet account can be selected only once."));
      seen.add(mapping.walletAccountId);
      const source = wallet.get(mapping.walletAccountId);
      if (!source) return Err(new ValidationError("A Wallet account is unknown. Refresh the account list and try again."));
      if (!mapping.koshAccountId) {
        const leaving = existing.find((m) => m.walletAccountId === mapping.walletAccountId);
        if (leaving && (await this.importsOn(input.userId, leaving.koshAccountId))) return Err(new ValidationError(`${source.name} has imported history. Unlinking could change historical transfers; an audited migration is needed. Existing links were kept.`));
        continue;
      }
      const target = targets.get(mapping.koshAccountId);
      if (!target) return Err(new ValidationError("Choose one of your open accounts."));
      if (source.currency !== target.currency) return Err(new ValidationError(`${source.name} and ${target.name} use different currencies.`));
      if (source.archived && !history.some((h) => h.walletAccountId === source.walletAccountId && h.koshAccountId === target.id)) return Err(new ValidationError("Archived Wallet accounts cannot be newly connected."));
      const earlier = history.filter((h) => h.walletAccountId === source.walletAccountId && h.koshAccountId !== target.id);
      if (earlier.length > 0) {
        let imported = false;
        for (const h of earlier) if (await this.importsOn(input.userId, h.koshAccountId)) { imported = true; break; }
        if (imported) return Err(new ValidationError(`${source.name} was previously connected elsewhere. Moving imported history needs an audited migration; its connection was not changed.`));
      }
      next.push({ walletAccountId: source.walletAccountId, walletAccountName: source.name, koshAccountId: target.id });
    }
    // A provider snapshot may omit a removed source. Keep its link/history rather than silently unlink it.
    next.push(...(await this.deps.store.mappings(input.userId)).filter((m) => !wallet.has(m.walletAccountId)));
    const groups = new Map<string, WalletMapping[]>();
    for (const mapping of next) groups.set(mapping.koshAccountId, [...(groups.get(mapping.koshAccountId) ?? []), mapping]);
    for (const [id, members] of groups) {
      if (members.length < 2) continue;
      const target = targets.get(id);
      if (!members.some((m) => wallet.has(m.walletAccountId))) continue;
      if (!target || !target.liability || target.hasTerms) return Err(new ValidationError("Combine debt accounts into a liability account without its own card or loan terms, rather than a bank or a single card or loan."));
      if (members.some((m) => wallet.has(m.walletAccountId) && !/credit.?card|loan|liability|overdraft/i.test(wallet.get(m.walletAccountId)!.type))) return Err(new ValidationError("Only Wallet credit-card or loan accounts can share a debt destination."));
    }
    try {
      await this.deps.store.replaceMappings(input.userId, next, this.deps.clock.now());
    } catch (error) {
      // A running sync was already refused by claim(); this is a storage failure.
      // Classified, never echoed: driver text can quote ids or values.
      return Err(new ValidationError(saveFailureMessage(error)));
    }
    return Ok(undefined);
  }
}

/** User-facing reason for a failed connection save. Exported for tests. */
export function saveFailureMessage(error: unknown): string {
  const text = `${(error as { code?: unknown })?.code ?? ""} ${error instanceof Error ? error.message : ""} ${(error as { cause?: { message?: unknown } })?.cause?.message ?? ""}`;
  if (/UNIQUE constraint|SQLITE_CONSTRAINT_UNIQUE/i.test(text)) {
    return "Kosh's database needs an update before several Wallet accounts can share one Kosh account. Nothing was changed.";
  }
  return "Connections could not be saved because of a server error. Nothing was changed; try again shortly.";
}

export class SetWalletMapping {
  constructor(private readonly deps: WalletSyncDeps) {}
  async execute(input: { userId: UserId; walletAccountId: string; koshAccountId: string | null }): Promise<Result<void, AppError>> {
    const current = new Map((await this.deps.store.mappings(input.userId)).map((m) => [m.walletAccountId, m.koshAccountId]));
    const link = await this.deps.store.get(input.userId);
    const accounts = previousAccounts(link);
    if (!accounts.some((a) => a.walletAccountId === input.walletAccountId)) return Err(new ValidationError("That Wallet account is unknown. Refresh the list."));
    return new SetWalletMappings(this.deps).execute({ userId: input.userId, mappings: accounts.map((a) => ({
      walletAccountId: a.walletAccountId,
      koshAccountId: a.walletAccountId === input.walletAccountId ? input.koshAccountId : current.get(a.walletAccountId) ?? null,
    })) });
  }
}

export type SyncWalletOutcome =
  | { status: "not-connected" }
  | { status: "already-running" }
  | { status: "rate-limited"; retryAt: string }
  | { status: "done"; result: WalletSyncResult };

export class SyncWallet {
  constructor(private readonly deps: WalletSyncDeps) {}

  /** First sync after insurance tracking arrives: fill the store even if Wallet reports no change. */
  private async trackedNeedsFill(userId: UserId, accounts: readonly WalletAccount[]): Promise<boolean> {
    const tracked = this.deps.tracked;
    if (!tracked) return false;
    try {
      const mapped = new Set((await this.deps.store.mappings(userId)).map((m) => m.walletAccountId));
      return trackedInsuranceAccounts(accounts, mapped).length > 0 && await tracked.isEmpty(userId);
    } catch { return false; }
  }

  async execute(input: { userId: UserId; force: boolean; applyHeldRemovals?: boolean }): Promise<SyncWalletOutcome> {
    const { store, clock } = this.deps;
    let link = await store.get(input.userId);
    if (!link || link.status === "revoked") return { status: "not-connected" };
    const now = clock.now();
    // 429 back-off holds even for "Sync now": no retry storm.
    if (link.retryAfter && link.retryAfter > now) return { status: "rate-limited", retryAt: link.retryAfter.toISOString() };
    if (!(await store.claim(input.userId, now, new Date(now.getTime() - STALE_RUN_MS)))) return { status: "already-running" };

    link = (await store.get(input.userId)) ?? link;
    const carried = previousAccounts(link);
    const provider = this.deps.credentials(link.authKind);
    // Remembered only so any foreign error text can be redacted.
    let token: string | null = null;
    try {
      const api = this.deps.api(async () => (token = await provider.getAccessToken(input.userId)));
      const listed = await api.listAccounts();
      const accounts = listed.accounts.map(snapshotOf);
      const previousRetry = storedRetry(link.lastResult);
      // A revision held for retry is not "unchanged" (D4); lastRev differing already defeats the skip.
      const retryHeld = previousRetry !== null && previousRetry.rev === listed.rev && !previousRetry.gaveUp;
      if (!input.force && !input.applyHeldRemovals && listed.rev && listed.rev === link.lastRev && !retryHeld && !(await this.trackedNeedsFill(input.userId, listed.accounts))) {
        // Deposit links are still caught up: transfers posted before a deposit was linked.
        let linkProblems: readonly string[] = [];
        if (this.deps.afterPost) {
          try { linkProblems = (await this.deps.afterPost(input.userId)).problems; }
          catch { linkProblems = ["Wallet payments could not be linked to deposits; they will be tried again on the next sync."]; }
        }
        const result = {
          ...emptyResult(now, accounts), skippedNoChange: true, message: "Nothing changed in Wallet since the last sync.", problems: [...linkProblems].slice(0, 20),
          // A give-up stays visible until a new revision or a successful retry clears it.
          ...(previousRetry && previousRetry.rev === listed.rev ? { retry: previousRetry } : {}),
        };
        await store.finish(input.userId, { lastResult: result, lastSyncAt: now, retryAfter: null });
        return { status: "done", result };
      }
      const mappings = await store.mappings(input.userId);
      if (mappings.length === 0) {
        const result = { ...emptyResult(now, accounts), message: "Link at least one Wallet account to a Kosh account." };
        await store.finish(input.userId, { lastResult: result, lastSyncAt: now, retryAfter: null });
        return { status: "done", result };
      }
      // Explicit range always: the API's default window is only the last 3 months.
      const to = new Date(now.getTime() + 366 * 86_400_000);
      const { records } = await api.listRecords({ from: SYNC_FROM, to });
      let trackedProblem: string | null = null;
      if (this.deps.tracked) {
        const ids = trackedInsuranceAccounts(listed.accounts, new Set(mappings.map((m) => m.walletAccountId)));
        try { await this.deps.tracked.replace(input.userId, ids, records.filter((r) => ids.includes(r.accountId)), now); }
        catch { trackedProblem = "Insurance account payments could not be saved; policies keep their last figures."; }
      }
      const local = await this.deps.entries.findLiveByExternalIdPrefix(input.userId, "wallet");
      const read = this.deps.source.read({
        accounts: listed.accounts,
        records,
        local,
        mapping: new Map(mappings.map((mapping) => [mapping.walletAccountId, mapping.koshAccountId])),
        openingAccountId: await this.deps.ledger.openingAccountId(input.userId),
        applyHeldRemovals: input.applyHeldRemovals === true,
        liabilityAccountIds: new Set(
          (await this.deps.ledger.mappableAccounts(input.userId)).filter((account) => account.liability).map((account) => account.id),
        ),
        ...(this.deps.ledger.accountIdsByCode ? { categoryAccounts: await this.deps.ledger.accountIdsByCode(input.userId) } : {}),
      });
      const posted = await this.deps.pipeline.execute(input.userId, read.run);
      let depositProblems: readonly string[] = [];
      if (posted.ok && this.deps.afterPost) {
        try { depositProblems = (await this.deps.afterPost(input.userId)).problems; }
        catch { depositProblems = ["Wallet payments could not be linked to deposits; they will be tried again on the next sync."]; }
      }
      const problems = [
        ...(read.removalsHeld ? [read.removalsHeld] : []),
        ...depositProblems,
        ...(trackedProblem ? [trackedProblem] : []),
        ...(posted.ok ? posted.value.problems : [posted.error.message]),
      ];
      const classified = classifyWalletProblems({
        pipelineOk: posted.ok,
        pipelineError: posted.ok ? null : posted.error.message,
        pipelineProblems: posted.ok ? posted.value.problems : [],
        pipelineNeedsUser: posted.ok ? posted.value.needsUser ?? [] : [],
        trackedProblem,
        removalsHeld: read.removalsHeld ?? null,
        depositProblems,
      });
      const retry = nextRetryState(previousRetry, listed.rev ?? "", classified.retryable.map((problem) => redact(problem, token)), now);
      // The revision is done once nothing retryable is left, or its retries are used up (D3).
      const revDone = retry === null || retry.gaveUp;
      const result: WalletSyncResult = {
        ok: posted.ok && problems.length === 0,
        at: now.toISOString(),
        created: read.created,
        replaced: read.replaced,
        removed: posted.ok ? posted.value.removed : 0,
        skippedUnmapped: read.skippedUnmapped,
        skippedNoChange: false,
        held: posted.ok ? posted.value.held : 0,
        heldRemovals: read.heldRemovalCount ?? 0,
        parked: posted.ok ? posted.value.parked : 0,
        problems: problems.slice(0, 20).map((problem) => redact(problem, token)),
        message: posted.ok
          ? problems.length === 0 ? null : read.removalsHeld ?? `${problems.length} problem(s); see details.`
          : redact(posted.error.message, token),
        accounts,
        retry,
        needsAttention: classified.needsUser.slice(0, 20).map((problem) => redact(problem, token)),
      };
      await store.finish(input.userId, {
        lastResult: result,
        lastSyncAt: now,
        retryAfter: null,
        // Retryable problems hold the rev for the next scheduled run, at most MAX_REV_ATTEMPTS times.
        ...(revDone ? { lastRev: listed.rev } : {}),
      });
      return { status: "done", result };
    } catch (error) {
      const code = status(error);
      if (code === 401 || code === 403) await provider.onUnauthorized(input.userId);
      const retryAt = code === 429 ? new Date(now.getTime() + retrySeconds(error) * 1000) : null;
      const message = code === 401 || code === 403
        ? "Wallet refused the saved token. Connect again."
        : redact(error instanceof Error ? error.message : "Wallet sync failed.", token);
      // A thrown run is not an attempt: the stored retry state is carried forward unchanged (D6).
      const carriedRetry = storedRetry(link.lastResult);
      const result = { ...emptyResult(now, carried), ok: false, message, ...(carriedRetry ? { retry: carriedRetry } : {}) };
      await store.finish(input.userId, { lastResult: result, ...(retryAt ? { retryAfter: retryAt } : {}) });
      return retryAt ? { status: "rate-limited", retryAt: retryAt.toISOString() } : { status: "done", result };
    }
  }
}

/** Which links are due: auto sync on, interval elapsed, not backing off, not running. Pure. */
export function dueWalletUsers(
  links: readonly { userId: string; link: WalletLink }[],
  now: Date,
): string[] {
  return links
    .filter(({ link }) => {
      if (link.intervalHours <= 0 || link.status !== "active") return false;
      if (link.retryAfter && link.retryAfter > now) return false;
      if (link.runningSince && now.getTime() - link.runningSince.getTime() < STALE_RUN_MS) return false;
      return !link.lastSyncAt || now.getTime() - link.lastSyncAt.getTime() >= link.intervalHours * 3_600_000;
    })
    .map(({ userId }) => userId);
}

export class SyncDueWalletUsers {
  constructor(
    private readonly deps: WalletSyncDeps,
    private readonly sync: SyncWallet,
    private readonly maxUsers = 10,
  ) {}

  async execute(): Promise<{ due: number; ran: number; failed: number; rateLimited: number; held: number; gaveUp: number }> {
    const due = dueWalletUsers(await this.deps.store.withAutoSync(), this.deps.clock.now());
    let ran = 0;
    let failed = 0;
    let rateLimited = 0;
    let held = 0;
    let gaveUp = 0;
    for (const userId of due.slice(0, this.maxUsers)) {
      try {
        const outcome = await this.sync.execute({ userId: UserId.from(userId), force: false });
        ran += 1;
        if (outcome.status === "rate-limited") rateLimited += 1;
        if (outcome.status === "done" && !outcome.result.ok) failed += 1;
        if (outcome.status === "done" && outcome.result.retry && !outcome.result.skippedNoChange) {
          if (outcome.result.retry.gaveUp) gaveUp += 1;
          else held += 1;
        }
      } catch {
        failed += 1;
      }
    }
    return { due: due.length, ran, failed, rateLimited, held, gaveUp };
  }
}

/* ═══ Settings view ═══════════════════════════════════════════════════ */

export interface WalletGroupData {
  koshAccountId: string; name: string; currency: string; liability: boolean; complete: boolean;
  walletBalanceMinor: string; koshBalanceMinor: string; mismatchMinor: string; memberIds: string[];
}

export interface WalletSettingsData {
  connected: boolean;
  needsReconnect: boolean;
  intervalHours: number;
  lastSyncAt: Date | null;
  running: boolean;
  lastResult: WalletSyncResult | null;
  accounts: {
    walletAccountId: string; name: string; type: string; archived: boolean;
    walletBalanceMinor: string; currency: string;
    koshAccountId: string | null; koshBalanceMinor: string | null; mismatchMinor: string | null;
  }[];
  groups: WalletGroupData[];
  koshAccounts: { id: string; name: string; kind: string; currency: string; liability: boolean; hasTerms: boolean }[];
}

export type WalletSyncStatus =
  | { state: "not-connected" }
  | { state: "needs-reconnect" }
  | { state: "ready"; lastSyncAt: Date | null };

/** The header's Sync button: one row read, no balances and no token. */
export class ReadWalletSyncStatus {
  constructor(private readonly deps: Pick<WalletSyncDeps, "store">) {}

  async execute(input: { userId: UserId }): Promise<WalletSyncStatus> {
    const link = await this.deps.store.get(input.userId);
    if (!link || link.status === "revoked") return { state: "not-connected" };
    if (link.status === "needs_reconnect") return { state: "needs-reconnect" };
    return { state: "ready", lastSyncAt: link.lastSyncAt };
  }
}

/** Reads the card's data. Never opens the token. Balances are compared, never fixed. */
export class ViewWalletSettings {
  constructor(private readonly deps: WalletSyncDeps) {}

  async execute(input: { userId: UserId }): Promise<WalletSettingsData> {
    const link = await this.deps.store.get(input.userId);
    if (!link || link.status === "revoked") {
      return { connected: false, needsReconnect: false, intervalHours: 24, lastSyncAt: null, running: false, lastResult: null, accounts: [], groups: [], koshAccounts: [] };
    }
    const now = this.deps.clock.now();
    const [mappings, kosh] = await Promise.all([
      this.deps.store.mappings(input.userId),
      this.deps.ledger.mappableAccounts(input.userId),
    ]);
    const koshById = new Map(kosh.map((account) => [account.id, account]));
    const mapped = new Map(mappings.map((mapping) => [mapping.walletAccountId, mapping.koshAccountId]));
    const groups: WalletGroupData[] = [];
    for (const target of kosh) {
      const members = previousAccounts(link).filter((a) => mapped.get(a.walletAccountId) === target.id);
      if (members.length === 0) continue;
      const own = await this.deps.ledger.balanceMinor(input.userId, target.id);
      const signed = target.liability ? -own : own;
      const total = members.reduce((sum, a) => sum + BigInt(a.balanceMinor), 0n);
      groups.push({ koshAccountId: target.id, name: target.name, currency: target.currency, liability: target.liability, complete: mappings.filter((m) => m.koshAccountId === target.id).length === members.length && members.every((m) => m.currency === target.currency),
        walletBalanceMinor: total.toString(), koshBalanceMinor: signed.toString(), mismatchMinor: (total - signed).toString(), memberIds: members.map((a) => a.walletAccountId) });
    }
    const accounts = [];
    for (const wallet of previousAccounts(link)) {
      const koshAccountId = mapped.get(wallet.walletAccountId) ?? null;
      const target = koshAccountId ? koshById.get(koshAccountId) : undefined;
      let koshBalanceMinor: string | null = null;
      let mismatchMinor: string | null = null;
      if (koshAccountId && target) {
        const group = groups.find((g) => g.koshAccountId === koshAccountId)!;
        const own = target.liability ? -BigInt(group.koshBalanceMinor) : BigInt(group.koshBalanceMinor);
        // Wallet reports debt as negative; Kosh holds a liability as a positive normal balance.
        const signed = target.liability ? -own : own;
        koshBalanceMinor = signed.toString();
        mismatchMinor = group.mismatchMinor;
      }
      accounts.push({ ...wallet, walletBalanceMinor: wallet.balanceMinor, koshAccountId, koshBalanceMinor, mismatchMinor });
    }
    const lastResult = link.lastResult as WalletSyncResult | null;
    return {
      connected: true,
      needsReconnect: link.status === "needs_reconnect",
      intervalHours: link.intervalHours,
      lastSyncAt: link.lastSyncAt,
      running: !!link.runningSince && now.getTime() - link.runningSince.getTime() < STALE_RUN_MS,
      lastResult: lastResult && typeof lastResult === "object" && "at" in lastResult ? lastResult : null,
      accounts,
      groups,
      koshAccounts: kosh.map(({ id, name, kind, currency, liability, hasTerms }) => ({ id, name, kind, currency, liability, hasTerms: hasTerms ?? false })),
    };
  }
}
