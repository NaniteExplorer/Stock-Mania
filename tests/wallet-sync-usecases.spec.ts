/**
 * Wallet sync orchestration with fakes: single-flight, rev skip, explicit range,
 * 429 back-off, token sealing/redaction, due-user sweep. Synthetic data only.
 */
import { check, checkTrue, done, section } from "./harness";
import { Ok, UserId } from "../src/core/kernel";
import {
  ConnectWallet, DisconnectWallet, SetWalletInterval, SetWalletMapping, SyncWallet, ViewWalletSettings, dueWalletUsers,
  type WalletLink, type WalletLinkStore, type WalletMapping, type WalletSyncDeps,
} from "../src/app/wallet-sync.usecases";
import { walletSource } from "../src/infra/statement-readers/wallet-source";
import { PersonalTokenProvider, SecretBoxWalletTokens } from "../src/infra/wallet/wallet-link-store";
import { WalletRateLimitedError, WalletUnauthorizedError } from "../src/infra/wallet/wallet-client";
import type { PullSourceRun } from "../src/domain/banking";

const TOKEN = "synthetic-token-Q1w2e3r4t5";
const BAD = "synthetic-bad-token-X0x0x0x0";
const USER = UserId.from("55555555-5555-4555-8555-555555555555");
const KA = "11111111-1111-4111-8111-111111111111";

class FakeStore implements WalletLinkStore {
  link: WalletLink | null = null;
  maps: WalletMapping[] = [];
  async get() { return this.link; }
  async saveToken(_u: UserId, linkId: string, sealedToken: string) {
    this.link = { linkId, authKind: "personal_token", status: "active", sealedToken, intervalHours: 24, lastRev: null, lastSyncAt: null, lastResult: null, runningSince: null, retryAfter: null };
  }
  async setStatus(_u: UserId, status: WalletLink["status"]) { this.link!.status = status; }
  async wipe() { Object.assign(this.link!, { sealedToken: null, status: "revoked" }); }
  async setInterval(_u: UserId, hours: number) { this.link!.intervalHours = hours; }
  async mappings() { return this.maps; }
  async setMapping(_u: UserId, walletAccountId: string, walletAccountName: string, koshAccountId: string | null) {
    this.maps = this.maps.filter((m) => m.walletAccountId !== walletAccountId);
    if (koshAccountId) this.maps.push({ walletAccountId, walletAccountName, koshAccountId });
    this.link!.lastRev = null;
  }
  async claim(_u: UserId, now: Date, staleBefore: Date) {
    if (this.link!.runningSince && this.link!.runningSince >= staleBefore) return false;
    this.link!.runningSince = now;
    return true;
  }
  async finish(_u: UserId, patch: { lastRev?: string | null; lastSyncAt?: Date; lastResult: unknown; retryAfter?: Date | null }) {
    const l = this.link!;
    l.runningSince = null;
    l.lastResult = JSON.parse(JSON.stringify(patch.lastResult));
    if (patch.lastRev !== undefined) l.lastRev = patch.lastRev;
    if (patch.lastSyncAt) l.lastSyncAt = patch.lastSyncAt;
    if (patch.retryAfter !== undefined) l.retryAfter = patch.retryAfter;
  }
  async withAutoSync() { return this.link ? [{ userId: USER.value, link: this.link }] : []; }
}

let now = new Date("2026-12-12T00:00:00Z");
const store = new FakeStore();
const runs: PullSourceRun[] = [];
const ranges: { from: Date; to: Date }[] = [];
const rev = "r1";
let failNext: Error | null = null;
let gate: Promise<void> | null = null;
const tokensSeen: string[] = [];

