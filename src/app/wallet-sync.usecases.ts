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
import type { WalletAccount, WalletRecord } from "@/domain/wallet-sync";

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
  ): Promise<Result<{ removed: number; refused: number; posted: number; parked: number; held: number; problems: string[] }, AppError>>;
}

export interface WalletLedgerPort {
  /** Seeds the chart if needed and returns `Equity:Opening Balances`. */
  openingAccountId(userId: UserId): Promise<string | null>;
  /** Open balance-sheet accounts the user may map to. */
  mappableAccounts(userId: UserId): Promise<{ id: string; name: string; kind: string; currency: string; liability: boolean }[]>;
  /** Signed in the account's own normal balance, minor units. */
  balanceMinor(userId: UserId, accountId: string): Promise<bigint>;
}

export interface WalletSyncDeps {
  store: WalletLinkStore;
  credentials: (kind: WalletAuthKind) => WalletCredentialProvider;
  personalToken: PersonalTokenConnector;
  api: (tokens: WalletTokenSource) => WalletApiPort;
  source: WalletSourcePort;
  entries: SourceEntryQuery;
  pipeline: PullPipelinePort;
  ledger: WalletLedgerPort;
  clock: Clock;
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

export class SetWalletMapping {
  constructor(private readonly deps: WalletSyncDeps) {}
  async execute(input: { userId: UserId; walletAccountId: string; koshAccountId: string | null }): Promise<Result<void, AppError>> {
    const link = await this.deps.store.get(input.userId);
    if (!link || link.status === "revoked") return Err(new ValidationError("Connect Wallet first."));
    const wallet = previousAccounts(link).find((account) => account.walletAccountId === input.walletAccountId);
    if (!wallet) return Err(new ValidationError("That Wallet account is unknown. Sync once to refresh the list."));
    if (input.koshAccountId) {
      const kosh = (await this.deps.ledger.mappableAccounts(input.userId)).find((account) => account.id === input.koshAccountId);
      if (!kosh) return Err(new ValidationError("Choose one of your open bank, cash or card accounts."));
      const taken = (await this.deps.store.mappings(input.userId)).find(
        (mapping) => mapping.koshAccountId === input.koshAccountId && mapping.walletAccountId !== input.walletAccountId,
      );
      if (taken) return Err(new ValidationError(`${kosh.name} is already linked to Wallet account ${taken.walletAccountName}.`));
    }
    await this.deps.store.setMapping(input.userId, input.walletAccountId, wallet.name, input.koshAccountId, this.deps.clock.now());
    return Ok(undefined);
  }
}

export type SyncWalletOutcome =
  | { status: "not-connected" }
  | { status: "already-running" }
  | { status: "rate-limited"; retryAt: string }
  | { status: "done"; result: WalletSyncResult };

export class SyncWallet {
  constructor(private readonly deps: WalletSyncDeps) {}

