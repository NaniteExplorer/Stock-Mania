/**
 * Wallet sync partial-failure retry (wallet-sync-partial-retry.md steps 2-4).
 * Fakes only (store, pipeline, tracked port); synthetic data, no network, no env token.
 */
import { check, checkDeep, checkTrue, done, section } from "./harness";
import { Ok, UserId } from "../src/core/kernel";
import {
  ConnectWallet, MAX_REV_ATTEMPTS, SetWalletMapping, SyncDueWalletUsers, SyncWallet, classifyWalletProblems, nextRetryState,
  type WalletLink, type WalletLinkStore, type WalletMapping, type WalletSyncDeps,
} from "../src/app/wallet-sync.usecases";
import { walletSource } from "../src/infra/statement-readers/wallet-source";
import { PersonalTokenProvider, SecretBoxWalletTokens } from "../src/infra/wallet/wallet-link-store";
import type { PullSourceRun } from "../src/domain/banking";

const TOKEN = "synthetic-token-R9t8y7u6i5";
const USER = UserId.from("77777777-7777-4777-8777-777777777777");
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
  async mappingHistory() { return this.maps; }
  async release() { this.link!.runningSince = null; }
  async replaceMappings(_u: UserId, maps: readonly WalletMapping[]) { this.maps = [...maps]; this.link!.lastRev = null; }
  async setMapping(_u: UserId, walletAccountId: string, walletAccountName: string, koshAccountId: string | null) {
    this.maps = this.maps.filter((m) => m.walletAccountId !== walletAccountId);
    if (koshAccountId) this.maps.push({ walletAccountId, walletAccountName, koshAccountId });
    this.link!.lastRev = null;
  }
  async claim(_u: UserId, now: Date) { this.link!.runningSince = now; return true; }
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
let rev = "r1";
const store = new FakeStore();
const runs: PullSourceRun[] = [];
let trackedFails = false;
let trackedCalls = 0;
let pipelineProblems: string[] = [];
let pipelineNeedsUser: string[] = [];
const box = new SecretBoxWalletTokens("synthetic-app-secret-for-tests-only");
const provider = new PersonalTokenProvider(store, box);
const deps: WalletSyncDeps = {
  store,
  credentials: () => provider,
  personalToken: provider,
  api: () => ({
    listAccounts: async () => ({ rev, accounts: [
      { id: "wa", name: "Bank", accountType: "General", archived: false, currencyCode: "INR", initial: "0.00", currentBalance: "120.00", creditBalance: null, balanceMode: null },
      { id: "wi", name: "Policy", accountType: "Insurance", archived: false, currencyCode: "INR", initial: "0.00", currentBalance: "0.00", creditBalance: null, balanceMode: null },
    ] }),
    listRecords: async () => ({ rev, records: [{ id: "r1", accountId: "wa", note: "Tea", amount: "-20.00", currencyCode: "INR", recordDate: "2026-03-01T06:00:00Z", recordType: "expense", categoryName: "Food", updatedAt: "x", transfer: null }] }),
  }),
  source: walletSource,
  entries: { findLiveByExternalIdPrefix: async () => [] },
  tracked: {
    isEmpty: async () => false,
    replace: async () => {
      trackedCalls += 1;
      if (trackedFails) throw new Error(`save failed for ${TOKEN}`);
    },
  },
  pipeline: {
    execute: async (_u, run) => {
      runs.push(run);
      return Ok({ removed: 0, refused: 0, posted: 1, parked: 0, held: 0, problems: [...pipelineProblems], needsUser: [...pipelineNeedsUser] });
    },
  },
  ledger: {
    openingAccountId: async () => null,
    mappableAccounts: async () => [{ id: KA, name: "Bank Savings", kind: "BANK", currency: "INR", liability: false }],
    balanceMinor: async () => 10000n,
  },
  clock: { now: () => now, today: () => now.toISOString().slice(0, 10) },
};
const sync = new SyncWallet(deps);
const due = new SyncDueWalletUsers(deps, sync);
const tick = () => { now = new Date(now.getTime() + 25 * 3_600_000); };

section("pure helpers");
{
  const c = classifyWalletProblems({
    pipelineOk: true, pipelineError: null,
    pipelineProblems: ["Bank: No category or counter-account chosen.", "Bank: something transient", "Bank: This exact row is already recorded."],
    pipelineNeedsUser: ["Bank: No category or counter-account chosen."],
    trackedProblem: "tracked failed", removalsHeld: "held removals", depositProblems: ["deposit link"],
  });
  checkDeep("needs-user from flags only", c.needsUser, ["held removals", "Bank: No category or counter-account chosen."]);
  checkDeep("unknown reasons (any wording) are retryable", c.retryable, ["tracked failed", "Bank: something transient", "Bank: This exact row is already recorded."]);
  checkDeep("deposit problems deferred", c.deferred, ["deposit link"]);
  const failed = classifyWalletProblems({ pipelineOk: false, pipelineError: "boom", pipelineProblems: [], pipelineNeedsUser: [], trackedProblem: null, removalsHeld: null, depositProblems: [] });
  checkDeep("failed pipeline is retryable", failed.retryable, ["boom"]);
  const at = new Date("2026-01-01T00:00:00Z");
  check("nothing retryable → null", nextRetryState(null, "r", [], at), null);
  const one = nextRetryState(null, "r", ["x"], at)!;
  check("first attempt", one.attempts, 1);
  const two = nextRetryState(one, "r", ["x"], at)!;
  check("same rev counts up", two.attempts, 2);
  check("new rev resets (f)", nextRetryState(two, "r2", ["x"], at)!.attempts, 1);
  const three = nextRetryState(two, "r", ["x"], at)!;
  checkTrue(`gives up at ${MAX_REV_ATTEMPTS}`, three.attempts === MAX_REV_ATTEMPTS && three.gaveUp);
}

