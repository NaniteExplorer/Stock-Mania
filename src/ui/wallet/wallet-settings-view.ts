/**
 * What the Settings "Wallet sync" card reads. Types only.
 * The Wallet token is never part of this view.
 * Contract: _architecture/requirements/wallet-sync.md (Handoffs).
 */
export type WalletIntervalHours = 0 | 6 | 12 | 24 | 168;

export interface WalletLastResultView {
  ok: boolean;
  created: number;
  replaced: number;
  removed: number;
  skippedUnmapped: number;
  skippedNoChange: boolean;
  /** Removals the safety guard held back; > 0 shows "Apply held removals". */
  heldRemovals: number;
  message: string | null;
}

export interface WalletAccountView {
  walletAccountId: string;
  name: string;
  type: string;
  archived: boolean;
  walletBalanceMinor: number;
  walletBalanceExactMinor: string;
  currency: string;
  koshAccountId: string | null;
  koshBalanceMinor: number | null;
  mismatchMinor: number | null;
}

export type WalletSettingsView =
  | { connected: false }
  | {
      connected: true;
      /** Wallet refused the saved credential (401/403); ask the user to connect again. */
      needsReconnect?: boolean;
      intervalHours: WalletIntervalHours;
      lastSyncAt: string | null;
      running: boolean;
      lastResult: WalletLastResultView | null;
      accounts: WalletAccountView[];
      groups: import("@/app/wallet-sync.usecases").WalletGroupData[];
      koshAccounts: { id: string; name: string; kind: string; currency: string; liability: boolean; hasTerms: boolean }[];
      /**
       * Insurance tracking: a Wallet account of type Insurance can count as one policy's premiums
       * instead of being connected. Spending only; never a Kosh account, never net worth.
       * Absent when policies could not be read.
       */
      insurance?: { policies: { id: string; name: string }[]; links: Record<string, string> };
    };
