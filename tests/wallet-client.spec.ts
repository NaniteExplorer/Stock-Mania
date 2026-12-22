/**
 * Wallet REST client: paging, explicit date filter, 429, token never leaked.
 * fetch is mocked; the real Wallet API is never called. Synthetic data only.
 */
import { check, checkTrue, done, section } from "./harness";
import { HttpWalletApi, WalletRateLimitedError, WalletUnauthorizedError } from "../src/infra/wallet/wallet-client";

const TOKEN = "synthetic-token-Z9q8w7e6r5";
type Call = { url: string; auth: string };

function mock(handler: (url: URL) => { status?: number; body?: unknown; headers?: Record<string, string> }) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, auth: init.headers.Authorization });
    const out = handler(new URL(url));
    return new Response(out.body === undefined ? "" : JSON.stringify(out.body), {
      status: out.status ?? 200,
      headers: { "content-type": "application/json", ...(out.headers ?? {}) },
    });
  };
  return { calls, fetchImpl };
}

const account = (i: number) => ({ id: `a${i}`, name: `A${i}`, accountType: "General", archived: false,
  balance: { initial: { value: 0, currencyCode: "INR" }, currentBalance: { value: 10.5, currencyCode: "INR" } } });
const record = (i: number) => ({ id: `r${i}`, accountId: "a1", note: "", amount: { value: -1.1, currencyCode: "INR" },
  recordDate: "2026-01-01T00:00:00Z", category: { id: "c", name: "Food" }, recordType: "expense", updatedAt: "2026-01-01T00:00:00Z" });

section("accounts page at 20");
{
  const { calls, fetchImpl } = mock((url) => {
    const offset = Number(url.searchParams.get("offset"));
    const items = Array.from({ length: offset === 0 ? 20 : 5 }, (_, i) => account(offset + i));
    return { body: { accounts: items, nextOffset: offset === 0 ? 20 : null }, headers: { "x-last-data-change-rev": "r7" } };
  });
  const api = new HttpWalletApi(async () => TOKEN, fetchImpl, "https://wallet.test/api");
  const { accounts, rev } = await api.listAccounts();
  check("25 accounts over 2 pages", `${accounts.length}/${calls.length}`, "25/2");
  check("limit=20 requested", new URL(calls[0].url).searchParams.get("limit"), "20");
  check("rev header read", rev, "r7");
  check("balance parsed exactly", accounts[0].currentBalance, "10.50");
  check("bearer auth", calls[0].auth, `Bearer ${TOKEN}`);
}

section("records: explicit range + 200 paging");
{
  const { calls, fetchImpl } = mock((url) => {
    const offset = Number(url.searchParams.get("offset"));
    const n = offset < 400 ? 200 : 17;
    return { body: { records: Array.from({ length: n }, (_, i) => record(offset + i)), nextOffset: offset < 400 ? offset + 200 : null } };
  });
  const api = new HttpWalletApi(async () => TOKEN, fetchImpl, "https://wallet.test/api");
  const from = new Date("1970-01-01T00:00:00Z");
  const to = new Date("2027-12-31T00:00:00Z");
  const { records } = await api.listRecords({ from, to });
  check("417 records over 3 pages", `${records.length}/${calls.length}`, "417/3");
  const params = new URL(calls[0].url).searchParams;
  check("both recordDate filters on every call", calls.every((c) => new URL(c.url).searchParams.getAll("recordDate").length === 2), true);
  check("gte filter", params.getAll("recordDate")[0], `gte.${from.toISOString()}`);
  check("lte filter", params.getAll("recordDate")[1], `lte.${to.toISOString()}`);
  check("limit=200", params.get("limit"), "200");
  check("amount exact", records[0].amount, "-1.10");
  check("category name", records[0].categoryName, "Food");
}

section("page cap → error, never a partial set");
{
  const { fetchImpl } = mock((url) => {
    const offset = Number(url.searchParams.get("offset"));
    return { body: { records: Array.from({ length: 200 }, (_, i) => record(offset + i)), nextOffset: offset + 200 } };
  });
  let caught: unknown = null;
  try { await new HttpWalletApi(async () => TOKEN, fetchImpl, "https://wallet.test/api").listRecords({ from: new Date(0), to: new Date() }); } catch (error) { caught = error; }
  checkTrue("endless paging throws", caught instanceof Error && /more record pages/.test((caught as Error).message));
}

section("429 stops with Retry-After, no retry");
{
  const { calls, fetchImpl } = mock(() => ({ status: 429, headers: { "retry-after": "120" } }));
  const api = new HttpWalletApi(async () => TOKEN, fetchImpl, "https://wallet.test/api");
  let caught: unknown = null;
  try { await api.listRecords({ from: new Date(0), to: new Date() }); } catch (error) { caught = error; }
  checkTrue("rate-limited error", caught instanceof WalletRateLimitedError);
  check("retry seconds", (caught as WalletRateLimitedError).retryAfterSeconds, 120);
  check("exactly one call", calls.length, 1);
}

section("token never in errors or logs");
{
  const logged: string[] = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  for (const k of ["log", "error", "warn"] as const) console[k] = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  const errors: unknown[] = [];
  try {
    for (const handler of [
      () => ({ status: 401 }),
      () => ({ status: 500, body: { echo: TOKEN } }),
      () => ({ status: 429 }),
    ]) {
      const { fetchImpl } = mock(handler);
      try { await new HttpWalletApi(async () => TOKEN, fetchImpl, "https://wallet.test/api").listAccounts(); } catch (error) { errors.push(error); }
    }
    const throwing = async () => { throw new Error(`socket hang up Authorization: Bearer ${TOKEN}`); };
    try { await new HttpWalletApi(async () => TOKEN, throwing, "https://wallet.test/api").listAccounts(); } catch (error) { errors.push(error); }
  } finally {
    Object.assign(console, original);
  }
  checkTrue("401 typed", errors[0] instanceof WalletUnauthorizedError);
  check("four errors", errors.length, 4);
  const text = errors.map((e) => `${(e as Error).message} ${(e as Error).stack} ${JSON.stringify(e)}`).join(" ") + logged.join(" ");
  check("token absent from every error and log", text.includes(TOKEN), false);
}

section("409 init sync reads as a plain message");
{
  const msg = async (body: unknown) => {
    const { fetchImpl } = mock(() => ({ status: 409, body }));
    try { await new HttpWalletApi(async () => TOKEN, fetchImpl, "https://wallet.test/api").listAccounts(); return "no error"; }
    catch (error) { return (error as Error).message; }
  };
  checkTrue("init_sync_in_progress explained", (await msg({ code: "init_sync_in_progress" })).startsWith("Wallet is still preparing your data"));
  checkTrue("empty body explained", (await msg(undefined)).startsWith("Wallet is still preparing your data"));
  const other = await msg({ code: "other<script>", echo: TOKEN });
  checkTrue("other code named, sanitised", other.includes("(otherscript)"));
  check("token not echoed", other.includes(TOKEN), false);
}

done();
