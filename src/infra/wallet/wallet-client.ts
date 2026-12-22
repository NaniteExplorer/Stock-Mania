/**
 * BudgetBakers Wallet REST client (read-only).
 *
 * Verified shape: _architecture/requirements/wallet-sync-experiment.md.
 *  - /accounts pages at 20; /records at 200 with offset/nextOffset.
 *  - /records defaults to the last 3 months, so every call passes an explicit
 *    recordDate=gte.<iso>&recordDate=lte.<iso> range.
 *  - 429 → {@link WalletRateLimitedError} with Retry-After; no retry here.
 *
 * The client takes a token *source* (a `WalletCredentialProvider` underneath),
 * never a raw env value; the token is only ever placed in the Authorization header. No
 * error message, log line or thrown value includes it (tests/wallet-client.spec.ts).
 */
import { Currency, Money } from "@/core/money";
import type { WalletAccount, WalletRecord } from "@/domain/wallet-sync";

export const WALLET_API_BASE = "https://rest.budgetbakers.com/wallet/v1/api";

export class WalletApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "WalletApiError";
  }
}
export class WalletUnauthorizedError extends WalletApiError {
  constructor() {
    super("Wallet refused the token. Paste a new one in Settings.", 401);
    this.name = "WalletUnauthorizedError";
  }
}
export class WalletRateLimitedError extends WalletApiError {
  constructor(readonly retryAfterSeconds: number) {
    super(`Wallet rate limit reached; retry after ${retryAfterSeconds}s.`, 429);
    this.name = "WalletRateLimitedError";
  }
}

export interface WalletApi {
  listAccounts(): Promise<{ accounts: WalletAccount[]; rev: string | null }>;
  listRecords(range: { from: Date; to: Date }): Promise<{ records: WalletRecord[]; rev: string | null }>;
}

type FetchLike = (url: string, init: { headers: Record<string, string> }) => Promise<Response>;

const ACCOUNT_PAGE = 20;
const RECORD_PAGE = 200;
const MAX_PAGES = 1000;

/** Replaces any occurrence of the token, belt and braces for foreign error text. */
export function redactToken(text: string, token: string): string {
  return token ? text.split(token).join("[redacted]") : text;
}

