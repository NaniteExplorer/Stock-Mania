"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/ui/action-state";
import { removeJournalEntryAction, restoreJournalEntryAction } from "./actions";
import styles from "./journal.module.css";

/** Remove is a tombstone, undone from "Removed entries", so it needs no typed confirmation (DESIGN §7). */
export function RemoveEntryButton({ id, title }: { id: string; title: string }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(removeJournalEntryAction, null);
  return <form action={action} className={styles.inlineForm}>
    <input type="hidden" name="id" value={id} />
    <Button type="submit" variant="ghost" size="xs" loading={pending} disabled={pending} aria-label={`Remove ${title}`}>Remove</Button>
    {state && !state.ok && <span role="status" className={styles.error}>{state.message}</span>}
  </form>;
}

export function RestoreEntryButton({ id, title }: { id: string; title: string }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(restoreJournalEntryAction, null);
  return <form action={action} className={styles.inlineForm}>
    <input type="hidden" name="id" value={id} />
    <Button type="submit" variant="outline" size="xs" loading={pending} disabled={pending} aria-label={`Restore ${title}`}>Restore</Button>
    {state && <span role="status" className={state.ok ? styles.ok : styles.error}>{state.message}</span>}
  </form>;
}