section("connect + map");
check("connect", (await new ConnectWallet(deps).execute({ userId: USER, token: TOKEN })).ok, true);
check("map", (await new SetWalletMapping(deps).execute({ userId: USER, walletAccountId: "wa", koshAccountId: KA })).ok, true);

section("(a) tracked replace throws → lastRev unchanged, attempt 1, token redacted (g)");
{
  trackedFails = true;
  const out = await sync.execute({ userId: USER, force: false });
  checkTrue("done", out.status === "done");
  const result = out.status === "done" ? out.result : null;
  check("lastRev not advanced", store.link!.lastRev, null);
  check("retry attempts", result?.retry?.attempts, 1);
  check("not given up", result?.retry?.gaveUp, false);
  check("result not ok", result?.ok, false);
  check("no token in stored result", JSON.stringify(store.link!.lastResult).includes(TOKEN), false);
}

section("(b) the scheduled run retries (not skipped) and success clears retry");
{
  trackedFails = false;
  tick();
  const before = runs.length;
  const report = await due.execute();
  check("scheduled run ran", report.ran, 1);
  check("pipeline called again", runs.length, before + 1);
  check("lastRev advanced", store.link!.lastRev, "r1");
  check("retry cleared", (store.link!.lastResult as { retry?: unknown }).retry ?? null, null);
  check("held count 0 after success", report.held, 0);
  tick();
  const skipped = await sync.execute({ userId: USER, force: false });
  checkTrue("next run with same rev skips", skipped.status === "done" && skipped.result.skippedNoChange);
}

section("(d) permanent row problem → lastRev advances, listed as needs attention");
{
  rev = "r2";
  pipelineProblems = ["Bank: No category or counter-account chosen."];
  pipelineNeedsUser = [...pipelineProblems];
  tick();
  const out = await sync.execute({ userId: USER, force: false });
  check("lastRev advanced", store.link!.lastRev, "r2");
  checkTrue("no retry held", out.status === "done" && !out.result.retry);
  checkDeep("needs attention listed", out.status === "done" ? out.result.needsAttention : null, ["Bank: No category or counter-account chosen."]);
  pipelineProblems = [];
  pipelineNeedsUser = [];
}

section("(e) retryable failing 3× → gave up, lastRev advances, 4th scheduled run skips");
{
  rev = "r3";
  pipelineProblems = ["Bank: transient refusal"];
  const reports = [];
  for (let i = 0; i < MAX_REV_ATTEMPTS; i += 1) {
    tick();
    reports.push(await due.execute());
    if (i < MAX_REV_ATTEMPTS - 1) check(`attempt ${i + 1} holds rev`, store.link!.lastRev, "r2");
  }
  check("held reported on attempts 1-2", reports.slice(0, 2).map((r) => r.held).join(","), "1,1");
  check("gave up reported on attempt 3", reports[2].gaveUp, 1);
  check("rev advanced after give-up", store.link!.lastRev, "r3");
  const stored = (store.link!.lastResult as { retry?: { gaveUp: boolean; attempts: number; reasons: string[] } }).retry;
  checkTrue("stored retry says gave up after 3", !!stored && stored.gaveUp && stored.attempts === 3 && stored.reasons.length === 1);
  const before = runs.length;
  tick();
  await due.execute();
  check("4th scheduled run skips (no pipeline call)", runs.length, before);
  const kept = (store.link!.lastResult as { retry?: { gaveUp: boolean } }).retry;
  checkTrue("give-up stays visible on the skip", !!kept && kept.gaveUp);
  pipelineProblems = [];
}

section("(f) a new rev resets attempts");
{
  rev = "r4";
  pipelineProblems = ["Bank: transient refusal"];
  tick();
  const out = await sync.execute({ userId: USER, force: false });
  check("attempt resets to 1", out.status === "done" ? out.result.retry?.attempts : null, 1);
  pipelineProblems = [];
}

section("thrown run carries retry forward");
{
  const failing: WalletSyncDeps = { ...deps, api: () => ({ listAccounts: async () => { throw new Error("network down"); }, listRecords: async () => ({ rev: null, records: [] }) }) };
  const out = await new SyncWallet(failing).execute({ userId: USER, force: false });
  check("retry carried", out.status === "done" ? out.result.retry?.attempts : null, 1);
  check("tracked port untouched count sanity", trackedCalls > 0, true);
}

done();
