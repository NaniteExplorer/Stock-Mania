"use client";

import * as React from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type { ActionState } from "@/ui/action-state";
import styles from "@/ui/shell/shell.module.css";
import { syncWalletNowAction } from "./settings/wallet/actions";
import { istTime } from "./settings/wallet/labels";

export type HeaderSyncState =
  | { state: "not-connected" | "needs-reconnect" | "unavailable" }
  | { state: "ready"; lastSyncAt: string | null };

const CONSOLE = "/settings/integrations/wallet";
const LINK_LABEL = { "not-connected": "Connect Wallet", "needs-reconnect": "Reconnect Wallet", unavailable: "Wallet sync" } as const;

/** Sync from any screen. Without a usable connection the same place leads to the Wallet console. */
export default function HeaderSyncButton({ status }: { status: HeaderSyncState }) {
  const [state, action, pending] = React.useActionState<ActionState, FormData>(syncWalletNowAction, { ok: true, message: "" });
  const reported = React.useRef(state);
  React.useEffect(() => {
    if (reported.current === state) return;
    reported.current = state;
    if (state.ok) toast.success(state.message);
    else toast.error(state.message);
  }, [state]);

  if (status.state !== "ready") {
    const label = LINK_LABEL[status.state];
    return <Link href={CONSOLE} className={styles.syncButton} aria-label={label}>
      <RefreshCw className="h-4 w-4" aria-hidden="true" />
      <span className={styles.syncText}>{label}</span>
    </Link>;
  }
  return <form action={action}>
    <button type="submit" className={styles.syncButton} disabled={pending} aria-label={pending ? "Syncing Wallet" : "Sync Wallet"}
      title={status.lastSyncAt ? `Last synced ${istTime(status.lastSyncAt)}` : "Not synced yet"}>
      <RefreshCw className={`h-4 w-4 ${pending ? styles.syncSpin : ""}`} aria-hidden="true" />
      <span className={styles.syncText}>{pending ? "Syncing…" : "Sync"}</span>
    </button>
  </form>;
}