  async execute(input: { userId: UserId; force: boolean; applyHeldRemovals?: boolean }): Promise<SyncWalletOutcome> {
    const { store, clock } = this.deps;
    const link = await store.get(input.userId);
    if (!link || link.status === "revoked") return { status: "not-connected" };
    const now = clock.now();
    // 429 back-off holds even for "Sync now": no retry storm.
    if (link.retryAfter && link.retryAfter > now) return { status: "rate-limited", retryAt: link.retryAfter.toISOString() };
    if (!(await store.claim(input.userId, now, new Date(now.getTime() - STALE_RUN_MS)))) return { status: "already-running" };

    const carried = previousAccounts(link);
    const provider = this.deps.credentials(link.authKind);
    // Remembered only so any foreign error text can be redacted.
    let token: string | null = null;
    try {
      const api = this.deps.api(async () => (token = await provider.getAccessToken(input.userId)));
      const listed = await api.listAccounts();
      const accounts = listed.accounts.map(snapshotOf);
      if (!input.force && !input.applyHeldRemovals && listed.rev && listed.rev === link.lastRev) {
        const result = { ...emptyResult(now, accounts), skippedNoChange: true, message: "Nothing changed in Wallet since the last sync." };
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
      const local = await this.deps.entries.findLiveByExternalIdPrefix(input.userId, "wallet");
      const read = this.deps.source.read({
        accounts: listed.accounts,
        records,
        local,
        mapping: new Map(mappings.map((mapping) => [mapping.walletAccountId, mapping.koshAccountId])),
        openingAccountId: await this.deps.ledger.openingAccountId(input.userId),
        applyHeldRemovals: input.applyHeldRemovals === true,
      });
      const posted = await this.deps.pipeline.execute(input.userId, read.run);
      const problems = [
        ...(read.removalsHeld ? [read.removalsHeld] : []),
        ...(posted.ok ? posted.value.problems : [posted.error.message]),
      ];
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
      };
      await store.finish(input.userId, {
        lastResult: result,
        lastSyncAt: now,
        retryAfter: null,
        // A failed pipeline must not mark this rev as done.
        ...(posted.ok ? { lastRev: listed.rev } : {}),
      });
      return { status: "done", result };
    } catch (error) {
      const code = status(error);
      if (code === 401 || code === 403) await provider.onUnauthorized(input.userId);
      const retryAt = code === 429 ? new Date(now.getTime() + retrySeconds(error) * 1000) : null;
      const message = code === 401 || code === 403
        ? "Wallet refused the saved token. Connect again."
        : redact(error instanceof Error ? error.message : "Wallet sync failed.", token);
      const result = { ...emptyResult(now, carried), ok: false, message };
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

  async execute(): Promise<{ due: number; ran: number; failed: number; rateLimited: number }> {
    const due = dueWalletUsers(await this.deps.store.withAutoSync(), this.deps.clock.now());
    let ran = 0;
    let failed = 0;
    let rateLimited = 0;
    for (const userId of due.slice(0, this.maxUsers)) {
      try {
        const outcome = await this.sync.execute({ userId: UserId.from(userId), force: false });
        ran += 1;
        if (outcome.status === "rate-limited") rateLimited += 1;
        if (outcome.status === "done" && !outcome.result.ok) failed += 1;
      } catch {
        failed += 1;
      }
    }
    return { due: due.length, ran, failed, rateLimited };
  }
}

/* ═══ Settings view ═══════════════════════════════════════════════════ */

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
  koshAccounts: { id: string; name: string; kind: string }[];
}

/** Reads the card's data. Never opens the token. Balances are compared, never fixed. */
export class ViewWalletSettings {
  constructor(private readonly deps: WalletSyncDeps) {}

  async execute(input: { userId: UserId }): Promise<WalletSettingsData> {
    const link = await this.deps.store.get(input.userId);
    if (!link || link.status === "revoked") {
      return { connected: false, needsReconnect: false, intervalHours: 24, lastSyncAt: null, running: false, lastResult: null, accounts: [], koshAccounts: [] };
    }
    const now = this.deps.clock.now();
    const [mappings, kosh] = await Promise.all([
      this.deps.store.mappings(input.userId),
      this.deps.ledger.mappableAccounts(input.userId),
    ]);
    const koshById = new Map(kosh.map((account) => [account.id, account]));
    const mapped = new Map(mappings.map((mapping) => [mapping.walletAccountId, mapping.koshAccountId]));
    const accounts = [];
    for (const wallet of previousAccounts(link)) {
      const koshAccountId = mapped.get(wallet.walletAccountId) ?? null;
      const target = koshAccountId ? koshById.get(koshAccountId) : undefined;
      let koshBalanceMinor: string | null = null;
      let mismatchMinor: string | null = null;
      if (koshAccountId && target) {
        const own = await this.deps.ledger.balanceMinor(input.userId, koshAccountId);
        // Wallet reports debt as negative; Kosh holds a liability as a positive normal balance.
        const signed = target.liability ? -own : own;
        koshBalanceMinor = signed.toString();
        mismatchMinor = (BigInt(wallet.balanceMinor) - signed).toString();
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
      koshAccounts: kosh.map(({ id, name, kind }) => ({ id, name, kind })),
    };
  }
}
