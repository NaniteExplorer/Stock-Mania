"use server";

/**
 * Wallet sync server actions (wallet-sync.md, contract agreed with the UI).
 *
 * Thin: the owner always comes from the session (never from form input), the
 * work is in `src/app/wallet-sync.usecases.ts`. The token is accepted once by
 * `connectWalletAction` and never returned by anything here.
 *
 * Server Functions are reachable by direct POST, so every one authenticates via
 * `currentUserId()` (node_modules/next/dist/docs/01-app/01-getting-started/07-mutating-data.md).
 */
import { revalidatePath } from "next/cache";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { fail, ok, type ActionState } from "@/ui/action-state";
import type { WalletIntervalHours, WalletSettingsView } from "@/ui/wallet/wallet-settings-view";
import { MAX_REV_ATTEMPTS, WALLET_INTERVALS } from "@/app/wallet-sync.usecases";

const PATH = "/settings";
const CONSOLE_PATH = "/settings/integrations/wallet";
const revalidateWallet = () => { revalidatePath(PATH); revalidatePath(CONSOLE_PATH); };
const field = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
};
const toNumber = (minor: string | null): number | null => (minor === null ? null : Number(minor));

export async function getWalletSettings(): Promise<WalletSettingsView> {
  const userId = await currentUserId();
  const data = await services().wallet.view.execute({ userId });
  if (!data.connected) return { connected: false };
  const interval = (WALLET_INTERVALS as readonly number[]).includes(data.intervalHours)
    ? (data.intervalHours as WalletIntervalHours)
    : 24;
  const last = data.lastResult;
  return {
    connected: true,
    needsReconnect: data.needsReconnect,
    intervalHours: interval,
    lastSyncAt: data.lastSyncAt ? data.lastSyncAt.toISOString() : null,
    running: data.running,
    lastResult: last
      ? {
          ok: last.ok,
          created: last.created,
          replaced: last.replaced,
          removed: last.removed,
          skippedUnmapped: last.skippedUnmapped,
          skippedNoChange: last.skippedNoChange,
          heldRemovals: last.heldRemovals ?? 0,
          message: last.message ?? (last.problems.length > 0 ? last.problems[0] : null),
          retry: last.retry
            ? { attempts: last.retry.attempts, maxAttempts: MAX_REV_ATTEMPTS, gaveUp: last.retry.gaveUp, reasons: [...last.retry.reasons] }
            : null,
          needsAttention: Array.isArray(last.needsAttention) ? last.needsAttention : [],
        }
      : null,
    accounts: data.accounts.map((account) => ({
      walletAccountId: account.walletAccountId,
      name: account.name,
      type: account.type,
      archived: account.archived,
      walletBalanceMinor: Number(account.walletBalanceMinor),
      walletBalanceExactMinor: account.walletBalanceMinor,
      currency: account.currency,
      koshAccountId: account.koshAccountId,
      koshBalanceMinor: toNumber(account.koshBalanceMinor),
      mismatchMinor: toNumber(account.mismatchMinor),
    })),
    koshAccounts: data.koshAccounts,
    groups: data.groups,
    insurance: await insuranceTracking(userId),
  };
}

const WALLET_PREFIX = "wallet:";

/** Policies and their Wallet-account links, for the Insurance premiums part of Manage connections. */
async function insuranceTracking(userId: Awaited<ReturnType<typeof currentUserId>>): Promise<{ policies: { id: string; name: string }[]; links: Record<string, string> } | undefined> {
  try {
    const policies = await services().repositories.insurance.list(userId);
    const links: Record<string, string> = {};
    for (const p of policies) {
      const id = p.premiumLink?.accountId;
      if (id?.startsWith(WALLET_PREFIX)) links[id.slice(WALLET_PREFIX.length)] = p.id;
    }
    return { policies: policies.map((p) => ({ id: p.id, name: p.insurer })), links };
  } catch { return undefined; }
}

/** Applies `insurance` = { walletAccountId: policyId | null } from Manage connections. Returns an error message or null. */
async function saveInsuranceTracking(form: FormData): Promise<string | null> {
  const text = field(form, "insurance");
  if (!text) return null;
  let draft: Record<string, string | null>;
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "The insurance draft is invalid. Reopen Manage connections and try again.";
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length > 200 || entries.some(([, v]) => v !== null && typeof v !== "string")) return "The insurance draft is invalid. Reopen Manage connections and try again.";
    draft = raw as Record<string, string | null>;
  } catch { return "The insurance draft is invalid. Reopen Manage connections and try again."; }
  const finance = await services().manualFinance();
  const policies = await services().repositories.insurance.list(finance.userId);
  for (const [walletAccountId, policyId] of Object.entries(draft)) {
    const target = WALLET_PREFIX + walletAccountId;
    // Clear every policy now tracking this account, unless it is the chosen one.
    for (const p of policies) {
      if (p.premiumLink?.accountId === target && p.id !== policyId) {
        const r = await finance.linkInsurancePremiums.execute({ userId: finance.userId, policyId: p.id, link: null });
        if (!r.ok) return r.error.message;
      }
    }
    if (policyId && policies.find((p) => p.id === policyId)?.premiumLink?.accountId !== target) {
      const r = await finance.linkInsurancePremiums.execute({ userId: finance.userId, policyId, link: { accountId: target, keyword: null } });
      if (!r.ok) return r.error.message;
    }
  }
  return null;
}