const box = new SecretBoxWalletTokens("synthetic-app-secret-for-tests-only");
const provider = new PersonalTokenProvider(store, box);
const deps: WalletSyncDeps = {
  store,
  credentials: () => provider,
  personalToken: provider,
  api: (tokens) => {
    return {
      listAccounts: async () => {
        tokensSeen.push(await tokens());
        if (gate) await gate;
        if (failNext) { const e = failNext; failNext = null; throw e; }
        return { rev, accounts: [{ id: "wa", name: "Bank", accountType: "General", archived: false, currencyCode: "INR", initial: "0.00", currentBalance: "120.00", creditBalance: null, balanceMode: null }] };
      },
      listRecords: async (range) => {
        ranges.push(range);
        return { rev, records: [{ id: "r1", accountId: "wa", note: "Tea", amount: "-20.00", currencyCode: "INR", recordDate: "2026-03-01T06:00:00Z", recordType: "expense", categoryName: "Food", updatedAt: "x", transfer: null }] };
      },
    };
  },
  source: walletSource,
  entries: { findLiveByExternalIdPrefix: async () => [] },
  pipeline: {
    execute: async (_u, run) => {
      runs.push(run);
      return Ok({ removed: run.remove.length, refused: 0, posted: run.batches.reduce((n, b) => n + b.statement.rows.length, 0), parked: 0, held: 0, problems: [] });
    },
  },
  ledger: {
    openingAccountId: async () => null,
    mappableAccounts: async () => [{ id: KA, name: "Bank Savings", kind: "BANK", currency: "INR", liability: false }],
    balanceMinor: async () => 10000n,
  },
  clock: { now: () => now, today: () => now.toISOString().slice(0, 10) },
};

section("connect seals the token");
{
  const result = await new ConnectWallet(deps).execute({ userId: USER, token: TOKEN });
  check("connected", result.ok, true);
  checkTrue("stored sealed, not plain", !!store.link && !!store.link.sealedToken && !store.link.sealedToken.includes(TOKEN));
  const sealed = store.link!.sealedToken ?? "";
  check("opens for its own user+link", box.open(USER, store.link!.linkId, sealed), TOKEN);
  check("unsealable by another user", box.open(UserId.from("66666666-6666-4666-8666-666666666666"), store.link!.linkId, sealed), null);
  check("unsealable under another link", box.open(USER, "other-link", sealed), null);
  check("interval defaults to 24h", store.link!.intervalHours, 24);
  check("bad interval refused", (await new SetWalletInterval(deps).execute({ userId: USER, hours: 5 })).ok, false);
}

section("connect validates before saving; failure is generic");
{
  const failing: WalletSyncDeps = { ...deps, api: () => ({
    listAccounts: async () => { throw new Error(`HTTP 401 for Bearer ${BAD}`); },
    listRecords: async () => ({ rev: null, records: [] }),
  }) };
  const before = JSON.stringify(store.link);
  const result = await new ConnectWallet(failing).execute({ userId: USER, token: BAD });
  check("refused", result.ok, false);
  check("nothing saved", JSON.stringify(store.link), before);
  check("error does not echo the token", !result.ok && JSON.stringify({ m: result.error.message, s: result.error.stack }).includes(BAD), false);
}

section("mapping + sync");
{
  check("map", (await new SetWalletMapping(deps).execute({ userId: USER, walletAccountId: "wa", koshAccountId: KA })).ok, true);
  check("unknown Kosh account refused", (await new SetWalletMapping(deps).execute({ userId: USER, walletAccountId: "wa", koshAccountId: "nope" })).ok, false);
  const out = await new SyncWallet(deps).execute({ userId: USER, force: false });
  check("synced", out.status, "done");
  check("one row handed to the shared pipeline", runs[0].batches[0].statement.rows.length, 1);
  check("explicit range from 1970", ranges[0].from.toISOString(), "1970-01-01T00:00:00.000Z");
  checkTrue("range reaches past today", ranges[0].to > now);
  check("rev recorded", store.link!.lastRev, "r1");
  check("running cleared", store.link!.runningSince, null);
}

section("unchanged rev skips unless forced");
{
  const skipped = await new SyncWallet(deps).execute({ userId: USER, force: false });
  check("skipped", skipped.status === "done" && skipped.result.skippedNoChange, true);
  check("no new pipeline run", runs.length, 1);
  await new SyncWallet(deps).execute({ userId: USER, force: true });
  check("forced runs", runs.length, 2);
}

