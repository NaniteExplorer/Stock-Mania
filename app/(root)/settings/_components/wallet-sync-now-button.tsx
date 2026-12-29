"use client";

import * as React from "react";
import { toast } from "sonner";
import type { ActionState } from "@/ui/action-state";
import { syncWalletNowAction } from "../wallet/actions";
import { Button } from "@/components/ui/button";
import styles from "./settings.module.css";

/** The page's one lime primary action: runs the existing Wallet sync and reports by toast. */
export default function WalletSyncNowButton({ disabled = false }: { disabled?: boolean }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(
    (prev, form) => syncWalletNowAction(prev ?? { ok: true, message: "" }, form),
    null,
  );
  React.useEffect(() => {
    if (!state?.message) return;
    if (state.ok) toast.success(state.message);
    else toast.error(state.message);
  }, [state]);
  return (
    <form action={action} className={styles.ctaSlot}>
      <Button type="submit" disabled={disabled || pending} aria-busy={pending}>
        {pending ? "Syncing…" : "Sync now"}
      </Button>
    </form>
  );
}