/** Wallet numbers → exact decimal strings via Money (never float arithmetic). */
function decimal(value: unknown, currencyCode: string): string {
  if (value === null || value === undefined || value === "") return "0";
  const currency = safeCurrency(currencyCode);
  return Money.fromRupees(value as number | string, currency).toDecimalString();
}
function safeCurrency(code: string): Currency {
  try {
    return Currency.of(code);
  } catch {
    return Currency.of("INR");
  }
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const str = (value: unknown): string => (typeof value === "string" ? value : value == null ? "" : String(value));

export function toWalletAccount(raw: unknown): WalletAccount {
  const row = obj(raw);
  const balance = obj(row.balance);
  const currencyCode = str(row.currencyCode) || str(obj(balance.currentBalance).currencyCode) || "INR";
  const amountOf = (value: unknown) => {
    const nested = obj(value);
    return "value" in nested ? nested.value : value;
  };
  return {
    id: str(row.id),
    name: str(row.name),
    accountType: str(row.accountType),
    archived: row.archived === true,
    currencyCode,
    initial: decimal(amountOf(balance.initial), currencyCode),
    currentBalance: decimal(amountOf(balance.currentBalance), currencyCode),
    creditBalance: balance.creditBalance == null ? null : decimal(amountOf(balance.creditBalance), currencyCode),
    balanceMode: balance.balanceMode == null ? null : str(balance.balanceMode),
  };
}

export function toWalletRecord(raw: unknown): WalletRecord {
  const row = obj(raw);
  const amount = obj(row.amount);
  const currencyCode = str(amount.currencyCode) || "INR";
  const transfer = row.transfer ? obj(row.transfer) : null;
  const mirror = transfer ? obj(transfer.mirrorRecord) : {};
  return {
    id: str(row.id),
    accountId: str(row.accountId),
    note: str(row.note),
    amount: decimal(amount.value, currencyCode),
    currencyCode,
    recordDate: str(row.recordDate),
    recordType: str(row.recordType),
    categoryName: row.category ? str(obj(row.category).name) || null : null,
    updatedAt: str(row.updatedAt),
    transfer: transfer
      ? {
          transferId: str(transfer.transferId),
          mirrorRecordId: str(mirror.id) || null,
          mirrorAccountId: str(mirror.accountId) || null,
        }
      : null,
  };
}

function itemsOf(body: unknown, key: string): unknown[] {
  if (Array.isArray(body)) return body;
  const root = obj(body);
  for (const candidate of [key, "items", "data", "results"]) {
    if (Array.isArray(root[candidate])) return root[candidate] as unknown[];
  }
  return [];
}

export class HttpWalletApi implements WalletApi {
  constructor(
    private readonly tokens: () => Promise<string>,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly base: string = WALLET_API_BASE,
  ) {}

  private async get(path: string): Promise<{ body: unknown; rev: string | null }> {
    const token = await this.tokens();
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.base}${path}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
    } catch (error) {
      // Foreign text: redact defensively, never echo headers.
      const detail = redactToken(error instanceof Error ? error.message : "unknown", token);
      throw new WalletApiError(`Could not reach Wallet (${detail}).`, null);
    }
    if (response.status === 401 || response.status === 403) throw new WalletUnauthorizedError();
    if (response.status === 429) {
      const raw = Number(response.headers.get("retry-after"));
      throw new WalletRateLimitedError(Number.isFinite(raw) && raw > 0 ? Math.ceil(raw) : 60);
    }
    if (response.status === 409) {
      // Wallet copies a user's data for the API after a key is made; until then it answers 409 init_sync_in_progress.
      let code = "";
      try { code = String(obj(await response.json()).code ?? ""); } catch { /* body is optional */ }
      throw new WalletApiError(
        code === "init_sync_in_progress" || code === ""
          ? "Wallet is still preparing your data for syncing. Try again in a little while; nothing in Kosh is lost."
          : `Wallet refused the request (${code.replace(/[^\w.-]/g, "").slice(0, 60)}). Try again later.`,
        409,
      );
    }
    if (!response.ok) throw new WalletApiError(`Wallet answered HTTP ${response.status}.`, response.status);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new WalletApiError("Wallet sent a response that is not JSON.", response.status);
    }
    return { body, rev: response.headers.get("x-last-data-change-rev") };
  }

  private static nextOffset(body: unknown, offset: number, got: number, page: number): number | null {
    const next = obj(body).nextOffset;
    if (typeof next === "number" && next > offset) return next;
    if (next === null) return null;
    return got >= page ? offset + got : null;
  }

  async listAccounts(): Promise<{ accounts: WalletAccount[]; rev: string | null }> {
    const accounts: WalletAccount[] = [];
    let rev: string | null = null;
    let offset: number | null = 0;
    for (let page = 0; offset !== null && page < MAX_PAGES; page += 1) {
      const result = await this.get(`/accounts?limit=${ACCOUNT_PAGE}&offset=${offset}`);
      rev = rev ?? result.rev;
      const items = itemsOf(result.body, "accounts");
      accounts.push(...items.map(toWalletAccount));
      offset = items.length === 0 ? null : HttpWalletApi.nextOffset(result.body, offset, items.length, ACCOUNT_PAGE);
    }
    if (offset !== null) throw new WalletApiError("Wallet returned more account pages than expected; sync stopped.", null);
    return { accounts, rev };
  }

  async listRecords(range: { from: Date; to: Date }): Promise<{ records: WalletRecord[]; rev: string | null }> {
    const records: WalletRecord[] = [];
    let rev: string | null = null;
    const filter =
      `recordDate=${encodeURIComponent(`gte.${range.from.toISOString()}`)}` +
      `&recordDate=${encodeURIComponent(`lte.${range.to.toISOString()}`)}`;
    let offset: number | null = 0;
    for (let page = 0; offset !== null && page < MAX_PAGES; page += 1) {
      const result = await this.get(`/records?${filter}&limit=${RECORD_PAGE}&offset=${offset}`);
      rev = rev ?? result.rev;
      const items = itemsOf(result.body, "records");
      records.push(...items.map(toWalletRecord));
      offset = items.length === 0 ? null : HttpWalletApi.nextOffset(result.body, offset, items.length, RECORD_PAGE);
    }
    // Page cap hit: a partial set would look like mass deletion. Fail instead.
    if (offset !== null) throw new WalletApiError("Wallet returned more record pages than expected; sync stopped.", null);
    return { records, rev };
  }
}