section("single-flight");
{
  let release!: () => void;
  gate = new Promise((resolve) => { release = resolve; });
  const first = new SyncWallet(deps).execute({ userId: USER, force: true });
  await new Promise((r) => setTimeout(r, 5));
  const second = await new SyncWallet(deps).execute({ userId: USER, force: true });
  check("second is a no-op", second.status, "already-running");
  release(); gate = null;
  check("first completes", (await first).status, "done");
}

section("429 → stop and back off");
{
  failNext = new WalletRateLimitedError(90);
  const limited = await new SyncWallet(deps).execute({ userId: USER, force: true });
  check("rate-limited", limited.status, "rate-limited");
  check("retryAfter stored", store.link!.retryAfter?.toISOString(), new Date(now.getTime() + 90_000).toISOString());
  const before = tokensSeen.length;
  const again = await new SyncWallet(deps).execute({ userId: USER, force: true });
  check("even Sync now waits", again.status, "rate-limited");
  check("no API call during back-off", tokensSeen.length, before);
  now = new Date(now.getTime() + 91_000);
}

section("token redacted from stored results");
{
  failNext = new Error(`proxy said Bearer ${TOKEN}`);
  const out = await new SyncWallet(deps).execute({ userId: USER, force: true });
  check("failed", out.status === "done" && !out.result.ok, true);
  check("token absent from stored result", JSON.stringify(store.link!.lastResult).includes(TOKEN), false);
  const view = await new ViewWalletSettings(deps).execute({ userId: USER });
  check("token absent from view", JSON.stringify(view, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).includes(TOKEN), false);
  check("view keeps last accounts + mismatch", view.accounts[0]?.mismatchMinor, "2000");
}

section("401 → needs_reconnect, disconnect wipes");
{
  failNext = new WalletUnauthorizedError();
  await new SyncWallet(deps).execute({ userId: USER, force: true });
  check("status needs_reconnect", store.link!.status, "needs_reconnect");
  check("view flags reconnect", (await new ViewWalletSettings(deps).execute({ userId: USER })).needsReconnect, true);
  const blocked = await new SyncWallet(deps).execute({ userId: USER, force: true });
  check("no token handed out while reconnect needed", blocked.status === "done" && !blocked.result.ok, true);
  await new ConnectWallet(deps).execute({ userId: USER, token: TOKEN });
  check("reconnect → active", store.link!.status, "active");
  await new DisconnectWallet(deps).execute({ userId: USER });
  check("disconnect wipes sealed token", store.link!.sealedToken, null);
  check("disconnected view", (await new ViewWalletSettings(deps).execute({ userId: USER })).connected, false);
  check("no-env: sync after disconnect is not-connected", (await new SyncWallet(deps).execute({ userId: USER, force: true })).status, "not-connected");
}

section("due-user sweep");
{
  const base: WalletLink = { linkId: "l", authKind: "personal_token", status: "active", sealedToken: "x", intervalHours: 24, lastRev: null, lastSyncAt: new Date("2026-12-12T00:00:00Z"), lastResult: null, runningSince: null, retryAfter: null };
  const at = new Date("2026-12-13T00:00:01Z");
  check("24h elapsed → due", dueWalletUsers([{ userId: "u", link: base }], at).length, 1);
  check("off → never", dueWalletUsers([{ userId: "u", link: { ...base, intervalHours: 0 } }], at).length, 0);
  check("not yet", dueWalletUsers([{ userId: "u", link: base }], new Date("2026-12-12T23:00:00Z")).length, 0);
  check("backing off", dueWalletUsers([{ userId: "u", link: { ...base, retryAfter: new Date("2026-12-14T00:00:00Z") } }], at).length, 0);
  check("running", dueWalletUsers([{ userId: "u", link: { ...base, runningSince: at } }], at).length, 0);
}

done();
