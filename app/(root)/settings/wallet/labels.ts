import { Currency, Money } from "@/core/money";
import { formatMoney } from "@/ui/format";
import type { WalletIntervalHours, WalletLastResultView } from "@/ui/wallet/wallet-settings-view";

/** Pure label helpers for the Settings "Wallet sync" card. */

export const WALLET_INTERVALS: readonly { value: WalletIntervalHours; label: string }[] = [
  { value: 0, label: "Off" },
  { value: 6, label: "Every 6 h" },
  { value: 12, label: "Every 12 h" },
  { value: 24, label: "Every 24 h" },
  { value: 168, label: "Weekly" },
];

export function intervalLabel(hours: number): string {
  return WALLET_INTERVALS.find((i) => i.value === hours)?.label ?? `Every ${hours} h`;
}

export function money(minor: number, currency: string): string {
  return formatMoney(Money.fromMinor(minor, Currency.of(currency)));
}

/** "Matches", "Off by ₹886.00", or null when there is nothing to compare. */
export function mismatchLabel(mismatchMinor: number | null, currency: string): string | null {
  if (mismatchMinor === null) return null;
  if (mismatchMinor === 0) return "Matches";
  return `Off by ${money(Math.abs(mismatchMinor), currency)}`;
}

/** "3 hours ago" relative to `now`; coarse, never in the future. */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  const rtf = new Intl.RelativeTimeFormat("en-IN", { numeric: "auto" });
  if (seconds < 60) return "just now";
  if (seconds < 3600) return rtf.format(-Math.floor(seconds / 60), "minute");
  if (seconds < 86400) return rtf.format(-Math.floor(seconds / 3600), "hour");
  return rtf.format(-Math.floor(seconds / 86400), "day");
}

/** Absolute IST time, e.g. "12 Dec 2026, 9:05 am IST". */
export function istTime(iso: string): string {
  return `${new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(iso))} IST`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * The partial-failure heading for the last sync, or null when there is none.
 * Plain words only: no internal state names reach the screen.
 */
export function partialFailureTitle(r: WalletLastResultView): string | null {
  if (r.retry && !r.retry.gaveUp) return `Sync incomplete. Kosh will try again on the next sync (attempt ${r.retry.attempts} of ${r.retry.maxAttempts}).`;
  if (r.retry?.gaveUp) return `Some entries still failed after ${r.retry.maxAttempts} tries. Kosh has stopped retrying them.`;
  if (r.needsAttention.length > 0) return "Some entries need your attention.";
  return null;
}

export function resultSummary(r: WalletLastResultView): string {
  if (!r.ok) return r.message ?? "The last sync failed.";
  if (r.skippedNoChange) return "Nothing changed since the last sync.";
  const parts = [`${r.created} added`, `${r.replaced} updated`, `${r.removed} removed`];
  if (r.skippedUnmapped > 0) parts.push(`${plural(r.skippedUnmapped, "record")} skipped (unmapped account)`);
  return parts.join(" · ");
}

export type WalletHealthTone = "gain" | "warning" | "loss" | "neutral";

/** One plain-words health line for the console header, with a badge tone. No counters, no reason lists. */
export function walletHealth(r: WalletLastResultView | null, needsReconnect = false): { tone: WalletHealthTone; label: string } {
  if (needsReconnect) return { tone: "loss", label: "Reconnect needed" };
  if (!r) return { tone: "neutral", label: "Waiting for first sync" };
  if (r.retry?.gaveUp) return { tone: "loss", label: "Some entries need you" };
  if (r.retry) return { tone: "warning", label: "Will finish on next sync" };
  if (!r.ok) return { tone: "loss", label: "Last sync failed" };
  if (r.needsAttention.length > 0 || r.heldRemovals > 0) return { tone: "warning", label: "Needs review" };
  return { tone: "gain", label: "Healthy" };
}

/** Plain-language retry line for the collapsed history section. */
export function retryDetail(r: WalletLastResultView): string | null {
  if (!r.retry) return null;
  if (r.retry.gaveUp) return `Kosh tried ${plural(r.retry.maxAttempts, "time")} and has stopped. Fix the items below, then sync again.`;
  const left = Math.max(0, r.retry.maxAttempts - r.retry.attempts);
  return `Kosh will retry automatically${left > 0 ? ` (${`${left} ${left === 1 ? "try" : "tries"}`} left)` : ""}.`;
}