export async function connectWalletAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const userId = await currentUserId();
  const token = field(form, "token");
  if (!token) return fail("Paste your Wallet API token.", { token: ["Required"] });
  await ensureSeeded(userId);
  const result = await services().wallet.connect.execute({ userId, token });
  if (!result.ok) return fail(result.error.message, { token: [result.error.message] });
  revalidateWallet();
  return ok(`Connected. Wallet has ${result.value.accounts} account(s); link the ones to sync.`);
}

export async function disconnectWalletAction(prev: ActionState, form: FormData): Promise<ActionState> {
  void prev;
  void form;
  const userId = await currentUserId();
  await services().wallet.disconnect.execute({ userId });
  revalidateWallet();
  return ok("Wallet disconnected. Imported transactions were kept.");
}

export async function setWalletIntervalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const userId = await currentUserId();
  const raw = field(form, "intervalHours");
  const hours = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const result = await services().wallet.setInterval.execute({ userId, hours });
  if (!result.ok) return fail(result.error.message, { intervalHours: [result.error.message] });
  revalidateWallet();
  return ok(hours === 0 ? "Automatic sync is off." : `Wallet will sync every ${hours === 168 ? "7 days" : `${hours} h`}.`);
}

export async function setWalletMappingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const userId = await currentUserId();
  const walletAccountId = field(form, "walletAccountId");
  if (!walletAccountId) return fail("Choose a Wallet account.");
  const koshAccountId = field(form, "koshAccountId") || null;
  const result = await services().wallet.setMapping.execute({ userId, walletAccountId, koshAccountId });
  if (!result.ok) return fail(result.error.message, { koshAccountId: [result.error.message] });
  revalidateWallet();
  return ok(koshAccountId ? "Account linked. It syncs on the next run." : "This Wallet account will not sync.");
}

/** Owner confirmed: re-sync once with the mass-removal guard bypassed. */
export async function applyHeldRemovalsAction(prev: ActionState, form: FormData): Promise<ActionState> {
  void prev;
  void form;
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const outcome = await services().wallet.sync.execute({ userId, force: true, applyHeldRemovals: true });
  revalidateWallet();
  revalidatePath("/accounts");
  if (outcome.status === "not-connected") return fail("Connect Wallet first.");
  if (outcome.status === "already-running") return ok("A sync is already running.");
  if (outcome.status === "rate-limited") return fail(`Wallet asked us to wait. Try again after ${outcome.retryAt}.`);
  const r = outcome.result;
  if (!r.ok) return fail(r.message ?? "Wallet sync finished with problems.");
  return ok(`Applied: ${r.removed} removed from Kosh, matching Wallet.`);
}

export async function syncWalletNowAction(prev: ActionState, form: FormData): Promise<ActionState> {
  void prev;
  void form;
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const outcome = await services().wallet.sync.execute({ userId, force: true });
  revalidateWallet();
  revalidatePath("/accounts");
  // Started from the header on any screen, and new transactions move figures on most of them.
  revalidatePath("/", "layout");
  if (outcome.status === "not-connected") return fail("Connect Wallet first.");
  if (outcome.status === "already-running") return ok("A sync is already running.");
  if (outcome.status === "rate-limited") return fail(`Wallet asked us to wait. Try again after ${outcome.retryAt}.`);
  const r = outcome.result;
  if (!r.ok) return fail(r.message ?? "Wallet sync finished with problems.");
  if (r.skippedNoChange) return ok("Nothing changed in Wallet.");
  return ok(`Synced: ${r.created} new, ${r.replaced} updated, ${r.removed} removed${r.held ? `, ${r.held} held for review` : ""}.`);
}

/** One authenticated atomic save for the complete modal draft. */
export async function setWalletMappingsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const userId = await currentUserId();
  let mappings: { walletAccountId: string; koshAccountId: string | null }[];
  try {
    const raw: unknown = JSON.parse(field(form, "mappings"));
    if (!Array.isArray(raw) || raw.length > 1000 || raw.some((item: unknown) => !item || typeof item !== "object" || !("walletAccountId" in item) || typeof item.walletAccountId !== "string" || !("koshAccountId" in item) || (item.koshAccountId !== null && typeof item.koshAccountId !== "string"))) {
      return fail("The connections draft is invalid. Reopen Manage connections and try again.");
    }
    mappings = raw;
  } catch {
    return fail("The connections draft is invalid. Reopen Manage connections and try again.");
  }
  const result = await services().wallet.setMappings.execute({ userId, mappings });
  if (!result.ok) return fail(result.error.message);
  const insuranceError = await saveInsuranceTracking(form);
  revalidateWallet();
  revalidatePath("/insurance");
  if (insuranceError) return fail(`Connections saved, but insurance tracking was not: ${insuranceError}`);
  return ok("Connections saved. Sync now to bring them up to date.");
}
